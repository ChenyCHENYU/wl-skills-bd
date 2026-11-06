"use strict";

// Project-declared call sites only. This is a bounded source check, not a proof of
// remote business success; strict bindings additionally require executed tests.
const fs = require("node:fs");
const { resolveWithin } = require("./manifest");
const { closingDelimiter, javaMethods, maskJava } = require("./java-source");

function callPattern(call) {
  return new RegExp(`(?:^|[^\\w$.])(?:this\\s*\\.\\s*)?${call.split(".").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s*\\.\\s*")}\\s*\\(`, "g");
}

function argumentsOf(code, raw, open, close) {
  const result = [];
  let start = open + 1;
  let depth = 0;
  for (let i = start; i < close; i += 1) {
    if ("([{".includes(code[i])) depth += 1;
    else if (")]}".includes(code[i])) depth -= 1;
    else if (code[i] === "," && depth === 0) { result.push(raw.slice(start, i).trim()); start = i + 1; }
  }
  result.push(raw.slice(start, close).trim());
  return result;
}

function conditionalContext(before) {
  const contexts = [];
  let boundary = 0;
  let parentheses = 0;
  for (let i = 0; i < before.length; i += 1) {
    const char = before[i];
    if (char === "(") parentheses += 1;
    else if (char === ")") parentheses -= 1;
    else if (char === "{") {
      const header = before.slice(boundary, i);
      contexts.push(/\b(?:if|else|for|while|switch|catch|do)\b|->|\bnew\b/.test(header));
      boundary = i + 1;
    } else if (char === "}") { contexts.pop(); boundary = i + 1; }
    else if (char === ";" && parentheses === 0) boundary = i + 1;
  }
  const expression = before.slice(boundary);
  return contexts.some(Boolean) || /->|&&|\|\||\?|\b(?:if|for|while)\s*\([^{};]*\)\s*(?:return\s*)?$/.test(expression);
}

function inspectCallSites(projectRoot, binding) {
  const issues = [];
  const checkedFiles = [];
  const add = (site, reason, message, line = 1) => issues.push({ file: site.file, line, reason, message });
  for (const site of binding.callSites || []) {
    let source;
    try {
      const file = resolveWithin(projectRoot, site.file);
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("missing or oversized source");
      source = fs.readFileSync(file, "utf8");
      checkedFiles.push(site.file);
    } catch {
      add(site, "source-unavailable", `调用点源码无法读取：${site.file}`);
      continue;
    }
    const parsed = javaMethods(source);
    const methods = parsed.methods.filter(method => method.name === site.method
      && !parsed.methods.some(outer => outer !== method && method.start > outer.bodyStart && method.start < outer.bodyEnd));
    if (methods.length !== 1) {
      add(site, "method-unresolved", `${site.method} 必须定位到唯一实现；缺失或重载不能当作已验证`);
      continue;
    }
    const method = methods[0];
    const body = method.body;
    const calls = [...body.matchAll(callPattern(site.call))];
    if (calls.length === 0) {
      add(site, "required-call-missing", `${site.method} 未执行登记的 ${site.call}；注释、字符串与固定成功返回不能替代调用`, method.line);
    } else if (!site.allowNoCallRef) {
      const before = body.slice(0, calls[0].index);
      if (/\breturn\b[^;]*;/.test(before)) {
        add(site, "early-success-return", `${site.method} 在 ${site.call} 之前存在返回路径；必经集成不能静默跳过`, method.line);
      }
      if (conditionalContext(before)) {
        add(site, "conditional-call-unverified", `${site.call} 位于条件、循环或回调中；需要明确的无调用分支依据与 no-call-approved 执行场景`, method.line);
      }
    }
    const raw = source.slice(method.bodyStart + 1, method.bodyEnd);
    const withStrings = maskJava(raw, { keepStrings: true });
    for (const forbidden of site.forbiddenLiteralArguments || []) {
      for (const match of body.matchAll(callPattern(forbidden.call))) {
        const open = match.index + match[0].lastIndexOf("(");
        const close = closingDelimiter(body, open, "(", ")");
        if (close < 0) { add(site, "arguments-unresolved", `${forbidden.call} 参数无法解析`, method.line); continue; }
        const value = argumentsOf(body, withStrings, open, close)[forbidden.index];
        if (value !== undefined && /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[+-]?\d+(?:\.\d+)?[dDfFlL]?|true|false|null)$/.test(value)) {
          add(site, "literal-override", `${forbidden.call} 第 ${forbidden.index + 1} 个参数使用业务常量，违反本绑定的数据来源约定`, method.line);
        }
      }
    }
  }
  return { issues, checkedFiles: [...new Set(checkedFiles)], level: "bounded-source-check" };
}

module.exports = { inspectCallSites };
