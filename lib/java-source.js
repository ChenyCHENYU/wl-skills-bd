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

// Keep the source offsets even when a parameter annotation contains braces.
function maskAnnotations(code) {
  const annotation = /@[\w$.]+/g;
  let result = "", from = 0, match;
  while ((match = annotation.exec(code))) {
    if (match[0] === "@interface") continue;
    let end = annotation.lastIndex;
    while (end < code.length && /\s/.test(code[end])) end++;
    if (code[end] === "(") {
      const close = closingDelimiter(code, end, "(", ")");
      if (close < 0) break;
      end = close + 1;
    }
    result += code.slice(from, match.index) + " ".repeat(end - match.index);
    from = annotation.lastIndex = end;
  }
  return result + code.slice(from);
}

// Same member boundaries as Java Standards. A return type is required, access
// modifiers are optional. Constructors, control flow and lambdas are not methods.
function javaMethods(source) {
  const code = maskJava(source);
  const signatures = maskAnnotations(code);
  const methods = [];
  let boundary = 0, previous = 0, line = 1;
  for (const delimiter of signatures.matchAll(/[;{}]/g)) {
    const bodyStart = delimiter.index;
    const from = boundary;
    boundary = bodyStart + 1;
    if (delimiter[0] !== "{") continue;
    const header = signatures.slice(from, bodyStart).trimStart();
    const open = header.indexOf("(");
    if (open <= 0) continue;
    const close = header.indexOf(")", open + 1);
    if (close < 0 || !/^\s*(?:\[\s*\]\s*)*(?:throws\s+[\w$.,\s]+)?$/.test(header.slice(close + 1))) continue;
    const head = header.slice(0, open).trimEnd();
    const name = head.split(/[\s>\]]/).at(-1);
    if (!/^[$_\p{ID_Start}][$\p{ID_Continue}]*$/u.test(name)) continue;
    const prefix = head.slice(0, -name.length);
    const modifiers = /^(?:(?:public|private|protected|static|final|synchronized|strictfp|default|abstract|native)\s+)*/.exec(prefix)[0];
    const returnType = prefix.slice(modifiers.length).trimEnd();
    if (!returnType || !/^[\p{ID_Continue}$.[\]<>?,\s&]+$/u.test(returnType)
      || /\b(?:return|new|throw|case|class|enum|interface|record|else|do|try|finally)\b/.test(returnType)) continue;
    const bodyEnd = closingDelimiter(code, bodyStart);
    if (bodyEnd < 0) continue;
    const start = bodyStart - header.length;
    line += code.slice(previous, start).split("\n").length - 1;
    previous = start;
    methods.push({ name, parameters: code.slice(start + open + 1, start + close), returnType,
      visibility: /\b(public|protected|private)\b/.exec(modifiers)?.[1] ?? "package-private",
      start, bodyStart, bodyEnd, body: code.slice(bodyStart + 1, bodyEnd),
      annotations: annotationsBefore(code, start), line });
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
