"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const catalog = require("../files/.wl-skills-bd/rules/catalog.json");
const compatibility = require("../files/.wl-skills-bd/compatibility.json");
const { normalizeRel, resolveWithin } = require("./manifest");
const { createRuleExecutionPlan } = require("./be-rule-plan");
const { isAuditProfile } = require("./project-policy");
const { createScanContext } = require("./scan-context");
const { closingDelimiter, directMembers, javaArguments, javaMethods, maskJava } = require("./java-source");
const { wrapperWrites } = require("./wrapper-updates");
const { executableSql } = require("./java-sql");
const { createJavaTypeIndex, createTransactionIndex } = require("./java-transactions");
const { discardedMapperUpdates } = require("./mapper-updates");
const sourceIndex = require("./source-index");
const { discoverWorkspace, prefixRelative, relativeToModule } = require("./workspace");

const RULES = new Map(catalog.rules.filter((rule) => /^B\d+$/.test(rule.id)).map((rule) => [rule.id, rule]));
const DEFAULT_THRESHOLDS = Object.freeze({
  classLines: 500,
  methodLines: 80,
  cyclomaticComplexity: 10,
  directoryWarn: 20,
  directoryError: 30,
});
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function lineOffsets(content) {
  const offsets = [0];
  for (let index = 0; index < content.length; index += 1) if (content[index] === "\n") offsets.push(index + 1);
  return offsets;
}

function lineAt(offsets, index) {
  let low = 0;
  let high = offsets.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (offsets[middle] <= index) low = middle + 1;
    else high = middle - 1;
  }
  const lineIndex = Math.max(0, high);
  return { line: lineIndex + 1, col: index - offsets[lineIndex] + 1 };
}

function fingerprint(issue) {
  return crypto.createHash("sha256")
    .update([issue.rule, issue.file, issue.line, issue.message].join("\u0000"))
    .digest("hex");
}

function issue(rule, file, line, col, message, overrides = {}) {
  const definition = RULES.get(rule);
  const value = {
    rule,
    severity: definition ? definition.severity : "error",
    file,
    line,
    col,
    endLine: line,
    message,
    standard: definition ? definition.source.join("/") : "tooling",
    ...overrides,
  };
  value.fingerprint = fingerprint(value);
  return value;
}

function globRegex(glob) {
  let source = "";
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === "*" && glob[index + 1] === "*") {
      source += ".*";
      index += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function loadExemptions(targetDir) {
  const file = path.join(targetDir, ".be-rules-ignore");
  const entries = [];
  const diagnostics = [];
  if (!fs.existsSync(file)) return { entries, diagnostics, isExempt: () => false };
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((raw, index) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    const match = trimmed.match(/^((?:B[1-9]\d*)|\*):([^#]+?)\s+#\s+(.{5,})$/);
    if (!match) {
      diagnostics.push(issue("WLS_CONFIG", ".be-rules-ignore", index + 1, 1, "豁免格式必须为 RULE:glob # 至少5字符的原因"));
      return;
    }
    const relGlob = normalizeRel(match[2].trim());
    if (!relGlob || relGlob.startsWith("../") || path.isAbsolute(relGlob)) {
      diagnostics.push(issue("WLS_CONFIG", ".be-rules-ignore", index + 1, 1, "豁免路径必须是项目内相对 glob"));
      return;
    }
    entries.push({ rule: match[1], glob: relGlob, reason: match[3].trim(), regex: globRegex(relGlob), line: index + 1 });
  });
  return {
    entries,
    diagnostics,
    isExempt: (relFile, rule) => entries.find((entry) => (entry.rule === "*" || entry.rule === rule) && entry.regex.test(relFile)),
  };
}

function loadConfig(targetDir, base = {}) {
  const { RULES_FILE: rel, readRules, readProfile, effectiveDeletePolicy } = require("./project-policy");
  const diagnostics = [];
  const result = {
    thresholds: { ...DEFAULT_THRESHOLDS, ...base.thresholds },
    tenant: { mode: "explicit", ...base.tenant },
    softDelete: base.softDelete || require("./governance").DEFAULT_GOVERNANCE.softDelete,
    sources: { thresholds: { ...base.sources?.thresholds }, tenant: base.sources?.tenant || "package",
      softDelete: base.sources?.softDelete || "package" },
    checkedFiles: [],
    profile: base.profile,
    locked: base.locked ?? false,
  };
  const isModule = Boolean(base.softDelete);
  const source = isModule ? "module" : "project";
  const local = ".wl-skills-bd/profile.local.json";
  try {
    if (!isModule || fs.existsSync(path.join(targetDir, local))) {
      const selected = readProfile(targetDir);
      if (isModule) {
        if (Object.entries(selected.localDelete || {}).some(([key, value]) => base.softDelete[key] !== value)) {
          throw new Error("模块软删除配置与项目基线不一致，请统一到项目 profile.local.json");
        }
      } else {
        result.softDelete = selected.profile.softDelete;
        result.sources.softDelete = selected.source;
        result.locked = selected.explicitValues;
        result.profile = selected.profile;
      }
    }
  } catch (error) {
    diagnostics.push(issue("WLS_CONFIG", error.policyFile || local, 1, 1, error.message));
  }
  let raw;
  try {
    raw = readRules(targetDir);
    if (!raw) return { ...result, diagnostics };
    result.softDelete = effectiveDeletePolicy(result.softDelete, raw, result.locked);
    if (raw.softDelete && !result.locked) result.sources.softDelete = isModule ? "module/" + rel : rel;
  } catch (error) {
    diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, error.message));
    if (!raw) return { ...result, diagnostics };
  }
  const allowed = new Set(["schemaVersion", "thresholds", "tenant", "softDelete"]);
  for (const key of Object.keys(raw)) if (!allowed.has(key)) diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, `不支持配置项 ${key}`));
  if (raw.thresholds !== undefined && (!raw.thresholds || typeof raw.thresholds !== "object" || Array.isArray(raw.thresholds))) {
    diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, "thresholds 必须是对象"));
  } else if (raw.thresholds) {
    for (const [key, value] of Object.entries(raw.thresholds)) {
      if (!Object.prototype.hasOwnProperty.call(DEFAULT_THRESHOLDS, key)) {
        diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, `未知阈值 ${key}`));
      } else if (!Number.isInteger(value) || value < 1 || value > result.thresholds[key]) {
        diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, `${key} 只能使用不高于团队基线 ${result.thresholds[key]} 的正整数`));
      } else {
        result.thresholds[key] = value;
        result.sources.thresholds[key] = source;
      }
    }
  }
  if (raw.tenant !== undefined) {
    if (!raw.tenant || !["explicit", "interceptor"].includes(raw.tenant.mode)) {
      diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, "tenant.mode 只允许 explicit/interceptor"));
    } else if (Object.keys(raw.tenant).some(key => !["mode", "evidence"].includes(key))) {
      diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, "tenant 仅支持 mode 和 evidence"));
    } else if (raw.tenant.mode === "explicit") {
      result.tenant = { mode: "explicit" };
      result.sources.tenant = source;
    } else {
      if (typeof raw.tenant.evidence !== "string") {
        diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, "interceptor 模式必须提供 evidence 相对文件"));
      } else {
        try {
          const evidence = resolveWithin(targetDir, raw.tenant.evidence);
          const verified = fs.existsSync(evidence) && /\bTenantLineInnerInterceptor\b/.test(stripJava(fs.readFileSync(evidence, "utf8")));
          if (!verified) diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, "tenant evidence 不存在或未包含 TenantLineInnerInterceptor"));
          else {
            result.tenant = { mode: "interceptor", evidence: normalizeRel(raw.tenant.evidence) };
            result.sources.tenant = source;
            result.checkedFiles.push(result.tenant.evidence);
          }
        } catch (error) {
          diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, error.message));
        }
      }
    }
  }
  if (result.thresholds.directoryError <= result.thresholds.directoryWarn) {
    diagnostics.push(issue("WLS_CONFIG", rel, 1, 1, "directoryError 必须大于 directoryWarn"));
  }
  return { ...result, diagnostics };
}

function stripJava(content) {
  let output = "";
  let state = "code";
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];
    if (state === "code" && char === "/" && next === "/") { output += "  "; index += 1; state = "line"; continue; }
    if (state === "code" && char === "/" && next === "*") { output += "  "; index += 1; state = "block"; continue; }
    if (state === "code" && char === '"') { output += " "; state = "string"; continue; }
    if (state === "code" && char === "'") { output += " "; state = "char"; continue; }
    if (state === "line") {
      if (char === "\n") { output += "\n"; state = "code"; } else output += " ";
      continue;
    }
    if (state === "block") {
      if (char === "*" && next === "/") { output += "  "; index += 1; state = "code"; }
      else output += char === "\n" ? "\n" : " ";
      continue;
    }
    if (state === "string" || state === "char") {
      const quote = state === "string" ? '"' : "'";
      if (char === "\\") { output += " "; if (next !== undefined) { output += next === "\n" ? "\n" : " "; index += 1; } }
      else if (char === quote) { output += " "; state = "code"; }
      else output += char === "\n" ? "\n" : " ";
      continue;
    }
    output += char;
  }
  return output;
}

function stripXmlComments(content) {
  return content.replace(/<!--[\s\S]*?-->/g, (match) => match.replace(/[^\n]/g, " "));
}

function methodDeclarations(content) {
  const scrubbed = stripJava(content);
  const lines = scrubbed.split(/\r?\n/);
  const offsets = lineOffsets(scrubbed);
  const methods = [];
  for (let start = 0; start < lines.length; start += 1) {
    if (!/^\s*(public|protected|private)\s+/.test(lines[start])) continue;
    let signature = lines[start];
    let end = start;
    while (!/[{;]/.test(signature) && end < Math.min(lines.length - 1, start + 9)) {
      end += 1;
      signature += ` ${lines[end].trim()}`;
    }
    const match = signature.match(/^\s*(public|protected|private)\s+(?:(?:static|final|synchronized|abstract|default|native)\s+)*(.+?)\s+(\w+)\s*\(([^{};]*)\)\s*(?:throws\s+[^{}]+)?\s*([\{;])/);
    if (!match || ["if", "for", "while", "switch", "catch"].includes(match[3])) continue;
    const method = { visibility: match[1], returnType: match[2].trim(), name: match[3], parameters: match[4].trim(), startLine: start + 1, signatureEndLine: end + 1, endLine: end + 1, body: "" };
    if (match[5] === "{") {
      const braceIndexInLine = lines.slice(start, end + 1).join("\n").indexOf("{");
      const braceIndex = offsets[start] + braceIndexInLine;
      let depth = 0;
      let closeIndex = braceIndex;
      for (let index = braceIndex; index < scrubbed.length; index += 1) {
        if (scrubbed[index] === "{") depth += 1;
        else if (scrubbed[index] === "}") {
          depth -= 1;
          if (depth === 0) { closeIndex = index; break; }
        }
      }
      method.endLine = lineAt(offsets, closeIndex).line;
      method.body = scrubbed.slice(braceIndex + 1, closeIndex);
    }
    methods.push(method);
    start = end;
  }
  return methods;
}

function annotationBlock(lines, methodStartLine) {
  const collected = [];
  for (let index = methodStartLine - 2; index >= 0; index -= 1) {
    const trimmed = lines[index].trim();
    if (!trimmed) break;
    if (/^[}\w].*;?$/.test(trimmed) && !trimmed.startsWith("@")) break;
    collected.unshift(lines[index]);
  }
  return collected.join("\n");
}

function skipJavaTrivia(content, start = 0) {
  let index = start;
  while (index < content.length) {
    if (/\s/.test(content[index])) { index += 1; continue; }
    if (content.startsWith("//", index)) {
      const end = content.indexOf("\n", index + 2);
      index = end < 0 ? content.length : end + 1;
    } else if (content.startsWith("/*", index)) {
      const end = content.indexOf("*/", index + 2);
      index = end < 0 ? content.length : end + 2;
    } else break;
  }
  return index;
}

function mappingAnnotations(annotations) {
  // 词法屏蔽保持原始索引；路由正则/注释内的括号不能截断注解参数。
  const code = stripJava(annotations);
  const matcher = /@(Request|Get|Post|Put|Delete|Patch)Mapping\b/g;
  const result = [];
  let match;
  while ((match = matcher.exec(code)) !== null) {
    const start = skipJavaTrivia(annotations, matcher.lastIndex);
    let argumentsText;
    if (code[start] === "(") {
      let depth = 1;
      let end = start + 1;
      for (; end < code.length && depth > 0; end += 1) {
        if (code[end] === "(") depth += 1;
        else if (code[end] === ")") depth -= 1;
      }
      if (depth !== 0) continue;
      argumentsText = annotations.slice(start + 1, end - 1);
      matcher.lastIndex = end;
    }
    result.push({ name: match[1], argumentsText });
  }
  return result;
}

function mappingOptions(argumentsText = "", springMediaType) {
  const code = stripJava(argumentsText);
  const parameters = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index <= code.length; index += 1) {
    if (index === code.length || (code[index] === "," && depth === 0)) {
      parameters.push({ start, end: index });
      start = index + 1;
    } else if (/[({\[]/.test(code[index])) depth += 1;
    else if (/[)}\]]/.test(code[index])) depth -= 1;
  }
  // 只接受顶层参数名，不能把 name/headers 的字符串或注释里的 value= 当路径。
  let candidate = argumentsText.slice(0, parameters[0].end);
  let consumes;
  let headers = false;
  for (const parameter of parameters) {
    const assigned = /^\s*(value|path|consumes|headers)\s*=/.exec(code.slice(parameter.start, parameter.end));
    if (!assigned) continue;
    const value = argumentsText.slice(parameter.start + assigned[0].length, parameter.end);
    if (assigned[1] === "headers") headers = true;
    else if (assigned[1] === "consumes") consumes = consumes === undefined ? mappingValues(value, true, springMediaType) : null;
    else candidate = value;
  }
  // headers 可能附加 Content-Type；未声明才继承类级约束，未知表达式不能当成未声明。
  return { paths: mappingValues(candidate) || [""], consumes: headers ? null : consumes };
}

const SPRING_MEDIA_TYPES = new Map([
  ["APPLICATION_JSON_VALUE", "application/json"],
  ["APPLICATION_FORM_URLENCODED_VALUE", "application/x-www-form-urlencoded"],
  ["MULTIPART_FORM_DATA_VALUE", "multipart/form-data"],
  ["APPLICATION_XML_VALUE", "application/xml"],
  ["TEXT_PLAIN_VALUE", "text/plain"],
]);

function mappingValues(candidate, media = false, springMediaType = false) {
  let index = skipJavaTrivia(candidate);
  const array = candidate[index] === "{";
  if (array) index = skipJavaTrivia(candidate, index + 1);
  const values = [];
  while (index < candidate.length && (!array || candidate[index] !== "}")) {
    const token = candidate.slice(index);
    const literal = /^"((?:\\.|[^"\\])*)"/.exec(token);
    const constant = !literal && media && /^(org\.springframework\.http\.)?MediaType\.(\w+)/.exec(token);
    const value = literal ? literal[1] : constant && (constant[1] || springMediaType) && SPRING_MEDIA_TYPES.get(constant[2]);
    // 拼接、外部常量、通配、否定、参数或部分未知的数组均不能证明互斥。
    if (typeof value !== "string" || (media && !/^[a-z0-9.+_-]+\/[a-z0-9.+_-]+$/i.test(value))) return null;
    values.push(media ? value.toLowerCase() : value);
    index = skipJavaTrivia(candidate, index + (literal || constant)[0].length);
    if (!array || candidate[index] !== ",") break;
    index = skipJavaTrivia(candidate, index + 1);
  }
  if (array) {
    if (candidate[index] !== "}") return null;
    index = skipJavaTrivia(candidate, index + 1);
  }
  return index === candidate.length && values.length > 0 ? values : null;
}

function methodMappingDescriptors(annotations, springMediaType, classConsumes) {
  const result = [];
  for (const mapping of mappingAnnotations(annotations)) {
    const methods = mapping.name === "Request"
      ? [...stripJava(mapping.argumentsText || "").matchAll(/RequestMethod\.(GET|POST|PUT|DELETE|PATCH)/g)].map((value) => value[1])
      : [mapping.name.toUpperCase()];
    const options = mappingOptions(mapping.argumentsText, springMediaType);
    const consumes = options.consumes === undefined ? classConsumes : options.consumes;
    for (const method of methods.length > 0 ? methods : ["ANY"]) {
      for (const mappingPath of options.paths) result.push({ method, path: mappingPath, consumes });
    }
  }
  return result;
}

function normalizeEndpointPath(classPath, methodPath) {
  const joined = [classPath, methodPath]
    .map((value) => String(value || "").trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
  return joined ? `/${joined}`.replace(/\/{2,}/g, "/") : "/";
}

function collectControllerEndpoints(contents, diagnostics) {
  const endpoints = [];
  for (const [rel, content] of contents) {
    if (!rel.endsWith("Controller.java") || !/class\s+\w*Controller\b/.test(content)) continue;
    const offsets = lineOffsets(content);
    const code = stripJava(content);
    const classIndex = content.search(/class\s+\w*Controller\b/);
    const springMediaType = /\bimport\s+org\.springframework\.http\.MediaType\s*;/.test(code)
      && !/\b(?:class|interface|enum|record)\s+MediaType\b/.test(code);
    const classMapping = mappingAnnotations(annotationBlockBefore(content, classIndex)).find(item => item.name === "Request");
    const classOptions = mappingOptions(classMapping?.argumentsText, springMediaType);
    let cursor = 0;
    let boundary = -1;
    let parentheses = 0;
    for (const method of methodDeclarations(content)) {
      if (method.visibility !== "public") continue;
      const methodOffset = offsets[method.startLine - 1];
      // 一次向前寻找声明边界，支持多行注解且不为每个方法重扫全部源码。
      for (; cursor < methodOffset; cursor += 1) {
        if (code[cursor] === "(") parentheses += 1;
        else if (code[cursor] === ")") parentheses = Math.max(0, parentheses - 1);
        else if (parentheses === 0 && /[{};]/.test(code[cursor])) boundary = cursor;
      }
      const mappings = methodMappingDescriptors(content.slice(boundary + 1, methodOffset), springMediaType, classOptions.consumes);
      for (const mapping of mappings) {
        for (const classPath of classOptions.paths) {
          endpoints.push({
            consumes: mapping.consumes,
            method: mapping.method,
            path: normalizeEndpointPath(classPath, mapping.path),
            file: rel,
            line: method.startLine,
            handler: method.name,
          });
        }
      }
    }
  }
  endpoints.sort((left, right) =>
    left.path.localeCompare(right.path) || left.method.localeCompare(right.method)
      || left.file.localeCompare(right.file) || left.line - right.line);
  if (diagnostics) checkDuplicateControllerEndpoints(endpoints, diagnostics);
  return endpoints.map(({ consumes, ...endpoint }) => endpoint);
}

// 由统一 Source Index 汇聚契约物理表描述（B31 用）；目录配置存在时不全仓猜根。
function collectContractTables(projectRoot, options = {}) {
  const dbSpec = require("./db-spec");
  const tables = new Map();
  const index = sourceIndex.buildSourceIndex(projectRoot, options);
  for (const entry of index.contracts) tables.set(entry.table, dbSpec.descriptorFromContract(entry.raw, entry.rel, options.profile));
  return { tables, contracts: index.contracts, diagnostics: [...index.diagnostics], checkedFiles: index.files || [] };
}

// Scope a choice to the exact files owned by the validated entity contract.
// An unrelated Mapper, a joined table or a malformed contract never inherits it.
function contractPolicies(facts, projectRoot) {
  const policies = new Map();
  for (const { raw, rel } of facts.contracts) {
    if (raw.dataPolicy === undefined) continue;
    const result = require("./contract").validateContract(raw, { projectRoot });
    if (!result.ok) {
      facts.diagnostics.push({ file: rel, code: "DATA_POLICY_INVALID", message: "数据策略对应契约未通过校验，请先核对契约" });
      continue;
    }
    const { dataPolicy, entity, module, output, rootPackage } = result.contract;
    const policy = { ...dataPolicy, table: entity.table.toLowerCase() };
    const files = [
      normalizeRel(path.join(output.serviceResources, "mapper", module, entity.name + "Mapper.xml")),
      normalizeRel(path.join(output.serviceJava, ...rootPackage.split("."), module, "service", entity.name + "Service.java")),
    ];
    for (const file of files) {
      const previous = policies.get(file);
      if (policies.has(file) && (!previous || previous.table !== policy.table || previous.tenant !== policy.tenant || previous.deletion !== policy.deletion)) {
        policies.set(file, null);
        facts.diagnostics.push({ file: rel, code: "DATA_POLICY_CONFLICT", message: file + " 的实体数据策略有冲突" });
      } else policies.set(file, policy);
    }
  }
  return policies;
}

// Missing or conflicting policy must not silently relax a rule, or prompt
// developers to add a fictitious company column just to satisfy the checker.
function unverifiedPolicy(rule, file, position, message) {
  return issue(rule, file, position.line, position.col,
    message + "。未匹配已确认的实体 dataPolicy，请核对 contracts/ 或已登记的 contractRoots、实体及输出路径后复扫",
    { policyStatus: "unresolved" });
}

// A projected column, an assignment or a filter that can disappear at runtime
// cannot establish tenant isolation. Handle nested MyBatis conditions by depth.
function mandatoryWhere(body) {
  const clean = body.replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*|'(?:''|[^'])*'/g, " ");
  let sql = "", from = 0, depth = 0;
  for (const tag of clean.matchAll(/<(\/?)(?:if|choose|foreach)\b[^>]*>/gi)) {
    if (depth === 0) sql += clean.slice(from, tag.index) + " ";
    if (tag[1]) depth = Math.max(0, depth - 1);
    else if (!tag[0].endsWith("/>")) depth++;
    from = tag.index + tag[0].length;
  }
  if (depth === 0) sql += clean.slice(from);
  const where = sql.replace(/<where\b[^>]*>/gi, " WHERE ").replace(/<\/where>/gi, " ").split(/\bWHERE\b/i)[1] || "";
  const required = where.split(/\b(?:ORDER|GROUP|LIMIT|RETURNING|HAVING|FOR)\b/i)[0].trim();
  // Conditional OR can bypass a mandatory tenant predicate when enabled.
  return required && /<(?:if|when|otherwise)\b[^>]*>\s*OR\b/i.test(clean) ? required + " OR" : required;
}

function hasCompanyPredicate(where) {
  return !/\b(?:OR|UNION|SELECT)\b/i.test(where)
    && /(?:^|\bAND\s+)(?:\w+\.)?COMPANY_ID\s*=\s*#\{(?:[A-Za-z_]\w*\.)?companyId(?:\s*,[^}]*)?\}(?=\s*(?:$|;|AND\b))/i.test(where);
}

function singlePolicyTable(body, policy) {
  if (!policy || /\bJOIN\b|;|\$\{|\bUNION\b/i.test(body)) return false;
  const tables = [...body.matchAll(/\b(?:FROM|UPDATE)\s+([a-z_][a-z0-9_]*)(?![\w.])/gi)];
  return tables.length === 1 && tables[0][1].toLowerCase() === policy.table
    && !/^\s*(?:\w+\s*)?,/.test(body.slice(tables[0].index + tables[0][0].length));
}

// Only recognize the bounded, versioned DELETE emitted by this package.
// Ad-hoc deletes, dynamic predicates and other tables still require review.
function approvedAtomicDelete(body, policy) {
  if (policy?.deletion !== "physical") return false;
  const sql = body.trim().replace(/\s+/g, " ").toLowerCase();
  const company = policy.tenant === "company" ? " and company_id = #{companyid}" : "";
  return sql === "delete from " + policy.table + " where id = #{entity.id}" + company + " and revision = #{entity.revision}";

}

function checkDuplicateControllerEndpoints(endpoints, output) {
  const byPath = new Map();
  for (const endpoint of endpoints) {
    const previous = byPath.get(endpoint.path) || [];
    const first = previous.find(other =>
      (other.method === endpoint.method || other.method === "ANY" || endpoint.method === "ANY")
      && (!other.consumes || !endpoint.consumes || other.consumes.some(type => endpoint.consumes.includes(type))));
    // 同路径允许多个互斥条件，后续声明必须与此前所有候选比较。
    previous.push(endpoint);
    byPath.set(endpoint.path, previous);
    if (!first) continue;
    const key = `${endpoint.method} ${endpoint.path}`;
    output.push(issue(
      "B30",
      endpoint.file,
      endpoint.line,
      1,
      `Controller 路由重复：${key} 已由 ${first.file}:${first.line}#${first.handler} 声明`,
    ));
  }
}

/** 邻接 Javadoc 的正文检查；只能证明存在实际说明，不能证明业务语义正确。 */
function hasJavadocSummary(lines, methodStartLine) {
  let end = methodStartLine - 2;
  while (end >= 0 && (!lines[end].trim() || lines[end].trim().startsWith("@"))) end -= 1;
  if (end < 0 || !lines[end].includes("*/")) return false;
  let start = end;
  while (start >= 0 && !lines[start].includes("/*")) start -= 1;
  if (start < 0 || !lines[start].includes("/**")) return false;
  const body = lines.slice(start, end + 1).join("\n").split("/**")[1].split("*/")[0]
    .replace(/^\s*\*[ \t]?/gm, "")
    .replace(/(?:^|\s)@(param|return|throws|exception|author|since|see|deprecated)\b[\s\S]*$/, "")
    .replace(/<[^>]*>/g, "").trim();
  return body.length > 0;
}

function isPropertyAccessor(method) {
  if (/^(?:get|is)[A-Z]/.test(method.name) && !method.parameters) return /^\s*return\s+(?:this\.)?\w+\s*;\s*$/.test(method.body);
  if (!/^set[A-Z]/.test(method.name) || method.returnType !== "void") return false;
  const parameter = method.parameters?.match(/^\w+(?:<[^>]+>)?\s+(\w+)$/)?.[1];
  return Boolean(parameter && new RegExp(`^\\s*(?:this\\.)?\\w+\\s*=\\s*${parameter}\\s*;\\s*$`).test(method.body));
}

function checkController(content, relFile, output, enabled = () => true, profile) {
  if (!/class\s+\w*Controller\b/.test(content)) return;
  const lines = content.split(/\r?\n/);
  const classIndex = content.search(/class\s+\w*Controller\b/);
  const classAuthorized = classIndex >= 0 && /@PreAuthorize\b/.test(content.slice(0, classIndex));
  for (const method of methodDeclarations(content)) {
    if (method.visibility !== "public") continue;
    const annotations = annotationBlock(lines, method.startLine);
    if (!/@(?:Get|Post|Put|Delete|Patch)Mapping\b|@RequestMapping\b/.test(annotations)) continue;
    if (enabled("B1") && !classAuthorized && !/@PreAuthorize\b/.test(annotations)) {
      const message = isAuditProfile(profile) && !profile.jh4jCloud
        ? `接口 ${method.name}() 未检测到 Spring @PreAuthorize。本规则未核实其他授权机制，请按项目权限和公开接口清单验证，勿直接替换权限框架`
        : `Controller 接口 ${method.name}() 缺 @PreAuthorize；公开接口必须用有理由的豁免登记`;
      output.push(issue("B1", relFile, method.startLine, 1, message));
    }
    if (enabled("B2") && !/@Operation\b/.test(annotations)) {
      output.push(issue("B2", relFile, method.startLine, 1, `Controller 接口 ${method.name}() 缺 OpenAPI 3 @Operation`));
    }
  }
}

function findCallText(content, startIndex) {
  const openIdx = content.indexOf("(", startIndex);
  if (openIdx < 0) return null;
  let depth = 1;
  let i = openIdx + 1;
  while (i < content.length && depth > 0) {
    if (content[i] === "(") depth += 1;
    else if (content[i] === ")") depth -= 1;
    i += 1;
  }
  if (depth !== 0) return null;
  return content.slice(openIdx, i);
}

function countCommasInCallArgs(callText) {
  if (!callText) return -1;
  let depth = 0;
  let commas = 0;
  let started = false;
  for (let i = 0; i < callText.length; i += 1) {
    const c = callText[i];
    if (c === "(") {
      depth += 1;
      started = true;
    } else if (c === ")") {
      depth -= 1;
      if (depth === 0 && started) break;
    } else if (c === "," && depth === 1 && started) {
      commas += 1;
    }
  }
  return commas;
}

function checkRedisNoTtl(content, relFile, output) {
  if (!/RedisTemplate|StringRedisTemplate|\.opsFor(Value|Hash|List|Set|ZSet)\s*\(\s*\)/.test(content)) return;
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const opsRegex = /\.(opsForValue|opsForHash|opsForList|opsForSet|opsForZSet)\s*\(\s*\)\s*\.\s*(set|setIfAbsent)/g;
  let match;
  while ((match = opsRegex.exec(scrubbed)) !== null) {
    const callText = findCallText(scrubbed, match.index + match[0].length);
    if (!callText) continue;
    const commas = countCommasInCallArgs(callText);
    const pos = lineAt(offsets, match.index);
    if (commas < 2) {
      output.push(issue("B13", relFile, pos.line, pos.col, `Redis ${match[2]}() 调用缺少 TTL 参数（至少 3 个参数：key/value/过期时间）`));
    }
  }
  const directSetRegex = /\bredisTemplate\s*\.\s*set\b/g;
  while ((match = directSetRegex.exec(scrubbed)) !== null) {
    const callText = findCallText(scrubbed, match.index + match[0].length);
    if (!callText) continue;
    const commas = countCommasInCallArgs(callText);
    const pos = lineAt(offsets, match.index);
    if (commas < 2) {
      output.push(issue("B13", relFile, pos.line, pos.col, "RedisTemplate.set() 缺少 TTL 参数"));
    }
  }
}

function checkRedisSelfLock(content, relFile, output) {
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const patterns = [
    { regex: /\bsetnx\s*\(/gi, label: "setnx" },
    { regex: /\.setIfAbsent\s*\(\s*[^,)]+\s*,\s*[^,)]+\s*\)/g, label: "setIfAbsent 两参数自实现锁" },
  ];
  for (const { regex, label } of patterns) {
    let match;
    while ((match = regex.exec(scrubbed)) !== null) {
      const pos = lineAt(offsets, match.index);
      output.push(issue("B14", relFile, pos.line, pos.col, `检测到 ${label}，自实现分布式锁不安全（无续期/无重入/无原子释放）；必须用 Redisson RLock`));
    }
  }
  // B14 扩展：setIfAbsent 三参数 + 长 TTL（>10min）缺 watchdog 续期
  const longTtlRegex = /\.setIfAbsent\s*\(\s*[^,)]+\s*,\s*[^,)]+\s*,\s*(\d+)\s*,\s*TimeUnit\.(\w+)\s*\)/g;
  const unitToSeconds = { SECONDS: 1, MINUTES: 60, HOURS: 3600, DAYS: 86400, MILLISECONDS: 0.001, MICROSECONDS: 0.000001, NANOSECONDS: 0.000000001 };
  let m;
  while ((m = longTtlRegex.exec(content)) !== null) {
    const value = Number(m[1]);
    const unit = m[2];
    const seconds = value * (unitToSeconds[unit] || 0);
    if (seconds >= 600) {
      const pos = lineAt(offsets, m.index);
      output.push(issue("B14", relFile, pos.line, pos.col, `setIfAbsent TTL=${value} ${unit}（≥10min）长任务锁：业务超时可能 > 锁超时导致并发执行；用 Redisson RLock + watchdog 自动续期`));
    }
  }
}

function checkRedisDangerousCommands(content, relFile, output) {
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const patterns = [
    { regex: /\.keys\s*\(\s*["'`]?\s*\*\s*["'`]?\s*\)/g, label: "keys(\"*\")", useRaw: false },
    { regex: /\bFLUSHDB\b/gi, label: "FLUSHDB", useRaw: false },
    { regex: /\bFLUSHALL\b/gi, label: "FLUSHALL", useRaw: false },
  ];
  for (const { regex, label } of patterns) {
    let match;
    while ((match = regex.exec(scrubbed)) !== null) {
      const pos = lineAt(offsets, match.index);
      output.push(issue("B15", relFile, pos.line, pos.col, `禁用 Redis 命令 ${label}（阻塞主线程或清库）；生产应 rename 或禁用，业务用 SCAN 替代 KEYS`));
    }
  }
  const rawPatterns = [
    { regex: /\.keys\s*\(\s*["'`]\s*\*\s*["'`]\s*\)/g, label: "keys(\"*\")" },
    { regex: /execute\s*\(\s*["'`][^"'`]*FLUSH/gi, label: "execute FLUSH*" },
  ];
  for (const { regex, label } of rawPatterns) {
    let match;
    while ((match = regex.exec(content)) !== null) {
      const pos = lineAt(offsets, match.index);
      output.push(issue("B15", relFile, pos.line, pos.col, `禁用 Redis 命令 ${label}（阻塞主线程或清库）；生产应 rename 或禁用`));
    }
  }
}

function checkRedisJdkSerializer(content, relFile, output) {
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const regex = /\bJdkSerializationRedisSerializer\b/g;
  let match;
  while ((match = regex.exec(scrubbed)) !== null) {
    const pos = lineAt(offsets, match.index);
    output.push(issue("B16", relFile, pos.line, pos.col, "显式使用 JdkSerializationRedisSerializer：二进制不可读、跨语言不兼容、历史 RCE 漏洞；统一 Jackson + JavaTimeModule"));
  }
}

const PHYSICAL_DELETE_REGEX = /(?:\.|\b)(deleteBatchIds|deleteById|deleteByMap|removeById|removeByIds|removeBatchByIds|removeByMap)\s*\(/g;

function checkPhysicalDelete(content, relFile, output, softDelete) {
  if (/class\s+\w*Controller\b/.test(content)) return;
  const deletedValue = softDelete && Number.isInteger(softDelete.deletedValue) ? softDelete.deletedValue : 0;
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const testScope = /(?:^|\/)src\/test\//.test(relFile);
  let match;
  while ((match = PHYSICAL_DELETE_REGEX.exec(scrubbed)) !== null) {
    if (/\b(?:public|protected|private)\s+void\s+$/.test(scrubbed.slice(Math.max(0, match.index - 32), match.index))) continue;
    const pos = lineAt(offsets, match.index);
    output.push(issue("B17", relFile, pos.line, pos.col, testScope
      ? `测试源码调用 ${match[1]}()；请验证隔离数据源与清理范围，不能据此认定生产业务物理删除`
      : `检测到 ${match[1]}()：通用删除未证明适用的范围与版本约束；若选软删除，${softDelete?.column || "DELETE_FLAG"}=${deletedValue}，允许物理删除时使用契约限定的原子 SQL`,
    testScope ? { severity: "warn" } : {}));
  }
  for (const value of executableSql(content)) {
    const dangerous = /\b(TRUNCATE\s+TABLE|DROP\s+TABLE|DELETE\s+FROM)\b/i.exec(value.sql);
    if (!dangerous) continue;
    const pos = lineAt(offsets, value.index);
    output.push(issue("B17", relFile, pos.line, pos.col, testScope
      ? `测试源码执行 SQL ${dangerous[1]}；隔离数据源与清理范围尚待项目验证，不作为生产业务删表结论`
      : `检测到可执行 SQL ${dangerous[1]}；核对物理清除依据和受控 Mapper；若选软删除，${softDelete?.column || "DELETE_FLAG"}=${deletedValue}。DDL 走独立运维契约与审批`,
    testScope ? { severity: "warn" } : {}));
  }
}

function checkJavaSqlWriteSafety(content, relFile, output) {
  const offsets = lineOffsets(content);
  const patterns = [
    /@(?:Update|Delete)\s*\(\s*"((?:\\.|[^"\\])*)"\s*\)/gi,
    /\b(?:jdbcTemplate|namedParameterJdbcTemplate)\s*\.\s*(?:update|execute)\s*\(\s*"((?:\\.|[^"\\])*)"/gi,
    /\b(?:createNativeQuery|createQuery)\s*\(\s*"((?:\\.|[^"\\])*)"/gi,
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(content)) !== null) {
      const sql = match[1].replace(/\\[rnt]/g, " ");
      if (!/^\s*(?:UPDATE|DELETE)\b/i.test(sql)) continue;
      if (!/\bWHERE\b/i.test(sql) || /\bWHERE\s+(?:1\s*=\s*1|TRUE)\b/i.test(sql)) {
        const pos = lineAt(offsets, match.index);
        output.push(issue("B18", relFile, pos.line, pos.col, "Java SQL 写入缺少有效 WHERE，或使用 WHERE 1=1/TRUE，存在全表写风险"));
      }
    }
  }
}

function checkJavaTenantAccess(content, relFile, output, tenantMode) {
  if (tenantMode === "interceptor" || tenantMode === "none" || /(?:Test|Tests)\.java$/.test(relFile)) return;
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const direct = /\bbaseMapper\s*\.\s*(selectById|selectBatchIds)\s*\(/g;
  let match;
  while ((match = direct.exec(scrubbed)) !== null) {
    const pos = lineAt(offsets, match.index);
    output.push(issue("B7", relFile, pos.line, pos.col, `${match[1]}() 无法显式证明 COMPANY_ID 租户隔离；使用带 companyId 参数的 Mapper 方法`));
  }
  const chain = /(?:\blambdaQuery\s*\(\)|\bWrappers\s*\.\s*lambdaQuery\s*\([^)]*\)|\bnew\s+LambdaQueryWrapper(?:<[^>]+>)?\s*\([^)]*\))([\s\S]{0,2000}?)(?:\.one\s*\(|\.list\s*\(|\.page\s*\(|\.count\s*\(|baseMapper\s*\.\s*select(?:One|List|Page)\s*\()/g;
  while ((match = chain.exec(scrubbed)) !== null) {
    if (/getCompanyId\b|\bCOMPANY_ID\b/.test(match[0])) continue;
    const pos = lineAt(offsets, match.index);
    output.push(issue("B7", relFile, pos.line, pos.col, "Java QueryWrapper/lambdaQuery 查询缺少显式 companyId 条件，存在跨租户读取风险"));
  }
}

function checkWrapperWriteSafety(content, relFile, output, tenantMode, softDelete, profile, policy) {
  if (/(?:Test|Tests)\.java$/.test(relFile)) return;
  const offsets = lineOffsets(content);
  for (const write of wrapperWrites(content)) {
    const predicates = new Map();
    for (const [start, end] of write.conditions) {
      const args = javaArguments(maskJava(content.slice(start, end), { keepStrings: true }));
      if (args.length === 3 && args[0] === "true") args.shift();
      if (args.length !== 2) continue;
      const field = args[0].match(/::\s*(get\w+)$/)?.[1]
        || args[0].match(/^"([A-Za-z_]\w*)"$/)?.[1]?.toUpperCase()
        || args[0].match(/(?:^|\.)([A-Z][A-Z0-9_]*)$/)?.[1];
      if (field) predicates.set(field, args[1]);
    }
    const missing = [];
    if (!predicates.has("getId") && !predicates.has("ID")) missing.push("id");
    if (tenantMode !== "interceptor" && tenantMode !== "none" && !predicates.has("getCompanyId") && !predicates.has("COMPANY_ID")) missing.push("companyId");
    const active = predicates.get("getDeleteFlag") ?? predicates.get(softDelete.column);
    const literal = active?.match(/^(-?\d+)[lL]?$/)?.[1] ?? active?.match(/^"(-?\d+)"$/)?.[1];
    if (policy?.deletion !== "physical" && (!active || (literal !== undefined && Number(literal) !== softDelete.activeValue))) missing.push(`${softDelete.column}=${softDelete.activeValue}`);
    if (!predicates.has("getRevision") && !predicates.has("REVISION")) missing.push("revision");
    if (missing.length === 0) continue;
    const pos = lineAt(offsets, write.index);
    const message = isAuditProfile(profile) && !profile.jh4jCloud
      ? `Wrapper 写入未见显式 ${missing.join("/")} 条件，请结合项目拦截器、逻辑删除映射和实际 SQL 核验`
      : `Wrapper 写入缺少 ${missing.join("/")} 约束；受管写必须使用 ID + COMPANY_ID + ${softDelete.column} + REVISION 原子 SQL`;
    output.push(issue("B18", relFile, pos.line, pos.col, message));
  }
}

function checkSensitiveToString(content, relFile, output) {
  if (!/@ToString\b/.test(content)) return;
  const lines = content.split(/\r?\n/);
  const sensitive = /(?:password|passwd|pwd|secret|token|credential|privateKey|idCard|identityNo|bankCard|mobile|phone|email)/i;
  lines.forEach((line, index) => {
    const field = line.match(/\bprivate\s+[\w<>,?.\[\]]+\s+(\w+)\s*;/);
    if (!field || !sensitive.test(field[1])) return;
    const annotations = lines.slice(Math.max(0, index - 4), index).join("\n");
    if (!/@ToString\.Exclude\b/.test(annotations)) {
      output.push(issue("B25", relFile, index + 1, 1, `疑似敏感字段 ${field[1]} 会进入 Lombok toString；必须 @ToString.Exclude 并配置日志脱敏`));
    }
  });
}

function checkJacksonTransportDto(content, relFile, output) {
  if (/(?:^|\/)src\/test\//.test(relFile)) return;
  const fileName = path.basename(relFile);
  const isTransportPath = /(?:^|\/)dto\/(?:request|response)(?:\/|$)/i.test(relFile);
  const isTransportName = /(?:Request|Response|Result)(?:DTO|Dto|VO)\.java$/.test(fileName);
  if (!isTransportPath && !isTransportName) return;

  const scrubbed = stripJava(content);
  const classMatch = /\bclass\s+([A-Z]\w*)\b/.exec(scrubbed);
  if (!classMatch || /\babstract\s+class\b/.test(scrubbed)) return;
  const className = classMatch[1];
  if (/@JsonCreator\b|@Jacksonized\b|@JsonDeserialize\s*\([^)]*builder\s*=/s.test(content)) return;

  const escapedClassName = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const constructorRegex = new RegExp(`(?:public|protected|private)?\\s*${escapedClassName}\\s*\\(([^)]*)\\)`, "g");
  let constructor;
  let hasNoArgsConstructor = /@NoArgsConstructor\b/.test(content);
  let hasParameterizedConstructor = false;
  while ((constructor = constructorRegex.exec(scrubbed)) !== null) {
    if (constructor[1].trim()) hasParameterizedConstructor = true;
    else hasNoArgsConstructor = true;
  }

  const hasFinalField = /\bprivate\s+final\s+[\w<>,?.\[\]]+\s+\w+\s*(?:=[^;]+)?;/.test(scrubbed);
  const lombokConstructor = /@(AllArgsConstructor|RequiredArgsConstructor|Value|Builder)\b/.exec(content);
  const dataRequiredConstructor = /@Data\b/.test(content) && (hasFinalField || /@NonNull\b/.test(content));
  const removesImplicitNoArgs = Boolean(lombokConstructor) || dataRequiredConstructor || hasParameterizedConstructor;
  if (!removesImplicitNoArgs || hasNoArgsConstructor) return;

  const marker = lombokConstructor || classMatch;
  const pos = lineAt(lineOffsets(content), marker.index);
  const inbound = /(?:^|\/)dto\/request(?:\/|$)/i.test(relFile)
    || /Request(?:DTO|Dto|VO)\.java$/.test(fileName);
  output.push(issue(
    "B32",
    relFile,
    pos.line,
    pos.col,
    inbound
      ? `${className} 是请求 DTO，但只有有参构造且未发现可反序列化入口；确认实际 Jackson 配置，采用显式 @JsonCreator/@JsonProperty 或 JavaBean 入口，并补真实请求反序列化测试`
      : `${className} 是返回 DTO，未发现反序列化入口；仅用于服务端序列化时无需修改。若 Java 客户端需反序列化，核实消费者 Jackson 配置并补契约测试，不自动增加 setter 或无参构造`,
    { severity: inbound ? "error" : "warn", evidence: inbound ? "request-model" : "consumer-unverified" },
  ));
}

function checkMethodSecurityActivation(contents, output) {
  const protectedControllers = [...contents.entries()]
    .filter(([rel, content]) => rel.endsWith("Controller.java") && /@PreAuthorize\b/.test(content));
  if (protectedControllers.length === 0) return;
  const activated = [...contents.values()].some((content) => (
    /@EnableGlobalMethodSecurity\s*\((?=[^)]*\bprePostEnabled\s*=\s*true)[^)]*\)/s.test(content)
    || /@EnableMethodSecurity\b/.test(content)
    || /@EnableJhResourceServer\b/.test(content)
  ));
  if (activated) return;
  const [rel] = protectedControllers[0];
  output.push(issue("B24", rel, 1, 1, "检测到 @PreAuthorize，但项目源码未证明方法级授权已启用；Spring Boot 2 必须配置 @EnableGlobalMethodSecurity(prePostEnabled = true)"));
}

function checkMapperDiscoverability(contents, output, partial = false) {
  const javaTypes = new Map();
  const mapperScans = [];
  const xmlNamespaces = new Map();

  for (const [rel, content] of contents) {
    if (rel.endsWith(".java")) {
      const packageName = (content.match(/^\s*package\s+([a-zA-Z_][\w.]*)\s*;/m) || [])[1];
      const typeName = (content.match(/\b(?:class|interface|enum)\s+([A-Z]\w*)\b/) || [])[1];
      if (packageName && typeName) javaTypes.set(`${packageName}.${typeName}`, { rel, content, packageName, typeName });

      const scanRegex = /@MapperScan\s*\(([\s\S]*?)\)/g;
      let scanMatch;
      while ((scanMatch = scanRegex.exec(content)) !== null) {
        const packages = [...scanMatch[1].matchAll(/["']([a-zA-Z_][\w.*]*)["']/g)].map((match) => match[1]);
        const pos = lineAt(lineOffsets(content), scanMatch.index);
        for (const packageValue of packages.filter((value) => value.includes("*"))) {
          output.push(issue(
            "B26",
            rel,
            pos.line,
            pos.col,
            `MapperScan basePackages 必须是 Java 包前缀，禁止 Ant 通配符 ${packageValue}`,
          ));
        }
        mapperScans.push({
          packages: packages.filter((value) => !value.includes("*")),
          annotationRestricted: /\bannotationClass\s*=\s*(?:org\.apache\.ibatis\.annotations\.)?Mapper\s*\.class/.test(scanMatch[1]),
        });
      }
    } else if (rel.endsWith(".xml") && /(?:^|\/)mapper(?:\/|$)|Mapper\.xml$/i.test(rel)) {
      const namespaceMatch = content.match(/<mapper\b[^>]*\bnamespace\s*=\s*["']([^"']+)["']/i);
      if (!namespaceMatch) continue;
      const pos = lineAt(lineOffsets(content), namespaceMatch.index);
      if (xmlNamespaces.has(namespaceMatch[1])) {
        output.push(issue("B26", rel, pos.line, pos.col, `Mapper XML namespace 重复：${namespaceMatch[1]}`));
      } else {
        xmlNamespaces.set(namespaceMatch[1], { rel, line: pos.line, col: pos.col });
      }
    }
  }

  for (const [namespace, xml] of xmlNamespaces) {
    if (!partial && !javaTypes.has(namespace)) {
      output.push(issue("B26", xml.rel, xml.line, xml.col, `Mapper XML namespace ${namespace} 找不到同名 Java Mapper 接口`));
    }
  }

  for (const [fqn, info] of javaTypes) {
    if (!info.rel.endsWith("Mapper.java")) continue;
    const declaration = info.content.match(/\binterface\s+\w+\s*(<[\s\S]*?>)?\s*(?:extends\s+([^{]+))?\{/);
    if (!declaration) continue;
    const matchingXml = xmlNamespaces.has(fqn);
    const mapperInheritance = /(?:JhBaseMapper|BaseMapper|\w+Mapper)\s*</.test(declaration[2] || "");
    if (!matchingXml && !mapperInheritance) continue;

    const hasMapperAnnotation = /@Mapper\b/.test(info.content);
    const isGenericContract = Boolean(declaration[1]);
    const declarationIndex = info.content.indexOf(declaration[0]);
    const pos = lineAt(lineOffsets(info.content), Math.max(0, declarationIndex));
    if (isGenericContract && hasMapperAnnotation) {
      output.push(issue(
        "B26",
        info.rel,
        pos.line,
        pos.col,
        `泛型 Mapper 契约 ${info.typeName} 禁止标注 @Mapper，否则 Spring/MyBatis 会尝试实例化未绑定的泛型接口`,
      ));
      continue;
    }
    if (isGenericContract || hasMapperAnnotation) continue;

    const coveredByUnrestrictedScan = mapperScans.some((scan) => (
      !scan.annotationRestricted
      && scan.packages.some((basePackage) => info.packageName === basePackage || info.packageName.startsWith(`${basePackage}.`))
    ));
    if (!partial && !coveredByUnrestrictedScan) {
      output.push(issue(
        "B26",
        info.rel,
        pos.line,
        pos.col,
        `具体 Mapper ${info.typeName} 未标注 @Mapper，且不存在覆盖其包的非注解限制 @MapperScan`,
      ));
    }
  }
}

function pairScopedMapperNamespace(targetDir, resource, namespace, checkedFiles) {
  const module = /^(.*\/)?src\/main\/resources\//.exec(resource);
  if (!module || !/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(namespace || "")) return null;
  const java = `${module[1] || ""}src/main/java/${namespace.replace(/\./g, "/")}.java`;
  const source = localJavaSource(targetDir, java, checkedFiles);
  if (!source) return null;
  const code = directMembers(maskJava(source));
  if (code === null) return null;
  const [, packageName] = /\bpackage\s+([\w$.]+)\s*;/.exec(code) || [];
  const [, typeName] = /\binterface\s+([\w$]+)\b/.exec(code) || [];
  return packageName + "." + typeName === namespace ? java : null;
}

function localJavaSource(targetDir, java, checkedFiles) {
  try {
    const absolute = resolveWithin(targetDir, java);
    if (fs.realpathSync(absolute) !== path.join(fs.realpathSync(targetDir), java)) return null;
    const extensions = new Set([".java"]);
    const { contents } = createScanContext(targetDir, { stagedFiles: [java], discoverExtensions: extensions, maxFileBytes: MAX_FILE_BYTES });
    const source = contents.get(java);
    if (source === undefined) return null;
    checkedFiles.add(java);
    return source;
  } catch { return null; }
}

// A staged handler cannot prove its Mapper's return type by itself. Resolve
// only the parent/accessor and Mapper reached by a candidate single update.
// Keep those dependencies out of the scan target set but in its evidence.
function scopedUpdateTypes(index, targetDir, checkedFiles) {
  const cache = new Map();
  return { files: index.files, resolve(file, type) {
    const resolved = index.resolve(file, type);
    const root = /^((?:.*\/)?src\/main\/java\/)/.exec(file.rel)?.[1];
    if (resolved || !root || !type) return resolved;
    const fqn = type.includes(".") ? type : file.imports.find(item => item.endsWith("." + type)) || file.packageName + "." + type;
    if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/.test(fqn)) return null;
    const rel = root + fqn.replace(/\./g, "/") + ".java";
    if (!cache.has(rel)) {
      const source = localJavaSource(targetDir, rel, checkedFiles);
      const other = source && createJavaTypeIndex(new Map([[rel, source]])).files.get(rel);
      cache.set(rel, other && other.packageName + "." + other.name === fqn ? other : null);
    }
    return cache.get(rel);
  } };
}

function transactionCoverage(stats) {
  return { ...stats, callChainCoverage: stats.limitedEntries || stats.unresolvedEntries ? "partial" : "within-static-model" };
}

function mapperLocationRegex(pattern) {
  const normalized = String(pattern || "")
    .trim()
    .replace(/^classpath\*?:/i, "")
    .replace(/^\/+/, "")
    .replace(/\\/g, "/");
  if (!normalized || normalized.includes("${")) return null;
  let source = "^";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    if (char === "*" && normalized[index + 1] === "*") {
      if (normalized[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 2;
      } else {
        source += ".*";
        index += 1;
      }
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${source}$`, "i");
}

function checkMapperResourceLocations(contents, output) {
  const configured = [];
  for (const [rel, content] of contents) {
    if (!/\.(?:ya?ml|properties)$/i.test(rel)) continue;
    const regex = /(?:^|\s)mapper-locations\s*[:=]\s*([^\r\n#]+)/gim;
    let match;
    while ((match = regex.exec(content)) !== null) {
      for (const raw of match[1].split(",")) {
        const value = raw.trim().replace(/^['"]|['"]$/g, "");
        const matcher = mapperLocationRegex(value);
        if (matcher) configured.push({ matcher, rel, value, index: match.index });
      }
    }
  }
  if (configured.length === 0) return;
  for (const [rel] of contents) {
    if (!rel.endsWith(".xml") || !/(?:^|\/)mapper(?:\/|$)|Mapper\.xml$/i.test(rel)) continue;
    const resourcePath = rel.replace(/^.*?src\/main\/resources\//, "");
    if (configured.some((item) => item.matcher.test(resourcePath))) continue;
    const first = configured[0];
    const configContent = contents.get(first.rel) || "";
    const pos = lineAt(lineOffsets(configContent), first.index);
    output.push(issue(
      "B26",
      first.rel,
      pos.line,
      pos.col,
      `mapper-locations=${configured.map((item) => item.value).join(",")} 无法装载 ${resourcePath}；须覆盖实际资源目录并在启动期校验 statement`,
    ));
  }
}

function checkSaveBatchOversized(content, relFile, output) {
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const regex = /\.saveBatch\s*\(\s*[^,)]+\s*,\s*(\d{2,})\s*\)/g;
  let match;
  while ((match = regex.exec(scrubbed)) !== null) {
    const size = Number(match[1]);
    if (size > 1000) {
      const pos = lineAt(offsets, match.index);
      output.push(issue("B19", relFile, pos.line, pos.col, `saveBatch 显式批量大小 ${size} 超过 1000 基线；大表批量须按主键游标分批 + 限速`));
    }
  }
}

function checkTransactionalWithMqOrHttp(content, relFile, output, index) {
  const analysis = index || createTransactionIndex(new Map([[relFile, content]]));
  for (const method of analysis.check(relFile)) {
    if (method.hits.length) output.push(issue("B20", relFile, method.line, 1,
      `事务入口 ${method.name}() 同步调用外部 Transport：${method.hits.join(" / ")}；${method.suspendedHits?.length ? "NOT_SUPPORTED 仅挂起，调用方外层事务尚未结束；" : ""}将外部调用移到本地事务开始前或确认提交后，按业务契约明确失败语义；不默认引入 Outbox`));
    if (method.limited) output.push(issue("B20", relFile, method.line, 1,
      `事务入口 ${method.name}() 的静态调用链超过深度/节点预算，外部副作用尚未验证`, { severity: "warn" }));
  }
}

function checkHttpNoTimeout(content, relFile, output) {
  const offsets = lineOffsets(content);
  const scrubbed = stripJava(content);
  const httpUtilRegex = /(HttpUtil\.(?:createGet|createPost|create[A-Z]\w*))\s*\([^)]*\)/g;
  let m;
  while ((m = httpUtilRegex.exec(scrubbed)) !== null) {
    const nextExecute = scrubbed.indexOf(".execute(", m.index);
    if (nextExecute < 0 || nextExecute - m.index > 600) continue;
    const chain = scrubbed.slice(m.index, nextExecute);
    if (!/\.timeout\s*\(/.test(chain)) {
      const pos = lineAt(offsets, m.index);
      output.push(issue("B21", relFile, pos.line, pos.col, `HttpUtil 裸调用无超时：默认无限等待，下游慢拖垮线程池；加 .timeout(N) 或用 Feign + 熔断`));
    }
  }
  const restTemplateRegex = /(\brestTemplate|RestTemplate)\s*\.\s*(?:getForObject|postForObject|exchange|execute)\s*\(/g;
  while ((m = restTemplateRegex.exec(scrubbed)) !== null) {
    const pos = lineAt(offsets, m.index);
    output.push(issue("B21", relFile, pos.line, pos.col, `RestTemplate 裸调用：未配置超时可能导致线程耗尽；确认 ClientHttpRequestFactory 配置了 connectTimeout/readTimeout`));
  }
}

const SWAGGER2_IMPORT_REGEX = /import\s+io\.swagger\.annotations\./g;
const SWAGGER3_IMPORT_REGEX = /import\s+io\.swagger\.v3\.oas\.annotations\./g;
const SWAGGER2_USAGE_REGEX = /@(?:Api|ApiOperation|ApiImplicitParams|ApiImplicitParam|ApiModel|ApiModelProperty|ApiIgnore)\b/g;

function checkSwaggerMixed(content, relFile, output) {
  if (!/\.java$/.test(relFile) && !/Controller\.java$/.test(relFile)) return;
  const offsets = lineOffsets(content);
  const hasSwagger2 = SWAGGER2_USAGE_REGEX.test(content) || SWAGGER2_IMPORT_REGEX.test(content);
  SWAGGER2_USAGE_REGEX.lastIndex = 0;
  SWAGGER2_IMPORT_REGEX.lastIndex = 0;
  const hasSwagger3 = SWAGGER3_IMPORT_REGEX.test(content) || /@(?:Tag|Operation|Parameter|Parameters|Schema)\b/.test(content);
  if (hasSwagger2 && hasSwagger3) {
    const m = content.match(/class\s+\w+/);
    const pos = m ? lineAt(offsets, m.index) : { line: 1, col: 1 };
    output.push(issue("B22", relFile, pos.line, pos.col, "同类同时混用 Swagger 2（@Api/@ApiOperation/@ApiModel）与 OpenAPI 3（@Tag/@Operation/@Schema）：文档冗余、Knife4j/Apifox 解析歧义；统一用 OpenAPI 3"));
    return;
  }
  if (hasSwagger2 && /Controller\.java$/.test(relFile)) {
    const m = content.match(/class\s+\w*Controller\b/);
    if (m) {
      const pos = lineAt(offsets, m.index);
      output.push(issue("B22", relFile, pos.line, pos.col, "Controller 使用 Swagger 2 注解（io.swagger.annotations）：新代码用 OpenAPI 3（io.swagger.v3.oas.annotations）；存量允许保留，迁移按 standards/13 §8.2"));
    }
  }
}

function checkServiceDependencies(content, relFile, output) {
  if (!/class\s+\w*(?:ServiceImpl|Service)\b/.test(content)) return;
  const offsets = lineOffsets(content);
  const fieldRegex = /^\s*(?:private|protected)\s+(?:final\s+)?\w+(?:<[^>]*>)?\s+(\w+)\s*;/gm;
  const fields = [];
  let m;
  while ((m = fieldRegex.exec(content)) !== null) {
    if (["serialVersionUID"].includes(m[1])) continue;
    fields.push(m[1]);
  }
  const injectedAnnotations = (content.match(/@(?:[\w.]*\.)?(?:Resource|Autowired|Inject)\b/g) || []).length;
  const requiredArgsConstructor = /@RequiredArgsConstructor/.test(content);
  const hasInjectionEvidence = injectedAnnotations > 0 || requiredArgsConstructor;
  if (fields.length > 10 && hasInjectionEvidence) {
    const classMatch = content.match(/class\s+(\w+)/);
    const className = classMatch ? classMatch[1] : "Service";
    const pos = classMatch ? lineAt(offsets, classMatch.index) : { line: 1, col: 1 };
    output.push(issue("B23", relFile, pos.line, pos.col, `${className} 注入依赖 ${fields.length} 个（>10）：职责过载信号，建议按子域拆分（如 OrderQueryService/OrderWriteService/OrderSyncService）`));
  }
}

function checkMapperXml(content, relFile, output, tenantMode, softDelete, enabled = () => true, policy) {
  const executable = stripXmlComments(content);
  const offsets = lineOffsets(executable);
  let match;
  const star = /\bSELECT\s+(?:DISTINCT\s+)?(?:[A-Za-z_][\w]*\.)?\*/gi;
  while (enabled("B3") && (match = star.exec(executable)) !== null) {
    const position = lineAt(offsets, match.index);
    output.push(issue("B3", relFile, position.line, position.col, "Mapper XML 的可执行 SQL 使用 SELECT 星号，必须显式列出字段"));
  }
  const substitution = /\$\{[^}]+\}/g;
  while (enabled("B4") && (match = substitution.exec(executable)) !== null) {
    const position = lineAt(offsets, match.index);
    output.push(issue("B4", relFile, position.line, position.col, `Mapper XML 使用文本替换 ${match[0]}；默认基线不允许任何 \${} SQL 片段`));
  }
  if (!enabled("B7") || tenantMode === "interceptor") return;
  const selects = /<select\b[^>]*>([\s\S]*?)<\/select>/gi;
  while ((match = selects.exec(executable)) !== null) {
    const body = match[1];
    if (!hasCompanyPredicate(mandatoryWhere(body)) && !(policy?.tenant === "none" && singlePolicyTable(body, policy))) {
      const position = lineAt(offsets, match.index);
      if (!policy) {
        output.push(unverifiedPolicy("B7", relFile, position, "SELECT 未证明 COMPANY_ID 隔离或无需隔离"));
        continue;
      }
      output.push(issue("B7", relFile, position.line, position.col, "SELECT 缺少 COMPANY_ID = #{companyId} 租户谓词，且未验证统一租户拦截器"));
    }
  }
}

// Only the generated mapper/service contract has this specific CAS signature.
// A hand-written update or another project's version strategy cannot be inferred from its name.
function generatedUpdateGaps(body, softDelete, policy) {
  const unconditional = body.replace(/\/\*[\s\S]*?\*\/|--[^\n]*|'(?:''|[^'])*'/g, " ")
    .replace(/<(if|choose|foreach)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const [set, where = ""] = unconditional.split(/\bWHERE\b/i);
  const missing = [];
  if (!/\bREVISION\s*=\s*REVISION\s*\+\s*1\s*(?:,|<\/set>|$)/i.test(set)) missing.push("REVISION 自增 1");
  if (!/\bREVISION\s*=\s*#\{expectedRevision(?:\s*,[^}]*)?\}/i.test(where)) missing.push("提交版本 expectedRevision");
  if (!/\bID\s*=\s*#\{entity\.id(?:\s*,[^}]*)?\}/i.test(where)) missing.push("主键");
  if (policy?.tenant !== "none" && !/\bCOMPANY_ID\s*=\s*#\{companyId(?:\s*,[^}]*)?\}/i.test(where)) missing.push("租户");
  const column = softDelete?.column || "DELETE_FLAG";
  if (policy?.deletion !== "physical" && !new RegExp("\\b" + column + "\\s*=\\s*" + (softDelete?.activeValue ?? 1) + "\\b", "i").test(where)) missing.push("有效记录");
  if (/\bOR\b/i.test(body.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, " ").split(/\bWHERE\b/i)[1] || "")) missing.push("无 OR 旁路");
  return missing;
}

function checkGeneratedUpdates(content, relFile, output, policy) {
  if (!content.includes("@author wl-skills-bd codegen") || !content.includes("extends JhServiceImpl")) return;
  for (const method of methodDeclarations(content)) {
    const body = method.body.replace(/\s+/g, "");
    const standard = method.name === "updateById" && /\b\w+UpdateDTO\s+dto\b/.test(method.parameters);
    const getter = standard ? "dto.getRevision()" : body.includes("request.getExpectedRevision()") ? "request.getExpectedRevision()" : null;
    const calls = [...body.matchAll(/baseMapper\.updateAtomic\(/g)];
    const failures = new Set();
    if ((standard || getter) && calls.length !== 1) failures.add("一次原子更新");
    for (const call of calls) {
      const start = call.index + call[0].length - 1;
      const end = closingDelimiter(body, start, "(", ")");
      const args = javaArguments(body.slice(start + 1, end));
      const unresolved = !policy && args.length === 2;
      if (unresolved) output.push(unverifiedPolicy("B18", relFile, { line: method.startLine, col: 1 },
        "updateAtomic 未能确认双参数更新是否适用"));
      const version = args[policy?.tenant === "none" || unresolved ? 1 : 2];
      const before = body.slice(0, call.index);
      const after = body.slice(end + 1);
      if (getter && version !== getter &&
          !(version === "expectedRevision" && before.includes("finalIntegerexpectedRevision=" + getter + ";"))) {
        failures.add("使用提交原版本，不能换成查询所得版本");
      }
      const rows = before.match(/int(\w+?)=$/)?.[1];
      if (!rows || !(after.startsWith(";ServiceAssert.isTrue(" + rows + "==1,") ||
          /^;if\((\w+)!=1\)\{?thrownew/.exec(after)?.[1] === rows)) failures.add("影响行数必须等于 1，否则抛错回滚");
    }
    if (failures.size) output.push(issue("B18", relFile, method.startLine, 1,
      method.name + " 未满足受管更新契约：" + [...failures].join("、")));
  }
}

function checkUpdateDeleteWithoutWhere(content, relFile, output, tenantMode = "explicit", softDelete, enabled = () => true, profile, policy) {
  const executable = stripXmlComments(content);
  const generated = enabled("B18") && !isAuditProfile(profile)
    && /<select\b[^>]*\bid=["']selectActiveById["']/.test(executable)
    && (/<update\b[^>]*\bid=["']softDeleteAtomic["']/.test(executable)
      || (policy?.deletion === "physical" && /<delete\b[^>]*\bid=["']physicalDeleteAtomic["']/.test(executable)));
  const offsets = lineOffsets(executable);
  const updateOrDeleteTags = /<(update|delete)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = updateOrDeleteTags.exec(executable)) !== null) {
    const tag = match[1];
    const body = match[2];
    const where = mandatoryWhere(body);
    const invalidWhere = !where.trim() || /^\s*(?:1\s*=\s*1|TRUE)\b/i.test(where);
    const dynamicOnly = /<where\b/i.test(body)
      && !/(?:\bAND|\bOR)\s+(?:[A-Za-z_]\w*\.)?[A-Z][A-Z0-9_]*\s*(?:=|<>|!=|IN\b|IS\b|LIKE\b)/i.test(body.replace(/<if\b[\s\S]*?<\/if>/gi, ""));
    const ownTable = singlePolicyTable(body, policy);
    const missingBoundary = ownTable && (!/\bID\s*=\s*#\{/i.test(where) || !/\bREVISION\s*=\s*#\{/i.test(where)
      || /\b(?:OR|UNION|SELECT)\b/i.test(where));
    const missingTenant = tenantMode !== "interceptor" && !(ownTable && policy.tenant === "none")
      && !hasCompanyPredicate(where);
    const gaps = generated && /^<update\b[^>]*\bid=["']updateAtomic["']/i.test(match[0])
      ? generatedUpdateGaps(body, softDelete, ownTable ? policy : null) : [];
    if (enabled("B18") && (invalidWhere || dynamicOnly || missingTenant || missingBoundary || gaps.length)) {
      const position = lineAt(offsets, match.index);
      if (!policy && missingTenant && !invalidWhere && !dynamicOnly && gaps.every(g => g === "租户")) {
        output.push(unverifiedPolicy("B18", relFile, position, "<" + tag + "> 未证明写入范围或无需公司隔离"));
      } else {
        const causes = [
          ...(gaps.length ? ["updateAtomic 未满足受管原子更新契约：" + gaps.join("、")] : []),
          ...(invalidWhere ? ["缺少有效 WHERE（禁止 WHERE 1=1/TRUE）"] : []),
          ...(dynamicOnly ? ["WHERE 只由可选动态条件构成"] : []),
          ...(missingTenant ? ["缺少 COMPANY_ID 租户谓词"] : []),
          ...(missingBoundary ? ["缺少实体主键或版本谓词"] : []),
        ];
        output.push(issue("B18", relFile, position.line, position.col, `<${tag}> ${causes.join("、")}，存在全表或跨租户写风险`));
      }
    }
    // A generated atomic deletion without its entity contract is a missing
    // input, not a blanket requirement to adopt the generator in other apps.
    if (enabled("B17") && !policy && /^<update\b[^>]*\bid=["']softDeleteAtomic["']/i.test(match[0])
        && /\bREVISION\b/i.test(where) && !invalidWhere && !dynamicOnly) {
      const position = lineAt(offsets, match.index);
      output.push(unverifiedPolicy("WLS_CONFIG", relFile, position, "无法核实 softDeleteAtomic 的实体删除策略"));
    }
    if (enabled("B17") && (tag.toLowerCase() === "delete" || /\bDELETE\s+FROM\b/i.test(body)) && !approvedAtomicDelete(body, policy)) {
      const position = lineAt(offsets, match.index);
      const deletedValue = softDelete && Number.isInteger(softDelete.deletedValue) ? softDelete.deletedValue : 0;
      if (!policy && !invalidWhere && !dynamicOnly) {
        output.push(unverifiedPolicy("B17", relFile, position,
          "未确认是否允许物理删除。采用软删除时使用 " + (softDelete?.column || "DELETE_FLAG") + "=" + deletedValue));
        continue;
      }
      output.push(issue("B17", relFile, position.line, position.col, `物理删除未匹配已确认实体的主键、范围及版本条件。采用软删除时使用 ${softDelete?.column || "DELETE_FLAG"}=${deletedValue}`));
    }
  }
}

function checkService(content, relFile, output, enabled = () => true, transactions) {
  if (!/class\s+\w*(?:ServiceImpl|Service)\b/.test(content)) return;
  const lines = content.split(/\r?\n/);
  const scrubbed = stripJava(content);
  const scrubbedLines = scrubbed.split(/\r?\n/);
  scrubbedLines.forEach((line, index) => {
    const match = line.match(/throw\s+new\s+(RuntimeException|Exception)\s*\(/);
    if (enabled("B8") && match) output.push(issue("B8", relFile, index + 1, match.index + 1, `业务层不得抛裸 ${match[1]}，应使用 ServiceAssert/受管业务异常`));
  });
  const classIndex = content.search(/class\s+\w*(?:ServiceImpl|Service)\b/);
  const classTransactional = classIndex >= 0 && /@Transactional\b/.test(content.slice(0, classIndex));
  for (const method of methodDeclarations(content)) {
    if (method.visibility !== "public") continue;
    const write = /^(save|insert|add|create|update|delete|remove|batch|submit|approve|reject|enable|disable|import|sync|release|close|cancel|withdraw|convert|changeStatus|publish|archive|restore|print|send|reset|assign|transfer|lock|unlock|audit|verify)/i.test(method.name);
    if (enabled("B5") && write && !classTransactional && !/@Transactional\b/.test(annotationBlock(lines, method.startLine))
      && !(transactions && transactions.hasTransactionalDelegate(relFile, method.name))) {
      const effects = transactions && transactions.inspectMethod(relFile, method.name);
      const manualReason = effects && (effects.hits.length || effects.limited || effects.unresolved.length)
        ? "此方法涉及外部投递或调用链未解析，须人工划分本地写/意图与外部发送，不能机械补事务" : null;
      output.push(issue("B5", relFile, method.startLine, 1, manualReason
        ? `写入口 ${method.name}() 的事务划分尚未证明：${manualReason}`
        : `写用例 ${method.name}() 缺 @Transactional(rollbackFor = Exception.class)`,
        manualReason ? { manualReason } : {}));
    }
  }
}

function checkDesign(content, relFile, output, thresholds, enabled = () => true) {
  const lines = content.split(/\r?\n/);
  const offsets = lineOffsets(content);
  const type = content.match(/\b(class|interface|enum)\s+(\w+)/);
  if (enabled("B9") && type && lines.length > thresholds.classLines) {
    output.push(issue("B9", relFile, lineAt(offsets, type.index).line, 1, `类型 ${type[2]} 共 ${lines.length} 行，超过 ${thresholds.classLines} 行基线`));
  }
  for (const method of javaMethods(content).methods) {
    const length = lineAt(offsets, method.bodyEnd).line - method.line + 1;
    if (enabled("B10") && length > thresholds.methodLines) output.push(issue("B10", relFile, method.line, 1, `方法 ${method.name}() 共 ${length} 行，超过 ${thresholds.methodLines} 行硬上限`));
    const decisions = (method.body.match(/\bif\s*\(/g) || []).length
      + (method.body.match(/\bfor\s*\(/g) || []).length
      + (method.body.match(/\bwhile\s*\(/g) || []).length
      + (method.body.match(/\bcase\b/g) || []).length
      + (method.body.match(/\bcatch\s*\(/g) || []).length
      + (method.body.match(/&&|\|\|/g) || []).length
      + (method.body.match(/\?[^:;]+:/g) || []).length;
    const complexity = 1 + decisions;
    if (enabled("B11") && complexity > thresholds.cyclomaticComplexity) output.push(issue("B11", relFile, method.line, 1, `方法 ${method.name}() 圈复杂度约 ${complexity}，超过 ${thresholds.cyclomaticComplexity}`));
  }
}

function checkMethodJavadoc(content, relFile, output) {
  const isService = /class\s+\w*(?:ServiceImpl|Service)\b/.test(content);
  const isMapper = /(?:public\s+)?interface\s+\w*Mapper\b/.test(content);
  if (!isService && !isMapper) return;
  const lines = content.split(/\r?\n/);
  let methods = methodDeclarations(content);
  if (isMapper) {
    const scrubbedLines = stripJava(content).split(/\r?\n/);
    methods = [];
    for (let start = 0; start < scrubbedLines.length; start += 1) {
      if (!/^\s*[\w<>,?.\[\]]+(?:\s+[\w<>,?.\[\]]+)*\s+\w+\s*\(/.test(scrubbedLines[start])) continue;
      let signature = scrubbedLines[start];
      let end = start;
      while (!/;/.test(signature) && end < Math.min(scrubbedLines.length - 1, start + 9)) {
        end += 1;
        signature += ` ${scrubbedLines[end].trim()}`;
      }
      const match = signature.match(/^\s*[\w<>,?.\[\]\s]+\s+(\w+)\s*\([^;{}]*\)\s*;/);
      if (match) methods.push({ name: match[1], visibility: "public", startLine: start + 1 });
      start = end;
    }
  }
  for (const method of methods) {
    if (isService && method.visibility !== "public") continue;
    if (isService && (/@Override\b/.test(annotationBlock(lines, method.startLine)) || isPropertyAccessor(method))) continue;
    if (!hasJavadocSummary(lines, method.startLine)) output.push(issue("B12", relFile, method.startLine, 1, `${isMapper ? "Mapper 接口" : "Service 业务"}方法 ${method.name}() 缺 Javadoc 正文说明（仅标签不算说明）`));
  }
}

function checkDirectoryDensity(targetDir, files, output, thresholds) {
  const counts = new Map();
  for (const file of files.filter((value) => value.endsWith(".java"))) {
    const directory = path.dirname(file);
    counts.set(directory, (counts.get(directory) || 0) + 1);
  }
  for (const [directory, count] of counts) {
    if (count <= thresholds.directoryWarn) continue;
    const rel = normalizeRel(path.relative(targetDir, directory)) || ".";
    output.push(issue("B6", rel, 1, 1, `单个源码目录含 ${count} 个 Java 文件，超过 ${thresholds.directoryWarn} 个分域建议`, {
      severity: count > thresholds.directoryError ? "error" : "warn",
    }));
  }
}

function pomUsesVerifiedParent(content, expectedParent) {
  if (!expectedParent) return false;
  const parent = content.match(/<parent\b[^>]*>([\s\S]*?)<\/parent>/i)?.[1];
  if (!parent) return false;
  return tagValue(parent, "groupId") === expectedParent.groupId
    && tagValue(parent, "artifactId") === expectedParent.artifactId
    && tagValue(parent, "version") === expectedParent.version;
}

function verifiedProfilesForProject(contents) {
  const pomSources = [...contents]
    .filter(([rel]) => path.basename(rel).toLowerCase() === "pom.xml")
    .map(([, content]) => content);
  return compatibility.verified
    .filter((profile) => pomSources.some((content) => pomUsesVerifiedParent(content, profile.parentBom)));
}

function parentManagedDependencySet(contents) {
  const dependencies = verifiedProfilesForProject(contents)
    .flatMap((profile) => profile.parentManagedDependencies || []);
  return new Set(dependencies);
}

function maskDependencyManagement(content) {
  return content.replace(/<dependencyManagement\b[\s\S]*?<\/dependencyManagement>/gi, (block) =>
    block.replace(/[^\r\n]/g, " "));
}

function tagValue(block, tag) {
  const match = block.match(new RegExp(`<${tag}>\\s*([^<]+?)\\s*</${tag}>`, "i"));
  return match ? match[1].trim() : null;
}

function checkParentManagedDependencyVersions(contents, output) {
  const managed = parentManagedDependencySet(contents);
  if (managed.size === 0) return;
  for (const [rel, content] of contents) {
    if (path.basename(rel).toLowerCase() !== "pom.xml") continue;
    const searchable = maskDependencyManagement(content);
    const offsets = lineOffsets(content);
    const dependencyPattern = /<dependency\b[^>]*>[\s\S]*?<\/dependency>/gi;
    let match;
    while ((match = dependencyPattern.exec(searchable)) !== null) {
      const block = match[0];
      const groupId = tagValue(block, "groupId");
      const artifactId = tagValue(block, "artifactId");
      const version = tagValue(block, "version");
      if (!groupId || !artifactId || !version || !managed.has(`${groupId}:${artifactId}`)) continue;
      const versionIndex = match.index + block.search(/<version>/i);
      const pos = lineAt(offsets, versionIndex);
      output.push(issue(
        "B27",
        rel,
        pos.line,
        pos.col,
        `${groupId}:${artifactId} 由 jh4j-cloud 父 BOM 管理，子模块禁止显式锁定 ${version}；否则可能编译成功但运行包缺类`,
      ));
    }
  }
}

function annotationBlockBefore(content, index) {
  const prefix = content.slice(0, index);
  // 路由字符串中的 {resource} 和注释中的分号不是 Java 声明边界。
  const code = stripJava(prefix);
  let boundary = -1;
  let parentheses = 0;
  for (let offset = 0; offset < code.length; offset += 1) {
    if (code[offset] === "(") parentheses += 1;
    else if (code[offset] === ")") parentheses = Math.max(0, parentheses - 1);
    else if (parentheses === 0 && (code[offset] === "}" || code[offset] === ";")) boundary = offset;
  }
  return prefix.slice(boundary + 1);
}

function qualifiedDelegateNames(content, beanName) {
  const escapedBeanName = beanName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const qualifierPattern = new RegExp(
    `@Qualifier\\s*\\(\\s*["']${escapedBeanName}["']\\s*\\)\\s*MetaObjectHandler\\s+(\\w+)`,
    "g",
  );
  const names = new Set();
  let match;
  while ((match = qualifierPattern.exec(content)) !== null) {
    names.add(match[1]);
    const assignment = new RegExp(`this\\.(\\w+)\\s*=\\s*${match[1]}\\s*;`).exec(content);
    if (assignment) names.add(assignment[1]);
  }
  return names;
}

function delegatesAllMethods(content, delegateNames, methods) {
  return methods.every((method) => [...delegateNames].some((name) =>
    new RegExp(`\\b${name}\\s*\\.\\s*${method}\\s*\\(`).test(content)));
}

function hasSpringContextResolutionTest(contents, interfaceSimpleName, implementationName) {
  return [...contents].some(([rel, content]) => {
    if (!rel.endsWith(".java") || !/(?:^|\/)src\/test\//.test(rel)) return false;
    if (!content.includes(interfaceSimpleName) && !content.includes(implementationName)) return false;
    const resolvesByType = new RegExp(
      `getBean\\s*\\(\\s*${interfaceSimpleName}\\.class\\s*\\)`,
    ).test(content);
    const startsApplicationContext = /@SpringBootTest\b|ApplicationContextRunner\b/.test(content);
    return resolvesByType && startsApplicationContext;
  });
}

function hasDelegateInvocationTest(contents, implementationName, methods) {
  return [...contents].some(([rel, content]) => {
    if (!rel.endsWith(".java") || !/(?:^|\/)src\/test\//.test(rel)) return false;
    if (!content.includes(implementationName) || !/\bverify\s*\(/.test(content)) return false;
    return methods.every((method) => new RegExp(`\\.\\s*${method}\\s*\\(`).test(content));
  });
}

function checkFrameworkExtensionBeanSafety(contents, output) {
  const extensionPoints = verifiedProfilesForProject(contents)
    .flatMap((profile) => profile.frameworkExtensionPoints || []);
  if (extensionPoints.length === 0) return;

  const mainJavaSources = [...contents].filter(([rel]) =>
    rel.endsWith(".java") && !/(?:^|\/)src\/test\//.test(rel));

  for (const extension of extensionPoints) {
    const simpleName = extension.interface.split(".").pop();
    const implementationPattern = new RegExp(
      `\\bclass\\s+(\\w+)[^{]*\\bimplements\\s+(?:[\\w.]+\\.)?${simpleName}\\b`,
      "g",
    );
    for (const [rel, content] of mainJavaSources) {
      let match;
      while ((match = implementationPattern.exec(content)) !== null) {
        if (match[1] === extension.frameworkImplementation.split(".").pop()) continue;
        const annotations = annotationBlockBefore(content, match.index);
        if (!/@(?:Component|Service|Configuration|Repository)\b/.test(annotations)) continue;
        const pos = lineAt(lineOffsets(content), match.index);
        if (!/@Primary\b/.test(annotations)) {
          output.push(issue(
            "B28",
            rel,
            pos.line,
            pos.col,
            `${simpleName} 已由平台 Bean ${extension.frameworkBeanName} 提供；新增 Spring Bean ${match[1]} 必须明确唯一选择，否则应用启动会发生 NoUniqueBeanDefinitionException`,
          ));
          continue;
        }

        const delegateNames = qualifiedDelegateNames(content, extension.frameworkBeanName);
        const methods = extension.delegateMethods || [];
        if (delegateNames.size === 0 || !delegatesAllMethods(content, delegateNames, methods)) {
          output.push(issue(
            "B28",
            rel,
            pos.line,
            pos.col,
            `${match[1]} 虽为 @Primary，但未通过 @Qualifier("${extension.frameworkBeanName}") 委托平台 ${methods.join("/")}；直接替换会丢失平台审计或上下文语义`,
          ));
          continue;
        }

        if (!hasSpringContextResolutionTest(contents, simpleName, match[1])) {
          output.push(issue(
            "B28",
            rel,
            pos.line,
            pos.col,
            `${match[1]} 缺少完整 Spring 容器测试；必须启动真实上下文并按 ${simpleName}.class 唯一取 Bean，以覆盖扩展点 Bean 冲突`,
            { severity: "warn" },
          ));
        }
        if (!hasDelegateInvocationTest(contents, match[1], methods)) {
          output.push(issue(
            "B28",
            rel,
            pos.line,
            pos.col,
            `${match[1]} 缺少平台委托回归测试；必须 mock/spy 并 verify ${methods.join("/")} 均调用 @Qualifier("${extension.frameworkBeanName}") 委托`,
            { severity: "warn" },
          ));
        }
      }
    }
  }
}

function activePaginationProfile(targetDir) {
  const projectFile = path.join(targetDir, ".wl-skills-bd", "contracts", "wl-delivery-profile.v1.json");
  const packageFile = path.resolve(__dirname, "..", "files", ".wl-skills-bd", "contracts", "wl-delivery-profile.v1.json");
  const source = fs.existsSync(projectFile) ? projectFile : packageFile;
  let profile;
  try { profile = JSON.parse(fs.readFileSync(source, "utf8")); } catch (error) {
    throw new Error(`分页 Profile 无法读取或解析：${path.relative(targetDir, source)}；${error.message}`);
  }
  const pagination = profile?.transport?.pagination;
  if (!pagination || !Number.isInteger(pagination.defaultCurrent)
    || !Number.isInteger(pagination.defaultSize) || !Number.isInteger(pagination.maxSize)) {
    throw new Error(`分页 Profile 缺少有效的 transport.pagination：${path.relative(targetDir, source)}`);
  }
  return pagination;
}

function checkPageDtoPagination(targetDir, contents, output) {
  const pagination = activePaginationProfile(targetDir);
  for (const [rel, content] of contents) {
    if (!rel.endsWith("PageDTO.java") || /(?:^|\/)src\/test\//.test(rel)) continue;
    const sizeField = /private\s+(?:Long|Integer|long|int)\s+size\b/.exec(content);
    if (!sizeField) continue;
    const maxMatch = /@Max\s*\(\s*(?:value\s*=\s*)?(\d+)[\s\S]{0,600}?private\s+(?:Long|Integer|long|int)\s+size\b/.exec(content);
    if (maxMatch && Number(maxMatch[1]) !== pagination.maxSize) {
      const pos = lineAt(lineOffsets(content), maxMatch.index);
      output.push(issue("B29", rel, pos.line, pos.col, `分页 size 上限为 ${maxMatch[1]}，与生效 Profile maxSize=${pagination.maxSize} 不一致`));
    }
    const currentMatch = /private\s+(?:Long|Integer|long|int)\s+current\s*=\s*(\d+)L?\s*;/.exec(content);
    if (currentMatch && Number(currentMatch[1]) !== pagination.defaultCurrent) {
      const pos = lineAt(lineOffsets(content), currentMatch.index);
      output.push(issue("B29", rel, pos.line, pos.col, `分页 current 默认值为 ${currentMatch[1]}，与生效 Profile defaultCurrent=${pagination.defaultCurrent} 不一致`));
    }
    const defaultSizeMatch = /DEFAULT_PAGE_SIZE\s*=\s*(\d+)L?\s*;/.exec(content)
      || /private\s+(?:Long|Integer|long|int)\s+size\s*=\s*(\d+)L?\s*;/.exec(content);
    if (defaultSizeMatch && Number(defaultSizeMatch[1]) !== pagination.defaultSize) {
      const pos = lineAt(lineOffsets(content), defaultSizeMatch.index);
      output.push(issue("B29", rel, pos.line, pos.col, `分页 size 默认值为 ${defaultSizeMatch[1]}，与生效 Profile defaultSize=${pagination.defaultSize} 不一致`));
    }
  }
}

function inlineExemption(content, value) {
  const lines = content.split(/\r?\n/);
  const candidates = [lines[value.line - 1] || "", lines[value.line - 2] || ""];
  for (const candidate of candidates) {
    const match = candidate.match(/wl-skills-bd-disable-next-line\s+([B\d,* ]+)\s+--\s+(.{5,})/);
    if (!match) continue;
    const rules = match[1].split(/[, ]+/).filter(Boolean);
    if (rules.includes("*") || rules.includes(value.rule)) return match[2].trim();
  }
  return null;
}

function scanMapperFile(content, rel, context) {
  const { executionPlan, config, rawIssues, targetDir, checkedFiles, scanContext, scopedMapperDiscovery, mapperNamespaces } = context;
  const { enabled } = executionPlan;
  const policy = context.policies.get(rel);
  let mapperSqlIncomplete = false;
  if (executionPlan.groupEnabled("mapperColumnMapping")) {
    const { parseMapperStatements, duplicateMapperColumns } = require("./mapper-sql");
    const { statements, diagnostic, namespace, renderRisks = [] } = parseMapperStatements(content);
    if (scopedMapperDiscovery && namespace) {
      mapperNamespaces.push({ resource: rel, namespace, java: pairScopedMapperNamespace(targetDir, rel, namespace, checkedFiles) });
    }
    if (diagnostic) {
      const { line, col, reason, message } = diagnostic;
      mapperSqlIncomplete = true;
      scanContext.complete = false;
      scanContext.diagnostics.push({ rel, message });
      rawIssues.push(issue("WLS_MAPPER_INPUT", rel, line, col, message, { reason }));
    }
    for (const { statementId, line, reason, count } of renderRisks) {
      const advice = reason === "invalid-parameter-braces"
        ? `发现 ${count} 处双花括号绑定。请将 #{{字段}} 改为 #{字段}，再用 MyBatis 核对实际参数映射。`
        : "可选参数为空时 SQL 括号不配对。请核对 if 标签边界，分别用稀疏和完整参数渲染 MyBatis SQL。";
      rawIssues.push(issue("B26", rel, line, 1, `Mapper XML ${statementId || "语句"} ${advice}`, { reason, ...(count ? { count } : {}) }));
    }
    for (const risk of duplicateMapperColumns(statements)) {
      const kind = risk.reason === "duplicate-insert-column" ? "INSERT 目标列" : "SELECT 投影别名";
      rawIssues.push(issue("B26", rel, risk.line, 1,
        `Mapper XML ${risk.statementId || "语句"} 的${kind} ${risk.name} 重复；核对字段映射并用实际 MyBatis 渲染或执行复验。`, { reason: risk.reason }));
    }
  }
  if (executionPlan.groupEnabled("watermarkQuery")) {
    const offsets = lineOffsets(content);
    for (const risk of require("./watermark-query").cursorQueryRisks(content)) {
      const position = lineAt(offsets, risk.index);
      rawIssues.push(issue("B33", rel, position.line, position.col, risk.message));
    }
  }
  if (executionPlan.groupEnabled("mapperSql")) {
    checkMapperXml(content, rel, rawIssues, config.tenant.mode, config.softDelete, enabled, policy);
  }
  if (executionPlan.groupEnabled("physicalDelete") || executionPlan.groupEnabled("writeSafety")) {
    checkUpdateDeleteWithoutWhere(content, rel, rawIssues, config.tenant.mode, config.softDelete, enabled, config.profile, policy);
  }
  return mapperSqlIncomplete;
}

function scanJavaSafety(content, rel, { executionPlan, rawIssues, config, javaTypes }, policy, tenantMode) {
  let offsets;
  const positionAt = index => lineAt(offsets ??= lineOffsets(content), index);
  if (executionPlan.groupEnabled("springConstructors")) {
    for (const risk of require("./spring-constructors").springConstructorRisks(content)) {
      const position = positionAt(risk.index);
      rawIssues.push(issue("B34", rel, position.line, position.col, risk.message));
    }
  }
  if (executionPlan.groupEnabled("redisTtl")) checkRedisNoTtl(content, rel, rawIssues);
  if (executionPlan.groupEnabled("redisLock")) checkRedisSelfLock(content, rel, rawIssues);
  if (executionPlan.groupEnabled("redisDangerous")) checkRedisDangerousCommands(content, rel, rawIssues);
  if (executionPlan.groupEnabled("redisSerializer")) checkRedisJdkSerializer(content, rel, rawIssues);
  if (executionPlan.groupEnabled("physicalDelete")) checkPhysicalDelete(content, rel, rawIssues, config.softDelete);
  if (executionPlan.groupEnabled("writeSafety")) {
    if (!isAuditProfile(config.profile)) checkGeneratedUpdates(content, rel, rawIssues, policy);
    for (const risk of discardedMapperUpdates(javaTypes, rel)) {
      const pos = positionAt(risk.index);
      rawIssues.push(issue("B18", rel, pos.line, pos.col, risk.message,
        { severity: "warn", evidence: "discarded-mapper-update" }));
    }
    checkJavaSqlWriteSafety(content, rel, rawIssues);
    checkWrapperWriteSafety(content, rel, rawIssues, tenantMode, config.softDelete, config.profile, policy);
  }
}

function scanJavaFile(content, rel, context) {
  const { executionPlan, config, rawIssues, transactions } = context;
  const { enabled } = executionPlan;
  if (executionPlan.groupEnabled("controller") && rel.endsWith("Controller.java")) {
    checkController(content, rel, rawIssues, enabled, config.profile);
  }
  if (executionPlan.groupEnabled("service") && /(?:ServiceImpl|Service)\.java$/.test(rel)) {
    checkService(content, rel, rawIssues, enabled, transactions);
  }
  const policy = context.policies.get(rel);
  const tenantMode = policy?.tenant === "none" ? "none" : config.tenant.mode;
  scanJavaSafety(content, rel, context, policy, tenantMode);
  if (executionPlan.groupEnabled("batchSize")) checkSaveBatchOversized(content, rel, rawIssues);
  if (executionPlan.groupEnabled("transactionBoundary")) checkTransactionalWithMqOrHttp(content, rel, rawIssues, transactions);
  if (executionPlan.groupEnabled("httpTimeout")) checkHttpNoTimeout(content, rel, rawIssues);
  if (executionPlan.groupEnabled("openApi")) checkSwaggerMixed(content, rel, rawIssues);
  if (executionPlan.groupEnabled("serviceDependencies")) checkServiceDependencies(content, rel, rawIssues);
  if (executionPlan.groupEnabled("javaTenant")) checkJavaTenantAccess(content, rel, rawIssues, tenantMode);
  if (executionPlan.groupEnabled("sensitiveLog")) checkSensitiveToString(content, rel, rawIssues);
  if (executionPlan.groupEnabled("jacksonTransportDto")) checkJacksonTransportDto(content, rel, rawIssues);
  if (executionPlan.groupEnabled("design")) checkDesign(content, rel, rawIssues, config.thresholds, enabled);
  if (executionPlan.groupEnabled("javadoc")) checkMethodJavadoc(content, rel, rawIssues);
}

function checkDatabaseSource(targetDir, context) {
  const { facts, checkedFiles, rawIssues, scanContext } = context;
  const dbSpec = require("./db-spec");
  const { tables: contractTables, diagnostics } = facts;
  facts.checkedFiles.forEach(rel => checkedFiles.add(rel));
  for (const diagnostic of diagnostics) {
    scanContext.complete = false;
    scanContext.diagnostics.push({ rel: diagnostic.file, message: diagnostic.message });
    rawIssues.push(issue("WLS_CONFIG", diagnostic.file, 1, 1, `${diagnostic.code}: ${diagnostic.message}`));
  }
  const hasDbSpec = fs.existsSync(path.join(targetDir, "docs", "db-spec"));
  if (context.executionPlan.groupEnabled("databaseSource") && !diagnostics.length && (contractTables.size > 0 || hasDbSpec)) {
    const b31 = dbSpec.checkDocContractConsistency(targetDir, contractTables);
    for (const value of b31.issues) {
      rawIssues.push(issue("B31", value.file, value.line, value.col, value.message, { severity: value.severity }));
    }
    const codeTables = dbSpec.checkCodeTableReferences(targetDir);
    for (const value of codeTables.issues) {
      rawIssues.push(issue("B31", value.file, value.line, value.col, value.message, { severity: value.severity }));
    }
  }
}

function summarizeFindings(rawIssues, rules, exemptions, contents) {
  const issues = [];
  const suppressed = [];
  const ruleSet = rules && Array.isArray(rules) && rules.length > 0 ? new Set(rules) : null;
  for (const value of rawIssues) {
    if (!/^B\d+$/.test(value.rule)) {
      issues.push(value);
      continue;
    }
    if (ruleSet && !ruleSet.has(value.rule)) continue;
    if (value.rule === "B31") {
      issues.push(value);
      continue;
    }
    const fileExemption = exemptions.isExempt(value.file, value.rule);
    const inlineReason = inlineExemption(contents.get(value.file) || "", value);
    if (fileExemption || inlineReason) suppressed.push({ ...value, suppressionReason: inlineReason || fileExemption.reason });
    else issues.push(value);
  }
  issues.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
  suppressed.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
  const stats = {
    error: issues.filter((value) => value.severity === "error").length,
    warn: issues.filter((value) => value.severity === "warn").length,
    info: issues.filter((value) => value.severity === "info").length,
    total: issues.length,
    suppressed: suppressed.length,
    byRule: issues.reduce((acc, value) => { acc[value.rule] = (acc[value.rule] || 0) + 1; return acc; }, {}),
  };
  return { issues, suppressed, stats };
}

function isPartialModule(targetDir, scanRel) {
  if (!scanRel) return false;
  const root = path.resolve(targetDir, scanRel);
  return root !== targetDir && !["pom.xml", "build.gradle", "build.gradle.kts"].some(file => fs.existsSync(path.join(root, file)));
}

function scanTypeIndexes(executionPlan, contents, targetDir, checkedFiles, stagedMode, scanRel) {
  const { enabled } = executionPlan;
  const transactions = executionPlan.groupEnabled("transactionBoundary") || enabled("B5")
    ? createTransactionIndex(contents) : null;
  const types = transactions || (enabled("B18") ? createJavaTypeIndex(contents) : null);
  const javaTypes = enabled("B18") && (stagedMode || scanRel && path.resolve(targetDir, scanRel) !== targetDir)
    ? scopedUpdateTypes(types, targetDir, checkedFiles) : types;
  return { transactions, javaTypes };
}

function prepareRuleScan(targetDir, options) {
  const stagedMode = Array.isArray(options.stagedFiles);
  const executionPlan = createRuleExecutionPlan({
    rules: options.rules,
    quick: options.quick === true,
    staged: stagedMode,
  });
  const exemptions = loadExemptions(targetDir);
  const projectConfig = options.workspaceRoot && path.resolve(options.workspaceRoot) !== targetDir ? options.projectConfig || loadConfig(options.workspaceRoot) : null;
  const config = loadConfig(targetDir, projectConfig || {});
  const inheritedDiagnostics = (projectConfig?.diagnostics || []).map(value => ({ ...value,
    file: normalizeRel(path.relative(targetDir, path.join(options.workspaceRoot, value.file))) }));
  const rawIssues = [...exemptions.diagnostics, ...inheritedDiagnostics, ...config.diagnostics];
  if (executionPlan.unknownRules.length > 0) {
    rawIssues.push(issue("WLS_CONFIG", ".", 1, 1, `未知规则：${executionPlan.unknownRules.join(", ")}`));
  }
  let scanContext = {
    files: [],
    contents: new Map(),
    diagnostics: [],
    complete: true,
    metrics: { discoveredFiles: 0, loadedFiles: 0, loadedBytes: 0, oversizedFiles: 0, contentCacheHits: 0, contentCacheMisses: 0 },
  };
  try {
    scanContext = createScanContext(targetDir, {
      scanRel: options.scanRel,
      stagedFiles: stagedMode ? options.stagedFiles : undefined,
      discoverExtensions: executionPlan.discoverExtensions,
      readExtensions: executionPlan.readExtensions,
      maxFileBytes: MAX_FILE_BYTES,
    });
  } catch (error) {
    scanContext.complete = false;
    scanContext.diagnostics.push({ rel: ".", message: error.message });
  }
  const { contents } = scanContext;
  const checkedFiles = new Set([...contents.keys(), ...config.checkedFiles]);
  for (const rel of [".be-rules-ignore", ".wl-skills-bd/rules.local.json"]) {
    if (fs.existsSync(path.join(targetDir, rel))) checkedFiles.add(rel);
  }
  const { transactions, javaTypes } = scanTypeIndexes(executionPlan, contents, targetDir, checkedFiles, stagedMode, options.scanRel);
  const scopedMapperDiscovery = executionPlan.groupEnabled("mapperDiscovery") && isPartialModule(targetDir, options.scanRel);
  const { enabled } = executionPlan;
  const needsPolicies = enabled("B7") || enabled("B17") || enabled("B18");
  const facts = needsPolicies || executionPlan.groupEnabled("databaseSource")
    ? collectContractTables(targetDir, {
      profile: { ...config.profile, softDelete: config.softDelete },
      contractRoots: options.contractRoots,
      sourcePolicyRoot: options.workspaceRoot,
      persistCache: options.persistCache,
    }) : null;
  const policies = needsPolicies ? contractPolicies(facts, targetDir) : new Map();
  const mapperNamespaces = [];
  const context = { policies, facts, executionPlan, config, rawIssues, targetDir, checkedFiles, scanContext, scopedMapperDiscovery, mapperNamespaces, transactions, javaTypes };
  return { context, exemptions };
}

function runModuleChecks(context, options) {
  const { executionPlan, targetDir, rawIssues, config, scanContext, scopedMapperDiscovery } = context;
  const { files, contents } = scanContext;
  if (executionPlan.groupEnabled("methodSecurity")) checkMethodSecurityActivation(contents, rawIssues);
  if (executionPlan.groupEnabled("mapperDiscovery")) {
    checkMapperDiscoverability(contents, rawIssues, scopedMapperDiscovery);
    if (!scopedMapperDiscovery) checkMapperResourceLocations(contents, rawIssues);
  }
  if (executionPlan.groupEnabled("managedDependencies")) checkParentManagedDependencyVersions(contents, rawIssues);
  if (executionPlan.groupEnabled("extensionBeans")) checkFrameworkExtensionBeanSafety(contents, rawIssues);
  if (executionPlan.groupEnabled("pagination")) {
    try { checkPageDtoPagination(targetDir, contents, rawIssues); } catch (error) {
      const diagnostic = { rel: ".wl-skills-bd/contracts/wl-delivery-profile.v1.json", message: error.message };
      scanContext.complete = false;
      scanContext.diagnostics.push(diagnostic);
      rawIssues.push(issue("WLS_CONFIG", diagnostic.rel, 1, 1, diagnostic.message));
    }
  }
  const endpoints = executionPlan.groupEnabled("endpoints") ? collectControllerEndpoints(contents, rawIssues) : [];
  if (executionPlan.groupEnabled("directoryDensity")) checkDirectoryDensity(targetDir, files, rawIssues, config.thresholds);

  // B31：需求文档表结构镜像（docs/db-spec）↔ 契约 源头一致性（豁免登记可追溯）
  if (context.facts) checkDatabaseSource(targetDir, context);
  return endpoints;
}

function runBeRulesSingle(targetDirInput, options = {}) {
  const started = Date.now();
  const targetDir = path.resolve(targetDirInput);
  const { context, exemptions } = prepareRuleScan(targetDir, options);
  const { executionPlan, config, rawIssues, checkedFiles, scanContext, scopedMapperDiscovery, mapperNamespaces, transactions } = context;
  const { contents } = scanContext;
  let mapperSqlIncomplete = false;
  for (const diagnostic of scanContext.diagnostics) {
    rawIssues.push(issue("WLS_CONFIG", diagnostic.rel, 1, 1, diagnostic.message));
  }
  for (const [rel, content] of contents) {
    if (rel.endsWith(".java")) scanJavaFile(content, rel, context);
    if (rel.endsWith(".xml") && /(?:^|\/)mapper(?:\/|$)|Mapper\.xml$/i.test(rel)) {
      if (scanMapperFile(content, rel, context)) mapperSqlIncomplete = true;
    }
  }
  const endpoints = runModuleChecks(context, options);
  const { issues, suppressed, stats } = summarizeFindings(rawIssues, options.rules, exemptions, contents);
  const { evaluatedRules, skippedRules } = executionPlan;
  const coverage = {
    ...executionPlan.coverage,
    status: scanContext.complete === false || scopedMapperDiscovery ? "partial" : executionPlan.coverage.status,
    partialRules: [...executionPlan.coverage.partialRules, ...(scopedMapperDiscovery ? [
      { rule: "B26", check: "mapper-discovery", reason: "已核对当前范围的 XML 及可定位的同模块接口；Mapper 注册和资源加载需扫描完整模块" },
    ] : []), ...(mapperSqlIncomplete ? [
      { rule: "B26", check: "mapper-column-mapping", reason: "部分 Mapper XML 无法解析或超出检查预算，列映射未验证" },
    ] : [])],
    scanComplete: scanContext.complete !== false,
    scanDiagnostics: scanContext.diagnostics.length,
  };
  const execution = {
    policy: { softDelete: config.softDelete, thresholds: config.thresholds, tenant: config.tenant, sources: config.sources },
    requestedRules: executionPlan.requestedRules,
    executedRules: evaluatedRules,
    executedGroups: executionPlan.groups,
    skippedRules,
    unknownRules: executionPlan.unknownRules,
    scan: scanContext.metrics,
    transactionAnalysis: executionPlan.groupEnabled("transactionBoundary") ? transactionCoverage(transactions.stats) : transactions?.stats ?? null,
    ...(scopedMapperDiscovery ? { mapperDiscovery: { mode: "scoped", namespaces: mapperNamespaces } } : {}),
    checkedFiles: [...checkedFiles].sort(),
  };
  return {
    schemaVersion: 1,
    targetDir,
    endpoints,
    issues,
    suppressed,
    stats,
    status: coverage.status,
    coverage,
    evaluatedRules,
    skippedRules,
    execution,
    durationMs: Date.now() - started,
  };
}

function prefixFinding(value, module) {
  return {
    ...value,
    file: prefixRelative(module.rel, value.file),
    module: module.id,
  };
}

function runWorkspaceRules(targetDir, options, workspace) {
  const selectedModules = options.module
    ? workspace.modules.filter((module) => module.id === options.module)
    : workspace.modules;
  if (selectedModules.length === 0) {
    const executionPlan = createRuleExecutionPlan({ rules: options.rules, quick: options.quick === true, staged: Array.isArray(options.stagedFiles) });
    const value = issue("WLS_CONFIG", ".wl-skills-bd/catalog.config.json", 1, 1, `未知模块：${options.module}`);
    return {
      schemaVersion: 1,
      targetDir,
      workspace: true,
      endpoints: [],
      issues: [value],
      suppressed: [],
      stats: { error: 1, warn: 0, info: 0, total: 1, suppressed: 0, byRule: { WLS_CONFIG: 1 } },
      status: executionPlan.coverage.status,
      coverage: executionPlan.coverage,
      evaluatedRules: executionPlan.evaluatedRules,
      skippedRules: executionPlan.skippedRules,
      modules: [],
      execution: {
        requestedRules: executionPlan.requestedRules,
        executedRules: executionPlan.evaluatedRules,
        executedGroups: executionPlan.groups,
        skippedRules: executionPlan.skippedRules,
        unknownRules: executionPlan.unknownRules,
        checkedFiles: [],
        scan: { discoveredFiles: 0, loadedFiles: 0, loadedBytes: 0, oversizedFiles: 0, contentCacheHits: 0, contentCacheMisses: 0 },
        workspace: { configHash: workspace.configHash, modules: [] },
      },
      durationMs: 0,
    };
  }
  const moduleResults = [];
  const projectConfig = loadConfig(targetDir);
  for (const module of selectedModules) {
    let stagedFiles;
    if (Array.isArray(options.stagedFiles)) {
      stagedFiles = options.stagedFiles
        .map((file) => relativeToModule(module, file))
        .filter((file) => file !== null);
      if (stagedFiles.length === 0) continue;
    }
    const result = runBeRulesSingle(module.root, {
      ...options,
      stagedFiles,
      workspace: false,
      workspaceRoot: targetDir,
      projectConfig,
      scanRel: options.scanRel ? relativeToModule(module, options.scanRel) : undefined,
      contractRoots: module.config.contractRoots.map(rel => normalizeRel(path.relative(module.root, resolveWithin(targetDir, rel)))),
    });
    moduleResults.push({ module, result });
  }
  const issues = moduleResults.flatMap(({ module, result }) => result.issues.map((value) => prefixFinding(value, module)));
  const suppressed = moduleResults.flatMap(({ module, result }) => result.suppressed.map((value) => prefixFinding(value, module)));
  const endpoints = moduleResults.flatMap(({ module, result }) => result.endpoints.map((value) => ({
    ...value,
    ...(value.file ? { file: prefixRelative(module.rel, value.file) } : {}),
    module: module.id,
  })));
  issues.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line || left.rule.localeCompare(right.rule));
  suppressed.sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line || left.rule.localeCompare(right.rule));
  const stats = {
    error: issues.filter((value) => value.severity === "error").length,
    warn: issues.filter((value) => value.severity === "warn").length,
    info: issues.filter((value) => value.severity === "info").length,
    total: issues.length,
    suppressed: suppressed.length,
    byRule: issues.reduce((acc, value) => { acc[value.rule] = (acc[value.rule] || 0) + 1; return acc; }, {}),
  };
  const first = moduleResults[0] && moduleResults[0].result;
  const fallbackCoverage = createRuleExecutionPlan({
    rules: options.rules,
    quick: options.quick === true,
    staged: Array.isArray(options.stagedFiles),
  }).coverage;
  const coverage = first ? { ...first.coverage } : { ...fallbackCoverage, scanComplete: true, scanDiagnostics: 0 };
  coverage.scanComplete = moduleResults.every(({ result }) => result.coverage.scanComplete !== false);
  coverage.scanDiagnostics = moduleResults.reduce((total, { result }) => total + (result.coverage.scanDiagnostics || 0), 0);
  if (first) coverage.partialRules = [...new Map(moduleResults.flatMap(({ result }) => result.coverage.partialRules || [])
    .map(value => [`${value.rule}:${value.check}`, value])).values()];
  if (!coverage.scanComplete) coverage.status = "partial";
  const scan = moduleResults.reduce((acc, { result }) => {
    for (const [key, value] of Object.entries(result.execution.scan || {})) acc[key] = (acc[key] || 0) + Number(value || 0);
    return acc;
  }, {});
  const transactionAnalyses = moduleResults
    .map(({ result }) => result.execution.transactionAnalysis).filter(item => item?.callChainCoverage);
  const transactionAnalysis = transactionAnalyses.length ? transactionCoverage({
    ...transactionAnalyses[0],
    ...Object.fromEntries(["inspectedEntries", "limitedEntries", "unresolvedEntries"].map(key => [
      key, transactionAnalyses.reduce((total, item) => total + item[key], 0),
    ])),
  }) : first?.execution.transactionAnalysis ?? null;
  return {
    schemaVersion: 1,
    targetDir,
    workspace: true,
    endpoints,
    issues,
    suppressed,
    stats,
    status: coverage.status,
    coverage,
    evaluatedRules: first ? first.evaluatedRules : [],
    skippedRules: first ? first.skippedRules : [],
    modules: moduleResults.map(({ module, result }) => ({ id: module.id, root: module.rel, stats: result.stats, execution: result.execution })),
    execution: {
      ...(first ? first.execution : {}),
      policy: undefined, // Per-module outcomes are available under modules[].execution.policy.
      workspace: { configHash: workspace.configHash, modules: moduleResults.map(({ module }) => module.id) },
      scan,
      transactionAnalysis,
      checkedFiles: [...projectConfig.checkedFiles, ...moduleResults.flatMap(({ module, result }) =>
        (result.execution.checkedFiles || []).map((file) => prefixRelative(module.rel, file)))],
    },
    durationMs: moduleResults.reduce((sum, { result }) => sum + result.durationMs, 0),
  };
}

function runBeRules(targetDirInput, options = {}) {
  const targetDir = path.resolve(targetDirInput);
  if (options.workspace !== false) {
    const workspace = discoverWorkspace(targetDir);
    if (workspace.enabled) {
      const scope = options.scanRel ? normalizeRel(path.relative(targetDir, path.resolve(targetDir, options.scanRel))) : "";
      if (!scope) return runWorkspaceRules(targetDir, { ...options, scanRel: undefined }, workspace);
      const owners = workspace.modules.filter(module => relativeToModule(module, scope) !== null);
      if (owners.length === 1) return runWorkspaceRules(targetDir, { ...options, scanRel: scope }, { ...workspace, modules: owners });
    }
  }
  return runBeRulesSingle(targetDir, options);
}

module.exports = {
  DEFAULT_THRESHOLDS,
  checkHttpNoTimeout,
  checkJacksonTransportDto,
  checkPhysicalDelete,
  checkJavaSqlWriteSafety,
  checkMapperDiscoverability,
  checkMapperResourceLocations,
  checkFrameworkExtensionBeanSafety,
  checkParentManagedDependencyVersions,
  checkRedisDangerousCommands,
  checkRedisJdkSerializer,
  checkRedisNoTtl,
  checkRedisSelfLock,
  checkSaveBatchOversized,
  checkServiceDependencies,
  checkSwaggerMixed,
  checkTransactionalWithMqOrHttp,
  checkUpdateDeleteWithoutWhere,
  collectControllerEndpoints,
  loadConfig,
  loadExemptions,
  methodDeclarations,
  runBeRules,
  runBeRulesSingle,
  stripJava,
};
