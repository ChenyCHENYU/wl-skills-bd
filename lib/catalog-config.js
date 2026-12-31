"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { hashJson } = require("./deterministic");
const { normalizeRel, resolveWithin } = require("./manifest");

const DEFAULT_CONFIG_REL = ".wl-skills-bd/catalog.config.json";
const MODULE_RE = /^[a-z][a-zA-Z0-9]*$/;
const PROJECT_RE = /^[a-z][a-z0-9-]{2,63}$/;
const DEFAULT_COMMIT_TYPES = ["feat", "fix", "perf", "refactor", "docs", "test", "style", "build", "ci", "chore", "revert"];

const MAX_COMMIT_HEADER_LENGTH = 100;

function error(pathValue, message) {
  return { path: pathValue, message };
}

function uniqueSorted(values) {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

function loadCatalogConfig(projectRootInput, configRel = DEFAULT_CONFIG_REL) {
  const projectRoot = path.resolve(projectRootInput || process.cwd());
  let file;
  try {
    file = resolveWithin(projectRoot, configRel);
  } catch (cause) {
    return { ok: false, projectRoot, configRel, errors: [error("$.config", cause.message)] };
  }
  if (!fs.existsSync(file)) {
    return {
      ok: false,
      projectRoot,
      configRel: normalizeRel(configRel),
      file,
      errors: [error("$.config", `缺少 ${normalizeRel(configRel)}；从 .wl-skills-bd/catalog.config.example.json 复制并按模块填写`) ],
    };
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (cause) {
    return { ok: false, projectRoot, configRel, file, errors: [error("$.config", `JSON 解析失败：${cause.message}`)] };
  }
  const errors = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, projectRoot, configRel, file, errors: [error("$.config", "模块目录配置必须是 JSON 对象")] };
  }
  validateBasics(raw, projectRoot, errors);
  const modules = readModules(raw, projectRoot, errors);
  const normalized = normalizedCatalog(raw, modules, errors);
  return {
    ok: errors.length === 0,
    projectRoot,
    configRel: normalizeRel(configRel),
    file,
    config: normalized,
    configHash: hashJson(normalized),
    errors,
  };
}

function validateBasics(raw, projectRoot, errors) {
  if (raw.schemaVersion !== 1) errors.push(error("$.schemaVersion", "必须为 1"));
  if (!raw.project || !PROJECT_RE.test(raw.project.id || "")) errors.push(error("$.project.id", "必须是小写稳定项目 ID"));
  if (!raw.project || typeof raw.project.name !== "string" || !raw.project.name.trim()) errors.push(error("$.project.name", "不能为空"));
  if (typeof raw.docsRoot !== "string" || !raw.docsRoot.trim()) errors.push(error("$.docsRoot", "不能为空"));
  try { resolveWithin(projectRoot, raw.docsRoot || ""); } catch (cause) { errors.push(error("$.docsRoot", cause.message)); }
  if (!raw.modules || typeof raw.modules !== "object" || Array.isArray(raw.modules) || Object.keys(raw.modules).length === 0) {
    errors.push(error("$.modules", "至少声明一个模块"));
  }
}

function list(values, location, errors) {
  if (!Array.isArray(values)) return [];
  const valid = values.filter(v => typeof v === "string" && v.trim());
  if (valid.length !== values.length) errors.push(error(location, "列表项必须是非空字符串"));
  return uniqueSorted(valid);
}

function readModules(raw, projectRoot, errors) {
  const modules = {};
  for (const [moduleId, value] of Object.entries(raw.modules || {})) {
    const location = `$.modules.${moduleId}`;
    if (!MODULE_RE.test(moduleId)) errors.push(error(location, "模块 ID 必须为 lowerCamelCase"));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      errors.push(error(location, "必须为对象"));
      continue;
    }
    modules[moduleId] = readModule({ raw, moduleId, location, projectRoot }, value, errors);
  }
  return modules;
}

function readModule({ raw, moduleId, location, projectRoot }, value, errors) {
  const strings = key => list(value[key], location + "." + key, errors);
  const contractRoots = strings("contractRoots"), sourceRoots = strings("sourceRoots");
  const upstream = strings("upstream"), downstream = strings("downstream"), owners = strings("owners");
  const moduleRoot = typeof value.root === "string" && value.root.trim() ? normalizeRel(value.root) : null;
  if (typeof value.displayName !== "string" || !value.displayName.trim()) errors.push(error(`${location}.displayName`, "不能为空"));
  if (contractRoots.length === 0) errors.push(error(`${location}.contractRoots`, "至少声明一个契约根"));
  if (owners.length === 0) errors.push(error(`${location}.owners`, "至少声明一个负责人/团队"));
  for (const [key, roots] of [["contractRoots", contractRoots], ["sourceRoots", sourceRoots]]) {
    for (const rel of roots) {
      try { resolveWithin(projectRoot, rel); } catch (cause) { errors.push(error(`${location}.${key}`, cause.message)); }
    }
  }
  if (moduleRoot) {
    try { resolveWithin(projectRoot, moduleRoot); } catch (cause) { errors.push(error(`${location}.root`, cause.message)); }
  }
  for (const linked of [...upstream, ...downstream]) {
    if (linked === moduleId) errors.push(error(location, "模块不能依赖自身"));
    else if (!Object.prototype.hasOwnProperty.call(raw.modules || {}, linked)) errors.push(error(location, `关联模块不存在：${linked}`));
  }
  return {
    displayName: String(value.displayName || moduleId).trim(),
    contractRoots,
    sourceRoots,
    upstream,
    downstream,
    owners,
    ...(moduleRoot ? { root: moduleRoot } : {}),
  };
}

function normalizedCatalog(raw, modules, errors) {
  const commit = raw.commit && typeof raw.commit === "object" ? raw.commit : {};
  const types = Array.isArray(commit.types) && commit.types.length > 0 ? list(commit.types, "$.commit.types", errors) : DEFAULT_COMMIT_TYPES;
  if (types.some((type) => !/^[a-z][a-z0-9-]{1,15}$/.test(type))) errors.push(error("$.commit.types", "存在非法 type"));
  const normalized = {
    schemaVersion: 1,
    project: { id: raw.project && raw.project.id, name: raw.project && String(raw.project.name || "").trim() },
    docsRoot: normalizeRel(typeof raw.docsRoot === "string" && raw.docsRoot || "docs/backend"),
    commit: {
      types,
      requireDetailSeparator: commit.requireDetailSeparator !== false,
      maxHeaderLength: commit.maxHeaderLength === undefined ? MAX_COMMIT_HEADER_LENGTH : commit.maxHeaderLength,
    },
    modules: Object.fromEntries(Object.keys(modules).sort().map((id) => [id, modules[id]])),
  };
  const headerLimit = normalized.commit.maxHeaderLength;
  if (!Number.isInteger(headerLimit) || headerLimit < 40 || headerLimit > MAX_COMMIT_HEADER_LENGTH) {
    errors.push(error("$.commit.maxHeaderLength", `必须为 40 到 ${MAX_COMMIT_HEADER_LENGTH} 的整数`));
  }
  return normalized;
}

module.exports = { DEFAULT_CONFIG_REL, DEFAULT_COMMIT_TYPES, MAX_COMMIT_HEADER_LENGTH, error, uniqueSorted, loadCatalogConfig };
