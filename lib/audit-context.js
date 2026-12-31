"use strict";

// External audit projects own their runtime, contracts and quality commands.
// Read declarations only. Never load or execute a project's scripts.
const fs = require("node:fs");
const path = require("node:path");
const { SaxesParser } = require("./vendor/saxes/saxes.js");
const { resolveWithin } = require("./manifest");
const { readProfile, isAuditProfile } = require("./project-policy");

function read(root, rel) {
  const file = resolveWithin(root, rel);
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error("unsupported metadata");
  return fs.readFileSync(file, "utf8");
}

// Only direct declarations count. Ignore comments, inactive Maven profiles,
// plugin properties and unrelated modules. Unresolved versions stay unknown.
function pom(root, rel) {
  const parser = new SaxesParser({ xmlns: true });
  const stack = [], values = new Map();
  parser.on("doctype", () => { throw new Error("unsupported POM"); });
  parser.on("opentag", tag => {
    if (stack.length > 100 || !["", "http://maven.apache.org/POM/4.0.0"].includes(tag.uri)) throw new Error("unsupported XML");
    stack.push({ name: tag.local, text: "" });
  });
  parser.on("text", text => { if (stack.length) stack.at(-1).text += text; });
  parser.on("closetag", () => {
    const key = stack.map(node => node.name).join("/");
    const value = stack.pop().text.trim();
    if (/^project\/(?:properties|parent)\/[^/]+$|^project\/(?:artifactId|groupId|version)$/.test(key)) {
      if (values.has(key)) throw new Error("ambiguous declaration");
      values.set(key, value);
    }
  });
  parser.write(read(root, rel)).close();
  return key => values.get("project/" + key);
}

function versions(root, profile) {
  const facts = {}, inputs = [];
  for (const [key, declared] of [["java", profile.java], ["springBoot", profile.springBootMajor]]) {
    if (Number.isInteger(declared)) facts[key] = { declared, status: "unverified" };
  }
  let current;
  try { current = pom(root, "pom.xml"); } catch { return { facts, inputs }; }
  inputs.push("pom.xml");
  const local = current("parent/relativePath");
  let parent;
  if (local) {
    try {
      let rel = local;
      if (fs.statSync(resolveWithin(root, rel)).isDirectory()) rel = path.posix.join(rel, "pom.xml");
      const source = pom(root, rel);
      if (["groupId", "artifactId", "version"].every(key => source(key) && source(key) === current("parent/" + key))) {
        parent = source;
        inputs.push(rel);
      }
    } catch { /* Remote or unresolvable parent. Do not search other projects. */ }
  }
  const prop = key => current("properties/" + key) ?? parent?.("properties/" + key);
  const bootParent = parent || current;
  const boot = bootParent("parent/groupId") === "org.springframework.boot" && bootParent("parent/artifactId") === "spring-boot-starter-parent"
    ? bootParent("parent/version") : prop("spring-boot.version");
  for (const [key, fact] of Object.entries(facts)) {
    const value = key === "java" ? prop("java.version") : boot;
    const major = /^(\d+)(?:[.-][a-zA-Z0-9.-]+)?$/.exec(key === "java" && value === "1.8" ? "8" : value || "");
    if (major) facts[key] = { declared: fact.declared, observed: value, status: Number(major[1]) === fact.declared ? "consistent" : "drift" };
  }
  return { facts, inputs };
}

function auditContext(root, profile, { projectGate = true } = {}) {
  if (!isAuditProfile(profile) || profile.jh4jCloud) return null;
  const { facts, inputs } = versions(root, profile);
  const response = profile.response;
  const review = { profile: profile.id, facts, inputs, mode: "audit-only", authorization: "unverified" };
  const hints = ["仅审计，按项目契约实现"];
  for (const [key, value] of Object.entries(facts)) {
    if (value.status === "drift") hints.push(`${key === "java" ? "Java" : "Boot"} 预设 ${value.declared} 与 POM ${value.observed} 不同`);
  }
  if (Number.isInteger(response?.successCode)) hints.push("成功码 " + response.successCode);
  if (typeof response?.pageRecordsPath === "string" && response.pageRecordsPath.length <= 80 && /^\w+(?:\.\w+)+$/.test(response.pageRecordsPath)) hints.push("分页 " + response.pageRecordsPath);
  const exists = rel => {
    try { return fs.statSync(resolveWithin(root, rel)).isFile(); } catch { return false; }
  };
  review.references = ["AGENTS.md", "docs/api-contract.md"].filter(exists);
  // Bind Robot's existing adapter only with both an explicit project profile
  // and the actual project command. A directory name or annotation never opts in.
  if (projectGate && /^robot-boot\d+-audit$/.test(profile.id)) {
    const command = "scripts/check_backend_rules.mjs";
    const policy = "scripts/tooling/robot_policy.mjs";
    let scripts;
    try { scripts = JSON.parse(read(root, "package.json")).scripts; } catch { /* absent */ }
    if (scripts?.["check:bd"] === "node " + command && exists(command) && exists(policy)) {
      review.gate = { command: "bun run check:bd", status: "unverified",
        checks: ["RBD_AUTHORIZATION", "RBD_PUBLIC_PATHS", "RBD_INNER_TRUST", "RBD_PAGE_QUERY", "RBD_HTTP_CONTRACTS",
          "RBD_TENANT", "RBD_SOFT_DELETE", "RBD_EXACT_NATIVE_SEMANTIC_REVIEW", "RBD_INPUT_SCOPE"] };
      review.references.push(policy);
      inputs.push(command, policy);
      // Older project adapters include locally generated receipts in their
      // own before/after input digest. Flag the known literal exclusion list.
      try {
        const source = read(root, policy);
        if (source.includes("function inputInventory(") && source.includes(".wl-skills-bd/runs")
            && !source.includes(".wl-skills/state/")) {
          review.gate.inventoryHint = "核对 inputInventory 排除项，旧脚本可能把 .wl-skills/state/bd/runs 计入输入";
          hints.push(review.gate.inventoryHint);
        }
      } catch { /* Only the project adapter can establish a stable input scope. */ }
      if (exists("scripts/verify.sh") && exists("scripts/verification_summary.py") && exists("scripts/check_java_quality.py")) {
        review.build = { command: "scripts/verify.sh", status: "unverified" };
        inputs.push(review.build.command, "scripts/verification_summary.py", "scripts/check_java_quality.py");
      }
      review.envelope = robotEnvelope(root, response, inputs);
      if (review.envelope.status !== "consistent") hints.push("响应声明待核对 contracts/system");
      hints.push("Sa-Token 权限与响应待 check:bd 核验");
    }
  }
  review.summary = hints.join("，");
  return review;
}

// Only compare declared envelope fields. The project gate remains the sole
// source for handler/permission matching and semantic review.
function robotEnvelope(root, response, inputs) {
  const files = [], conflicts = [], httpFiles = [];
  try {
    const dir = "contracts/system";
    const names = fs.readdirSync(resolveWithin(root, dir)).filter(name => name.endsWith(".json")).sort();
    if (names.length > 64) return { status: "unverified" };
    for (const name of names) {
      const rel = dir + "/" + name;
      inputs.push(rel);
      const contract = JSON.parse(read(root, rel));
      if (contract.schemaVersion !== 1) return { status: "unverified" };
      if (contract.routes && typeof contract.routes === "object" && Object.keys(contract.routes).length) httpFiles.push(rel);
      if (!contract.envelope) continue;
      files.push(rel);
      const { successCode, pageFields } = contract.envelope;
      if (!Number.isInteger(successCode) || !Array.isArray(pageFields)) return { status: "unverified" };
      if (response?.successCode !== successCode || response?.pageRecordsPath !== "data." + pageFields[0]
          || response?.pageTotalPath !== "data." + pageFields[1]) conflicts.push(rel);
    }
  } catch { return { status: "unverified" }; }
  return { files, conflicts, httpFiles, status: conflicts.length ? "drift" : files.length ? "consistent" : "unverified" };
}

function forTask(root, task, activeText = "") {
  if (!task?.rules?.length || !fs.existsSync(path.join(root, ".wl-skills-bd/config.json"))) return null;
  const profile = readProfile(root).profile;
  // Targeted fixes don't generally select B1. Include the project adapter for
  // an actual API/permission repair, but not a generic bug or an excluded clause.
  const pageRequest = /分页|翻页|pageSize/iu.test(activeText);
  const readback = task.readbackStep;
  const apiFix = task.id === "fix-bug" && (pageRequest || readback || /权限|鉴权|授权|Sa-?Token|接口(?:契约|响应)|返回码|响应码/iu.test(activeText));
  const projectGate = task.rules.includes("B1") || task.tools.includes("codegen") || apiFix;
  const context = auditContext(root, profile, { projectGate });
  if (!context) return null;
  // A focused diagnosis keeps its own instructions and does not implicitly
  // expand to a full authorization or delivery gate.
  if (!context.gate && task.mode === "readonly" && task.tools.length === 1 && task.tools[0] === "validate") {
    return { context, task: { ...task, standards: [], skills: ["convention-audit-be"] } };
  }
  const gate = context.gate;
  const pageHint = pageRequest && context.envelope?.status === "consistent"
    ? " 若有同一笔分页请求和响应，用 contract.validateHttpExchange 离线核对，保留脱敏差异。"
    : "";
  const steps = [
    "1. " + context.summary,
    "2. validate <目标> --run-id <runId> 保留原始规则结果。" + (gate || task.rules.includes("B1") ? "B1 仅检查 Spring 注解，授权需按项目策略核实。" : ""),
    gate ? "3. 核对脚本后将 WL_TASK_RUN_ID 设为本次 runId，运行 " + gate.command + "，核对公开、本人、内部接口和 contracts/system 下的权限及响应。" + pageHint
      : "3. 按项目已有检查核对相关业务约束与接口契约。",
    context.build ? "4. 审核后按项目约定运行 scripts/verify.sh，用相同 runId 查询 status 核对本次报告。运行授权另验。"
      : "4. 按工程约定执行真实构建和行为测试。静态检查无法证明运行授权有效。",
  ];
  if (readback && context.envelope?.status === "consistent") steps.push("5. " + readback);
  else if (readback) steps.push("5. 先补齐并核对本项目的响应契约，再通过 troubleshoot --readback <项目内脱敏记录.json> --run-id <id> 离线验证，未确认前不重发请求。");
  return { context, task: { ...task, mode: "readonly", requiresContract: false, steps,
    name: task.name + "（项目审计）", skills: ["convention-audit-be"], standards: [], javaGates: [],
    tools: ["doctor", "validate", ...task.tools.filter(tool => tool === "troubleshoot")],
    evidenceChecks: [...(task.evidenceChecks || []), ...(gate?.checks || [])] } };
}

module.exports = { auditContext, forTask };
