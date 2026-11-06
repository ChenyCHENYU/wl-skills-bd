#!/usr/bin/env node
"use strict";

/**
 * wl-skills-bd MCP Server
 *
 * 实现 MCP 协议（stdio transport，JSON-RPC 2.0），对标 wl-skills-kit/mcp/server.js。
 * 暴露只读审计/契约工具，以及带 planHash/确认门/备份/复扫的受控本地写工具。
 *
 * 启动（由 .cursor/mcp.json 等编辑器配置注入）：
 *   node node_modules/@agile-team/wl-skills-bd/mcp/server.js
 */

const readline = require("readline");
const { validateRequest } = require("../lib/json-rpc-request.cjs");
const { TOOLS, HANDLERS, HOST_TOOLS } = require("./registry");
const { applyResultBudget, normalizeControls, readCursor } = require("./result-budget");
const { validateSchema } = require("./schema-validator");
const { withExecutionReceipt } = require("./tool-result");
const { withMcpInvocation, formatExecutionReceipt, MCP_RECEIPT_GUIDANCE } = require("../lib/task-observability.cjs");
const PKG = require("../package.json");

const SUPPORTED_PROTOCOL_VERSIONS = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
];

// ─── JSON-RPC 协议层 ────────────────────────────────────────────────────

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

// ─── Tool 调度 ──────────────────────────────────────────────────────────

async function dispatchTool(id, toolName, toolArgs) {
  if (typeof toolName !== "string" || !toolName.trim()) {
    sendError(id, -32602, "name 必须是非空字符串");
    return;
  }
  const desc = Object.hasOwn(HANDLERS, toolName) ? HANDLERS[toolName] : null;
  if (!desc) {
    sendError(id, -32601, `未知工具: ${toolName}`);
    return;
  }

  const validation = validateSchema(desc.inputSchema, toolArgs);
  if (!validation.valid) {
    sendError(id, -32602, `参数校验失败: ${validation.errors.join("；")}`);
    return;
  }

  try {
    const handlerResult = toolArgs.response && toolArgs.response.cursor
      ? readCursor(toolName, toolArgs.response.cursor, normalizeControls(toolArgs.response).maxBytes,
        formatExecutionReceipt({}, { tool: toolName, mcpOutcome: "continuation" }), toolArgs.runId)
      : await withMcpInvocation(toolName, () => desc.handle(toolArgs));
    const normalized =
      typeof handlerResult === "string" ? { text: handlerResult } : handlerResult;
    const budgeted = toolArgs.response && toolArgs.response.cursor
      ? (normalized.isError ? withExecutionReceipt(normalized, toolName) : normalized)
      : applyResultBudget(toolName, toolArgs.response, withExecutionReceipt(normalized, toolName));
    if (desc.outputSchema && !validateSchema(desc.outputSchema, budgeted.structuredContent).valid) {
      const runId = normalized.structuredContent?.runId || normalized.structuredContent?.notice?.runId;
      throw new Error(`MCP 输出契约验证失败；如操作可能已执行，请查询状态后再重试${runId ? `（runId=${runId}）` : ""}`);
    }
    sendResult(id, {
      content: [...(budgeted.receiptText ? [{ type: "text", text: budgeted.receiptText }] : []), { type: "text", text: budgeted.text }],
      ...(budgeted.structuredContent
        ? { structuredContent: budgeted.structuredContent }
        : {}),
      ...(budgeted.isError ? { isError: true } : {}),
    });
  } catch (e) {
    const failed = withExecutionReceipt({ text: `❌ 工具执行异常: ${e.message}`, isError: true }, toolName);
    sendResult(id, {
      content: [{ type: "text", text: failed.text }],
      isError: true,
    });
  }
}

// ─── 消息循环 ────────────────────────────────────────────────────────────

function parseMessage(line) {
  const raw = line.trim();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    send({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    return undefined;
  }
}

function initialize(id, params) {
  const requestedVersion = params.protocolVersion;
  const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
    ? requestedVersion
    : SUPPORTED_PROTOCOL_VERSIONS[0];
  sendResult(id, {
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: "wl-skills-bd", version: PKG.version },
    instructions:
      "后端工程闭环工具。用 wls_be_capabilities 查能力；用 wls_be_task 判定任务，按选中规则执行并用同 runId 查状态。只读工具可直接调用。写入默认预览，正式写入需要同一 planHash 与 confirmApply=true；状态漂移时零写入。大结果用 response.cursor 续取。" + MCP_RECEIPT_GUIDANCE,
  });
}

async function handleMessage(msg) {
  const validated = validateRequest(msg);
  if (validated.error) return send(validated.error);
  if (validated.notification) return;
  const { id, method, params } = validated.request;
  if (method === "initialize") return initialize(id, params);
  if (method === "tools/list") return sendResult(id, { tools: HOST_TOOLS });
  if (method === "tools/call")
    return dispatchTool(id, params.name, params.arguments === undefined ? {} : params.arguments);
  if (method === "ping") return sendResult(id, {});
  return sendError(id, -32601, `Method not found: ${method}`);
}

function startServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });
  let queue = Promise.resolve();
  rl.on("line", (line) => {
    queue = queue.then(async () => {
      const msg = parseMessage(line);
      if (msg === undefined) return;
      try { await handleMessage(msg); } catch (error) {
        sendError(msg && typeof msg === "object" && !Array.isArray(msg) ? msg.id ?? null : null,
          -32603, `工具服务内部错误：${error.message}`);
      }
    });
  });
  rl.on("close", () => {
    queue.catch((error) => process.stderr.write(`MCP queue error: ${error.message}\n`));
  });
}

if (require.main === module) {
  printBanner();
  startServer();
}

function printBanner() {
  const projectRoot = process.env.WL_PROJECT_ROOT || process.cwd();
  const lines = [
    "",
    "═══════════════════════════════════════════════════",
    `  wl-skills-bd MCP Server v${PKG.version}`,
    "═══════════════════════════════════════════════════",
    `  项目根 (WL_PROJECT_ROOT): ${projectRoot}`,
    `  已注册工具 (${TOOLS.length}):`,
    ...TOOLS.map((t) => `    • ${t.name} — ${t.description.split("\n")[0]}`),
    "═══════════════════════════════════════════════════",
    "",
  ];
  process.stderr.write(lines.join("\n") + "\n");
}

module.exports = {
  TOOLS,
  HANDLERS,
  dispatchTool,
  handleMessage,
  parseMessage,
  startServer,
};
