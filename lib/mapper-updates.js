"use strict";

const { annotationsBefore, closingDelimiter, explicitJavaSymbol } = require("./java-source");

// An update can legitimately be a no-op. Limit this advisory to a single
// direct update followed by a normal return, and resolve the real Mapper.
const UPDATE = /^update(?:[A-Z0-9_]\w*)?$/;
const MULTI_OR_OPTIONAL = /(?:All|Many|Bulk|Batch|Optional|BestEffort|IfPresent|IfExists)(?:[A-Z0-9_]|$)/;
const SINGLE_TYPE = /\b(?:class|interface|record|enum)\s+\w+/g;

function mapperTarget(index, file, method, receiver, accessor) {
  if (!accessor) {
    if (new RegExp("\\b" + receiver + "\\s*(?:,|$)").test(method.parameters)) return null;
    return index.resolve(file, file.fields.get(receiver));
  }
  // A common handler exposes a protected accessor inherited by each consumer.
  // Do not infer its return type from a similarly named field or sibling file.
  let owner = file;
  let getters = owner.methods.filter(item => item.name === receiver);
  if (!getters.length) {
    const base = /\bclass\s+\w+\s+extends\s+([\w.]+)/.exec(file.code)?.[1];
    owner = index.resolve(file, base);
    if (!owner || owner.code.match(SINGLE_TYPE)?.length !== 1) return null;
    getters = owner.methods.filter(item => item.name === receiver && item.visibility !== "private");
  }
  if (getters.length !== 1 || getters[0].parameters.trim()) return null;
  return index.resolve(owner, getters[0].returnType);
}

function rowCountMethod(file, name) {
  if (!file || file.code.match(SINGLE_TYPE)?.length !== 1) return false;
  const type = /\binterface\s+\w+/.exec(file.code);
  if (!type) return false;
  const annotation = /@([\w.]*Mapper)\b/.exec(annotationsBefore(file.code, type.index));
  if (!annotation || !explicitJavaSymbol(file.code)(annotation[1], "org.apache.ibatis.annotations.Mapper")) return false;
  const declarations = [...file.code.matchAll(new RegExp("\\b" + name + "\\s*\\(", "g"))];
  if (declarations.length !== 1) return false;
  const declaration = declarations[0];
  const prefix = annotationsBefore(file.code, declaration.index);
  if (!/\b(?:int|long|Integer|Long)\s*$/.test(prefix) || /@(?:[\w.]+\.)?(?:Select|SelectProvider|Flush)\b/.test(prefix)) return false;
  const start = declaration.index + declaration[0].length - 1;
  const end = closingDelimiter(file.code, start, "(", ")");
  return end > start && /^\s*;/.test(file.code.slice(end + 1))
    && !/\b(?:List|Collection|Iterable|Set)\b|\[\s*\]|\.\.\./.test(file.code.slice(start, end));
}

function* discardedMapperUpdates(index, rel) {
  const file = index.files.get(rel);
  if (!file || !file.code.includes("update") || file.code.match(SINGLE_TYPE)?.length !== 1) return;
  for (const method of file.methods) {
    if (!UPDATE.test(method.name) || MULTI_OR_OPTIONAL.test(method.name)) continue;
    const call = /^(\s*)(?:this\s*\.\s*)?(\w+)\s*(\(\s*\))?\s*\.\s*(\w+)\s*\(/.exec(method.body);
    if (!call || !UPDATE.test(call[4]) || MULTI_OR_OPTIONAL.test(call[4])) continue;
    const end = closingDelimiter(method.body, call[0].length - 1, "(", ")");
    const tail = method.body.slice(end + 1);
    const normal = method.returnType === "void" && /^\s*;\s*(?:return\s*;\s*)?$/.test(tail);
    const success = /^(?:boolean|Boolean)$/.test(method.returnType) && /^\s*;\s*return\s+true\s*;\s*$/.test(tail);
    if (!normal && !success) continue;
    const mapper = mapperTarget(index, file, method, call[2], call[3]);
    if (!rowCountMethod(mapper, call[4])) continue;
    yield { index: method.bodyStart + 1 + call[1].length,
      message: method.name + "() 忽略 " + mapper.name + "." + call[4] + "() 返回的影响行数，零行也会正常返回。核对业务键、版本和零行语义，必须命中时校验行数并补零行失败用例，允许幂等跳过时验证实际状态。" };
  }
}

module.exports = { discardedMapperUpdates };
