"use strict";

const fs = require("fs");
const path = require("path");
const { hashJson } = require("./deterministic");
const { normalizeRel, resolveWithin } = require("./manifest");

const CONFIG_REL = ".wl-skills-bd/source-documents.json";
const KINDS = new Set(["database-contract", "integration-contract", "api-contract", "ledger", "snapshot"]);

function loadSourceDocuments(root) {
  const diagnostics = [];
  const entries = new Map();
  const fail = message => diagnostics.push({ severity: "error", code: "SOURCE_DOCUMENT_CONFIG", file: CONFIG_REL, message });
  let raw;
  try {
    const file = resolveWithin(root, CONFIG_REL);
    if (!fs.existsSync(file)) return { entries, diagnostics, hash: hashJson(null) };
    if (fs.statSync(file).size > 1024 * 1024) throw new Error("文档注册超过 1MiB 上限");
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || raw.schemaVersion !== 1 || !Array.isArray(raw.documents) || raw.documents.length > 2000
      || Object.keys(raw).some(key => !["schemaVersion", "documents"].includes(key))) throw new Error("需要 schemaVersion=1 与 documents 数组（最多2000项）");
    for (const [index, entry] of raw.documents.entries()) {
      const pointer = `documents[${index}]`;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)
        || Object.keys(entry).some(key => !["path", "kind", "status", "owner", "sourceRef", "currentRef"].includes(key))
        || ["path", "owner", "sourceRef"].some(key => typeof entry[key] !== "string" || !entry[key].trim())
        || !KINDS.has(entry.kind) || !["current", "superseded"].includes(entry.status)) {
        fail(`${pointer} 必须声明合法 path/kind/status/owner/sourceRef`); continue;
      }
      const rel = normalizeRel(entry.path);
      try {
        const file = resolveWithin(root, rel);
        if (!rel.endsWith(".json") || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new Error("必须引用存在的项目内 JSON 文件");
        if (entries.has(rel)) throw new Error("同一路径重复注册");
        if (entry.status === "superseded") {
          if (typeof entry.currentRef !== "string" || !entry.currentRef.trim()) throw new Error("历史文档必须声明 currentRef");
          const current = resolveWithin(root, entry.currentRef);
          if (path.resolve(file) === path.resolve(current) || !fs.existsSync(current) || !fs.statSync(current).isFile()) throw new Error("currentRef 必须是不同且存在的当前事实源");
        } else if (entry.currentRef !== undefined) throw new Error("current 文档不能声明 currentRef");
        entries.set(rel, { ...entry, path: rel });
      } catch (error) { fail(`${pointer}: ${error.message}`); }
    }
    for (const entry of entries.values()) {
      if (entry.status === "superseded" && entries.get(normalizeRel(entry.currentRef))?.status === "superseded") {
        fail(`${entry.path}: currentRef 不能指向另一份已失效文档`);
      }
    }
  } catch (error) { fail(error.message); }
  return { entries, diagnostics, hash: hashJson(raw || null) };
}

module.exports = { CONFIG_REL, loadSourceDocuments };
