"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const net = require("node:net");
const doctor = require("../lib/config-doctor");
const probes = require("../lib/config-probe");

function fixture(t, profile) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-probe-environment-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const plan = require("../lib/config-init").buildInitPlan(root, {
    project: "wl-test", module: "test", port: 9101, datasourceType: "mysql", dbCluster: "pt", customer: "internal",
  });
  for (const action of plan.actions) {
    let content = action.content;
    if (action.kind === "bootstrap") content = content.replace("${PROFILES_ACTIVE}", profile);
    if (action.kind === "env-matrix") {
      content = content.replace("    redis:\n", "      sit:\n        host: db-sit\n        port: 3306\n    redis:\n")
        .replace("    k8s:\n", "      sit:\n        host: redis-sit\n        port: 6379\n    k8s:\n");
    }
    const file = path.join(root, action.rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

function environment(t, values = {}) {
  const keys = ["PROFILES_ACTIVE", "SPRING_PROFILES_ACTIVE", "WL_PROJECT_ENV", "WL_ALLOW_PRODUCTION_WRITES"];
  const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function mockedProbeChild(t) {
  const calls = [];
  t.mock.method(childProcess, "spawnSync", (executable, args) => {
    const config = JSON.parse(args[3]);
    calls.push({ executable, config, options: JSON.parse(args[4]) });
    return { status: 0, stdout: JSON.stringify({ ok: true, results: [
      { kind: "db", label: "数据库", host: config.dbHost, port: config.dbPort, ok: true, latencyMs: 0 },
    ] }), stderr: "" };
  });
  return calls;
}

test("profile占位符的DEV默认值不能替代缺失的运行环境发起探测", t => {
  environment(t);
  const calls = mockedProbeChild(t);
  const result = doctor.runConfigDoctor(fixture(t, "${PROFILES_ACTIVE:dev}"), { probe: true });
  assert.equal(calls.length, 0);
  assert.ok(result.checks.some(check => check.id === "probe-profile" && !check.ok));
});

test("已注入SIT可探测，空profile与未生效的DEV默认值均不制造冲突", t => {
  environment(t, { PROFILES_ACTIVE: "sit" });
  const calls = mockedProbeChild(t);
  for (const profile of ["${PROFILES_ACTIVE}", "${PROFILES_ACTIVE:dev}"]) {
    const result = doctor.runConfigDoctor(fixture(t, profile), { probe: true });
    assert.equal(result.ok, true, JSON.stringify(result.checks));
    assert.ok(result.checks.some(check => check.id === "probe-db" && check.ok));
    assert.equal(result.checks.some(check => check.id === "probe-profile"), false);
  }
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.config.dbHost === "db-sit" && call.config.redisHost === "redis-sit"));
});

test("显式静态profile提供唯一运行环境时允许探测对应矩阵", t => {
  environment(t);
  const calls = mockedProbeChild(t);
  const result = doctor.runConfigDoctor(fixture(t, "sit"), { probe: true });
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].config.dbHost, "db-sit");
});

test("运行环境信号冲突或未知时不执行探测子进程", t => {
  environment(t, { PROFILES_ACTIVE: "sit", WL_PROJECT_ENV: "dev" });
  const calls = mockedProbeChild(t);
  const root = fixture(t, "${PROFILES_ACTIVE}");
  const conflicting = doctor.runConfigDoctor(root, { probe: true });
  assert.ok(conflicting.checks.some(check => check.id === "probe-profile" && !check.ok));
  delete process.env.WL_PROJECT_ENV;
  process.env.PROFILES_ACTIVE = "unknown";
  const unknown = doctor.runConfigDoctor(root, { probe: true });
  assert.ok(unknown.checks.some(check => check.id === "probe-profile" && !check.ok));
  assert.equal(calls.length, 0);
});

test("同步异步空地址与非法timeout均不报成功且不产生连接", async t => {
  let connections = 0;
  t.mock.method(net.Socket.prototype, "connect", function () {
    connections += 1;
    throw new Error("unexpected probe connection in invalid-input fixture");
  });
  assert.equal((await probes.probeAll({})).ok, false);
  assert.equal(doctor.probeAllSync({}).ok, false);
  for (const timeoutMs of [0, -1, 0.5, 30001, null, "100"]) {
    const asyncResult = await probes.probeAll({}, { timeoutMs });
    const syncResult = doctor.probeAllSync({}, { probeTimeoutMs: timeoutMs });
    assert.equal(asyncResult.ok, false);
    assert.equal(syncResult.ok, false);
    assert.equal(asyncResult.results[0].reason, "invalid-probe-input");
    assert.equal(syncResult.results[0].reason, "invalid-probe-input");
  }
  assert.equal(connections, 0);
});
