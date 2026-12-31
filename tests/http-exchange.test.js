"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { contract, collaboration } = require("..");
const { validateHttpExchange: validate } = contract;

function robot() {
  const route = { method: "GET", path: "/sys/users" };
  return {
    route,
    contract: {
      schemaVersion: 1,
      envelope: { successCode: 0, pageFields: ["list", "total", "page", "pageSize"], numericCounters: ["total", "page", "pageSize"] },
      forbiddenResponseFields: ["password", "passwordHash", "securityVersion", "userSecurityVersion", "contextSecurityVersion"],
      routes: [{ ...route, response: "Result<PageResult<UserVO>>", body: null, query: [] }, { ...route, method: "POST" }],
      queryModels: { "sample.UserPageQuery": { page: "Integer", pageSize: "Integer", keyword: "String", status: "Integer" } },
      responses: { "sample.UserVO": { id: { jsonType: "string" }, status: { jsonType: "number" }, roleIds: { jsonType: "array" } } },
    },
    request: { method: "GET", url: "/sys/users?page=2&pageSize=10&keyword=private-search&status=1" },
    response: { status: 200, body: { code: 0, data: { list: [{ id: "private-id", status: 1, roleIds: [] }], page: 2, pageSize: 10, total: 11 } } },
  };
}

function company() {
  const root = path.resolve(__dirname, "..");
  const loaded = contract.loadContract(path.join(root, "files/.github/templates/examples/feature-category.contract.json"), { projectRoot: root });
  const manifest = collaboration.buildManifest(loaded.contract, loaded.profile, loaded.deliveryProfile);
  const { method, externalPath } = manifest.operations.page;
  return {
    route: { method, path: externalPath }, contract: manifest,
    request: { method, url: externalPath, body: { current: 1, size: 10 } },
    response: { status: 200, body: { code: 2000, data: { records: [{ id: "private-id" }], total: 1 } } },
  };
}

function expectIssue(input, code, status = "failed") {
  const report = validate(input);
  assert.equal(report.ok, false);
  assert.equal(report.status, status);
  assert.ok(report.issues.some(i => i.code === code && i.location && i.message), code);
  assert.doesNotMatch(JSON.stringify(report), /private-/);
}

test("HTTP evidence checks the selected robot route and explicit gateway without writing or claiming live checks", () => {
  const input = robot();
  const original = structuredClone(input);
  const report = validate(input);
  assert.deepEqual(input, original);
  assert.deepEqual(report, { ok: true, status: "passed", scope: "offline-page-exchange",
    runtimeAuthorization: "unverified", liveIntegration: "unverified", issues: [] });
  input.request.url = "http://localhost:3000/api" + input.request.url;
  expectIssue(input, "PATH");
  input.basePath = "/api";
  assert.ok(validate(input).ok);
  input.response.body.data.list = [];
  input.response.body.data.total = 0;
  assert.ok(validate(input).ok);
});

test("HTTP evidence rejects absent captures and ambiguous or incompatible contracts", () => {
  for (const change of [
    c => c.schemaVersion++, c => c.kind = "future", c => c.operations = {}, c => c.routes.push(c.routes[0]),
    c => c.routes[0].response = "Result<UserVO>", c => c.envelope.numericCounters.pop(),
    c => c.queryModels.other = {}, c => c.responses["other.UserVO"] = {}, c => delete c.responses,
    c => delete c.forbiddenResponseFields, c => c.responses["sample.UserVO"].id = {},
  ]) {
    const input = robot();
    change(input.contract);
    expectIssue(input, "UNSUPPORTED_CONTRACT_OR_ROUTE", "unverified");
  }
  expectIssue({}, "MISSING_REQUEST", "unverified");
  expectIssue({ ...robot(), response: null }, "MISSING_RESPONSE", "unverified");
  expectIssue({ ...robot(), basePath: "//private-host" }, "BASE_PATH", "unverified");
});

test("HTTP evidence detects wrong operation, field names, duplicate and malformed query parameters", () => {
  for (const [change, code] of [
    [{ method: "POST" }, "METHOD"], [{ body: {} }, "UNEXPECTED_BODY"], [{ url: "/sys/roles" }, "PATH"],
    [{ url: "/sys/other/../users?page=2&pageSize=10" }, "PATH"], [{ url: "http://a:bad/sys/users" }, "PATH"],
    [{ url: "/sys/users?current=2&size=10" }, "UNKNOWN_QUERY"], [{ url: "/sys/users" }, "REQUEST_PAGE"],
    [{ url: "/sys/users?page=2&page=2&pageSize=10" }, "DUPLICATE_QUERY"],
    [{ url: "/sys/users?page=2&pageSize=10&status=2147483648" }, "QUERY_INTEGER"],
    [{ url: "/sys/users?page=2&pageSize=1e1" }, "QUERY_INTEGER"],
    [{ url: "/sys/users?page=2&pageSize=10&private-filter=1" }, "UNKNOWN_QUERY"],
  ]) {
    const input = robot();
    Object.assign(input.request, change);
    expectIssue(input, code);
  }
});

test("HTTP evidence checks status, success code, counters, row types and pagination bounds", () => {
  const denied = robot();
  denied.response = { status: 403, body: { code: 403, message: "private-error" } };
  assert.deepEqual(validate(denied).issues.map(i => i.code), ["HTTP_STATUS"]);
  for (const [change, code] of [
    [r => r.status = 403, "HTTP_STATUS"], [r => r.body = "private-error", "JSON_OBJECT"],
    [r => r.body.code = "0", "SUCCESS_CODE"], [r => r.body.code = 2000, "SUCCESS_CODE"],
    [r => r.body.data = null, "PAGE_DATA"], [r => r.body.data.page = 1, "PAGE_MISMATCH"],
    [r => r.body.data.pageSize = 20, "PAGE_MISMATCH"], [r => delete r.body.data.page, "PAGE_COUNTER"],
    [r => r.body.data.pageSize = "10", "PAGE_COUNTER"], [r => r.body.data.total = -1, "TOTAL"],
    [r => r.body.data.total = 10, "PAGE_BOUNDS"], [r => r.body.data.list = {}, "LIST"],
    [r => r.body.data.list = [null], "ROW"], [r => r.body.data.list = [{}], "ROW"],
    [r => r.body.data.list[0].id = 9, "ROW_FIELD"], [r => r.body.data.list[0].roleIds = {}, "ROW_FIELD"],
  ]) {
    const input = robot();
    change(input.response);
    expectIssue(input, code);
  }
});

test("HTTP evidence locates forbidden fields at any level without leaking dynamic keys or values", () => {
  const input = robot();
  input.request.headers = { authorization: "private-token" };
  input.response.body.message = "private-message";
  input.response.body.data.list[0]["private-key"] = [{ passwordHash: "private-secret" }];
  input.response.body.securityVersion = null;
  expectIssue(input, "FORBIDDEN_FIELD");
  assert.deepEqual(validate(input).issues.map(i => i.location),
    ["response.body.data.list[0].*[0].passwordHash", "response.body.securityVersion"]);
  input.response.body.data.list = Array(100).fill(null).map(() => ({ password: "private-value" }));
  assert.equal(validate(input).issues.length, 20);
  input.response.body.data.list = [];
  input.response.body.more = Array(100).fill(0).reduce(v => [v], {});
  expectIssue(input, "DEPTH");
});

test("HTTP evidence consumes the package's real company manifest with isolated POST body, code and records paths", () => {
  const input = company();
  assert.ok(validate(input).ok);
  const other = robot();
  expectIssue({ ...other, response: input.response }, "SUCCESS_CODE");
  expectIssue({ ...input, response: other.response }, "SUCCESS_CODE");
  other.response.body.code = 2000;
  expectIssue({ ...input, response: other.response }, "LIST");
  expectIssue({ ...input, request: other.request }, "REQUEST_PAGE");
  input.response.body.data.records = [{ categoryName: "private-name" }];
  expectIssue(input, "ROW_FIELD");
  input.request.body.size = 201;
  expectIssue(input, "REQUEST_PAGE");
  input.contract.protocolVersion = "0.1";
  expectIssue(input, "UNSUPPORTED_CONTRACT_OR_ROUTE", "unverified");
});

test("POST pagination defaults cover only omitted optional fields, never null or expected wire values", () => {
  const input = company();
  for (const body of [{}, { current: 1 }, { size: 10 }, { size: 200 }]) {
    input.request.body = body;
    assert.ok(validate(input).ok);
  }
  for (const body of [undefined, null, [], new Map(), { current: null }, { size: null },
    { current: 0 }, { size: 0 }, { current: -1 }, { size: 201 }]) {
    input.request.body = body;
    expectIssue(input, "REQUEST_PAGE");
  }
  input.request.body = {};
  input.response.body.data.current = 2;
  expectIssue(input, "PAGE_MISMATCH");
  input.response.body.data.current = 1;
  input.expected = { params: { current: 1 } };
  expectIssue(input, "EXPECTED_PARAM");
  delete input.expected;
  const size = input.contract.models.pageRequest.find(field => field.name === "size");
  size.required = true;
  expectIssue(input, "REQUEST_PAGE");
  size.required = false;
  size.default = 25;
  expectIssue(input, "REQUEST_PAGE");
  input.contract.transport.pagination.defaultSize = 25;
  input.response.body.data.size = 25;
  assert.ok(validate(input).ok);
  input.response.body.data.records = Array.from({ length: 26 }, () => ({ id: "private-id" }));
  input.response.body.data.total = 26;
  expectIssue(input, "PAGE_BOUNDS");
});

test("HTTP expectations compare the submitted page independently of a matching request and response", () => {
  const input = robot();
  input.expected = { params: { page: 2, pageSize: 10, keyword: "组别 + 甲", status: 1 }, rowKey: "id" };
  input.request.url = "/sys/users?" + new URLSearchParams({ status: 1, keyword: "组别 + 甲", pageSize: 10, page: 2 });
  assert.equal(validate(input).ok, true);
  input.request.url = input.request.url.replace("page=2", "page=1");
  input.response.body.data.page = 1;
  expectIssue(input, "EXPECTED_PARAM");
  assert.deepEqual(validate(input).issues.map(i => i.location), ["request.query.page"]);
  delete input.expected.params.page;
  assert.equal(validate(input).ok, true);
  input.request.url = "/sys/users?page=1&pageSize=10&status=1&keyword=private-draft";
  expectIssue(input, "EXPECTED_PARAM");
  assert.doesNotMatch(JSON.stringify(validate(input)), /组别|sys\/users/);
  input.request.url = "/sys/users?page=1&pageSize=10&status=1";
  expectIssue(input, "EXPECTED_PARAM");
  input.expected = { params: { keyword: null } };
  assert.equal(validate(input).ok, true);
  input.request.url += "&keyword=";
  expectIssue(input, "EXPECTED_PARAM");
  input.expected.params.keyword = "";
  assert.equal(validate(input).ok, true);
});

test("HTTP row keys apply only to the declared field within one page and accept empty pages", () => {
  const input = robot();
  const data = input.response.body.data;
  data.total = 12;
  data.list.push({ ...data.list[0] });
  assert.equal(validate(input).ok, true);
  input.expected = { rowKey: "id" };
  expectIssue(input, "ROW_KEY_DUPLICATE");
  assert.equal(validate(input).issues[0].location, "response.body.data.list[1].id");
  data.list[1].id = "private-other";
  assert.equal(validate(input).ok, true);
  for (const row of [{}, { status: 1 }, { id: null }, { id: "  " }]) {
    data.list[1] = row;
    expectIssue(input, "ROW_KEY_MISSING");
  }
  data.list = [];
  assert.equal(validate(input).ok, true);
  data.list = [{ status: 0 }, { status: 1 }];
  input.expected = { rowKey: "status" };
  assert.equal(validate(input).ok, true);
});

test("HTTP manifest expectations read the real body model rather than query arguments", () => {
  const input = company();
  input.expected = { params: { current: 1, size: 10, categoryName: "private-saved" }, rowKey: "id" };
  input.request.url += "?categoryName=private-saved";
  expectIssue(input, "EXPECTED_PARAM");
  input.request.body.categoryName = "private-draft";
  expectIssue(input, "EXPECTED_PARAM");
  assert.equal(validate(input).issues[0].location, "request.body.categoryName");
  input.request.body.categoryName = "private-saved";
  assert.ok(validate(input).ok);
  input.request.body.current = 2;
  expectIssue(input, "EXPECTED_PARAM");
  input.request.body.current = 1;
  input.response.body.data.records = [{ categoryName: "private-saved" }];
  expectIssue(input, "ROW_KEY_MISSING");
  input.expected = { params: { page: 1 } };
  expectIssue(input, "INVALID_EXPECTED", "unverified");
  input.expected = { params: { size: 201 } };
  expectIssue(input, "INVALID_EXPECTED", "unverified");
});

test("HTTP invalid expectations never reveal submitted names, URLs or values", () => {
  const input = robot();
  for (const expected of [
    null, 1, "private-data", [], {}, { params: null }, { params: [] }, { params: {} },
    { rowKey: "roleIds" }, { rowKey: "" }, { rowKey: "private-key" }, { rowKey: "privateKey" },
    { rowKey: ["id"] }, { rowKey: "id", "private-field": true }, { params: { page: 0 } },
    { params: { page: "2" } }, { params: { pageSize: null } }, { params: { status: 2147483648 } },
    { params: { privateFilter: "private-data" } }, { params: { keyword: {} } }, { params: { current: 1 } },
    { params: { 'https://example.test/private-url': 1 } },
    Object.assign(Object.create({ rowKey: "private-key" }), { params: { page: 2 } }),
    { rowKey: "id", params: new Map([["private-filter", "private-data"]]) },
  ]) {
    input.expected = expected;
    expectIssue(input, "INVALID_EXPECTED", "unverified");
    assert.doesNotMatch(JSON.stringify(validate(input)), /privateKey|privateFilter|example\.test/);
  }
});
