"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { hashBuffer, resolveWithin } = require("./manifest");
const { javaMethods } = require("./java-source");
const { SaxesParser } = require("./vendor/saxes/saxes.js");

const MAX_ANCHORS = 24;
const MAX_BYTES_PER_FILE = 512 * 1024;

// Routing can inspect the catalog configuration, never scan source or create a snapshot.
function planBusinessSources(root, activeText, targets) {
  const { loadCatalogConfig, moduleCatalogRel } = require("./project-catalog");
  const loaded = loadCatalogConfig(root);
  if (!loaded.ok) return { missing: "catalog.config.json", hint: loaded.errors[0].message };
  const { modules } = loaded.config;
  const ids = Object.keys(modules);
  const words = new Set(activeText.toLowerCase().match(/[a-z][a-z0-9]*/g));
  const explicit = activeText.match(/([a-z][\w-]*)\s*模块|模块\s*[:=]?\s*([a-z][\w-]*)/iu);
  const unknown = explicit && !ids.some(id => id.toLowerCase() === (explicit[1] || explicit[2]).toLowerCase());
  const named = ids.filter(id => words.has(id.toLowerCase()));
  const scoped = targets.filter(t => path.resolve(root, t) !== root);
  const matches = ids.filter(id => (!named.length || named.includes(id)) && scoped.every(t =>
    [...modules[id].sourceRoots, ...modules[id].contractRoots].some(dir => {
      const rel = path.relative(path.resolve(root, dir), path.resolve(root, t));
      return rel === "" || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== "..");
    })));
  if (unknown || matches.length !== 1 || named.length > 1) return {
    missing: "module", hint: "请指定一个模块 ID 或用 --target-file 指向该模块内的文件。可选模块 " + ids.slice(0, 12).join("、"),
  };
  const module = matches[0];
  if (!fs.existsSync(resolveWithin(root, moduleCatalogRel(module)))) return {
    module, missing: moduleCatalogRel(module), hint: "请先预览 wl-skills-bd catalog plan --module " + module + "，确认并刷新快照后再定位来源",
  };
  return { module, hint: "用 wls_be_context 指定 module=" + module + "、task=抽取业务文档和同一 runId 定位文件及行号。业务含义需另行确认" };
}

// Emit symbols and positions only. Source, SQL, literals and comments stay in the project.
function javaSymbols(content) {
  const { code, methods } = javaMethods(content);
  const symbols = methods.filter(method => method.visibility === "public")
    .map(({ line, name }) => ({ line, kind: "public-method", name }));
  for (const match of code.matchAll(/\b(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)\b/g)) {
    symbols.push({ line: code.slice(0, match.index).split("\n").length, kind: match[1], name: match[2] });
  }
  return symbols.sort((a, b) => a.line - b.line);
}

function mapperSymbols(content) {
  const symbols = [];
  const parser = new SaxesParser();
  let depth = 0;
  let mapper = false;
  let start = 1;
  // Saxes dispatches opentagstart after consuming the delimiter following the name.
  parser.on("opentagstart", () => { start = parser.line - (parser.column === 0 ? 1 : 0); });
  parser.on("opentag", node => {
    depth += 1;
    if (depth === 1) mapper = node.name === "mapper";
    if (mapper && depth === 2 && ["select", "insert", "update", "delete"].includes(node.name)
      && /^[a-zA-Z_$][\w$.]*$/.test(node.attributes.id || "")) {
      symbols.push({ line: start, kind: "mapper-" + node.name, name: node.attributes.id });
    }
  });
  parser.on("closetag", () => { depth -= 1; });
  parser.write(content).close();
  return symbols;
}

function businessSources(root, selection) {
  const anchors = [];
  const files = [];
  let omitted = 0;
  let unusableFiles = 0;
  const candidates = selection.files.filter(file => file.role === "target-source" && /\.(?:java|xml)$/i.test(file.rel));
  for (const file of candidates) {
    if (file.bytes > MAX_BYTES_PER_FILE) { unusableFiles += 1; continue; }
    const bytes = fs.readFileSync(resolveWithin(root, file.rel));
    if (hashBuffer(bytes) !== file.hash) throw new Error("抽取期间来源变化，请重新生成当前模块目录");
    let symbols;
    const xml = /\.xml$/i.test(file.rel);
    const content = bytes.toString("utf8");
    if (xml && !/<mapper[\s>]/u.test(content)) continue;
    try { symbols = (xml ? mapperSymbols : javaSymbols)(content); }
    catch { unusableFiles += 1; continue; }
    const bounded = symbols.filter(item => item.name.length <= 128).slice(0, MAX_ANCHORS);
    if (bounded.length) files.push({ file: file.rel, symbols: bounded });
    omitted += symbols.length;
  }
  // Give each file a first location before filling the budget with more methods.
  for (let i = 0; i < MAX_ANCHORS && anchors.length < MAX_ANCHORS; i++) {
    for (const { file, symbols } of files) {
      if (symbols[i]) anchors.push({ file, ...symbols[i] });
      if (anchors.length >= MAX_ANCHORS) break;
    }
  }
  omitted -= anchors.length;
  return {
    anchors, omitted, unusableFiles, omittedContextFiles: selection.omittedFiles,
    status: !anchors.length ? "unverified" : omitted || unusableFiles || selection.omittedFiles ? "partial" : "located",
    semanticReview: "unverified",
    next: "按文件和行号核对接口、业务语义与状态变更。未读取的范围和推断不能当作已确认事实。",
  };
}

function formatSources(sources) {
  if (!sources) return "";
  return ["", "业务说明来源（当前模块，语义待确认）", ...sources.anchors.map(item =>
    item.file + ":" + item.line + "  " + item.kind + " " + item.name),
    "未列出的符号 " + sources.omitted + "，无法读取的文件 " + sources.unusableFiles + "，预算外文件 " + sources.omittedContextFiles,
    sources.next].join("\n");
}

module.exports = { businessSources, formatSources, planBusinessSources };
