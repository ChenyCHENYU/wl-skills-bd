"use strict";

// Preserve offsets while separating executable tokens from comments and literals.
// This is a bounded source scanner, not a Java compiler or a symbol solver.
function maskJava(source, options = {}) {
  const keepStrings = options.keepStrings === true;
  let result = "";
  let state = "code";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const next = source[index + 1];
    const blank = char === "\n" || char === "\r" ? char : " ";
    if (state === "code") {
      if (char === "/" && (next === "/" || next === "*")) {
        state = next === "/" ? "line" : "block";
        result += "  "; index += 1;
      } else if (char === '"' || char === "'") {
        state = char === '"' ? "string" : "char";
        result += keepStrings ? char : blank;
      } else result += char;
    } else if (state === "line") {
      result += blank;
      if (char === "\n") state = "code";
    } else if (state === "block") {
      result += blank;
      if (char === "*" && next === "/") { result += " "; index += 1; state = "code"; }
    } else {
      result += keepStrings ? char : blank;
      if (char === "\\" && next !== undefined) {
        result += keepStrings ? next : next === "\n" ? "\n" : " "; index += 1;
      } else if (char === (state === "string" ? '"' : "'")) state = "code";
    }
  }
  return result;
}

function closingDelimiter(code, start, open = "{", close = "}") {
  let depth = 0;
  for (let index = start; index < code.length; index += 1) {
    if (code[index] === open) depth += 1;
    else if (code[index] === close && --depth === 0) return index;
  }
  return -1;
}

function annotationsBefore(code, start) {
  let parentheses = 0;
  for (let index = start - 1; index >= 0; index -= 1) {
    if (code[index] === ")") parentheses += 1;
    else if (code[index] === "(") parentheses -= 1;
    else if (parentheses === 0 && /[;{}]/.test(code[index])) return code.slice(index + 1, start);
  }
  return code.slice(0, start);
}

function javaMethods(source) {
  const code = maskJava(source);
  const methods = [];
  const declaration = /\b(public|protected|private)\s+(?:(?:static|final|synchronized|abstract|default|native)\s+)*([\w$.[\]<>?, \t]+?)\s+(\w+)\s*\(([^{};]*?)\)\s*(?:throws\s+[\w.,\s]+)?\s*\{/g;
  let match;
  while ((match = declaration.exec(code)) !== null) {
    const bodyStart = declaration.lastIndex - 1;
    const bodyEnd = closingDelimiter(code, bodyStart);
    if (bodyEnd < 0) continue;
    methods.push({ name: match[3], parameters: match[4], visibility: match[1], start: match.index, bodyStart, bodyEnd,
      body: code.slice(bodyStart + 1, bodyEnd), annotations: annotationsBefore(code, match.index),
      line: code.slice(0, match.index).split("\n").length });
  }
  return { code, methods };
}

module.exports = { annotationsBefore, closingDelimiter, javaMethods, maskJava };
