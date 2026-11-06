"use strict";

const { annotationsBefore, closingDelimiter, maskJava } = require("./java-source");

const COMPONENTS = new Set([
  "org.springframework.stereotype.Component", "org.springframework.stereotype.Service",
  "org.springframework.stereotype.Repository", "org.springframework.stereotype.Controller",
  "org.springframework.web.bind.annotation.RestController", "org.springframework.context.annotation.Configuration",
]);
const INJECTION = new Set([
  "org.springframework.beans.factory.annotation.Autowired", "javax.inject.Inject", "jakarta.inject.Inject",
]);
const LOMBOK_CONSTRUCTORS = new Set([
  "lombok.RequiredArgsConstructor", "lombok.AllArgsConstructor", "lombok.NoArgsConstructor",
]);

function annotationNames(header) {
  const names = [];
  for (const match of header.matchAll(/@([\w$.]+)/g)) names.push(match[1]);
  return names;
}

function withoutAnnotations(header) {
  let output = "";
  for (let index = 0; index < header.length; index += 1) {
    if (header[index] !== "@") { output += header[index]; continue; }
    const annotationStart = index;
    const name = /^@[\w$.]+\s*/.exec(header.slice(index));
    if (!name) { output += header[index]; continue; }
    index += name[0].length;
    if (header[index] === "(") {
      const end = closingDelimiter(header, index, "(", ")");
      if (end < 0) return null;
      index = end + 1;
    }
    index -= 1;
    output += header.slice(annotationStart, index + 1).replace(/[^\r\n]/g, " ");
  }
  return output;
}

function resolver(code) {
  const imports = [...code.matchAll(/\bimport\s+(?!static\b)([\w.]+(?:\.\*)?)\s*;/g)].map(match => match[1]);
  return (name, allowed) => allowed.has(name) || imports.some(imported =>
    imported.endsWith(".*") ? allowed.has(`${imported.slice(0, -1)}${name}`) : imported.endsWith(`.${name}`) && allowed.has(imported));
}

// Only class-level members are inspected. Method calls, fields, anonymous classes,
// nested types and annotation arguments cannot create a constructor candidate.
function constructors(code, declaration) {
  const result = [];
  let memberStart = declaration.bodyStart + 1;
  let parentheses = 0;
  let brackets = 0;
  for (let index = memberStart; index < declaration.bodyEnd; index += 1) {
    const char = code[index];
    if (char === "(") parentheses += 1;
    else if (char === ")") parentheses -= 1;
    else if (char === "[") brackets += 1;
    else if (char === "]") brackets -= 1;
    if (parentheses !== 0 || brackets !== 0) continue;
    if (char === ";") { memberStart = index + 1; continue; }
    if (char !== "{") continue;
    const end = closingDelimiter(code, index);
    if (end < 0) break;
    const header = code.slice(memberStart, index);
    const plain = withoutAnnotations(header);
    const escapedName = declaration.name.replace(/[$]/g, "\\$");
    const match = plain && new RegExp(`^\\s*(?:(?:public|protected|private)\\s+)?(?:<[^{};]+>\\s+)?${escapedName}\\s*\\(([^]*)\\)\\s*(?:throws\\s+[\\w.,\\s]+)?\\s*$`).exec(plain);
    if (match) {
      const nameAt = plain.search(new RegExp(`${escapedName}\\s*\\(`));
      result.push({ index: memberStart + Math.max(0, nameAt), parameters: match[1].trim(),
        annotations: annotationNames(header.slice(0, nameAt)) });
    }
    memberStart = end + 1;
    index = end;
  }
  return result;
}

function springConstructorRisks(source) {
  const code = maskJava(source);
  const resolves = resolver(code);
  const risks = [];
  for (const match of code.matchAll(/\bclass\s+([\w$]+)\b[^;{}]*\{/g)) {
    const header = annotationsBefore(code, match.index);
    if (/\babstract\b/.test(header)) continue;
    const annotations = annotationNames(header);
    if (!annotations.some(name => resolves(name, COMPONENTS))) continue;
    // Generated constructors and custom/meta-annotations need compilation or a
    // container test; source-only enumeration cannot prove their effective set.
    if (annotations.some(name => resolves(name, LOMBOK_CONSTRUCTORS))) continue;
    const bodyStart = match.index + match[0].length - 1;
    const bodyEnd = closingDelimiter(code, bodyStart);
    if (bodyEnd < 0) continue;
    const candidates = constructors(code, { name: match[1], bodyStart, bodyEnd });
    if (candidates.length < 2 || candidates.some(candidate => !candidate.parameters)) continue;
    if (candidates.some(candidate => candidate.annotations.some(name => resolves(name, INJECTION)))) continue;
    risks.push({ index: match.index, className: match[1], constructors: candidates.length,
      message: `Spring 组件 ${match[1]} 声明 ${candidates.length} 个显式构造器，但没有无参构造器或明确的构造注入入口；核对生产构造器并用真实 Spring 上下文验证。Mock/new 单测不能证明容器装配，不自动选择或添加 @Autowired。` });
  }
  return risks;
}

module.exports = { springConstructorRisks };
