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

function javaArguments(code) {
  const args = [];
  let start = 0;
  for (let index = 0; index < code.length; index += 1) {
    const char = code[index];
    if ("([{".includes(char)) {
      index = closingDelimiter(code, index, char, { "(": ")", "[": "]", "{": "}" }[char]);
      if (index < 0) return [];
    } else if (char === ",") {
      args.push(code.slice(start, index).trim());
      start = index + 1;
    }
  }
  args.push(code.slice(start).trim());
  return args;
}

function directMembers(body) {
  let result = "", from = 0;
  for (let cursor = 0; cursor < body.length; cursor += 1) {
    if (body[cursor] === "(") { cursor = closingDelimiter(body, cursor, "(", ")"); if (cursor < 0) return null; }
    else if (body[cursor] === "{") {
      const end = closingDelimiter(body, cursor);
      if (end < 0) return null;
      result += body.slice(from, cursor + 1) + " ".repeat(end - cursor - 1);
      from = end;
      cursor = end;
    }
  }
  return result + body.slice(from);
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
    methods.push({ name: match[3], parameters: match[4], returnType: match[2].trim(), visibility: match[1], start: match.index, bodyStart, bodyEnd,
      body: code.slice(bodyStart + 1, bodyEnd), annotations: annotationsBefore(code, match.index),
      line: code.slice(0, match.index).split("\n").length });
  }
  return { code, methods };
}

function explicitJavaSymbol(code) {
  const imports = new Set([...code.matchAll(/\bimport\s+([\w$.]+)\s*;/g)].map(match => match[1]));
  const declared = new Set([...code.matchAll(/\b(?:class|enum|interface|record)\s+([\w$]+)\b/g)].map(match => match[1]));
  return (type, qualified) => type === qualified
    || type === qualified.split(".").at(-1) && imports.has(qualified) && !declared.has(type);
}

module.exports = { annotationsBefore, closingDelimiter, directMembers, explicitJavaSymbol, javaArguments, javaMethods, maskJava };
