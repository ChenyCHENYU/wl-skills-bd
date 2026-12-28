"use strict";

/**
 * MCP 统一结果预算与短期游标存储。
 *
 * 所有工具都经过同一层限制 text/structuredContent；大结果保留在 MCP 进程内，
 * 用 response.cursor 分块续取，避免每次重跑工具或把完整正文塞入模型上下文。
 */

const crypto = require("crypto");

const DEFAULT_MAX_ITEMS = 20;
const DEFAULT_MAX_BYTES = 20_000;
const MAX_STORED_RESULTS = 32;
const MAX_STORED_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_STORED_BYTES = 32 * 1024 * 1024;
const RESULT_TTL_MS = 5 * 60 * 1000;
const CURSOR_PATTERN = "^[a-f0-9]{32}:[0-9]+$";

const RESPONSE_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    mode: { type: "string", enum: ["summary", "compact", "full"], description: "统一输出模式；默认 summary" },
    maxItems: { type: "integer", minimum: 1, maximum: 500, description: "任一数组最多返回项数，默认 20" },
    maxBytes: { type: "integer", minimum: 4096, maximum: 200000, description: "text + structuredContent 总字节预算，默认 20000" },
    cursor: { type: "string", pattern: CURSOR_PATTERN, description: "大结果续取游标；续取时无需重新执行工具" },
  },
  additionalProperties: false,
});

const resultStore = new Map();
let resultStoreBytes = 0;

function byteLength(value) {
  return Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value), "utf8");
}

function deleteStored(id) {
  const entry = resultStore.get(id);
  if (!entry) return;
  resultStoreBytes -= entry.data.length;
  resultStore.delete(id);
}

function expireStoredResults() {
  const now = Date.now();
  for (const [id, entry] of resultStore) if (entry.expiresAt <= now) deleteStored(id);
}

function makeRoomForResult(incomingBytes) {
  expireStoredResults();
  while (resultStore.size >= MAX_STORED_RESULTS || resultStoreBytes + incomingBytes > MAX_TOTAL_STORED_BYTES) {
    deleteStored(resultStore.keys().next().value);
  }
}

function putResult(toolName, result) {
  const id = crypto.randomBytes(16).toString("hex");
  const original = Buffer.from(JSON.stringify(result), "utf8");
  const complete = original.length <= MAX_STORED_BYTES;
  let storedLength = Math.min(original.length, MAX_STORED_BYTES);
  while (!complete && storedLength > 0 && (original[storedLength] & 0xc0) === 0x80) storedLength -= 1;
  const data = complete ? original : Buffer.from(original.subarray(0, storedLength));
  const runId = result.structuredContent?.runId || result.structuredContent?.notice?.runId;
  makeRoomForResult(data.length);
  resultStore.set(id, { toolName, data, complete, runId, expiresAt: Date.now() + RESULT_TTL_MS });
  resultStoreBytes += data.length;
  return { cursor: `${id}:0`, bytes: data.length, complete };
}

function parseCursor(cursor) {
  const match = String(cursor || "").match(/^([a-f0-9]{32}):(\d+)$/);
  return match ? { id: match[1], offset: Number(match[2]) } : null;
}

function readCursor(toolName, cursor, maxBytes = DEFAULT_MAX_BYTES, receiptText = "", runId) {
  expireStoredResults();
  const parsed = parseCursor(cursor);
  const entry = parsed && resultStore.get(parsed.id);
  if (!entry || entry.toolName !== toolName || !Number.isSafeInteger(parsed.offset) || parsed.offset < 0
    || parsed.offset >= entry.data.length || (parsed.offset > 0 && (entry.data[parsed.offset] & 0xc0) === 0x80)) {
    return {
      text: "❌ 结果游标无效或已过期，请重新执行原工具",
      structuredContent: { ok: false, state: "cursor-invalid", response: { cursorExpired: true } },
      isError: true,
    };
  }
  if (runId !== undefined && runId !== entry.runId) {
    return { text: "❌ 结果游标与原 runId 不匹配", structuredContent: { ok: false, state: "cursor-run-mismatch", response: {} }, isError: true };
  }
  const budget = Math.max(4096, Math.min(Number(maxBytes) || DEFAULT_MAX_BYTES, 200000));
  let end = Math.min(entry.data.length, parsed.offset + Math.max(1024, budget - 1024));
  let page;
  do {
    while (end < entry.data.length && end > parsed.offset && (entry.data[end] & 0xc0) === 0x80) end -= 1;
    const chunk = entry.data.subarray(parsed.offset, end).toString("utf8");
    const nextCursor = end < entry.data.length ? `${parsed.id}:${end}` : null;
    page = { text: chunk, structuredContent: {
      ok: true,
      state: nextCursor ? "result-page" : "result-complete",
      ...(typeof entry.runId === "string" ? { runId: entry.runId } : {}),
      response: {
        chunkOffset: parsed.offset,
        chunkBytes: byteLength(chunk),
        totalBytes: entry.data.length,
        nextCursor,
        storedComplete: entry.complete,
        estimatedTokens: Math.ceil(byteLength(chunk) / 4),
      },
    } };
    // Keep the original JSON chunk byte-for-byte: the readable continuation
    // notice is a separate MCP text block, counted within the same budget.
    if (byteLength(page) + byteLength(receiptText) + (receiptText ? 80 : 0) <= budget) break;
    end = Math.min(entry.data.length, parsed.offset + Math.max(4, Math.floor((end - parsed.offset) / 2)));
  } while (end > parsed.offset);
  return { ...page, ...(receiptText ? { receiptText } : {}) };
}

function truncateUtf8(value, limit) {
  if (byteLength(value) <= limit) return value;
  let output = Buffer.from(value, "utf8").subarray(0, Math.max(0, limit - 16)).toString("utf8");
  if (output.endsWith("�")) output = output.slice(0, -1);
  return `${output}…[truncated]`;
}

function compactValue(value, controls, state, depth = 0) {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string") {
    const stringLimit = controls.mode === "full"
      ? controls.maxBytes
      : controls.mode === "compact" ? Math.min(8192, controls.maxBytes / 2) : Math.min(2048, controls.maxBytes / 4);
    const next = truncateUtf8(value, Math.floor(stringLimit));
    if (next !== value) state.truncated = true;
    return next;
  }
  if (Array.isArray(value)) {
    const selected = value.slice(0, controls.maxItems);
    if (selected.length < value.length) state.truncated = true;
    return selected.map((item) => compactValue(item, controls, state, depth + 1));
  }
  if (typeof value === "object") {
    if (depth > 12) {
      state.truncated = true;
      return "[depth-limited]";
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, compactValue(item, controls, state, depth + 1)]));
  }
  return String(value);
}

function scalarSummary(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const output = {};
  const preferred = new Set(["ok", "state", "mode", "status", "reason", "planHash", "runId", "eventId", "historyOnly", "ready", "executionStatus", "validationStatus", "contractId", "module", "error", "warn", "total", "issueCount", "scenarioCount", "durationMs"]);
  for (const [key, item] of Object.entries(value)) {
    if (preferred.has(key) && (item === null || ["string", "number", "boolean"].includes(typeof item))) output[key] = item;
  }
  for (const key of ["summary", "stats", "coverage", "selection", "features"]) {
    if (value[key] && typeof value[key] === "object") output[key] = value[key];
  }
  return output;
}

// Keep the earliest failed or unresolved step even when a later step passed.
// Match the actual plan revision so a stale attempt cannot impersonate a retry.
function attentionSummary(source) {
  const steps = source.taskSteps || [];
  const open = steps.filter(step => !["passed", "not-applicable"].includes(step.validationStatus));
  const focus = open.find(step => step.validationStatus === "failed") || open[0];
  if (!focus) return {};
  const attempts = (source.tools || []).filter(tool => tool.kind === "tool-finished" && tool.stepId && tool.stepId === focus.stepId
    && (!focus.planEventId || tool.planEventId === focus.planEventId));
  const tool = attempts.findLast(item => item.validationStatus === "failed") || attempts.at(-1);
  const failed = tool?.checks?.find(check => check.status === "failed");
  const gap = focus.scopeGaps?.[0];
  const target = gap?.file || gap?.path || focus.targets?.[0];
  const reason = failed?.reason || gap?.reason || (focus.planStale ? "原输入已变化，请重新判定" : focus.pendingChecks?.[0]);
  return { stepCount: steps.length, openStepCount: open.length, attention: {
    stepId: focus.stepId, planEventId: focus.planEventId, eventId: tool?.eventId, task: truncateUtf8(focus.task || "", 150), validationStatus: focus.validationStatus,
    tool: tool?.tool, check: failed?.id || focus.pendingChecks?.[0],
    ...(typeof target === "string" && byteLength(target) <= 260 ? { target } : {}),
    ...(reason ? { reason: truncateUtf8(String(reason), 200) } : {}),
    next: focus.planStale ? "重新判定后复验" : failed ? "修复后复验该步骤" : "核对该步骤未验证的范围",
  } };
}

// Preserve enough of a routed task to continue without another tool call.
// Counts expose omitted entries. Never cut a path or an argv into a fake one.
function taskSummary(source, controls) {
  const item = source.decision;
  if (!item || typeof item !== "object") return {};
  const bounded = (items, count = controls.maxItems) => (items || []).slice(0, Math.min(count, controls.maxItems));
  const actions = bounded(source.notice?.nextActions, 3).map(({ code, message }) => ({ code, message: truncateUtf8(message || "", 240) }));
  const files = item.requiredFiles || [];
  const decision = {
    status: item.status, action: item.action, selectedSkills: bounded(item.selectedSkills),
    ...(item.projectPolicies?.length ? { projectPolicies: bounded(item.projectPolicies, 3) } : {}),
    ...(item.status === "matched" && item.suggestedTools?.length ? { suggestedTools: bounded(item.suggestedTools) } : {}),
    ...(item.readbackScope ? { readbackScope: item.readbackScope } : {}),
    reasons: bounded(item.reasons, 3).map(reason => truncateUtf8(reason, 160)),
    ...(item.reason ? { reason: truncateUtf8(item.reason, 320) } : {}),
    missingInputs: bounded(item.missingInputs, 3), requiredFiles: [], requiredFilesTotal: files.length,
    requiredRules: bounded(item.requiredRules), requiredRulesTotal: item.requiredRules?.length || 0,
    requiredChecks: bounded(item.requiredChecks), requiredChecksTotal: item.requiredChecks?.length || 0,
  };
  const result = { taskId: source.taskId, taskName: source.taskName, ready: source.ready, decision,
    nextActions: actions, pendingChecks: bounded(source.pendingChecks), pendingChecksTotal: source.pendingChecks?.length };
  if (source.projectAudit) result.projectAudit = source.projectAudit;
  // Reserve space for at least one complete skill file, the user-facing
  // receipt and the cursor itself, even when the host requests 4 KiB.
  const limit = controls.maxBytes - 1550;
  if (byteLength(result) > limit - 320) {
    result.nextActions = actions.slice(0, 1);
    decision.requiredChecks = decision.requiredChecks.slice(0, 8);
    decision.missingInputs = decision.missingInputs.filter(value => byteLength(value) <= 120);
  }
  let bytes = byteLength(result);
  for (const file of bounded(files)) {
    bytes += byteLength(JSON.stringify(file)) + 1;
    if (bytes > limit) break;
    decision.requiredFiles.push(file);
  }
  return result;
}

function normalizeControls(response = {}) {
  return {
    mode: response.mode || "summary",
    maxItems: Math.max(1, Math.min(Number(response.maxItems) || DEFAULT_MAX_ITEMS, 500)),
    maxBytes: Math.max(4096, Math.min(Number(response.maxBytes) || DEFAULT_MAX_BYTES, 200000)),
  };
}

// Retain whole anchors under compact budgets. A clipped path cannot be opened.
function contextSummary(source, controls) {
  const result = { module: source.module, boundaryStatus: source.boundaryStatus, refreshCommand: source.refreshCommand };
  if (source.businessSources) {
    const { anchors, ...summary } = source.businessSources;
    const kept = [];
    for (const item of anchors.slice(0, controls.maxItems)) {
      if (byteLength([...kept, item]) <= controls.maxBytes / 4) kept.push(item);
    }
    result.businessSources = { ...summary, anchors: kept, totalAnchors: anchors.length };
  }
  return result;
}

function applyResultBudget(toolName, response, result) {
  const controls = normalizeControls(response);
  const original = typeof result === "string" ? { text: result } : result;
  const attention = toolName === "wls_be_task" ? attentionSummary(original.structuredContent || {}) : {};
  const beforeBytes = byteLength({ text: original.text || "", structuredContent: original.structuredContent || {} });
  const state = { truncated: false };
  let text = compactValue(String(original.text || ""), controls, state);
  let structuredContent = compactValue(original.structuredContent || {}, controls, state);
  let returnedBytes = byteLength({ text, structuredContent });
  let stored;
  if (state.truncated || returnedBytes > controls.maxBytes) {
    stored = putResult(toolName, original);
    if (returnedBytes > controls.maxBytes) {
      state.truncated = true;
      text = truncateUtf8(text, Math.floor(controls.maxBytes * 0.55));
      structuredContent = scalarSummary(structuredContent);
    }
  }
  const responseMeta = {
    mode: controls.mode,
    maxItems: controls.maxItems,
    maxBytes: controls.maxBytes,
    originalBytes: beforeBytes,
    truncated: state.truncated,
    nextCursor: stored ? stored.cursor : null,
    storedBytes: stored ? stored.bytes : 0,
    storedComplete: stored ? stored.complete : true,
    returnedBytes: controls.maxBytes,
    estimatedTokens: Math.ceil(controls.maxBytes / 4),
  };
  if (toolName === "wls_be_task" && !structuredContent.decision && original.structuredContent?.decision) {
    Object.assign(structuredContent, taskSummary(original.structuredContent, controls));
  }
  if (toolName === "wls_be_context" && original.structuredContent && state.truncated) {
    Object.assign(structuredContent, contextSummary(original.structuredContent, controls));
  }
  structuredContent = { ...structuredContent, ...attention, response: responseMeta };
  returnedBytes = byteLength({ text, structuredContent });
  if (returnedBytes > controls.maxBytes) {
    if (!stored) {
      stored = putResult(toolName, original);
      responseMeta.truncated = true;
      responseMeta.nextCursor = stored.cursor;
      responseMeta.storedBytes = stored.bytes;
      responseMeta.storedComplete = stored.complete;
    }
    const essential = { ...attention };
    if (toolName === "wls_be_context" && original.structuredContent) {
      const summary = contextSummary(original.structuredContent, controls);
      if (byteLength(summary) < controls.maxBytes / 2) Object.assign(essential, summary);
    }
    for (const key of ["ok", "state", "status", "reason", "planHash", "runId", "eventId", "historyOnly", "ready", "executionStatus", "validationStatus"]) {
      if (Object.hasOwn(structuredContent, key)) {
        const value = structuredContent[key];
        if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
          essential[key] = typeof value === "string" ? truncateUtf8(value, 160) : value;
        }
      }
    }
    if (toolName === "wls_be_task" && original.structuredContent?.decision) {
      const summary = taskSummary(original.structuredContent, controls);
      if (byteLength({ ...essential, ...summary, response: responseMeta }) < controls.maxBytes - 350)
        Object.assign(essential, summary);
    }
    structuredContent = { ...essential, response: responseMeta };
    const available = controls.maxBytes - byteLength({ text: "", structuredContent }) - 32;
    text = truncateUtf8(text, Math.max(0, available));
    if (byteLength({ text, structuredContent }) > controls.maxBytes) text = "";
    returnedBytes = byteLength({ text, structuredContent });
  }
  for (let index = 0; index < 8; index += 1) {
    returnedBytes = byteLength({ text, structuredContent });
    if (responseMeta.returnedBytes === returnedBytes
      && responseMeta.estimatedTokens === Math.ceil(returnedBytes / 4)) break;
    responseMeta.returnedBytes = returnedBytes;
    responseMeta.estimatedTokens = Math.ceil(returnedBytes / 4);
  }
  return { text, structuredContent, ...(original.isError ? { isError: true } : {}) };
}

function withResponseControls(tool) {
  const original = tool.inputSchema || { type: "object", properties: {}, additionalProperties: false };
  const required = original.required || [];
  const inputSchema = {
    ...original,
    properties: { ...(original.properties || {}), response: RESPONSE_SCHEMA },
  };
  if (required.length > 0) {
    delete inputSchema.required;
    inputSchema.anyOf = [
      { type: "object", required },
      {
        type: "object",
        required: ["response"],
        properties: { response: { type: "object", required: ["cursor"] } },
      },
    ];
  }
  return {
    ...tool,
    description: `${tool.description} 所有响应统一支持 response.mode/maxItems/maxBytes；大结果用 response.cursor 续取。`,
    inputSchema,
  };
}

function clearResultStore() {
  resultStore.clear();
  resultStoreBytes = 0;
}

function resultStoreStats() {
  return { entries: resultStore.size, bytes: resultStoreBytes, maxBytes: MAX_TOTAL_STORED_BYTES };
}

module.exports = {
  RESPONSE_SCHEMA,
  applyResultBudget,
  clearResultStore,
  normalizeControls,
  readCursor,
  resultStoreStats,
  withResponseControls,
};
