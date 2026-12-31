"use strict";

const { annotationsBefore, closingDelimiter, maskJava } = require("./java-source");
const { tokensOf, identifierAt, splitAtTopLevel } = require("./mapper-sql");

const COLUMN_ANNOTATION = /@(?:[\w$.]+\.)?(TableField|TableId|Column)\s*\(/g;
const SQL_NAME = /^[a-z_][\w$]*(?:\.[a-z_][\w$]*)?$/i;
const keyOf = ({ table, column }) => `${table ?? "?"}.${column ?? "?"}`;

function affectsDdl(rel, sql) {
  // MySQL/MariaDB execute versioned comments. Keep their SQL but ignore
  // ordinary comments, quoted identifiers and string literals.
  if (!/\b(?:alter|rename|truncate|create|drop|insert|update|delete|prepare)\b/i.test(sql)) return false;
  const executable = sql.replace(/\/\*(?:M)?!\d*\s*([\s\S]*?)\*\//gi, " $1 ");
  const words = tokensOf(executable).map(token => token.key || "?").join(" ");
  return /\b(?:(?:alter|rename|truncate) table|create (?:temporary )?(?:table|(?:unique )?index)|drop (?:table|column|index))\b/.test(words)
    || /(?:^|\/)migration(?:-pending)?\//i.test(rel) && /\b(?:insert into|update \S+|delete from|prepare)\b/.test(words);
}

function projectDdlTargets(source, required = true) {
  const declarations = [...source.matchAll(/<!--\s*wl-ddl-environments:\s*([^\r\n]*?)\s*-->/g)];
  if (!required && !declarations.length && !/<!--\s*wl-ddl-environments:/.test(source)) return null;
  if (declarations.length !== 1) throw new Error("项目说明须唯一声明完整目标环境，缺少任一环境不能完成验收");
  const targets = new Map();
  for (const entry of declarations[0][1].split(",")) {
    const parsed = /^([\w-]+)(?:\s*=\s*(manual|flyway)\s*@\s*([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}))?$/.exec(entry.trim());
    if (!parsed || targets.has(parsed[1])) throw new Error("项目目标环境声明重复或格式无效，使用 dev=flyway@dev-db,sit=manual@sit-db");
    targets.set(parsed[1], { mode: parsed[2], targetId: parsed[3] });
  }
  return targets;
}

function ddlReleaseEntries(source) {
  const entries = new Map();
  for (const [, text] of source.matchAll(/<!--\s*wl-ddl-release:\s*([^\r\n]*?)\s*-->/g)) {
    const entry = /^env=([\w-]+)\s+mode=(manual|flyway)\s+migration=(\S+?)(?:\s+owner=([\p{L}\p{N}_.@-]+))?$/u.exec(text.trim());
    if (!entry) throw new Error("发布说明中的 wl-ddl-release 须列出 env、mode、migration；手动执行还须列出 owner");
    const [, environment, mode, migration, owner] = entry;
    const key = `${environment}:${migration}`;
    if (entries.has(key)) throw new Error(`发布说明重复登记 ${environment} 的迁移：${migration}`);
    entries.set(key, { mode, owner });
  }
  return entries;
}

function literal(args, name, positional = false) {
  const pattern = new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*"([^"\\\\]*)"\\s*(?=,|$)`);
  const value = pattern.exec(args)?.[1] ?? (positional ? /^\s*"([^"\\]*)"\s*(?=,|$)/.exec(args)?.[1] : null);
  return value && SQL_NAME.test(value) ? value.toLowerCase() : null;
}

function entityColumnChanges(before, after) {
  if (!/\b(?:TableField|TableId|Column)\s*\(/.test(after)) return [];
  const columns = source => {
    const code = maskJava(source), original = maskJava(source, { keepStrings: true });
    const scopes = [];
    for (const match of code.matchAll(/\bclass\s+([\w$]+)\b[^;{}]*\{/g)) {
      const headerLength = annotationsBefore(code, match.index).length;
      const header = original.slice(match.index - headerLength, match.index);
      const jpa = /@(?:[\w$.]+\.)?Table\s*\(([^)]*)\)/.exec(header);
      const mybatis = /@(?:[\w$.]+\.)?TableName\s*\(([^)]*)\)/.exec(header);
      const args = jpa?.[1] ?? mybatis?.[1] ?? "";
      const name = literal(args, jpa ? "name" : "value", !jpa);
      const schema = literal(args, "schema");
      const table = name && schema && !name.includes(".") ? `${schema}.${name}` : name;
      const end = closingDelimiter(code, match.index + match[0].length - 1);
      if (end >= 0) scopes.push({ name: match[1], start: match.index, end, table });
    }
    const result = new Map();
    for (const match of code.matchAll(COLUMN_ANNOTATION)) {
      const open = match.index + match[0].length - 1;
      const close = closingDelimiter(code, open, "(", ")");
      if (close < 0) continue;
      const args = original.slice(open + 1, close);
      if (match[1] === "TableField" && /(?:^|,)\s*exist\s*=\s*false\s*(?=,|$)/.test(args)) continue;
      const scope = scopes.findLast(candidate => candidate.start < match.index && match.index < candidate.end);
      const mapped = literal(args, match[1] === "Column" ? "name" : "value", match[1] !== "Column");
      const column = mapped && !mapped.includes(".") ? mapped : null;
      const nullable = /(?:^|,)\s*nullable\s*=\s*(true|false)\s*(?=,|$)/.exec(args)?.[1];
      const table = scope?.table ?? null;
      const key = table && column ? keyOf({ table, column }) : `${scope?.name}:${match[1]}:${args.trim()}`;
      result.set(key, { table, column, nullable: nullable === undefined ? undefined : nullable === "true" });
    }
    return result;
  };
  const previous = columns(before ?? "");
  return [...columns(after)].filter(([key, reference]) =>
    !previous.has(key) || previous.get(key).nullable !== reference.nullable).map(([, reference]) => reference);
}

function migrationColumnChanges(sql) {
  // MySQL executable comments, dollar-quoted bodies and unusual statements have
  // effects this intentionally bounded parser cannot attest to.
  if (/\/\*!|\/\*M!|\$[a-z_0-9]*\$/i.test(sql)) return null;
  const tokens = tokensOf(sql);
  const statements = splitAtTopLevel(tokens, ";").filter(part => part.length);
  if (tokens.length && !statements.length) return null;
  const columns = [];
  for (const statement of statements) {
    if (statement[0]?.key !== "alter" || statement[1]?.key !== "table") return null;
    const table = identifierAt(statement, 2);
    if (!table) return null;
    const actions = splitAtTopLevel(statement.slice(table.next), ",");
    if (!actions.length) return null;
    for (const words of actions) {
      if (words[0]?.key !== "add" && words[0]?.key !== "modify") return null;
      let index = words[1]?.key === "column" ? 2 : 1;
      if (words[0].key === "add" && ["if", "not", "exists"].every((word, offset) => words[index + offset]?.key === word)) index += 3;
      const column = words[index++]?.identifier;
      const type = words[index++]?.key;
      if (!column || !type || ["constraint", "index", "key", "primary", "unique", "foreign", "check"].includes(column)) return null;
      let suffix = "";
      if (words[index]?.symbol === "(") {
        const first = words[++index];
        if (!first?.number) return null;
        suffix = `(${first.text}`;
        if (words[++index]?.symbol === ",") {
          const second = words[++index];
          if (!second?.number) return null;
          suffix += `,${second.text}`;
          index += 1;
        }
        if (words[index++]?.symbol !== ")") return null;
        suffix += ")";
      }
      const notNull = words[index]?.key === "not" && words[index + 1]?.key === "null";
      if (notNull) index += 2;
      else if (words[index]?.key === "null") index += 1;
      let comment;
      if (words[index]?.key === "comment" && words[index + 1]?.literal) {
        const literalBody = words[index + 1].text.slice(1, -1);
        if (literalBody.includes("\\")) return null; // Escape semantics depend on the database mode.
        comment = literalBody.replace(/''/g, "'");
        index += 2;
      }
      if (index !== words.length) return null;
      columns.push({ table: table.name, column, type: type.toUpperCase() + suffix, nullable: !notNull, comment });
    }
  }
  return columns;
}

module.exports = { affectsDdl, ddlReleaseEntries, entityColumnChanges, migrationColumnChanges, projectDdlTargets, keyOf };
