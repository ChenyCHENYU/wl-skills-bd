"use strict";

const { annotationsBefore, closingDelimiter, javaMethods } = require("./java-source");

const MAX_DEPTH = 4;
const MAX_VISITS = 128;
const REMOTE_TYPES = /^(?:RocketMQTemplate|KafkaTemplate|AmqpTemplate|RabbitTemplate|RestTemplate|WebClient|HttpClient|CloseableHttpClient)$/;
const LEGACY_RECEIVERS = /^(?:rocketMQTemplate|kafkaTemplate|amqpTemplate|rabbitTemplate|HttpUtil)$/;

function transactional(annotations) {
  return /@(?:[\w.]+\.)?Transactional\b/.test(annotations)
    && !/propagation\s*=\s*(?:[\w.]+\.)?(?:NOT_SUPPORTED|NEVER)\b/.test(annotations);
}

function suspended(annotations) {
  return /@(?:[\w.]+\.)?Transactional\s*\([^)]*propagation\s*=\s*(?:[\w.]+\.)?NOT_SUPPORTED\b/.test(annotations);
}

function rejectsTransaction(annotations) {
  return /@(?:[\w.]+\.)?Transactional\s*\([^)]*propagation\s*=\s*(?:[\w.]+\.)?NEVER\b/.test(annotations);
}

function describe(rel, source) {
  const parsed = javaMethods(source);
  const type = /\b(class|interface)\s+(\w+)/.exec(parsed.code);
  const fields = new Map();
  // Package-visible @Resource fields are common in the adopted projects. Only
  // inspect the outer type's field scope; locals must not become dependencies.
  let braceDepth = 0;
  let scannedTo = 0;
  for (const match of parsed.code.matchAll(/\b(?:(?:private|protected|public|static|final|transient|volatile)\s+)*([\w$.]+)(?:<[^;={}]+>)?\s+(\w+)\s*(?=[;=])/g)) {
    for (; scannedTo < match.index; scannedTo += 1) {
      if (parsed.code[scannedTo] === "{") braceDepth += 1;
      else if (parsed.code[scannedTo] === "}") braceDepth -= 1;
    }
    if (braceDepth === 1) fields.set(match[2], match[1]);
  }
  const methods = parsed.methods.filter(method => !parsed.methods.some(outer => outer !== method
    && method.start > outer.bodyStart && method.start < outer.bodyEnd));
  return { ...parsed, methods, rel, fields, name: type ? type[2] : null,
    packageName: (/\bpackage\s+([\w.]+)\s*;/.exec(parsed.code) || [])[1] || "",
    imports: [...parsed.code.matchAll(/\bimport\s+([\w.]+)\s*;/g)].map(match => match[1]),
    remote: Boolean(type && /@(?:[\w.]+\.)?FeignClient\b/.test(annotationsBefore(parsed.code, type.index))),
    classTransactional: Boolean(type && transactional(annotationsBefore(parsed.code, type.index))),
    classSuspended: Boolean(type && suspended(annotationsBefore(parsed.code, type.index))),
    classRejectsTransaction: Boolean(type && rejectsTransaction(annotationsBefore(parsed.code, type.index))) };
}

function synchronousBody(file, method) {
  let body = file.code.slice(method.bodyStart + 1, method.bodyEnd);
  // Only Spring's registered afterCommit callback is exempt; an arbitrary method
  // called afterCommit is not proof that execution happens after the transaction.
  const registration = /\bTransactionSynchronizationManager\s*\.\s*registerSynchronization\s*\(/g;
  let match;
  while ((match = registration.exec(body)) !== null) {
    const end = closingDelimiter(body, registration.lastIndex - 1, "(", ")");
    if (end < 0) continue;
    const segment = body.slice(registration.lastIndex, end);
    for (const callback of javaMethods(segment).methods.filter(item => item.name === "afterCommit")) {
      const start = registration.lastIndex + callback.start;
      const stop = registration.lastIndex + callback.bodyEnd + 1;
      body = body.slice(0, start) + body.slice(start, stop).replace(/[^\r\n]/g, " ") + body.slice(stop);
    }
  }
  return body;
}

function createJavaTypeIndex(contents) {
  const files = new Map([...contents].filter(([rel]) => rel.endsWith(".java") && !/(?:^|\/)src\/test\//.test(rel))
    .map(([rel, source]) => [rel, describe(rel, source)]));
  const qualified = new Map();
  for (const file of files.values()) {
    const key = `${file.packageName}.${file.name}`;
    const values = qualified.get(key) || [];
    values.push(file); qualified.set(key, values);
  }
  function resolve(file, type) {
    if (!type) return null;
    const imported = file.imports.find(item => item.endsWith(`.${type}`));
    const key = type.includes(".") ? type : imported || `${file.packageName}.${type}`;
    const candidates = qualified.get(key) || [];
    return candidates.length === 1 ? candidates[0] : null;
  }
  return { files, resolve };
}

function createTransactionIndex(contents) {
  const { files, resolve } = createJavaTypeIndex(contents);
  const callCache = new Map();
  function calls(file, method) {
    if (callCache.has(method)) return callCache.get(method);
    const body = synchronousBody(file, method);
    const result = [];
    const variables = new Map(file.fields);
    for (const match of `${method.parameters},${body}`.matchAll(/\b([\w$.]+)(?:<[^;={}]+>)?\s+(\w+)\s*(?=[=;,)])/g)) variables.set(match[2], match[1]);
    const configurationOnly = name => /^(?:set[A-Z]\w*|getClass|equals|hashCode|toString|builder|mutate)$/.test(name);
    for (const match of body.matchAll(/\bnew\s+([\w$.]+)\s*\([^;{}]*?\)\s*\.\s*(\w+)\s*\(/g)) {
      if (REMOTE_TYPES.test(match[1].split(".").pop()) && !configurationOnly(match[2])) result.push({ remote: `${match[1]}.${match[2]}`, target: null });
    }
    for (const match of body.matchAll(/\b(?:(this)\s*\.\s*)?(?:(\w+)\s*\.\s*)?(\w+)\s*\(/g)) {
      const receiver = match[2];
      const name = match[3];
      if (["if", "for", "while", "switch", "catch", "synchronized", "new", "super"].includes(name)) continue;
      const type = receiver && variables.get(receiver);
      const target = receiver && receiver !== "this" ? resolve(file, type) : file;
      const transport = receiver && (LEGACY_RECEIVERS.test(receiver)
        || REMOTE_TYPES.test(String(type || "").split(".").pop()) && !configurationOnly(name)
        || /^(?:StringRedisTemplate|stringRedisTemplate)$/.test(receiver) && name === "convertAndSend"
        || type === "StringRedisTemplate" && name === "convertAndSend"
        || target && target.remote);
      if (transport) result.push({ remote: `${receiver}.${name}`, target: null });
      else if (target) {
        // Overload ambiguity must not silently select a different implementation.
        const candidates = target.methods.filter(item => item.name === name);
        if (candidates.length === 1) result.push({ target, method: candidates[0] });
        else if (type) result.push({ unresolved: `${receiver}.${name}` });
      } else if (type) result.push({ unresolved: `${receiver}.${name}` });
    }
    callCache.set(method, result);
    return result;
  }
  const stats = { mode: "bounded-static", maxDepth: MAX_DEPTH, maxVisits: MAX_VISITS, inspectedEntries: 0, limitedEntries: 0, unresolvedEntries: 0,
    limitations: ["仅解析当前扫描范围中的明确类型、字段和非重载委托；反射、外部jar、动态代理和缺失源码不作为已验证"] };
  function inspect(file, entry) {
    const hits = new Set();
    const suspendedHits = new Set();
    const unresolved = new Set();
    const seen = new Set();
    let limited = false;
    function visit(current, method, depth, trail, outerSuspended = false, activeTransaction = true) {
      const key = `${current.rel}:${method.start}:${outerSuspended}:${activeTransaction}`;
      if (seen.has(key)) return;
      if (depth > MAX_DEPTH || seen.size >= MAX_VISITS) { limited = true; return; }
      seen.add(key);
      for (const call of calls(current, method)) {
        if (call.remote) {
          const hit = [...trail, call.remote].join(" → ");
          hits.add(hit);
          if (outerSuspended) suspendedHits.add(hit);
        }
        else if (call.unresolved) unresolved.add(call.unresolved);
        else {
          const proxyBoundary = current !== call.target && call.method.visibility === "public";
          const ownAnnotation = /@(?:[\w.]+\.)?Transactional\b/.test(call.method.annotations);
          const rejects = rejectsTransaction(call.method.annotations)
            || call.target.classRejectsTransaction && !ownAnnotation;
          // NEVER rejects an active transaction at a real proxy boundary. It is
          // not a suspension escape, and self-invocation does not activate it.
          if (proxyBoundary && rejects && activeTransaction) continue;
          const suspends = proxyBoundary && (suspended(call.method.annotations)
            || call.target.classSuspended && !ownAnnotation);
          const startsTransaction = proxyBoundary && (transactional(call.method.annotations)
            || call.target.classTransactional && !ownAnnotation);
          visit(call.target, call.method, depth + 1,
            [...trail, call.method.name], outerSuspended || suspends,
            suspends ? false : startsTransaction || activeTransaction);
        }
      }
    }
    visit(file, entry, 0, [entry.name]);
    return { hits: [...hits].sort(), suspendedHits: [...suspendedHits].sort(), unresolved: [...unresolved].sort(), limited };
  }
  return {
    files, resolve, stats,
    inspectMethod(rel, name) {
      const file = files.get(rel);
      const candidates = file && file.methods.filter(method => method.name === name);
      return candidates?.length === 1 ? inspect(file, candidates[0]) : { hits: [], unresolved: [], limited: false };
    },
    check(rel) {
      const file = files.get(rel);
      if (!file) return [];
      const result = [];
      for (const method of file.methods) {
        const ownAnnotation = /@(?:[\w.]+\.)?Transactional\b/.test(method.annotations);
        if (method.visibility !== "public" || !(ownAnnotation ? transactional(method.annotations) : file.classTransactional)) continue;
        const value = inspect(file, method);
        stats.inspectedEntries += 1;
        if (value.limited) stats.limitedEntries += 1;
        if (value.unresolved.length) stats.unresolvedEntries += 1;
        if (value.hits.length || value.limited) result.push({ ...value, name: method.name, line: method.line });
      }
      return result;
    },
    hasTransactionalDelegate(rel, name) {
      const file = files.get(rel);
      const entry = file && file.methods.filter(item => item.name === name);
      if (!entry || entry.length !== 1) return false;
      const body = entry[0].body.trim();
      if (!/^(?:return\s+)?\w+\s*\.\s*\w+\s*\([^;{}]*\)\s*;\s*$/.test(body)) return false;
      const targets = calls(file, entry[0]);
      return targets.length === 1 && targets[0].target
        && (targets[0].target.classTransactional || transactional(targets[0].method.annotations));
    },
  };
}

module.exports = { createJavaTypeIndex, createTransactionIndex };
