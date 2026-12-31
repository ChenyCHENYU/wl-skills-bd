"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { normalizeRel, resolveWithin } = require("./manifest");
const { validateWriteReadback } = require("./http-readback");

const MAX_BYTES = 1024 * 1024;
const CHECK = "write-readback";
const LIMITS = "仅核对本次离线样本，未验证真实联调、数据库提交或操作权限。";

function samplePath(root, reference) {
  const file = typeof reference === "string" ? normalizeRel(reference) : "";
  if (!/\.json$/i.test(file) || path.win32.isAbsolute(file) || /[\0-\x1f:]/.test(file)
      || file.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("请提供项目内 .json 相对路径，不能使用绝对路径或上级目录。");
  }
  let stat;
  try {
    const target = resolveWithin(root, file);
    stat = fs.lstatSync(target);
    if (!stat.isFile() || fs.realpathSync(target) !== target) throw new Error();
  } catch { throw new Error("找不到可读取的回读样本，请确认文件位于项目内且未使用符号链接。"); }
  if (stat.size > MAX_BYTES) throw new Error("回读样本超过 1 MiB，请只保留一次操作的必要契约与脱敏请求、响应。");
  return file;
}

function readSample(root, file) {
  let fd;
  try {
    fd = fs.openSync(resolveWithin(root, file), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error();
    const bytes = Buffer.alloc(stat.size + 1);
    if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== stat.size) throw new Error();
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, stat.size)));
  } catch {
    // Never include JSON.parse's input excerpt in an error, a receipt or MCP.
    throw new Error("无法解析回读样本，请确认是完整的 UTF-8 JSON、大小不超过 1 MiB，且核对时未被修改。");
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

function checkSample(input, readbackScope) {
  try { return validateWriteReadback(input, { readbackScope }); }
  catch { throw new Error("回读样本结构无效，请按契约检查 contract、route、expected、writes 和 reads。"); }
}

function inspectReadback(projectRoot, reference, extra = {}) {
  const runtime = require("./task-runtime");
  const root = fs.realpathSync(projectRoot);
  const file = samplePath(root, reference);
  const runId = extra.runId || process.env.WL_TASK_RUN_ID;
  const options = runId && runtime.executionOptions(root, { runId, targets: [file], requestedCheck: CHECK });
  let readbackScope = options && runtime.observation.readStatus(options).decision?.readbackScope === "cross-module"
    ? "cross-module" : "record";
  const handle = options && runtime.observation.beginExecution({ ...options, tool: "backend-write-readback", readOnlyVerification: true });
  let result;
  try {
    const sample = readSample(root, file);
    if (sample?.expected?.linkedRoutes !== undefined) readbackScope = "cross-module";
    result = checkSample(sample, readbackScope);
  } catch (error) {
    if (handle) runtime.observation.finishExecution(handle, { exitCode: 1, validationStatus: "unverified", errorCode: "invalid-readback" });
    throw error;
  }
  const { status, checkedReads, requiredReads, liveIntegration } = result;
  const receipt = handle && runtime.observation.finishExecution(handle, {
    exitCode: 0, validationStatus: status, checkedFiles: [file], checks: [{ id: CHECK, status }],
    summary: { readbackScope, checkedReads, requiredReads, liveIntegration, issueCodes: result.issues.map(issue => issue.code) },
  });
  if (receipt && result.ok && receipt.validationStatus !== "passed") {
    result.ok = false;
    result.status = "unverified";
    result.issues.push({ code: "INCOMPLETE_EVIDENCE", location: "file", message: "样本或检查依据已变动或不完整，请重新核对。" });
  }
  return { ...result, kind: "write-readback-observation", scanCompleted: true, readbackScope, limits: LIMITS,
    executionStatus: "completed", validationStatus: receipt?.validationStatus || result.status, ...(receipt ? { runId, receipt } : {}) };
}

function formatReadback(result) {
  const status = { passed: "通过", failed: "发现不一致", unverified: "证据不足" }[result.status];
  return ["离线回读核对" + status + "，已核对 " + result.checkedReads + " / " + result.requiredReads + " 项。",
    ...result.issues.map(issue => issue.code + " " + issue.location + " " + issue.message), result.limits].join("\n");
}

module.exports = { inspectReadback, formatReadback };
