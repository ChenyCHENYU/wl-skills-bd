"use strict";

const { SaxesParser } = require("./vendor/saxes/saxes.js");

const STATEMENTS = new Set(["select", "insert", "update", "delete"]);
const PROJECTION_CONSTANTS = new Set(["null", "true", "false", "sysdate", "systimestamp", "current_date", "current_time", "current_timestamp", "localtime", "localtimestamp", "current_user", "session_user", "system_user", "user"]);
const SELECT_TABLE_END = new Set(["where", "order", "limit", "group", "having", "fetch", "for"]);
const UPDATE_TABLE_END = new Set(["set"]);
const WHERE_END = new Set(["order", "group", "having", "limit", "offset", "fetch", "for", "returning"]);
const WHERE_UNSUPPORTED = new Set(["union", "except", "intersect", "minus", "select"]);
const COMPARISONS = new Set(["=", "!=", "<>", "<", ">", "<=", ">="]);
const DYNAMIC = "\u0000";
const MAX_EXPANDED_SQL = 2 * 1024 * 1024;
const MAX_EXPANDED_PARTS = 50000;
const SQL_TOKEN = /--[^\r\n]*|\/\*[\s\S]*?\*\/|(?<literal>'(?:''|\\[\s\S]|[^'\\])*')|(?<quoted>`(?:``|[^`])*`|"(?:""|[^"])*"|\[[A-Za-z_][\w$]*\])|(?<parameter>[#$]\{[^}\r\n]*\})|(?<word>[A-Za-z_][\w$]*)|(?<number>\d+)|\S/g;

function tokensOf(sql) {
  const tokens = [];
  for (const match of sql.matchAll(SQL_TOKEN)) {
    const value = match[0];
    if (value.startsWith("--") || value.startsWith("/*")) continue;
    const { literal, quoted, parameter, word, number } = match.groups;
    const text = quoted ? quoted.slice(1, -1) : value;
    const key = word?.toLowerCase();
    const identifier = key ?? (quoted && /^[a-z_][\w$]*$/i.test(text) ? text.toLowerCase() : null);
    tokens.push({ text, key, identifier, quoted: Boolean(quoted), literal: Boolean(literal), number: Boolean(number), bind: parameter?.startsWith("#{"), index: match.index,
      symbol: word || quoted || literal || parameter || number ? null : value });
  }
  return tokens;
}

function identifierAt(tokens, first) {
  if (!tokens[first]?.identifier) return null;
  const parts = [tokens[first].identifier];
  let next = first + 1;
  while (tokens[next]?.symbol === "." && tokens[next + 1]?.identifier) {
    parts.push(tokens[next + 1].identifier);
    next += 2;
  }
  return { name: parts.join("."), last: parts.at(-1), next };
}

// SQL pieces are only split at the current parenthesis level. Nested queries,
// parameters and quoted text do not contribute delimiters or outer aliases.
function splitAtTopLevel(tokens, delimiter) {
  const parts = [];
  let start = 0;
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.symbol === "(") depth += 1;
    if (token.symbol === ")") depth -= 1;
    if (depth < 0) return [];
    if (depth === 0 && token.symbol === delimiter) {
      parts.push(tokens.slice(start, index));
      start = index + 1;
    }
  }
  if (depth !== 0) return [];
  parts.push(tokens.slice(start));
  return parts;
}

function topLevelWord(tokens, words, start) {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.symbol === "(") depth += 1;
    if (token.symbol === ")") depth -= 1;
    if (depth < 0) return -1;
    if (depth === 0 && words.includes(token.key)) return index;
  }
  return -1;
}

function insertShape(tokens) {
  if (tokens[0]?.key !== "insert" || tokens[1]?.key !== "into") return null;
  const table = identifierAt(tokens, 2);
  if (!table || tokens[table.next]?.symbol !== "(") return null;
  // Explicit column names have no expressions or dynamic tags; a closing
  // parenthesis is conclusive only if every entry is a single identifier.
  const end = tokens.findIndex((token, index) => index > table.next && token.symbol === ")");
  if (end < 0) return null;
  const columns = splitAtTopLevel(tokens.slice(table.next + 1, end), ",");
  if (!columns.length || columns.some(part => part.length !== 1 || !part[0].identifier)) return null;
  return { table: table.name, columns: columns.map(part => part[0]) };
}

function selectShape(tokens) {
  if (tokens[0]?.key !== "select") return null;
  const from = topLevelWord(tokens, ["from"], 1);
  if (from < 0) return null;
  const first = tokens[1]?.key === "distinct" || tokens[1]?.key === "all" ? 2 : 1;
  const projection = tokens.slice(first, from);
  if (projection.some(token => token.symbol === DYNAMIC)) return null;
  return { from, parts: splitAtTopLevel(projection, ",") };
}

// MyBatis closes a bind at the first "}". An extra pair around an ordinary
// property path breaks the binding even in an otherwise valid XML document.
function trackInvalidBindings(part, text, line) {
  let skipUntil = 0;
  for (const token of tokensOf(text)) {
    if (token.index < skipUntil) continue;
    if (token.symbol === "#" && /\s/.test(text[token.index + 1])) {
      skipUntil = text.indexOf("\n", token.index);
      if (skipUntil === -1) return;
      continue;
    }
    if (!token.bind || text[token.index - 1] === "\\" || text[token.index + token.text.length] !== "}") continue;
    if (!/^#\{\{\s*[a-zA-Z_$][\w$]*(?:\.[\w$]+)*(?:\s*,[^{}]*)?\s*\}$/.test(token.text)) continue;
    part.bindingLine ??= line + (text.slice(0, token.index).match(/\n/g)?.length ?? 0);
    part.bindingCount = (part.bindingCount || 0) + 1;
  }
}

function checkRendering(statementId, segments, tokens, findings) {
  let count = 0;
  let first;
  let optional = 0;
  let unknown = false;
  for (const part of segments) {
    if (part.bindingCount) {
      first ??= part.bindingLine;
      count += part.bindingCount;
    }
    if (part.optional) optional += 1;
    else if (part.text.includes(DYNAMIC) || part.text.includes("${")) unknown = true;
  }
  if (count) findings.push({ statementId, line: first, reason: "invalid-parameter-braces", count });
  // Only simulate omitting simple non-null guards. Never assume that every
  // if/else path, trim, foreach, raw substitution or external fragment is empty.
  if (!optional || unknown) return;
  let depth = 0;
  let open;
  let unmatched;
  for (const token of tokens) {
    if (token.symbol === "#") return;
    if (token.symbol === DYNAMIC) optional -= 1;
    if (token.symbol === "(") {
      if (depth === 0) open = token;
      depth += 1;
    } else if (token.symbol === ")") {
      depth -= 1;
      if (depth < 0) unmatched ??= token;
    }
  }
  const broken = unmatched || (depth > 0 && open);
  if (broken && optional === 0) findings.push({ statementId, line: broken.line, reason: "unbalanced-sparse-sql" });
}

function parseMapperStatements(source) {
  const parser = new SaxesParser();
  const fragments = new Map();
  const statements = [];
  const stack = [];
  let namespace;
  let current;
  parser.on("opentag", tag => {
    stack.push(tag.name);
    if (stack.length === 1 && tag.name === "mapper") namespace = tag.attributes.namespace ?? "";
    if (namespace === undefined) return;
    if (stack.length === 2 && (STATEMENTS.has(tag.name) || tag.name === "sql")) {
      current = { tag: tag.name, id: tag.attributes.id, line: parser.line, parts: [] };
    } else if (current && stack.length === 3) {
      const ref = tag.attributes.refid;
      const part = { text: tag.name === "where" ? ` WHERE ${DYNAMIC}` : DYNAMIC, line: parser.line };
      const guard = tag.name === "if" && /^\s*([a-zA-Z_$][\w$]*(?:\.[\w$]+)*)\s*!=\s*null\s*$/.exec(tag.attributes.test);
      if (guard && !["_parameter", "_databaseId"].includes(guard[1])) part.optional = true;
      if (tag.name === "include" && tag.isSelfClosing && ref) part.ref = ref;
      current.parts.push(part);
    }
  });
  function addText(text) {
    if (!current || (stack.length !== 2 && !text.includes("#{{"))) return;
    const line = parser.line - (text.match(/\n/g)?.length ?? 0);
    if (stack.length === 2) current.parts.push({ text, line });
    if (text.includes("#{{")) trackInvalidBindings(current.parts.at(-1), text, line);
  }
  parser.on("text", addText);
  parser.on("cdata", addText);
  parser.on("closetag", () => {
    if (current && stack.length === 2) {
      if (current.tag !== "sql") statements.push(current);
      else if (current.id) fragments.set(current.id, fragments.has(current.id) ? null : current);
      current = null;
    }
    stack.pop();
  });
  try {
    // The parser reads the input text only. It does not resolve a MyBatis DTD or entities.
    parser.write(source).close();
  } catch {
    return { statements: [], diagnostic: { line: Math.max(1, parser.line), col: Math.max(1, parser.column), reason: "invalid-mapper-xml",
      message: "Mapper XML 无法完整解析，请检查标签、实体转义和文件结尾" } };
  }
  const totalBudget = Math.max(MAX_EXPANDED_SQL, source.length * 8);
  let expandedBytes = 0;
  let visitedParts = 0;
  let diagnostic = null;
  function exhaust(line, message) {
    diagnostic = { line, col: 1, reason: "mapper-expansion-incomplete", message };
  }
  function expand(parts, result, seen) {
    for (const part of parts) {
      visitedParts += 1;
      if (visitedParts > MAX_EXPANDED_PARTS) return exhaust(part.line, "Mapper SQL 片段数超过检查上限，列映射尚未验证");
      const ref = namespace && part.ref?.startsWith(namespace + ".") ? part.ref.slice(namespace.length + 1) : part.ref;
      const fragment = ref ? fragments.get(ref) : null;
      if (fragment) {
        if (seen.includes(ref) || seen.length >= 8) return exhaust(part.line, "Mapper SQL 片段循环引用或嵌套超过检查上限，列映射尚未验证");
        expand(fragment.parts, result, [...seen, ref]);
        if (diagnostic) return;
        continue;
      }
      const length = part.text.length;
      if (result.length + length > MAX_EXPANDED_SQL || expandedBytes + length > totalBudget) return exhaust(part.line, "Mapper SQL 片段展开超过文本预算，列映射尚未验证");
      result.segments.push({ ...part, index: result.length });
      result.length += length;
      expandedBytes += length;
    }
  }
  const parsed = [];
  const renderRisks = [];
  for (const statement of statements) {
    const result = { segments: [], length: 0 };
    expand(statement.parts, result, []);
    if (diagnostic) break;
    const sql = result.segments.map(part => part.text).join("");
    const tokens = tokensOf(sql);
    let segment = 0;
    let lineStart = 0;
    let line = result.segments[0]?.line ?? statement.line;
    for (const token of tokens) {
      while (result.segments[segment + 1]?.index <= token.index) {
        segment += 1;
        lineStart = result.segments[segment].index;
        line = result.segments[segment].line;
      }
      for (; lineStart < token.index; lineStart += 1) if (sql[lineStart] === "\n") line += 1;
      token.line = line;
    }
    checkRendering(statement.id, result.segments, tokens, renderRisks);
    parsed.push({ tag: statement.tag, id: statement.id, line: statement.line, tokens });
  }
  return { statements: parsed, diagnostic, namespace, renderRisks };
}

function mapperStatements(source) { return parseMapperStatements(source).statements; }

function duplicateMapperColumns(statements) {
  const findings = new Map();
  for (const statement of statements) {
    const { tag, tokens } = statement;
    const insert = tag === "insert" ? insertShape(tokens) : null;
    const select = tag === "select" ? selectShape(tokens) : null;
    const reason = insert ? "duplicate-insert-column" : "duplicate-select-alias";
    const names = insert?.columns ?? select?.parts.flatMap(part => {
      const alias = topLevelWord(part, ["as"], 0);
      return alias > 0 && alias + 2 === part.length && part[alias + 1].identifier ? [part[alias + 1]] : [];
    }) ?? [];
    const seen = new Set();
    for (const name of names) {
      // Without a declared SQL dialect, do not conflate quoted and unquoted
      // names or names that differ only by case inside identifier quotes.
      const identity = name.quoted ? `quoted:${name.text}` : name.identifier;
      if (seen.has(identity)) {
        const line = name.line ?? statement.line;
        const key = `${reason}:${line}:${identity}`;
        if (!findings.has(key)) findings.set(key, { reason, line, statementId: statement.id, name: name.text });
      }
      seen.add(identity);
    }
  }
  return [...findings.values()];
}

function sourceTableAt(tokens, index, endWords) {
  const table = identifierAt(tokens, index);
  if (!table) return null;
  const { next } = table;
  if (tokens[next]?.key === "as" && tokens[next + 1]?.identifier) return { ...table, alias: tokens[next + 1].identifier, next: next + 2 };
  if (tokens[next]?.identifier && !endWords.has(tokens[next].key)) return { ...table, alias: tokens[next].identifier, next: next + 1 };
  return table;
}

function boundColumn(tokens, table) {
  const name = identifierAt(tokens, 0);
  if (!name || PROJECTION_CONSTANTS.has(tokens[0].key)) return null;
  const qualifier = name.name.slice(0, -(name.last.length + 1));
  const expected = table.alias ? [table.alias] : [table.name, table.last];
  return !qualifier || expected.includes(qualifier) ? name : null;
}

// Plain predicates only. Mixed dynamic, compound and nested expressions need
// real SQL verification rather than guesses about the scope of a column name.
function plainPredicateColumns(tokens, where, table) {
  const end = tokens.findIndex((token, index) => index > where && (token.symbol === ";" || WHERE_END.has(token.key)));
  const condition = tokens.slice(where + 1, end < 0 ? tokens.length : end);
  if (!condition.length || condition.length > 256 || condition.some(token =>
    [DYNAMIC, "(", ")"].includes(token.symbol) || WHERE_UNSUPPORTED.has(token.key))) return [];
  const columns = [];
  let start = 0;
  for (let cursor = 0; cursor <= condition.length; cursor += 1) {
    if (cursor < condition.length && !["and", "or"].includes(condition[cursor].key)) continue;
    const term = condition.slice(start, cursor);
    start = cursor + 1;
    if (term.length === 3 && term[0].number && term[1].symbol === "=" && term[2].number) continue;
    const name = boundColumn(term, table);
    if (!name) return [];
    const relation = term.slice(name.next);
    const value = relation.at(-1);
    const isNull = relation[0]?.key === "is" && value?.key === "null"
      && (relation.length === 2 || relation.length === 3 && relation[1].key === "not");
    const operator = relation.slice(0, -1).map(token => token.symbol);
    const scalar = value?.bind || value?.literal || value?.number || value?.symbol === "?" || ["true", "false"].includes(value?.key);
    if (!isNull && !(scalar && operator.every(Boolean) && COMPARISONS.has(operator.join("")))) return [];
    columns.push(name.last);
  }
  return columns;
}

function mapperColumnReferences(statements) {
  const references = new Map();
  const add = (table, column) => references.set(`${table}.${column}`, { table, column });
  for (const statement of statements) {
    const { tag, tokens } = statement;
    if (tag === "insert") {
      const insert = insertShape(tokens);
      if (insert) for (const name of insert.columns) add(insert.table, name.identifier);
    }
    if (tag === "update" && tokens[0]?.key === "update") {
      const table = sourceTableAt(tokens, 1, UPDATE_TABLE_END);
      if (!table || tokens[table.next]?.key !== "set") continue;
      const where = topLevelWord(tokens, ["where"], table.next + 1);
      if (where < 0) continue;
      const set = tokens.slice(table.next + 1, where);
      for (const part of splitAtTopLevel(set, ",")) {
        const name = boundColumn(part, table);
        if (name && part[name.next]?.symbol === "=") add(table.name, name.last);
      }
      for (const column of plainPredicateColumns(tokens, where, table)) add(table.name, column);
    }
    if (tag === "select") {
      const select = selectShape(tokens);
      if (!select) continue;
      const table = sourceTableAt(tokens, select.from + 1, SELECT_TABLE_END);
      if (!table) continue;
      const tail = tokens[table.next];
      if (tail && tail.symbol !== ";" && !SELECT_TABLE_END.has(tail.key)) continue;
      for (const part of select.parts) {
        const name = boundColumn(part, table);
        if (!name) continue;
        if (name.next === part.length || part[name.next]?.key === "as" && name.next + 2 === part.length) add(table.name, name.last);
      }
      if (tail?.key === "where") for (const column of plainPredicateColumns(tokens, table.next, table)) add(table.name, column);
    }
  }
  return references;
}

module.exports = { tokensOf, identifierAt, splitAtTopLevel, mapperStatements, parseMapperStatements, duplicateMapperColumns, mapperColumnReferences };
