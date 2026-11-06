"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");

test("MCP text exposes the true plan, partial validation and preserved budgeted payload", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-visible-mcp-")));
  try {
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ devDependencies: { "@agile-team/wl-skills-bd": "*" } }));
    fs.writeFileSync(path.join(root, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion><groupId>test</groupId><artifactId>demo</artifactId><version>1</version></project>");
    fs.mkdirSync(path.join(root, "src/main/java"), { recursive: true });
    fs.writeFileSync(path.join(root, "src/main/java/Demo.java"), "class Demo {}\n");
    const messages = [
      { id: 1, name: "wls_be_task", args: { input: "检查后端代码", mode: "route", runId: "visible-bd" } },
      { id: 2, name: "wls_be_task", args: { input: "检查后端代码", runId: "visible-bd" } },
      { id: 3, name: "wls_be_validate", args: { runId: "visible-bd", quick: true, response: { maxBytes: 4096 } } },
      { id: 4, name: "wls_be_validate", args: { response: { cursor: `${"a".repeat(32)}:0` } } },
    ].map(item => ({ jsonrpc: "2.0", id: item.id, method: "tools/call", params: { name: item.name, arguments: item.args } }));
    const output = spawnSync(process.execPath, [path.resolve(__dirname, "../mcp/server.js")], { cwd: root, env: { ...process.env, WL_PROJECT_ROOT: root }, input: messages.map(item => JSON.stringify(item)).join("\n") + "\n", encoding: "utf8", timeout: 30000 });
    assert.equal(output.status, 0, output.stderr);
    const replies = output.stdout.trim().split("\n").map(line => JSON.parse(line));
    assert.equal(replies.length, 4);
    assert.match(replies[0].result.content[0].text, /^\[WL MCP\] 本次工具=wls_be_task/);
    assert.match(replies[0].result.content[0].text, /执行=not-executed/);
    const checked = replies[2].result;
    assert.match(checked.content[0].text, /bd@/);
    assert.match(checked.content[0].text, /runId=visible-bd/);
    assert.match(checked.content[0].text, /^\[WL MCP\] 本次工具=wls_be_validate；调用=已返回/u);
    assert.match(checked.content[0].text, /实际工具：MCP wls_be_validate/u);
    assert.match(checked.content[0].text, /验证=(?:partial|stale)/);
    assert.doesNotMatch(checked.content[0].text, /状态不可用/);
    assert.ok(Buffer.byteLength(JSON.stringify({ text: checked.content[0].text, structuredContent: checked.structuredContent })) <= 4096);
    assert.ok(checked.structuredContent.response, "预算与续页契约保留");
    assert.equal(checked.structuredContent.runId, "visible-bd");
    assert.equal(checked.structuredContent.executionStatus, "completed");
    assert.equal(checked.structuredContent.validationStatus, "partial");
    const expired = replies[3].result;
    assert.equal(expired.isError, true);
    assert.equal(expired.structuredContent.response.cursorExpired, true);
    assert.match(expired.content[0].text, /^\[WL MCP\] 本次工具=wls_be_validate；调用=失败/u);
    assert.doesNotMatch(expired.content[0].text, /结果续页：只读取/u);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
