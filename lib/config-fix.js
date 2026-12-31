"use strict";

const fs = require("fs");
const path = require("path");
const { listConfigFiles, scanPlaintextSecrets } = require("./config-layering");
const { hashJson } = require("./deterministic");
const { hashBuffer } = require("./manifest");
const { applyVerifiedEdits } = require("./file-transaction");
const { guardResult } = require("./write-guard");

const PLACEHOLDER_MAP = {
  "password": "PASSWORD",
  "passwd": "PASSWORD",
  "pwd": "PASSWORD",
  "nacos.password": "NACOS_PASSWORD",
  "db.password": "DB_PASSWORD",
  "datasource.password": "DB_PASSWORD",
  "redis.password": "REDIS_PASSWORD",
  "datasource.druid.password": "DB_PASSWORD",
  "datasource.dynamic.datasource.master.password": "DB_PASSWORD",
  "datasource.dynamic.datasource.slave.password": "DB_PASSWORD",
  "redis.host": "REDIS_HOST",
  "redis.port": "REDIS_PORT",
  "redis.password": "REDIS_PASSWORD",
  "datasource.url": "DB_URL",
  "datasource.username": "DB_USERNAME",
  "datasource.druid.username": "DB_USERNAME",
  "datasource.password": "DB_PASSWORD",
};

function buildFixPlan(root, options = {}) {
  const projectRoot = path.resolve(root);
  let issues;
  try { issues = scanPlaintextSecrets(listConfigFiles(projectRoot, { strict: true }), { strict: true }); }
  catch {
    return { ok: false, reason: "config-scan-incomplete", actions: [], summary: { fixed: 0, total: 0 } };
  }
  if (issues.length === 0) {
    const planHash = hashJson({ schemaVersion: 1, actions: [] });
    return { ok: true, projectRoot, actions: [], summary: { fixed: 0, total: 0 }, reason: "no-issues", planHash };
  }
  const actions = [];
  const fileGroups = new Map();
  for (const issue of issues) {
    if (!fileGroups.has(issue.file)) fileGroups.set(issue.file, []);
    fileGroups.get(issue.file).push(issue);
  }
  for (const [file, fileIssues] of fileGroups) {
    const abs = path.join(projectRoot, file);
    if (!fs.existsSync(abs)) continue;
    const original = fs.readFileSync(abs, "utf8");
    let modified = original;
    let fixed = 0;
    for (const issue of fileIssues) {
      const placeholder = guessPlaceholder(issue.key, issue.value);
      // 替换该行：用 key 最后一段 + 明文值 匹配（YAML 实际行的 key 是缩进后的最后一段）
      const keySegment = issue.key.split(".").pop();
      const lineRegex = new RegExp(`^(\\s*[^#\\n]*?\\b${escapeRegex(keySegment)}\\s*:\\s*)${escapeRegex(issue.value)}(\\s*(?:#.*)?)$`, "m");
      const before = modified;
      modified = modified.replace(lineRegex, `$1\${${placeholder}}$2`);
      if (modified !== before) fixed += 1;
    }
    if (modified !== original) {
      actions.push({
        kind: "fix-secret",
        file,
        rel: file,
        action: "update",
        fixed,
        total: fileIssues.length,
        originalHash: hashJson(original),
        beforeHash: hashBuffer(Buffer.from(original)),
        afterHash: hashBuffer(Buffer.from(modified)),
        content: modified,
      });
    }
  }
  const planHash = hashJson({
    schemaVersion: 1,
    ownershipHash: require("./change-readiness").ownershipFingerprint(projectRoot, actions.map(action => action.rel)),
    actions: actions.map((action) => ({ rel: action.rel, originalHash: action.originalHash, contentHash: hashJson(action.content) })),
  });
  return {
    ok: true,
    projectRoot,
    actions,
    summary: { fixed: actions.reduce((a, x) => a + x.fixed, 0), total: issues.length },
    ownership: require("./change-readiness").checkOwnership(projectRoot, actions.map(action => action.rel)),
    planHash,
  };
}

function guessPlaceholder(keyPath, value) {
  const lower = keyPath.toLowerCase();
  // 直接匹配
  if (PLACEHOLDER_MAP[lower]) return PLACEHOLDER_MAP[lower];
  // 模糊匹配
  if (/nacos.*password/i.test(keyPath)) return "NACOS_PASSWORD";
  if (/(datasource|db).*password/i.test(keyPath)) return "DB_PASSWORD";
  if (/redis.*password/i.test(keyPath)) return "REDIS_PASSWORD";
  if (/password|passwd|pwd/i.test(keyPath)) return "PASSWORD";
  if (/secret|token|apikey/i.test(keyPath)) return "SECRET";
  // 兜底：基于 key 名生成
  const envName = keyPath.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return envName || "SECRET";
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applyFixPlan(plan, options = {}) {
  if (!plan.ok) return { ok: false, reason: plan.reason, applied: [] };
  if (options.confirm !== true) return { ok: false, reason: "confirm-required", applied: [] };
  if (!options.planHash || options.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-hash-mismatch", expectedPlanHash: plan.planHash, applied: [] };
  }
  const projectRoot = path.resolve(options.projectRoot || plan.projectRoot || process.cwd());
  const guarded = guardResult(projectRoot, options);
  if (guarded) return guarded;
  const fresh = buildFixPlan(projectRoot);
  if (!fresh.ok) return { ok: false, reason: fresh.reason, applied: [] };
  if (fresh.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-changed", expectedPlanHash: fresh.planHash, applied: [] };
  }
  const ownership = require("./change-readiness").checkOwnership(projectRoot, fresh.actions.map(action => action.rel));
  if (!ownership.ok) return { ...ownership, applied: [] };
  if (fresh.summary.fixed !== fresh.summary.total) return { ok: false, reason: "manual-required", applied: [],
    closure: { fixed: 0, remaining: fresh.summary.total, regressions: 0 } };
  if (!fresh.actions.length) return { ok: true, reason: "no-issues", planHash: fresh.planHash, applied: [], closure: { fixed: 0, remaining: 0, regressions: 0 } };
  return applyVerifiedEdits(fresh, "config-fix", () => {
    const remaining = scanPlaintextSecrets(listConfigFiles(projectRoot, { strict: true }), { strict: true });
    if (remaining.length) throw new Error(`配置复扫仍有 ${remaining.length} 处待处理`);
    return { applied: fresh.actions.map(({ rel, fixed }) => ({ rel, fixed, result: "fixed" })),
      closure: { fixed: fresh.summary.fixed, remaining: 0, regressions: 0 } };
  });
}

// The rendering may contain unrelated configuration values, comments and
// unsupported secret formats. Keep it in the local plan only.
function publicFixPlan(plan) {
  return { ...plan, actions: plan.actions.map(({ content, ...summary }) => summary) };
}

module.exports = { applyFixPlan, buildFixPlan, guessPlaceholder, publicFixPlan };
