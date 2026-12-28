"use strict";

const fs = require("fs");
const path = require("path");
const { hashJson } = require("./deterministic");
const {
  hashBuffer,
  hashFile,
  normalizeRel,
  resolveWithin,
  writeTextAtomic,
} = require("./manifest");
const { guardResult } = require("./write-guard");

function currentHash(file) {
  return fs.existsSync(file) ? hashFile(file) : null;
}

function assertExpectedHash(file, expectedHash, hasher = hashFile) {
  const actual = fs.existsSync(file) ? hasher(file) : null;
  if (actual !== (expectedHash || null)) throw new Error(`计划执行期间文件已变化：${file}`);
}

function rememberFile(journal, file) {
  if (journal.has(file)) return;
  journal.set(file, fs.existsSync(file)
    ? { existed: true, content: fs.readFileSync(file) }
    : { existed: false, content: null });
}

function rememberMissingParents(createdDirs, file, projectRoot) {
  let current = path.dirname(file);
  const root = path.resolve(projectRoot);
  while (current !== root && current.startsWith(root + path.sep)) {
    if (fs.existsSync(current)) break;
    createdDirs.add(current);
    current = path.dirname(current);
  }
}

function removeEmptyDirectories(createdDirs) {
  const ordered = [...createdDirs].sort((left, right) => right.length - left.length);
  for (const dir of ordered) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
}

function restoreJournal(journal, createdDirs, projectRoot) {
  for (const [file, before] of [...journal.entries()].reverse()) {
    if (before.existed) writeTextAtomic(file, before.content, { projectRoot });
    else if (fs.existsSync(file)) fs.unlinkSync(resolveWithin(projectRoot, path.relative(projectRoot, file)));
  }
  removeEmptyDirectories(createdDirs);
}

function buildFilePlan(projectRootInput, relInput, content, options = {}) {
  const projectRoot = path.resolve(projectRootInput);
  const rel = normalizeRel(relInput);
  let destination;
  try {
    destination = resolveWithin(projectRoot, rel);
  } catch (error) {
    return { ok: false, reason: "path-outside-project", errors: [{ path: "$.output", message: error.message }] };
  }
  const contentBuffer = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
  const base = {
    schemaVersion: 1,
    kind: options.kind || "file-write",
    rel,
    currentHash: currentHash(destination),
    contentHash: hashBuffer(contentBuffer),
    metadata: options.metadata || {},
    ownershipHash: require("./change-readiness").configPath(rel) ? require("./change-readiness").ownershipFingerprint(projectRoot, [rel]) : null,
  };
  return {
    ok: true,
    ...base,
    planHash: hashJson(base),
    projectRoot,
    destination,
    content: contentBuffer,
  };
}

function publicFilePlan(plan) {
  if (!plan.ok) return plan;
  return {
    ok: true,
    schemaVersion: plan.schemaVersion,
    kind: plan.kind,
    rel: plan.rel,
    action: plan.currentHash ? "update" : "add",
    currentHash: plan.currentHash,
    contentHash: plan.contentHash,
    metadata: plan.metadata,
    planHash: plan.planHash,
  };
}

function applyFilePlan(plan, options = {}) {
  if (!plan.ok) return { ok: false, reason: plan.reason || "invalid-plan", errors: plan.errors || [], applied: [] };
  if (options.confirm !== true) return { ok: false, reason: "confirm-required", applied: [] };
  if (!options.planHash || options.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-hash-mismatch", expectedPlanHash: plan.planHash, applied: [] };
  }
  const guarded = guardResult(plan.projectRoot, options);
  if (guarded) return guarded;
  const ownership = require("./change-readiness").checkOwnership(plan.projectRoot, [plan.rel]);
  if (!ownership.ok) return { ...ownership, applied: [] };
  if (require("./change-readiness").configPath(plan.rel) && plan.ownershipHash !== require("./change-readiness").ownershipFingerprint(plan.projectRoot, [plan.rel])) return { ok: false, reason: "ownership-changed-replan-required", applied: [] };
  let destination;
  try {
    destination = resolveWithin(plan.projectRoot, plan.rel);
  } catch (error) {
    return { ok: false, reason: "path-outside-project", message: error.message, applied: [] };
  }
  if (currentHash(destination) !== plan.currentHash) {
    return { ok: false, reason: "plan-changed", expectedPlanHash: plan.planHash, applied: [] };
  }
  const backupId = plan.planHash.slice(0, 16);
  const backupRel = `.wl-skills/state/bd/backups/files/${backupId}/${plan.rel}`;
  const backup = resolveWithin(plan.projectRoot, backupRel);
  const existed = fs.existsSync(destination);
  const before = existed ? fs.readFileSync(destination) : null;
  try {
    if (existed) writeTextAtomic(backup, before, { projectRoot: plan.projectRoot });
    writeTextAtomic(destination, plan.content, { projectRoot: plan.projectRoot });
    if (hashFile(destination) !== plan.contentHash) throw new Error("写后内容哈希不一致");
  } catch (error) {
    let rollbackError = null;
    try {
      if (existed) writeTextAtomic(destination, before, { projectRoot: plan.projectRoot });
      else if (fs.existsSync(destination)) fs.unlinkSync(destination);
    } catch (cause) {
      rollbackError = cause.message;
    }
    return {
      ok: false,
      reason: rollbackError ? "write-failed-rollback-failed" : "write-failed-rolled-back",
      message: error.message,
      rollbackError,
      applied: [],
    };
  }
  return {
    ok: true,
    state: "applied",
    planHash: plan.planHash,
    rel: plan.rel,
    contentHash: plan.contentHash,
    backup: existed ? normalizeRel(backupRel) : null,
    applied: [{ rel: plan.rel, result: existed ? "updated" : "created" }],
  };
}

// Source repairs and project-approved literal edits share a write -> recheck
// boundary. A failed check must never overwrite a concurrent user edit.
function applyVerifiedEdits(plan, group, verify) {
  const { projectRoot, actions, planHash } = plan;
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const backupId = stamp + "-" + planHash.slice(0, 12) + "-" + require("node:crypto").randomBytes(6).toString("hex");
  const backupPath = rel => resolveWithin(projectRoot, `.wl-skills/state/bd/backups/${group}/${backupId}/${rel}`);
  const written = [];
  let phase = "write";
  try {
    for (const action of actions) {
      const data = fs.readFileSync(resolveWithin(projectRoot, action.rel));
      if (hashBuffer(data) !== action.beforeHash) return { ok: false, reason: "plan-changed", applied: [] };
      writeTextAtomic(backupPath(action.rel), data, { projectRoot });
    }
    for (const action of actions) {
      const file = resolveWithin(projectRoot, action.rel);
      assertExpectedHash(file, action.beforeHash);
      writeTextAtomic(file, action.content, { projectRoot });
      written.push(action);
      assertExpectedHash(file, action.afterHash);
    }
    phase = "verification";
    const result = verify(backupId);
    for (const action of written) assertExpectedHash(resolveWithin(projectRoot, action.rel), action.afterHash);
    if (result.writeReport) {
      phase = "report";
      result.writeReport();
      delete result.writeReport;
    }
    return { ok: true, planHash, backupId, ...result };
  } catch (error) {
    const unresolved = [];
    for (const action of written.reverse()) {
      try {
        const file = resolveWithin(projectRoot, action.rel);
        assertExpectedHash(file, action.afterHash);
        const data = fs.readFileSync(backupPath(action.rel));
        if (hashBuffer(data) !== action.beforeHash) throw new Error("备份已变化");
        writeTextAtomic(file, data, { projectRoot });
        assertExpectedHash(file, action.beforeHash);
      } catch { unresolved.push(action.rel); }
    }
    return { ok: false, reason: phase + "-failed-" + (unresolved.length ? "rollback-failed" : "rolled-back"),
      message: error.message, backupId, unresolved, applied: [] };
  }
}

function repairFailure(result) {
  if (result.unresolved?.length) return `部分文件无法安全恢复，请核对备份 ${result.backupId} 和 ${result.unresolved.join("、")}`;
  if (result.backupId) return `复验未完成，已回滚。备份 ${result.backupId}。${result.message || result.reason}`;
  if (result.reason === "manual-required") return "存在无法自动修复的配置项，未写入，请人工核对";
  if (result.reason === "config-scan-incomplete") return "配置未完整读取，未写入，请核对文件权限";
  return `未写入，${result.reason}`;
}

module.exports = {
  repairFailure,
  applyVerifiedEdits,
  applyFilePlan,
  assertExpectedHash,
  buildFilePlan,
  publicFilePlan,
  rememberFile,
  rememberMissingParents,
  removeEmptyDirectories,
  restoreJournal,
};
