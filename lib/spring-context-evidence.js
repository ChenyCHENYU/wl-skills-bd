"use strict";

const { annotationsBefore, closingDelimiter, directMembers, javaArguments } = require("./java-source");

const { assertionOwner, assertionInputs, prepareTestSource } = require("./integration-test-evidence");

const NAME = "[A-Za-z_$][\\w$]*";
const CONTEXT = "org.springframework.context.annotation.AnnotationConfigApplicationContext";
const RUNNER = "org.springframework.boot.test.context.runner.ApplicationContextRunner";
const BOOT_TEST = "org.springframework.boot.test.context.SpringBootTest";
const CONTEXT_TYPES = [CONTEXT, "org.springframework.context.ApplicationContext", "org.springframework.context.ConfigurableApplicationContext"];
const INJECTIONS = ["org.springframework.beans.factory.annotation.Autowired", "javax.annotation.Resource",
  "jakarta.annotation.Resource", "javax.inject.Inject", "jakarta.inject.Inject"];
const LOCAL = new RegExp(`^(?:final\\s+)?[\\w$.]+\\s+(${NAME})\\s*=\\s*([\\s\\S]+)$`);
const LOOKUP = new RegExp(`^((?:this\\s*\\.\\s*)?${NAME})\\s*\\.\\s*getBean\\s*\\(\\s*([\\w$.]+)\\s*\\.\\s*class\\s*\\)(?:\\s*\\.\\s*${NAME}(?:\\(\\))?)*$`);
const ASSERTION = /^(?:([\w$.]+)\.)?(assertNotNull|assertSame|assertEquals|assertInstanceOf|assertTrue|assertThat)\s*\(/;
const escape = name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function positiveArguments(text, testSource, members, inherits) {
  const assertion = ASSERTION.exec(text);
  const owner = assertion && assertionOwner(testSource, members, inherits, assertion[1], assertion[2]);
  if (!owner) return [];
  const open = assertion[0].length - 1;
  const end = closingDelimiter(text, open, "(", ")");
  if (end < 0) return [];
  const args = assertionInputs(owner, assertion[2], javaArguments(text.slice(open + 1, end)));
  const chain = text.slice(end + 1).trim();
  if (assertion[2] === "assertThat") {
    if (args.length !== 1 || !/^\s*(?:\.\s*(?:as|describedAs)\s*\([^()]*\)\s*)?\.\s*(?:isNotNull|isInstanceOf|isExactlyInstanceOf|isSameAs)\s*\([^()]*\)/.test(chain)) return [];
    return args;
  }
  if (chain) return [];
  if (assertion[2] === "assertTrue") return args.flatMap(arg => {
    const comparison = /^(?:null\s*!=\s*(.+)|(.+?)\s*!=\s*null)$/s.exec(arg);
    return comparison ? [comparison[1] || comparison[2]] : [];
  });
  if (["assertSame", "assertEquals"].includes(assertion[2]) && args.includes("null")) return [];
  return args;
}

function constructs(expression, matchesType, chained = false) {
  let match = /^new\s+([\w$.]+)\s*\(/.exec(expression);
  if (!match || !matchesType(match[1])) return false;
  let end = closingDelimiter(expression, match[0].length - 1, "(", ")");
  if (end < 0) return false;
  let tail = expression.slice(end + 1).trim();
  while (tail && chained) {
    match = /^\.\s*with[A-Z]\w*\s*\(/.exec(tail);
    if (!match) return false;
    end = closingDelimiter(tail, match[0].length - 1, "(", ")");
    if (end < 0) return false;
    tail = tail.slice(end + 1).trim();
  }
  return !tail;
}

function springContextAssertions(source, className, methodName, beans) {
  const simpleClass = className.split(".").at(-1);
  const declarations = [...source.matchAll(new RegExp(`\\bclass\\s+${escape(simpleClass)}\\b[^;{}]*\\{`, "g"))];
  if (declarations.length !== 1) return new Set();
  const classOffset = declarations[0].index + declarations[0][0].length - 1;
  const classEnd = closingDelimiter(source, classOffset);
  if (classEnd < 0) return new Set();
  const classBody = source.slice(classOffset + 1, classEnd);
  const members = directMembers(classBody);
  if (!members) return new Set();
  const method = new RegExp(`\\bvoid\\s+${escape(methodName)}\\s*\\([^)]*\\)\\s*(?:throws[^{}]+)?\\{`, "g");
  const candidates = [...members.matchAll(method)];
  if (candidates.length !== 1) return new Set();
  const start = candidates[0].index + candidates[0][0].length - 1;
  const end = closingDelimiter(classBody, start);
  if (end < 0 || end - start > 65536) return new Set();
  const body = classBody.slice(start + 1, end);
  const classHeader = annotationsBefore(source, declarations[0].index);
  const contextFields = new Set();
  const runners = new Set();
  const verified = new Set();
  const assigned = name => [...body.matchAll(new RegExp(`\\b${escape(name)}\\s*=(?!=)`, "g"))].length;
  const testSource = prepareTestSource(source);
  const { resolves } = testSource;
  const inherits = /\b(?:extends|implements)\b/.test(declarations[0][0]);
  const annotations = annotationsBefore(members, candidates[0].index);
  if (![...annotations.matchAll(/@([\w$.]+)/g)].some(([, type]) => resolves(type, "org.junit.jupiter.api.Test") || resolves(type, "org.junit.Test"))) return verified;
  const newContext = expression => constructs(expression, type => resolves(type, CONTEXT));
  const newRunner = expression => constructs(expression, type => resolves(type, RUNNER), true);
  if ([...classHeader.matchAll(/@([\w$.]+)/g)].some(match => resolves(match[1], BOOT_TEST))) {
    const field = new RegExp(`@([\\w$.]+)(?:\\s*\\([^)]*\\))?\\s+(?:(?:private|public|protected|final)\\s+)*([\\w$.]+)\\s+(${NAME})\\s*;`, "g");
    for (const [, injection, type, name] of members.matchAll(field)) {
      if (!INJECTIONS.some(value => resolves(injection, value)) || !CONTEXT_TYPES.some(value => resolves(type, value)) || assigned(name)) continue;
      contextFields.add(name);
      contextFields.add(`this.${name}`);
    }
  }
  for (const [, type, name, expression] of members.matchAll(new RegExp(`(?:^|[;{}\\s])([\\w$.]+)\\s+(${NAME})\\s*=\\s*([^;{}]*);`, "g"))) {
    if (!resolves(type, RUNNER) || assigned(name) || !newRunner(expression.trim())) continue;
    runners.add(name);
    runners.add(`this.${name}`);
  }
  const testPackage = className.includes(".") ? className.slice(0, className.lastIndexOf(".")) : "";
  const imports = [...source.matchAll(/\bimport\s+([\w$.]+(?:\.\*)?)\s*;/g)].map(match => match[1]);
  function resolvedBean(type) {
    return beans.find(({ name, qualified }) => {
      if (type.includes(".")) return type === qualified;
      if (type !== name || new RegExp(`\\b(?:class|enum|interface|record)\\s+${escape(name)}\\b`).test(source)) return false;
      const explicit = imports.find(value => value.endsWith(`.${name}`));
      if (explicit) return explicit === qualified;
      return qualified === (testPackage ? `${testPackage}.${name}` : name)
        || imports.includes(qualified.slice(0, qualified.lastIndexOf(".")) + ".*");
    });
  }
  function walk(code, contexts, scopedRunners, values = new Map()) {
    function lookup(expression) {
      if (values.has(expression)) return values.get(expression);
      const call = LOOKUP.exec(expression);
      return call && contexts.has(call[1].replace(/\s+/g, "")) ? resolvedBean(call[2]) : null;
    }
    let start = 0;
    for (let cursor = 0; cursor < code.length; cursor += 1) {
      if (code[cursor] === "(") { cursor = closingDelimiter(code, cursor, "(", ")"); if (cursor < 0) return; continue; }
      if (code[cursor] === "{") {
        const header = code.slice(start, cursor).trim();
        const end = closingDelimiter(code, cursor);
        if (end < 0) return;
        const nested = code.slice(cursor + 1, end);
        const resource = /^try\s*\(([\s\S]*)\)$/.exec(header);
        const localContext = resource && LOCAL.exec(resource[1].trim());
        if (resource && !/^\s*(?:catch|finally)\b/.test(code.slice(end + 1))) {
          const names = new Set(contexts);
          if (localContext && newContext(localContext[2]) && assigned(localContext[1]) === 1) names.add(localContext[1]);
          walk(nested, names, new Set(scopedRunners), new Map(values));
        } else if (!header) walk(nested, new Set(contexts), new Set(scopedRunners), new Map(values));
        if (/\breturn\b/.test(nested)) return;
        cursor = end;
        start = end + 1;
      } else if (code[cursor] === ";") {
        const text = code.slice(start, cursor).trim();
        start = cursor + 1;
        if (/\breturn\b/.test(text)) return;
        const local = LOCAL.exec(text);
        if (local && assigned(local[1]) === 1) {
          if (newContext(local[2])) contexts.add(local[1]);
          else if (newRunner(local[2])) scopedRunners.add(local[1]);
          else {
            const bean = lookup(local[2]);
            if (bean) values.set(local[1], bean);
          }
        }
        for (const argument of positiveArguments(text, testSource, members, inherits)) {
          const bean = lookup(argument.trim());
          if (bean) verified.add(bean.qualified);
        }
        const callback = new RegExp(`^([\\s\\S]+)\\.\\s*run\\s*\\(\\s*(?:\\(\\s*)?(${NAME})(?:\\s*\\))?\\s*->\\s*\\{([\\s\\S]*)\\}\\s*\\)$`).exec(text);
        if (callback && !assigned(callback[2]) && (newRunner(callback[1]) || scopedRunners.has(callback[1].trim()))) {
          walk(callback[3], new Set([...contexts, callback[2]]), new Set(scopedRunners), new Map(values));
        }
      }
    }
  }
  walk(body, contextFields, runners);
  return verified;
}

module.exports = { springContextAssertions };
