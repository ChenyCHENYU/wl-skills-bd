"use strict";

const assert = require("assert");
const { HANDLERS, TOOLS } = require("../mcp/registry");
const { applyResultBudget, clearResultStore, readCursor, resultStoreStats } = require("../mcp/result-budget");
const { validateSchema } = require("../mcp/schema-validator");

clearResultStore();
for (const tool of TOOLS) {
  assert.ok(tool.inputSchema.properties.response, `${tool.name} 必须支持统一 response 预算`);
  assert.match(tool.description, /response\.mode/);
}

const codegenSchema = HANDLERS.wls_be_codegen.inputSchema;
assert.strictEqual(validateSchema(codegenSchema, { response: { cursor: `${"a".repeat(32)}:0` } }).valid, true, "游标续取不应要求重复原始入参");
assert.strictEqual(validateSchema(codegenSchema, { response: { maxBytes: 4096 } }).valid, false, "首次调用仍必须满足工具原始必填参数");

const original = {
  text: "x".repeat(30000),
  structuredContent: { ok: true, rows: Array.from({ length: 100 }, (_, id) => ({ id, body: "y".repeat(1000) })) },
};
const budgeted = applyResultBudget("wls_be_standards", { mode: "summary", maxItems: 5, maxBytes: 6000 }, original);
const encoded = JSON.stringify({ text: budgeted.text, structuredContent: budgeted.structuredContent });
assert.ok(Buffer.byteLength(encoded, "utf8") <= 6000, "统一预算不得超出 maxBytes");
assert.strictEqual(budgeted.structuredContent.response.truncated, true);
assert.match(budgeted.structuredContent.response.nextCursor, /^[a-f0-9]{32}:0$/);
assert.ok(budgeted.structuredContent.response.estimatedTokens <= 1500);

let cursor = budgeted.structuredContent.response.nextCursor;
let chunks = "";
while (cursor) {
  const page = readCursor("wls_be_standards", cursor, 4096);
  assert.strictEqual(page.structuredContent.ok, true);
  chunks += page.text;
  if (!page.structuredContent.response.nextCursor) assert.deepStrictEqual(readCursor("wls_be_standards", cursor, 4096), page);
  cursor = page.structuredContent.response.nextCursor;
}
assert.ok(chunks.includes("structuredContent"), "游标必须可续取原始结构化结果");
const expired = readCursor("wls_be_standards", `${"f".repeat(32)}:0`, 4096);
assert.strictEqual(expired.isError, true);

const validateOutput = HANDLERS.wls_be_validate.outputSchema;
const oversized = applyResultBudget("wls_be_validate", { maxBytes: 4096 }, {
  ...original,
  structuredContent: { ...original.structuredContent, runId: "budget-check", executionStatus: "completed", validationStatus: "partial" },
});
assert.strictEqual(oversized.structuredContent.runId, "budget-check");
assert.strictEqual(oversized.structuredContent.validationStatus, "partial");
assert.strictEqual(validateSchema(validateOutput, oversized.structuredContent).valid, true);
const continued = readCursor("wls_be_validate", oversized.structuredContent.response.nextCursor, 4096);
assert.strictEqual(validateSchema(validateOutput, continued.structuredContent).valid, true);
assert.strictEqual(continued.structuredContent.runId, "budget-check");
assert.strictEqual(readCursor("wls_be_validate", oversized.structuredContent.response.nextCursor, 4096, "", "other-run").structuredContent.state, "cursor-run-mismatch");

const nearLimit = applyResultBudget("wls_be_validate", { mode: "full", maxBytes: 4096 }, {
  text: "x".repeat(3777), structuredContent: { ok: true, runId: "budget-test", executionStatus: "completed", validationStatus: "partial" },
});
assert.ok(Buffer.byteLength(JSON.stringify(nearLimit), "utf8") <= 4096, "字节上限须包含预算元数据");

const nested = applyResultBudget("nested-budget", { mode: "summary", maxBytes: 4096 }, {
  text: "ok",
  structuredContent: { coverage: { notes: Array.from({ length: 20 }, () => "x".repeat(5000)) } },
});
const nestedBytes = Buffer.byteLength(JSON.stringify({ text: nested.text, structuredContent: nested.structuredContent }));
assert.ok(nestedBytes <= 4096, `深层 coverage 也必须遵守最终字节上限：${nestedBytes}`);
assert.strictEqual(nested.structuredContent.response.returnedBytes, nestedBytes);
const escaped = applyResultBudget("escaped-budget", { maxBytes: 4096 }, { text: "\\\n\"".repeat(10000), structuredContent: {} });
const escapedPage = readCursor("escaped-budget", escaped.structuredContent.response.nextCursor, 4096);
assert.ok(Buffer.byteLength(JSON.stringify(escapedPage)) <= 4096, "游标页也必须计算 JSON 转义后的真实字节");
const visiblePage = readCursor("escaped-budget", escaped.structuredContent.response.nextCursor, 4096, "[WL 结果续页] 只读取已存结果，未重新执行或新增检查。");
assert.ok(Buffer.byteLength(JSON.stringify(visiblePage)) <= 4096, "续页提示也计入预算");
assert.match(visiblePage.receiptText, /未重新执行/);
const utf8 = applyResultBudget("utf8-budget", { maxBytes: 4096 }, { text: "中".repeat(10000), structuredContent: {} });
const cursorId = utf8.structuredContent.response.nextCursor.split(":")[0];
assert.strictEqual(readCursor("utf8-budget", `${cursorId}:11`, 4096).isError, true,
  "用户伪造的 UTF-8 字符中间偏移必须拒绝");

clearResultStore();
const capacity = Array.from({ length: 32 }, () => applyResultBudget("cursor-capacity", { maxBytes: 4096 }, original).structuredContent.response.nextCursor);
assert.strictEqual(resultStoreStats().entries, 32);
assert.strictEqual(readCursor("cursor-capacity", capacity[0], 4096).structuredContent.ok, true, "读满载缓存不应淘汰游标");
assert.strictEqual(resultStoreStats().entries, 32);
applyResultBudget("cursor-capacity", { maxBytes: 4096 }, original);
assert.strictEqual(readCursor("cursor-capacity", capacity[0], 4096).isError, true, "新写入才为结果腾出空间");
clearResultStore();
const payload = "z".repeat(6 * 1024 * 1024);
for (let index = 0; index < 6; index += 1) {
  applyResultBudget("memory-budget", { maxBytes: 4096 }, { text: `${index}${payload}`, structuredContent: {} });
  assert.ok(resultStoreStats().bytes <= resultStoreStats().maxBytes, "MCP 游标必须遵守进程总字节预算");
}
assert.ok(resultStoreStats().entries < 6, "超过总字节预算时应淘汰最旧结果");
clearResultStore();

console.log("✅ MCP budget：18 工具统一预算、token 估算、输入兼容、大结果游标、内存上限与过期阻断通过");
