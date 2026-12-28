"use strict";

const observation = require("../lib/task-observability.cjs");
const pkg = require("../package.json");

function toolResult(text, structuredContent, isError = false) {
  return { text, structuredContent, ...(isError ? { isError: true } : {}) };
}

function previewResult(text, plan) {
  return toolResult(text, { ...plan, ok: true, mode: "preview" });
}

function blockedResult(text, state = "blocked", extra = {}) {
  return toolResult(`❌ ${text}`, { ok: false, state, ...extra }, true);
}

function completedResult(text, extra = {}) {
  return toolResult(text, { ok: true, state: "completed", mode: "apply", ...extra });
}

// Only a real receipt permits reading an associated run. A caller-supplied
// runId on a read/generation response is not evidence of an execution record.
function withExecutionReceipt(result, tool) {
  const normalized = typeof result === "string" ? { text: result } : result;
  const payload = normalized.structuredContent || {};
  let record = payload.notice ? payload : payload.receipt || {};
  let unavailable = "";
  if (payload.receipt?.kind === "tool-finished" && payload.receipt.runId) {
    try { record = require("../lib/task-runtime").status(require("./project-root").projectRoot(), { runId: payload.receipt.runId }); }
    catch (error) { unavailable = `\n执行回执状态不可用：${error.message}`; }
  }
  // A completed scan can return partial coverage with ok=false. Its invocation
  // returned normally; the separate validation receipt still shows the gap.
  const completedPartial = payload.status === "partial" && payload.receipt?.kind === "tool-finished" && payload.receipt.executionStatus === "completed";
  const completedObservation = tool === "wls_be_troubleshoot" && ["runtime-log-observation", "write-readback-observation"].includes(payload.kind) && payload.scanCompleted === true;
  const mcpOutcome = normalized.isError || (payload.ok === false && !completedPartial && !completedObservation) ? "failed" : payload.mode === "preview" && payload.ok === true ? "preview" : "returned";
  const summary = observation.formatExecutionReceipt(record, { tool, packageName: pkg.name, packageVersion: pkg.version, mcpOutcome });
  // formatDecision / formatStatus may already start with the same receipt.
  // Keep the transport header and the original body exactly once.
  const headline = record.notice?.summary;
  const body = normalized.text || "";
  const repeated = headline && body.startsWith(headline) && summary.endsWith(headline);
  return { ...normalized, text: repeated ? summary + unavailable + body.slice(headline.length) : `${summary}${unavailable}\n\n${body}` };
}

module.exports = { blockedResult, completedResult, previewResult, toolResult, withExecutionReceipt };
