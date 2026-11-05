"use strict";

const { closingDelimiter, javaMethods, maskJava } = require("./java-source");

// Inspect executable SQL arguments and their local/constant aliases. Assertion
// messages and documentation containing SQL are not execution evidence.
function executableSql(source) {
  const code = maskJava(source);
  const literals = maskJava(source, { keepStrings: true });
  const methods = javaMethods(source).methods;
  const ownerOf = index => methods.filter(item => item.bodyStart < index && item.bodyEnd > index)
    .sort((a, b) => b.bodyStart - a.bodyStart)[0];
  function argumentsAt(open, end) {
    const ranges = [];
    let nested = 0;
    let start = open + 1;
    for (let index = start; index <= end; index += 1) {
      if ("([{".includes(code[index])) nested += 1;
      else if (")]}".includes(code[index]) && index !== end) nested -= 1;
      if (index === end || code[index] === "," && nested === 0) { ranges.push([start, index]); start = index + 1; }
    }
    return ranges;
  }
  const assignments = [];
  for (const match of code.matchAll(/\b(\w+)\s*=\s*([^;]+);/g)) {
    const start = match.index + match[0].indexOf("=") + 1;
    assignments.push({ name: match[1], start, end: match.index + match[0].length - 1 });
  }
  function expand(start, end, seen = new Set(), symbols = new Set()) {
    if (seen.size > 8) return "";
    const expression = code.slice(start, end);
    const text = literals.slice(start, end);
    const parts = [];
    for (const match of text.matchAll(/"((?:\\.|[^"\\])*)"|\b([A-Za-z_]\w*)\b/g)) {
      if (match[1] !== undefined) parts.push(match[1].replace(/\\[nrt]/g, " ").replace(/\\"/g, '"'));
      else if (expression[match.index] !== " " && !seen.has(match[2])) {
        const owner = ownerOf(start);
        const candidates = assignments.filter(item => item.name === match[2] && item.start < start
          && (!ownerOf(item.start) || ownerOf(item.start) === owner));
        const value = candidates[candidates.length - 1];
        if (value) parts.push(expand(value.start, value.end, new Set([...seen, match[2]]), symbols));
        else symbols.add(match[2]);
      }
    }
    return parts.join("");
  }
  const values = [];
  const receivers = new Set(["jdbcTemplate", "namedParameterJdbcTemplate", "entityManager", "session", "statement", "stmt", "connection"]);
  for (const match of code.matchAll(/\b(?:[\w.]+\.)?(?:JdbcTemplate|NamedParameterJdbcTemplate|EntityManager|Session|Statement|PreparedStatement|Connection)\s+(\w+)\b/g)) receivers.add(match[1]);
  const sinks = new RegExp(`(?:\\b(?:${[...receivers].join("|")})\\s*\\.\\s*(?:update|execute|executeUpdate|createNativeQuery|prepareStatement|prepareCall|addBatch|batchUpdate)|@(?:[\\w.]+\\.)?(?:Delete|Update|Insert|Select))\\s*\\(`, "g");
  for (const match of code.matchAll(sinks)) {
    const start = match.index + match[0].length - 1;
    const end = closingDelimiter(code, start, "(", ")");
    if (end >= 0) {
      const ranges = argumentsAt(start, end);
      // Prepared-statement values are data, not part of the executable SQL.
      const namedValue = match[0].trim().startsWith("@")
        ? ranges.find(([from, to]) => /^\s*value\s*=/.test(code.slice(from, to))) : null;
      const range = namedValue || ranges[0];
      if (range) values.push({ index: match.index, start: namedValue ? range[0] + code.slice(...range).indexOf("=") + 1 : range[0], end: range[1] });
    }
  }
  // Prove wrappers from a parameter flowing to a JDBC/JPA sink, rather than
  // guessing that every method named update/execute accepts executable SQL.
  const wrappers = new Set();
  for (let depth = 0; depth < 4; depth += 1) {
    let added = false;
    for (const value of [...values]) {
      const method = ownerOf(value.start);
      if (!method || methods.filter(item => item.name === method.name).length !== 1) continue;
      const parameters = method.parameters.split(",").map(item => (/([A-Za-z_]\w*)\s*$/.exec(item.trim()) || [])[1]);
      const symbols = new Set();
      expand(value.start, value.end, new Set(), symbols);
      for (const [parameterIndex, parameter] of parameters.entries()) {
        const key = `${method.start}:${parameterIndex}`;
        if (!parameter || !symbols.has(parameter) || wrappers.has(key)) continue;
        wrappers.add(key); added = true;
        const calls = new RegExp(`(?<![.\\w])(?:this\\s*\\.\\s*)?${method.name}\\s*\\(`, "g");
        for (const call of code.matchAll(calls)) {
          if (methods.some(item => call.index >= item.start && call.index < item.bodyStart)) continue;
          const open = call.index + call[0].length - 1;
          const end = closingDelimiter(code, open, "(", ")");
          if (end < 0) continue;
          const ranges = argumentsAt(open, end);
          if (ranges[parameterIndex]) values.push({ index: call.index, start: ranges[parameterIndex][0], end: ranges[parameterIndex][1] });
        }
      }
    }
    if (!added) break;
  }
  return [...new Map(values.map(value => [value.index, { index: value.index, sql: expand(value.start, value.end)
    .replace(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'/g, " ") }])).values()];
}

module.exports = { executableSql };
