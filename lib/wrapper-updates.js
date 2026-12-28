"use strict";

const { closingDelimiter, javaArguments, maskJava } = require("./java-source");

// Only collect predicates on this receiver. Calls inside an argument or another
// statement cannot supply missing predicates for this update.
function chain(code, offset) {
  const call = /\s*\.\s*(\w+)\s*\(/y;
  const conditions = [];
  let end = offset;
  for (;;) {
    call.lastIndex = end;
    const next = call.exec(code);
    if (!next) break;
    const close = closingDelimiter(code, call.lastIndex - 1, "(", ")");
    if (close < 0) break;
    if (next[1] === "update") return { conditions, writes: true, end: close + 1 };
    if (next[1] === "eq") conditions.push([call.lastIndex, close]);
    end = close + 1;
  }
  return { conditions, writes: false, end };
}

// Index the actual final argument in update(wrapper) / update(entity, wrapper).
// Using the call's closing parenthesis avoids borrowing a later mapper.update.
function updateArguments(code) {
  const uses = new Map();
  for (const match of code.matchAll(/\bupdate\s*\(/g)) {
    const start = match.index + match[0].length;
    const end = closingDelimiter(code, start - 1, "(", ")");
    if (end < 0) continue;
    const args = code.slice(start, end);
    const last = javaArguments(args).at(-1);
    if (last) uses.set(start + args.lastIndexOf(last), end);
  }
  return uses;
}

function* wrapperWrites(source) {
  if (!/UpdateWrapper|lambdaUpdate/.test(source)) return;
  const code = maskJava(source);
  const argumentsByOffset = updateArguments(code);
  const starts = /\bnew\s+(?:Lambda)?UpdateWrapper\s*(?:<[^;{}()]*?>)?\s*\(|\b(?:Wrappers\s*\.\s*(?:<[\w.,\s]+>)?)?lambdaUpdate\s*\(/g;
  for (const start of code.matchAll(starts)) {
    const open = start.index + start[0].length - 1;
    const close = closingDelimiter(code, open, "(", ")");
    if (close < 0) continue;
    const initial = chain(code, close + 1);
    const end = argumentsByOffset.get(start.index);
    if (initial.writes || (end !== undefined && initial.end <= end && !code.slice(initial.end, end).trim())) {
      yield { index: start.index, conditions: initial.conditions };
      continue;
    }
    const name = /\b([a-zA-Z_]\w*)\s*=\s*$/.exec(code.slice(Math.max(0, start.index - 160), start.index))?.[1];
    if (!name) continue;
    // Local variable, bounded to its declaring block and the next assignment.
    const tokens = new RegExp("[{}]|\\b" + name + "\\b", "g");
    tokens.lastIndex = initial.end;
    const conditions = initial.conditions;
    let depth = 0, token;
    while ((token = tokens.exec(code))) {
      if (token[0] === "{") { depth++; continue; }
      if (token[0] === "}") { if (--depth < 0) break; continue; }
      if (/\.\s*$/.test(code.slice(Math.max(0, token.index - 40), token.index))) continue;
      if (/^\s*=(?!=)/.test(code.slice(tokens.lastIndex, tokens.lastIndex + 40))) break;
      const next = chain(code, tokens.lastIndex);
      const useEnd = argumentsByOffset.get(token.index);
      if (next.writes || (useEnd !== undefined && next.end <= useEnd && !code.slice(next.end, useEnd).trim())) {
        yield { index: token.index, conditions: conditions.concat(next.conditions) };
      } else if (!depth && /(?:^|[;{}])\s*$/.test(code.slice(Math.max(0, token.index - 120), token.index))) {
        conditions.push(...next.conditions);
      }
    }
  }
}

module.exports = { wrapperWrites };
