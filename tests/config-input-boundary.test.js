"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const runtime = require("../lib/task-runtime");
const probes = require("../lib/config-probe");
const doctor = require("../lib/config-doctor");
const { hashFile } = require("../lib/manifest");
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-config-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, value) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), typeof value === "string" ? value : JSON.stringify(value)); };
  write("package.json", { name: "fixture", private: true, devDependencies: { "@agile-team/wl-skills-bd": require("../package.json").version } });
  write("pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>fixture</groupId><artifactId>test</artifactId><version>1.0.0</version></project>");
  const init = require("../lib/config-init"), readiness = require("../lib/change-readiness");
  const build = () => init.buildInitPlan(root, { project: "wl-test", module: "test", port: 9101, datasourceType: "mysql", dbCluster: "pt", customer: "internal" });
  const first = build();
  write("docs/config-authority.md", "Fixture owner approves this exact generated configuration.");
  const authorizationRef = "docs/config-authority.md", refs = first.actions.map(item => item.rel).filter(readiness.configPath);
  write(readiness.EVIDENCE, { schemaVersion: 1, inputs: { ...Object.fromEntries(refs.map(rel => [rel, fs.existsSync(path.join(root, rel)) ? hashFile(path.join(root, rel)) : null])), [authorizationRef]: hashFile(path.join(root, authorizationRef)) }, configuration: refs.map(file => ({ file, owner: "fixture-operations", authorizationRef })) });
  const plan = build(); assert.equal(init.applyInitPlan(plan, { confirm: true, planHash: plan.planHash }).ok, true);
  return { root, write };
}
function environment(t, values) {
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  t.after(() => { for (const [key, value] of Object.entries(old)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
}
test("配置诊断不把1100个无关Java文件纳入证明，输入变化仍失效", t => {
  const f = fixture(t);
  for (let index = 0; index < 1100; index += 1) f.write(`src/main/java/F${index}.java`, `class F${index} {}`);
  const result = runtime.configDoctor(f.root, {}, { runId: "config-only" });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(result.receipt.validationStatus, "passed");
  assert.ok(result.receipt.inputSnapshot.files.length < 10);
  assert.ok(result.receipt.checkedFiles.every(file => !file.path.endsWith(".java")));
  f.write("src/main/java/F1.java", "class F1 { int unrelated; }");
  assert.equal(runtime.status(f.root, { runId: "config-only" }).stale, false);
  const count = runtime.status(f.root, { runId: "config-only" }).records.length;
  f.write("deploy/customer/configmap.yml", "kind: ConfigMap\ndata:\n  PROFILES_ACTIVE: dev\n");
  const stale = runtime.status(f.root, { runId: "config-only" });
  assert.equal(stale.stale, true); assert.equal(stale.notice.validationStatus, "stale");
  assert.equal(stale.records.length, count, "读取状态不能伪造新执行");
});
test("配置诊断绑定嵌套部署清单与环境信号，无法完整读取时不放行", t => {
  const f = fixture(t);
  const rel = "deploy/customer/configmap.yml";
  f.write(rel, "kind: ConfigMap\ndata:\n  PROFILES_ACTIVE: dev\n");
  const first = runtime.configDoctor(f.root, {}, { runId: "deployment-input" });
  assert.ok(first.receipt.checkedFiles.some(file => file.path === rel));
  environment(t, { PROFILES_ACTIVE: "sit" });
  assert.equal(runtime.status(f.root, { runId: "deployment-input" }).stale, true);
  const outside = path.join(os.tmpdir(), `unused-config-${path.basename(f.root)}.yml`);
  fs.symlinkSync(outside, path.join(f.root, "deploy/link.yml"));
  const blocked = runtime.configDoctor(f.root, {}, { runId: "bad-config-input" });
  assert.equal(blocked.ok, false); assert.equal(blocked.receipt.validationStatus, "failed");
});
test("直接bootstrap/application候选先核对项目边界，不遗漏链接目录", t => {
  const f = fixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "bd-config-candidate-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, "bootstrap.yml"), "spring:\n  profiles:\n    active: dev\n");
  fs.rmSync(path.join(f.root, "src/main/resources"), { recursive: true });
  fs.symlinkSync(outside, path.join(f.root, "src/main/resources"), "dir");
  const result = runtime.configDoctor(f.root, {}, { runId: "candidate-boundary" });
  assert.equal(result.ok, false);
  assert.equal(result.receipt.validationStatus, "failed");
  assert.ok(result.receipt.checkedFiles.every(file => !file.path.startsWith("src/main/resources/")));
});
test("共用TCP实现正确解析Nacos端口，非法参数不产生连接", async t => {
  const calls = [];
  t.mock.method(net.Socket.prototype, "connect", function (port, host) { calls.push({ port, host }); queueMicrotask(() => this.emit("connect")); return this; });
  const result = await probes.probeAll({ nacosHost: "nacos.service:18848" }, { timeoutMs: 100 });
  assert.equal(result.ok, true); assert.deepEqual(calls, [{ host: "nacos.service", port: 18848 }]);
  assert.deepEqual(probes.parseHostPort("[::1]:9000", 8848), { host: "::1", port: 9000 });
  for (const [host, port, timeoutMs] of [["host with spaces", 8848, 100], ["host", 0, 100], ["host", 8848, 0]]) {
    assert.equal((await probes.probeTcp(host, port, { timeoutMs })).ok, false);
  }
  assert.equal(calls.length, 1);
  const partial = await probes.probeAll({ dbHost: "127.0.0.1", dbPort: 0 }, { timeoutMs: 100 });
  assert.equal(partial.ok, false, "已配置的端点缺端口不能被当作未配置而跳过");
  assert.equal(partial.summary.total, 1); assert.equal(calls.length, 1);
  const { validateSchema } = require("../mcp/schema-validator");
  const tool = require("../mcp/registry").TOOLS.find(item => item.name === "wls_be_config");
  for (const probeTimeoutMs of [0, -1, 0.5, 30001]) assert.equal(validateSchema(tool.inputSchema, { subcommand: "doctor", probeTimeoutMs }).valid, false);
  assert.equal(validateSchema(tool.inputSchema, { subcommand: "doctor", probeTimeoutMs: 3000 }).valid, true);
});
test("同步doctor只传数据给固定子进程实现，一次调用复用所有TCP探测", t => {
  const f = fixture(t), trace = path.join(f.root, "trace.jsonl");
  f.write("preload.cjs", `const fs=require('node:fs');const net=require('node:net');net.Socket.prototype.connect=function(port,host){fs.appendFileSync(${JSON.stringify(trace)},JSON.stringify({host,port})+'\\n');queueMicrotask(()=>this.emit('connect'));return this;};`);
  environment(t, { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ""} --require=${path.join(f.root, "preload.cjs")}`.trim() });
  const result = doctor.probeAllSync({ dbHost: "127.0.0.1", dbPort: 3306, nacosHost: "nacos.service:18848" }, { probeTimeoutMs: 100 });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(fs.readFileSync(trace, "utf8").trim().split("\n").map(JSON.parse), [{ host: "127.0.0.1", port: 3306 }, { host: "nacos.service", port: 18848 }]);
  assert.equal(doctor.probeAllSync({ dbHost: "bad host", dbPort: 3306 }, { probeTimeoutMs: 0 }).ok, false);
});
test("运行环境未知或冲突时不回退DEV发起探测", t => {
  const f = fixture(t);
  environment(t, { PROFILES_ACTIVE: undefined, SPRING_PROFILES_ACTIVE: undefined, WL_PROJECT_ENV: undefined });
  const unknown = doctor.runConfigDoctor(f.root, { probe: true });
  assert.ok(unknown.checks.some(check => check.id === "probe-profile" && !check.ok));
  process.env.PROFILES_ACTIVE = "sit"; process.env.WL_PROJECT_ENV = "dev";
  const conflict = doctor.runConfigDoctor(f.root, { probe: true });
  assert.ok(conflict.checks.some(check => check.id === "probe-profile" && !check.ok));
  assert.equal(conflict.checks.some(check => check.id === "probe-db"), false);
});
