"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { TOOLS, HOST_TOOLS, HANDLERS } = require("../mcp/registry");
const { projectMcpToolSchema, validateSchema } = require("../lib/schema-validation.cjs");
const ROOT = path.resolve(__dirname, "..");

function rpc(root, messages) {
  const output = spawnSync(process.execPath, [path.join(ROOT, "mcp/server.js")], {
    cwd: root, env: { ...process.env, WL_PROJECT_ROOT: root }, encoding: "utf8", timeout: 15000,
    input: messages.map((params, index) => JSON.stringify({ jsonrpc: "2.0", id: index + 1, ...params })).join("\n") + "\n",
  });
  assert.equal(output.status, 0, output.stderr);
  return output.stdout.trim().split("\n").map(line => JSON.parse(line));
}

test("BD public stdio/describe catalogs share host schemas, keeping the original strict registry", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-schema-host-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const before = JSON.stringify(TOOLS);
  assert.deepEqual(TOOLS.map(projectMcpToolSchema), HOST_TOOLS);
  assert.equal(JSON.stringify(TOOLS), before);
  const tools = rpc(root, [{ method: "tools/list", params: {} }])[0].result.tools;
  assert.equal(tools.length, 18);
  assert.equal(tools.filter(tool => tool._meta["wl/schemaProjection"]).length, 10);
  const description = spawnSync(process.execPath, [path.join(ROOT, "bin/wl-skills-bd.js"), "protocol", "describe", "--json"], { cwd: root, encoding: "utf8", timeout: 15000 });
  assert.equal(description.status, 0, description.stderr);
  const inventory = JSON.parse(description.stdout).inventory.mcpTools;
  for (const tool of tools) {
    for (const key of ["anyOf", "allOf", "oneOf"]) assert.equal(Object.hasOwn(tool.inputSchema, key), false, `${tool.name}.${key}`);
    const canonical = TOOLS.find(value => value.name === tool.name);
    const row = inventory.find(value => value.name === tool.name);
    assert.deepEqual(row.outputSchema, tool.outputSchema);
    assert.deepEqual(row.inputSchema, tool.inputSchema); assert.deepEqual(row._meta, tool._meta);
    assert.deepEqual(tool.annotations, canonical.annotations);
    assert.deepEqual(tool.inputSchema.properties, canonical.inputSchema.properties);
    assert.equal(tool.inputSchema.additionalProperties, canonical.inputSchema.additionalProperties);
    assert.deepEqual(HANDLERS[tool.name].inputSchema, canonical.inputSchema);
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test("BD stdio still rejects omitted branch parameters and nested unknown fields with zero writes", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-schema-strict-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const affected = TOOLS.filter(tool => tool.inputSchema.anyOf || tool.inputSchema.allOf);
  const requests = affected.map(tool => ({ method: "tools/call", params: { name: tool.name, arguments: {} } }));
  requests.push(...[
    ["wls_be_review", { mode: "adapter-plan" }],
    ["wls_be_review", { mode: "baseline-apply" }],
    ["wls_be_contract", { mode: "seed" }],
    ["wls_be_catalog", { mode: "integration-audit" }],
    ["wls_be_codegen", { mode: "plan", contract: "missing.json", response: { hidden: true } }],
  ].map(([name, args]) => ({ method: "tools/call", params: { name, arguments: args } })));
  for (const response of rpc(root, requests)) assert.equal(response.error?.code, -32602, JSON.stringify(response));
  const continuation = { response: { cursor: `${"f".repeat(32)}:0` } };
  assert.equal(validateSchema(HANDLERS.wls_be_codegen.inputSchema, continuation).valid, true);
  const response = rpc(root, [{ method: "tools/call", params: { name: "wls_be_codegen", arguments: continuation } }])[0];
  assert.equal(response.error, undefined, "cursor-only must reach the cursor reader without first-call fields");
  assert.equal(response.result.isError, true, "an unknown cursor remains an explicit domain failure");
  assert.deepEqual(fs.readdirSync(root), []);
});
