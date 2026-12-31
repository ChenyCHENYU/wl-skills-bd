"use strict";

const { annotationsBefore, closingDelimiter, directMembers, explicitJavaSymbol, javaArguments, maskJava } = require("./java-source");

const IDENTIFIER = "[A-Za-z_$][\\w$]*";
const PARAMETERIZED = "org.junit.jupiter.params.ParameterizedTest";
const JUNIT5 = "org.junit.jupiter.api.Assertions";
const JUNIT4 = "org.junit.Assert";
const ASSERTJ = "org.assertj.core.api.Assertions";
const TEST_ANNOTATIONS = ["org.junit.jupiter.api.Test", "org.junit.Test", PARAMETERIZED];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function assertionInputs(owner, method, args) {
  const unary = ["assertNotNull", "assertTrue", "assertFalse", "assertThat"].includes(method);
  const arity = unary ? 1 : 2;
  // JUnit 5's optional message is last. JUnit 4 puts it first, except
  // four-argument numeric comparisons, which end with a tolerance.
  if (owner !== JUNIT4 || args.length === arity) return args.slice(0, arity);
  if (unary || args.length === 4 || method === "assertThrows" || !args[0]) return args.slice(1, arity + 1);
  // With three JUnit 4 operands a variable may be a message or a tolerance.
  // An explicit numeric tolerance is unambiguous. Otherwise do not infer it.
  return /^-?(?:\d+[.\d]*|\.\d+)[fFdD]?$/.test(args[2] || "") ? args.slice(0, 2) : [];
}

function prepareTestSource(source) {
  const code = maskJava(source);
  return {
    code,
    packageName: /\bpackage\s+([\w$.]+)\s*;/.exec(code)?.[1] || "",
    resolves: explicitJavaSymbol(code),
    staticImports: new Set([...code.matchAll(/\bimport\s+static\s+([\w$.]+(?:\.\*)?)\s*;/g)].map(match => match[1])),
  };
}

function assertionOwner(source, members, inherits, owner, assert) {
  const candidates = assert === "assertThat" ? [ASSERTJ] : [JUNIT5, JUNIT4];
  if (owner) return candidates.find(qualified => source.resolves(owner, qualified));
  // A method on the test class (including an inherited one) takes priority
  // over a static import. Require a qualified call where that can happen.
  const shadows = new RegExp(`\\b${assert}\\s*\\([^{};]*\\)\\s*(?:throws[^{};]+)?\\{`);
  if (inherits || shadows.test(members)) return null;
  const resolved = candidates.filter(qualified => source.staticImports.has(`${qualified}.${assert}`) || source.staticImports.has(`${qualified}.*`));
  return resolved.length === 1 ? resolved[0] : null;
}

function observedAssertion(source, body, parameters, members, inherits) {
  const observedVariables = new Map();
  const call = new RegExp(`^(?:${IDENTIFIER}\\s*\\.\\s*)*${IDENTIFIER}\\s*\\(`);
  const inputUsed = expression => parameters.some(name => new RegExp(`\\b${escape(name)}\\b`).test(expression));
  // An alias shares its observation, distinct calls before/after mutation do not.
  const observed = expression => observedVariables.get(expression) || (call.test(expression) ? { expression } : null);
  const sameObservation = (left, right) => left === right
    || observedVariables.has(left) && observedVariables.get(left) === observedVariables.get(right);
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === "(" || char === "{") {
      const end = closingDelimiter(body, index, char, char === "(" ? ")" : "}");
      if (end < 0) return false;
      if (char === "{") {
        const block = body.slice(index, end);
        if (/\breturn\b/.test(block)) return false;
        for (const [, name] of block.matchAll(/\b([\w$]+)\s*=(?!=)/g)) observedVariables.delete(name);
        start = end + 1;
      }
      index = end;
      continue;
    }
    if (char !== ";") continue;
    const statement = body.slice(start, index).trim();
    start = index + 1;
    if (/\breturn\b/.test(statement)) return false;
    const assignment = new RegExp(`^(?:.*\\s+)?(${IDENTIFIER})\\s*=\\s*(?!=)([\\s\\S]+)$`).exec(statement);
    if (assignment) {
      const value = observed(assignment[2].trim());
      if (value) observedVariables.set(assignment[1], value);
      else observedVariables.delete(assignment[1]);
    }
    const assert = /^(?:([\w$.]+)\s*\.\s*)?(assertEquals|assertSame|assertArrayEquals|assertNotEquals|assertNotNull|assertFalse|assertTrue|assertThrows|assertThat)\s*\(/.exec(statement);
    const owner = assert && assertionOwner(source, members, inherits, assert[1], assert[2]);
    if (!owner) continue;
    const open = assert[0].length - 1;
    const end = closingDelimiter(statement, open, "(", ")");
    if (end < 0) continue;
    const args = assertionInputs(owner, assert[2], javaArguments(statement.slice(open + 1, end)));
    const tail = statement.slice(end + 1).trim();
    let expected = [];
    if (assert[2] === "assertThat") {
      const terminal = /^\.(?:isEqualTo|isNotEqualTo|isNotNull|isPresent|isTrue|isFalse|contains|hasSize)\s*\(/.exec(tail);
      if (!terminal || closingDelimiter(tail, terminal[0].length - 1, "(", ")") !== tail.length - 1) continue;
      expected = javaArguments(tail.slice(terminal[0].length, -1));
      if (expected.length === 1 && sameObservation(args[0], expected[0])) continue;
    } else if (tail) continue;
    if (["assertEquals", "assertSame", "assertArrayEquals", "assertNotEquals"].includes(assert[2]) && (args.length < 2 || sameObservation(args[0], args[1]))) continue;
    const result = assert[2] === "assertThrows"
      ? args[1] && /^(?:[\w$.]+\s*::\s*[\w$]+|\(\s*\)\s*->\s*(?:[\w$]+\.)+[\w$]+\s*\()/.test(args[1]) && args[1]
      : args.map(observed).find(Boolean)?.expression;
    if (result && (!parameters.length || inputUsed(result) || inputUsed([...args, ...expected].join(" ")))) return true;
  }
  return false;
}

function checkScenarioTest(sources, caseId) {
  // A distinct Surefire invocation of a JUnit Jupiter parameterized Java test
  // may act as separate evidence if the assertion uses a parameter.
  const test = /^([\w$.]+)#([\w$]+)(?:\([^()]*\))?(\[\d+\])?$/.exec(caseId);
  if (!test) return false;
  const [, classId, method, invocation] = test;
  const className = classId.split(".").at(-1);
  const packageName = classId.slice(0, -(className.length + 1));
  const matches = [];
  for (const source of sources) {
    if (packageName !== source.packageName) continue;
    const declaration = new RegExp(`\\bclass\\s+${escape(className)}\\b[^{};]*\\{`).exec(source.code);
    if (!declaration) continue;
    const classStart = declaration.index + declaration[0].length - 1;
    const classEnd = closingDelimiter(source.code, classStart);
    if (classEnd < 0) continue;
    const body = source.code.slice(classStart + 1, classEnd);
    const members = directMembers(body);
    if (members === null) continue;
    const signature = new RegExp(`\\bvoid\\s+${escape(method)}\\s*\\(([^{};]*)\\)\\s*(?:throws[^{};]+)?\\{`, "g");
    for (const candidate of members.matchAll(signature)) {
      const annotations = [...annotationsBefore(members, candidate.index).matchAll(/@([\w$.]+)/g)].map(item => item[1]);
      const type = TEST_ANNOTATIONS.find(qualified => annotations.some(value => source.resolves(value, qualified)));
      if (!type || Boolean(invocation) !== (type === PARAMETERIZED)) continue;
      const parameters = invocation ? javaArguments(candidate[1]).map(argument => /([\w$]+)\s*$/.exec(argument)?.[1]).filter(Boolean) : [];
      if (invocation && !parameters.length) continue;
      const start = candidate.index + candidate[0].length - 1;
      const end = closingDelimiter(body, start);
      const inherits = /\b(?:extends|implements)\b/.test(declaration[0]);
      if (start >= 0 && end > start && end - start < 65536) matches.push(observedAssertion(source, body.slice(start + 1, end), parameters, members, inherits));
    }
  }
  return matches.length === 1 && matches[0];
}

module.exports = { assertionOwner, assertionInputs, checkScenarioTest, prepareTestSource };
