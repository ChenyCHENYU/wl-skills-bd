"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { contract, collaboration } = require("..");
const { validateWriteReadback: validate } = contract;

function robot() {
  const route = { method: "PUT", path: "/sys/users/{id}" };
  const list = { method: "GET", path: "/sys/users" };
  const users = {
    schemaVersion: 1, forbiddenResponseFields: ["password", "passwordHash"],
    envelope: { successCode: 0, pageFields: ["list", "total", "page", "pageSize"], numericCounters: ["total", "page", "pageSize"] },
    routes: [
      { ...route, body: "UserSaveRequest", response: "Result<Void>" },
      { ...list, method: "POST", body: "UserSaveRequest", response: "Result<String>" },
      { ...list, response: "Result<PageResult<UserVO>>" },
      { ...route, method: "GET", response: "Result<UserVO>" },
    ],
    queryModels: { "sample.UserPageQuery": { page: "Integer", pageSize: "Integer", keyword: "String" } },
    requests: { "sample.UserSaveRequest": { fields: {
      username: { javaType: "String", validation: { NotBlank: {} } },
      nickname: { javaType: "String" }, roleIds: { javaType: "List<String>" }, revision: { javaType: "Integer" },
      email: { javaType: "String" }, membershipRevision: { javaType: "Integer" },
    } } },
    responses: { "sample.UserVO": { id: { jsonType: "string" }, nickname: { jsonType: "string" },
      revision: { jsonType: "number" }, roleIds: { jsonType: "array" }, email: { jsonType: "string" } } },
  };
  const id = "private-8";
  const body = { nickname: "private-name", roleIds: ["private-role"], revision: 1, email: null, membershipRevision: 4 };
  const row = { id, nickname: body.nickname, roleIds: body.roleIds.slice(), email: null, revision: 2 };
  const data = { page: 1, pageSize: 10, list: [row], total: 1 };
  return { contract: users, route, expected: { id, body },
    writes: [{ request: { seq: 1, method: "PUT", url: "/sys/users/" + id,
      body: { ...structuredClone(body), username: "private-login", password: "" } },
      response: { seq: 2, status: 200, body: { code: 0, data: null } } }],
    reads: [{ contract: users, route: list,
      expected: { params: { page: 1, pageSize: 10 }, rowKey: "id", id, fields: { revision: 2 },
        fromBody: { nickname: "nickname", roleIds: "roleIds", email: "email" } },
      request: { seq: 3, method: "GET", url: "/sys/users?page=1&pageSize=10" },
      response: { seq: 4, status: 200, body: { code: 0, data } } }],
  };
}

function company() {
  const path = require("node:path");
  const root = path.resolve(__dirname, "..");
  const loaded = contract.loadContract(path.join(root, "files/.github/templates/examples/feature-category.contract.json"), { projectRoot: root });
  const source = collaboration.buildManifest(loaded.contract, loaded.profile, loaded.deliveryProfile);
  const id = "private-cat";
  const categoryName = "private-name";
  const body = { id, categoryName, revision: 1 };
  const operation = (manifest, name) => ({ method: manifest.operations[name].method, path: manifest.operations[name].externalPath });
  // Example of a dependent projection with a different route, model and names.
  const target = structuredClone(source);
  target.operations.page.externalPath = "/sales/category/queryPage";
  target.models.pageResponse = [{ name: "sourceId", type: "string" }, { name: "displayName", type: "string" }];
  const linked = { sourceId: id, displayName: categoryName };
  const detail = operation(source, "detail");
  return { contract: source, route: operation(source, "update"), expected: { id, body: { categoryName, revision: 1 } },
    writes: [{ request: { seq: 1, method: "PUT", url: source.operations.update.externalPath, body },
      response: { seq: 2, status: 200, body: { code: 2000 } } }],
    reads: [{ contract: source, route: detail,
      expected: { rowKey: "id", fields: { revision: 2 }, fromBody: { categoryName: "categoryName" } },
      request: { seq: 3, method: "GET", url: detail.path.replace("{id}", id) },
      response: { seq: 6, status: 200, body: { code: 2000, data: { id, categoryName, revision: 2 } } } },
    { contract: target, route: operation(target, "page"), basePath: "/api",
      expected: { params: { current: 1 }, rowKey: "sourceId", fromBody: { displayName: "categoryName" } },
      request: { seq: 4, method: "POST", url: "/api/sales/category/queryPage", body: { current: 1, size: 10 } },
      response: { seq: 5, status: 200, body: { code: 2000, data: { records: [linked], total: 1 } } } }],
  };
}

function check(input, code, status = "failed") {
  const report = validate(input);
  assert.equal(report.status, status, JSON.stringify(report));
  assert.equal(report.ok, false);
  assert.ok(report.issues.some(i => i.code === code && i.location && i.message), JSON.stringify(report));
  assert.doesNotMatch(JSON.stringify(report), /private-|privateUnknown|secret-host/);
  return report;
}

test("Robot updates bind submitted scalar, null, role list and both revision values to one network exchange", () => {
  const input = robot();
  const original = structuredClone(input);
  assert.deepEqual(validate(input), { ok: true, status: "passed", scope: "offline-write-readback", runtimeAuthorization: "unverified",
    liveIntegration: "unverified", checkedReads: 1, requiredReads: 1, issues: [] });
  assert.deepEqual(input, original);
  for (const patch of [{ nickname: "private-other" }, { roleIds: ["private-wrong"] }, { email: "" }, { username: null }, { username: " " },
    { revision: "1" }, { membershipRevision: 5 }]) {
    const next = robot();
    Object.assign(next.writes[0].request.body, patch);
    check(next, "WRITE_BODY");
  }
});

test("same operation cannot pass on a duplicate submit, timeout, incorrect route, rejected write or error envelope", () => {
  for (const [mutate, code, status] of [
    [v => delete v.writes, "WRITE_MISSING", "unverified"],
    [v => v.writes.push(v.writes[0]), "DUPLICATE_WRITE"],
    [v => delete v.writes[0].response, "WRITE_UNCONFIRMED", "unverified"],
    [v => v.writes[0].request.url = "https://secret-host/sys/users/private-other", "WRONG_OPERATION"],
    [v => v.writes[0].request.method = "POST", "WRONG_OPERATION"],
    [v => v.writes[0].request.body.id = "private-other", "WRITE_ID"],
    [v => v.writes[0].response.status = 409, "HTTP_STATUS"],
    [v => v.writes[0].response.body.code = 2000, "SUCCESS_CODE"],
    [v => v.writes[0].response.body.data = { "private-key": [{ passwordHash: "private-hash" }] }, "FORBIDDEN_FIELD"],
    [v => v.writes[0].response.body = "private-error", "SUCCESS_CODE"],
    [v => v.writes[0].request.body = null, "WRITE_BODY"],
  ]) {
    const input = robot();
    mutate(input);
    assert.equal(check(input, code, status).checkedReads, 0);
  }
});

test("a negative acknowledgement cannot pass with a success code and matching reads", () => {
  for (const input of [company(), robot()]) {
    input.writes[0].response.body.data = false;
    const report = check(input, "WRITE_REJECTED");
    assert.equal(report.checkedReads, 0);
    assert.equal(report.issues[0].location, "writes[0].response.body.data");
  }
});

test("accepted work and undecodable write results do not confirm a commit even with a matching snapshot", () => {
  for (const make of [robot, company]) {
    const pending = make();
    pending.writes[0].response.status = 202;
    assert.equal(check(pending, "WRITE_UNCONFIRMED", "unverified").checkedReads, 0);
    delete pending.writes[0].response.body;
    check(pending, "WRITE_UNCONFIRMED", "unverified");
    const delayed = make();
    delayed.reads[0].response.status = 202;
    check(delayed, "READ_UNCONFIRMED", "unverified");
    for (const data of ["false", [0], { success: false, reason: "private-failure" }, { status: "private-unknown" }]) {
      const input = make();
      input.writes[0].response.body.data = data;
      assert.equal(check(input, "WRITE_RESULT_UNKNOWN", "unverified").checkedReads, 0);
    }
    const contradiction = make();
    contradiction.writes[0].response.body.data = 0;
    contradiction.writes[0].request.body = {};
    check(contradiction, "WRITE_BODY");
  }
});

test("the same read endpoint cannot silently switch contract, identifier or version semantics", () => {
  const mismatched = company();
  const read = mismatched.reads[0];
  read.contract = structuredClone(mismatched.contract);
  read.contract.resource.contractId = "other-resource";
  delete read.expected.fields;
  read.response.body.data.revision = 1;
  check(mismatched, "READ_CONTRACT", "unverified");
  const wrongKey = company();
  const detail = wrongKey.reads[0];
  detail.expected.rowKey = "categoryCode";
  detail.response.body.data.categoryCode = wrongKey.expected.id;
  detail.response.body.data.id = "private-other";
  check(wrongKey, "INVALID_EXPECTED", "unverified");
  const ambiguous = company();
  const target = ambiguous.reads[1].contract;
  target.operations.other = { ...target.operations.page };
  check(ambiguous, "UNSUPPORTED_OPERATION", "unverified");
  delete target.operations.other;
  target.models.pageResponse.push(target.models.pageResponse[0]);
  check(ambiguous, "UNSUPPORTED_OPERATION", "unverified");
  const renamed = company();
  const own = renamed.reads[0];
  own.contract = structuredClone(renamed.contract);
  own.contract.models.detailResponse.reverse()[0].description = "different label";
  assert.equal(validate(renamed).status, "passed");
  own.contract.models.detailResponse[0].type = "boolean";
  check(renamed, "READ_CONTRACT", "unverified");
});

test("cross-module checks require two independent resources under a known scope", () => {
  const scope = { readbackScope: "cross-module" };
  const v = company();
  v.reads.reverse();
  assert.equal(validate(v, scope).status, "passed");
  assert.equal(validate(v, { readbackScope: "unknown" }).issues[0].code, "INVALID_SCOPE");
  v.reads.pop();
  assert.equal(validate(v, scope).issues[0].code, "MISSING_LINKED_READ");
  assert.equal(validate(v).status, "passed");
});

test("explicit downstream coverage is independent of read order, repetition, extra results and transport prefix", () => {
  const v = company();
  const sales = v.reads[1];
  const quality = structuredClone(sales);
  quality.route.path = quality.contract.operations.page.externalPath = "/quality/category/queryPage";
  quality.request.url = quality.basePath + quality.route.path;
  quality.request.seq = 7;
  quality.response.seq = 8;
  v.expected.linkedRoutes = [sales.route, quality.route];
  const missing = check(v, "MISSING_LINKED_READ", "unverified");
  assert.equal(missing.issues[0].location, "expected.linkedRoutes[1]");
  assert.match(missing.issues[0].message, /第 2 个关联查询/);
  assert.equal(missing.requiredReads, 3);
  const duplicate = structuredClone(sales);
  duplicate.request.seq = 9;
  duplicate.response.seq = 10;
  v.reads.push(duplicate);
  check(v, "MISSING_LINKED_READ", "unverified");
  v.reads.unshift(quality);
  assert.equal(validate(v).status, "passed");
  v.expected.linkedRoutes = [sales.route];
  assert.equal(validate(v).status, "passed");
  v.expected.linkedRoutes = [{ ...sales.route, method: "GET" }];
  check(v, "MISSING_LINKED_READ", "unverified");
  for (const linkedRoutes of [null, [], [sales.route, sales.route], [v.route], [{ ...sales.route, path: "private-query" }]]) {
    v.expected.linkedRoutes = linkedRoutes;
    check(v, "INVALID_EXPECTED", "unverified");
  }
  duplicate.route.path = duplicate.contract.operations.page.externalPath = duplicate.request.url;
  delete duplicate.basePath;
  v.expected.linkedRoutes = [sales.route, duplicate.route];
  check(v, "MISSING_LINKED_READ", "unverified");
});

test("single writes reject explicit zero and multiple affected rows even if a later row happens to match", () => {
  for (const v of [company(), robot()]) {
    for (const affectedRows of [0, "0", 2, -1, 1.5, "1", null, false]) {
      v.writes[0].response.body.data = { affectedRows };
      assert.equal(check(v, "WRITE_REJECTED").checkedReads, 0);
    }
    for (const numeric of [0, 1, 2, "0"]) {
      v.writes[0].response.body.data = numeric;
      check(v, "WRITE_RESULT_UNKNOWN", "unverified");
    }
    v.writes[0].response.body.data = { affectedRows: 1 };
    assert.equal(validate(v).ok, true);
  }
});

test("same-resource detail checks the submitted version without assuming other modules increment it", () => {
  const v = company();
  delete v.reads[0].expected.fields;
  assert.equal(validate(v).ok, true);
  v.reads[0].response.body.data.revision = 1;
  check(v, "READ_FIELD");
  v.reads[0].response.body.data.revision = 3;
  check(v, "REVISION_GAP", "unverified");
  delete v.expected.body.revision;
  check(v, "INVALID_EXPECTED", "unverified");
  const other = robot();
  delete other.reads[0].expected.fields;
  other.reads[0].response.body.data.list[0].revision = 40;
  assert.equal(validate(other).ok, true);
});

test("custom commands preserve the edit snapshot on path and body IDs and never interpret POST as create", () => {
  for (const [method, idFrom] of [["POST", "path"], ["PATCH", "body"], ["PUT", "path"]]) {
    const raw = structuredClone(require("../files/.github/templates/examples/sale-order-master.contract.json"));
    const op = raw.customOperations[0];
    Object.assign(op, { method, idFrom, path: idFrom === "path" ? "submit/{id}" : "submit",
      requestFields: [{ name: "expectedRevision", javaType: "Integer", required: true, comment: "编辑时版本" }] });
    const c = contract.validateContract(raw, { projectRoot: __dirname });
    assert.equal(c.ok, true, JSON.stringify(c.errors));
    const source = collaboration.buildManifest(c.contract, c.profile, c.deliveryProfile);
    const submit = source.operations.submit.externalPath;
    const detail = source.operations.detail.externalPath;
    const id = "private-order";
    const body = { ...(idFrom === "body" ? { id } : {}), expectedRevision: 0 };
    const v = { contract: source, route: { method, path: submit }, expected: { id, body: { expectedRevision: 0 } },
      writes: [{ request: { seq: 1, method, url: submit.replace("{id}", id), body },
        response: { seq: 2, status: 200, body: { code: 2000 } } }],
      reads: [{ contract: source, route: { method: "GET", path: detail },
        expected: { rowKey: "id", fields: { status: "SUBMITTED" } },
        request: { seq: 3, method: "GET", url: detail.replace("{id}", id) },
        response: { seq: 4, status: 200, body: { code: 2000, data: { id, status: "SUBMITTED", revision: 1 } } } }] };
    assert.equal(validate(v).ok, true, JSON.stringify(validate(v)));
    v.reads[0].response.body.data.revision = 0;
    check(v, "READ_FIELD");
    body.expectedRevision = 1;
    check(v, "WRITE_BODY");
    body.expectedRevision = 0;
    if (idFrom === "body") body.id = "private-bad";
    else v.writes[0].request.url = submit.replace("{id}", "private-bad");
    check(v, idFrom === "body" ? "WRITE_ID" : "WRONG_OPERATION");
  }
});

test("a successful response does not cover missing, duplicated, earlier or out-of-order network events", () => {
  for (const [mutate, code, status] of [
    [v => v.reads = [], "MISSING_READ"], [v => delete v.reads[0].response, "MISSING_READ"],
    [v => v.reads.push(v.reads[0]), "SEQUENCE"], [v => delete v.writes[0].request.seq, "SEQUENCE"],
    [v => v.reads[0].response.seq = 0, "SEQUENCE"], [v => v.reads[0].request.seq = 2, "SEQUENCE"],
    [v => v.reads[0].request.seq = 0, "READ_BEFORE_WRITE", "failed"],
  ]) {
    const input = robot();
    mutate(input);
    check(input, code, status || "unverified");
  }
});

test("readback retains page checks, rejects drafts, distinguishes missing row from stale fields and checks by key", () => {
  for (const [mutate, code, status] of [
    [r => r.response.body.data.list[0].id = "private-other", "READ_MISSING_ROW", "unverified"],
    [r => r.response.body.data.list[0].nickname = "private-stale", "READ_FIELD"],
    [r => r.response.body.data.list[0].revision = 1, "READ_FIELD"],
    [r => delete r.response.body.data.list[0].email, "READ_FIELD"],
    [r => r.response.body.data.list[0].roleIds = [], "READ_FIELD"],
    [r => r.response.body.data.page = 2, "PAGE_MISMATCH"],
    [r => r.expected.params.page = 2, "EXPECTED_PARAM"],
    [r => r.response.body.data.list.push(r.response.body.data.list[0]), "ROW_KEY_DUPLICATE"],
    [r => r.response.body.data.list[0].password = "private", "FORBIDDEN_FIELD"],
    [r => r.expected.params.privateUnknown = "private", "INVALID_EXPECTED", "unverified"],
  ]) {
    const input = robot();
    mutate(input.reads[0]);
    check(input, code, status);
  }
  const v = robot();
  v.reads[0].response.body.data.list.unshift({ id: "private-other", nickname: "private-unrelated" });
  v.reads[0].response.body.data.total = 2;
  assert.equal(validate(v).ok, true);
});

test("a company edit requires both the current detail and the independent downstream field mapping", () => {
  const input = company();
  assert.equal(validate(input).checkedReads, 2);
  assert.equal(validate(input).ok, true);
  input.reads[1].response.body.data.records[0].displayName = "private-stale";
  assert.equal(check(input, "READ_FIELD").issues[0].location, "reads[1].response.body.data.records[0].displayName");
  delete input.reads[1].request;
  assert.equal(check(input, "MISSING_READ", "unverified").checkedReads, 1);
  input.reads[0].response.body.data.id = "private-other";
  check(input, "READ_ID");
  input.writes[0].request.body.id = "private-other";
  check(input, "WRITE_ID");
});

test("a created record uses the returned ID to check detail and subsequent page, without trusting another row", () => {
  for (const v of [robot(), company()]) {
    const companyMode = !!v.contract.kind;
    const create = companyMode ? v.contract.operations.create.externalPath : "/sys/users";
    const id = v.expected.id;
    v.route = { method: "POST", path: create };
    delete v.expected.id;
    Object.assign(v.writes[0].request, { method: "POST", url: create });
    delete v.expected.body.revision;
    delete v.writes[0].request.body.id;
    delete v.writes[0].request.body.revision;
    if (companyMode) v.writes[0].request.body.categoryCode = "private-cat-code";
    else {
      v.reads.push({ contract: v.contract, route: { method: "GET", path: "/sys/users/{id}" },
        expected: { rowKey: "id", fields: { revision: 2 } },
        request: { seq: 5, method: "GET", url: create + "/" + id },
        response: { seq: 6, status: 200, body: { code: 0, data: v.reads[0].response.body.data.list[0] } } });
    }
    v.writes[0].response.body.data = id;
    assert.equal(validate(v).ok, true, JSON.stringify(validate(v)));
    v.writes[0].response.body.data = 0;
    check(v, "WRITE_ID");
    v.writes[0].response.body.data = "private-wrong";
    check(v, companyMode ? "WRONG_OPERATION" : "READ_ID");
    v.writes[0].response.body.data = null;
    check(v, "WRITE_ID");
  }
});

test("ambiguous models, mixed contracts and malformed expectations are unverified and never leak submitted data", () => {
  for (const change of [
    v => v.contract.schemaVersion++, v => v.contract.kind = "other", v => v.contract.operations = {},
    v => v.contract.routes.push(v.contract.routes[0]), v => v.contract.requests["other.UserSaveRequest"] = {},
    v => v.contract.routes[0].response = "Result<UserVO>", v => delete v.contract.forbiddenResponseFields,
    v => v.route.path = "/sys/users", v => v.reads[0].route.path = "/unknown", v => v.basePath = "//private-gateway",
  ]) {
    const v = robot(); change(v); check(v, "UNSUPPORTED_OPERATION", "unverified");
  }
  for (const change of [v => v.expected.id = "../private-other", v => v.expected.body = {}, v => v.expected.body.privateUnknown = "private-foo",
    v => v.expected.body.roleIds = [2], v => v.reads[0].expected.fromBody.roleIds = "privateUnknown",
    v => v.reads[0].expected.fields.id = "private-other", v => v.reads[0].expected.fields.nickname = "private-name",
    v => v.reads[0].expected.rowKey = "revision", v => v.reads[0].expected.fields = new Map(), v => v.reads[0].expected.fromBody = null]) {
    const input = robot(); change(input); check(input, "INVALID_EXPECTED", "unverified");
  }
});

function captureProject(t) {
  const fs = require("node:fs");
  const path = require("node:path");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(require("node:os").tmpdir(), "bd-readback-")));
  const previous = process.env.WL_PROJECT_ROOT;
  const priorRun = process.env.WL_TASK_RUN_ID;
  process.env.WL_PROJECT_ROOT = root;
  delete process.env.WL_TASK_RUN_ID;
  t.after(() => {
    if (previous === undefined) delete process.env.WL_PROJECT_ROOT; else process.env.WL_PROJECT_ROOT = previous;
    if (priorRun === undefined) delete process.env.WL_TASK_RUN_ID; else process.env.WL_TASK_RUN_ID = priorRun;
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(root, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion><groupId>test</groupId><artifactId>demo</artifactId><version>1</version></project>");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ private: true, devDependencies: { "@agile-team/wl-skills-bd": "*" } }));
  const invoke = (...args) => require("node:child_process").spawnSync(process.execPath,
    [path.resolve(__dirname, "../bin/wl-skills-bd.js"), "troubleshoot", "--target", root, "--json", ...args], { cwd: root, encoding: "utf8" });
  const tool = "wls_be_troubleshoot";
  const runtime = require("../lib/task-runtime");
  const handler = require("../mcp/registry").HANDLERS[tool];
  const mcp = args => {
    assert.equal(require("../mcp/schema-validator").validateSchema(handler.inputSchema, args).valid, true);
    const result = runtime.observation.withMcpInvocation(tool, () => handler.handle(args));
    return require("../mcp/tool-result").withExecutionReceipt(result, tool);
  };
  const file = "capture.json";
  const save = value => fs.writeFileSync(path.join(root, file), typeof value === "string" ? value : JSON.stringify(value));
  return { root, fs, path, invoke, mcp, runtime, file, save };
}

test("CLI 和 MCP 核对同一任务的写后回读，独立验证项可闭环、可失效，不误报线上联调通过", t => {
  const { root, invoke, mcp, runtime, file, save } = captureProject(t);
  const runId = "cross-module";
  const status = () => runtime.status(root, { runId });
  const plan = runtime.task(root, "检查用户保存后，列表和关联模块是否同步", { runId });
  assert.equal(plan.decision.readbackScope, "cross-module");
  assert.ok(status().pendingChecks.includes("write-readback"));
  const sample = company();
  const primary = sample.reads[0];
  for (const reads of [[primary], [primary, { ...primary, request: { ...primary.request, seq: 7 }, response: { ...primary.response, seq: 8 } }]]) {
    save({ ...sample, reads });
    const partial = mcp({ runId, readbackFile: file });
    assert.ok(!partial.isError, partial.text);
    assert.equal(partial.structuredContent.issues[0]?.code, "MISSING_LINKED_READ");
    assert.ok(status().pendingChecks.includes("write-readback"));
    assert.doesNotMatch(partial.text, /调用=失败/);
  }
  const singleResource = robot();
  const detail = singleResource.reads[0];
  singleResource.reads.push({ contract: singleResource.contract, route: { method: "GET", path: "/sys/users/{id}" },
    expected: { rowKey: "id", fromBody: { nickname: "nickname" } },
    request: { seq: 5, method: "GET", url: "/sys/users/" + singleResource.expected.id },
    response: { seq: 6, status: 200, body: { code: 0, data: detail.response.body.data.list[0] } } });
  assert.equal(validate(singleResource).status, "passed");
  save(singleResource);
  assert.equal(mcp({ runId, readbackFile: file }).structuredContent.issues[0]?.code, "MISSING_LINKED_READ");
  // Splitting a gateway prefix out of the same query cannot turn a second
  // observation of the same resource into a downstream check.
  const alias = structuredClone(primary);
  alias.basePath = "/mdm";
  alias.route.path = alias.route.path.slice(alias.basePath.length);
  alias.contract.operations.detail.externalPath = alias.route.path;
  alias.request.seq = 7;
  alias.response.seq = 8;
  save({ ...sample, reads: [primary, alias] });
  assert.equal(mcp({ runId, readbackFile: file }).structuredContent.issues[0]?.code, "MISSING_LINKED_READ");
  assert.ok(status().pendingChecks.includes("write-readback"));
  const independentValues = structuredClone(sample);
  independentValues.reads[1].expected.fields = { displayName: sample.expected.body.categoryName };
  delete independentValues.reads[1].expected.fromBody;
  save(independentValues);
  assert.equal(mcp({ runId, readbackFile: file }).structuredContent.issues[0]?.code, "MISSING_LINKED_READ");
  save(sample);
  const good = invoke("--readback=" + file, "--run-id", runId);
  assert.equal(good.status, 0, good.stderr || good.stdout.slice(0, 500));
  const report = JSON.parse(good.stdout);
  assert.equal(report.liveIntegration, "unverified");
  assert.equal(report.receipt.validationStatus, "passed");
  assert.equal(report.checkedReads, 2);
  assert.ok(!status().pendingChecks.includes("write-readback"));
  assert.ok(status().pendingChecks.includes("B20"));
  sample.reads[1].response.body.data.records[0].displayName = "private-wrong";
  save(sample);
  assert.equal(status().validationStatus, "stale");
  const failure = mcp({ runId, readbackFile: file });
  assert.equal(failure.structuredContent.validationStatus, "failed");
  assert.equal(failure.structuredContent.executionStatus, "completed");
  assert.equal(status().validationStatus, "failed");
  assert.match(failure.text, /READ_FIELD/);
  save(company());
  const repaired = mcp({ runId, readbackFile: file });
  assert.equal(repaired.structuredContent.validationStatus, "passed");
  assert.ok(!status().pendingChecks.includes("write-readback"));
  assert.doesNotMatch(JSON.stringify([good.stdout, failure, repaired, status()]), /private-/);
});

test("单模块回读保持单次查询，脱敏、互斥模式、越界、符号链接和体积限制均适用", t => {
  const { root, fs, path, invoke, mcp, runtime, file, save } = captureProject(t);
  save(robot());
  assert.equal(mcp({ readbackFile: file }).structuredContent.status, "passed");
  assert.equal(fs.existsSync(path.join(root, ".wl-skills")), false);
  const runId = "one-record";
  runtime.task(root, "检查后端写后回读", { runId });
  process.env.WL_TASK_RUN_ID = runId;
  const good = invoke("--readback", file);
  assert.equal(good.status, 0, good.stderr || good.stdout.slice(0, 400));
  assert.equal(JSON.parse(good.stdout).runId, runId);
  assert.ok(!runtime.status(root, { runId }).pendingChecks.includes("write-readback"));
  for (const other of [{ logFile: "a.log" }, { list: true }, { keyword: "OOM" }]) {
    assert.equal(mcp({ readbackFile: file, ...other }).isError, true);
  }
  assert.equal(invoke("--readback", file, "--file", "app.log").status, 1);
  fs.symlinkSync(path.join(root, file), path.join(root, "link.json"));
  for (const readbackFile of ["../capture.json", "folder/../capture.json", "link.json", path.join(root, file), "private.txt", "absent.json"]) {
    assert.equal(mcp({ readbackFile }).isError, true, readbackFile);
  }
  save("x".repeat(1024 * 1024 + 1));
  assert.match(mcp({ readbackFile: file }).text, /1 MiB/);
  save('{"secret":private-SENSITIVE}');
  const invalid = invoke("--readback", file);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /UTF-8 JSON/);
  assert.doesNotMatch(JSON.stringify([mcp({ readbackFile: file }), invalid.stdout, runtime.status(root, { runId })]), /private-SENSITIVE/);
});

test("未明确跨模块的任务也遵循样本声明，补齐第二份关联回读后才能关闭这一项", t => {
  const { root, invoke, mcp, runtime, file, save } = captureProject(t);
  const runId = "declared-reads";
  assert.equal(runtime.task(root, "检查写后回读", { runId }).decision.readbackScope, "record");
  const status = () => runtime.status(root, { runId });
  const sample = company();
  const quality = structuredClone(sample.reads[1]);
  quality.route.path = quality.contract.operations.page.externalPath = "/private-quality/category/queryPage";
  quality.request.url = quality.basePath + quality.route.path;
  quality.request.seq = 7;
  quality.response.seq = 8;
  sample.expected.linkedRoutes = [sample.reads[1].route, quality.route];
  save(sample);
  const pending = invoke("--readback", file, "--run-id", runId);
  assert.equal(pending.status, 1);
  const result = JSON.parse(pending.stdout);
  assert.equal(result.validationStatus, "unverified");
  assert.equal(result.readbackScope, "cross-module");
  assert.equal(result.issues[0].location, "expected.linkedRoutes[1]");
  assert.ok(status().pendingChecks.includes("write-readback"));
  sample.reads.push(quality);
  save(sample);
  const complete = mcp({ runId, readbackFile: file });
  assert.equal(complete.structuredContent.checkedReads, 3);
  assert.equal(complete.structuredContent.validationStatus, "passed");
  assert.ok(!status().pendingChecks.includes("write-readback"));
  sample.writes[0].response.status = 202;
  save(sample);
  const deferred = mcp({ runId, readbackFile: file });
  assert.equal(deferred.structuredContent.validationStatus, "unverified");
  assert.ok(status().pendingChecks.includes("write-readback"));
  assert.doesNotMatch(JSON.stringify([result, complete, deferred, status()]), /private-/);
});
