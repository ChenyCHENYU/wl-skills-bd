"use strict";

const { isDeepStrictEqual } = require("node:util");
const { validateHttpExchange, field, object, requestUrl, pageSpec, checkForbidden } = require("./http-exchange");
const routePath = /^\/[\w./-]+(?:\/\{id\}(?:\/[\w-]+)?)?$/;

const messages = {
  UNSUPPORTED_OPERATION: "请确认操作、请求模型与契约版本，分页或详情需有唯一响应模型。",
  INVALID_SCOPE: "回读范围应为 record 或 cross-module，请核对任务要求。",
  INVALID_EXPECTED: "请按用户实际提交的内容给出契约声明的字段与类型，避免用请求反推预期。",
  WRITE_MISSING: "缺少本次操作的写请求，请按一次提交动作单独取证。",
  DUPLICATE_WRITE: "同一次提交发出多笔写请求，请核对重复触发与实际落库情况。",
  WRITE_UNCONFIRMED: "尚未收到写入完成的确认。先查询原记录或处理结果，避免重复提交。",
  MISSING_READ: "缺少回读证据，请分别核对每个受影响模块。",
  MISSING_LINKED_READ: "请分别回读写入方及关联模块。关联模块需使用独立路由并以 fromBody 映射已确认的提交字段，重复同一资源的查询不能代替。",
  READ_UNCONFIRMED: "回读请求仅被受理，尚未取得最终结果。请等待处理完成后重新查询。",
  READ_CONTRACT: "同一资源的回读契约与写入时不一致，请核对实际路由、模型及版本。",
  SEQUENCE: "请按网络事件顺序为请求、响应分别提供唯一整数序号。",
  READ_BEFORE_WRITE: "回读在本次写入确认前发出，可能读到旧数据，请在确认后重新查询。",
  WRONG_OPERATION: "方法、网关路径或路径上的记录标识与预期不一致。",
  HTTP_STATUS: "未收到成功的 HTTP 状态，请核对服务及实际落库结果。",
  SUCCESS_CODE: "服务未确认业务成功。请核对冲突或失败原因，避免自动重发。",
  FORBIDDEN_FIELD: "响应含契约禁止返回的字段，请检查序列化投影。",
  DEPTH: "响应嵌套超过可核验范围。",
  WRITE_REJECTED: "服务明确返回失败或单条写入影响行数异常，请核对版本和实际落库情况，避免自动重发。",
  WRITE_RESULT_UNKNOWN: "单条更新收到契约未声明的结果，请核实返回含义和实际落库情况，避免重复提交。",
  WRITE_ID: "写入标识不符，请核对已选记录和提交时使用的主键。",
  WRITE_BODY: "缺少必填字段、字段类型错误或与表单提交值不一致。",
  READ_ID: "回读标识与写入标识不一致，请核对模块关联键。",
  READ_MISSING_ROW: "本页没有目标记录，无法判定保存结果。请检查过滤范围或按主键查询详情。",
  READ_FIELD: "回读字段缺失、类型不符或值未同步，请检查关联映射与数据版本。",
  REVISION_GAP: "回读版本跳过了预期版本，可能有其他提交。请核对独立提交记录，勿直接归因于重复写入。",
};

function plain(value) {
  return object(value) && [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function keys(value, allowed) {
  return plain(value) && Object.keys(value).every(name => allowed.includes(name));
}

function validId(value) {
  return typeof value === "string" && !!value.trim() && !/[/?#\\\s]/.test(value) && ![".", ".."].includes(value)
    && value.isWellFormed();
}

function uniqueModel(models, type) {
  const rows = Object.entries(models || {}).filter(([name]) => name.split(".").at(-1) === type);
  return rows.length === 1 ? rows[0][1] : null;
}

function contractIdentity(op, name, method, path, write) {
  let create = method === "POST";
  let revisionField;
  const command = write && ["stateTransition", "command"].includes(op.kind) && op.responseModel === "emptyResponse";
  if (command) {
    if (!["body", "path"].includes(op.idFrom) || path.includes("{id}") !== (op.idFrom === "path")
        || op.requestModel !== "custom_" + name + "_request") return null;
    create = false;
    revisionField = "expectedRevision";
  } else {
    if (method === "PATCH" || name !== (write ? (create ? "create" : "update") : "detail")
        || path.includes("{id}") !== !write) return null;
    if (write && op.responseModel !== (create ? "idResponse" : "emptyResponse")) return null;
    if (write && !create) revisionField = "revision";
  }
  return { create, revisionField };
}

function contractOperation(contract, { method, path }, write) {
  const matches = Object.entries(contract.operations || {}).filter(([, op]) => op?.method === method && op.externalPath === path);
  if (matches.length !== 1) return null;
  const [name, op] = matches[0];
  const successCode = contract.transport?.successCode;
  const columns = contract.models?.[write ? op.requestModel : op.responseModel];
  const identity = contractIdentity(op, name, method, path, write);
  if (!identity) return null;
  const { create, revisionField } = identity;
  if (revisionField && (!Array.isArray(columns) || !columns.some(c =>
    c?.name === revisionField && c.type === "integer" && c.required === true))) return null;
  return { columns, successCode, forbiddenResponseFields: [], create, revisionField };
}

function projectOperation(contract, { method, path }, write) {
  const create = method === "POST";
  let columns;
  if (method === "PATCH") return null;
  const matches = contract.routes.filter(v => v?.method === method && v.path === path);
  const op = matches[0];
  if (matches.length !== 1 || path.includes("{id}") === create || op.query?.length) return null;
  const successCode = contract.envelope?.successCode;
  const forbiddenResponseFields = contract.forbiddenResponseFields;
  if (write) {
    if (!field(op.body) || op.response !== (create ? "Result<String>" : "Result<Void>")) return null;
    const model = uniqueModel(contract.requests, op.body)?.fields;
    if (!plain(model)) return null;
    const types = new Map([["Integer", "integer"], ["String", "string"], ["Boolean", "boolean"], ["List<String>", "strings"]]);
    columns = Object.entries(model).map(([name, item]) => ({ name, type: types.get(item?.javaType),
      required: Boolean(item?.validation?.NotNull || item?.validation?.NotBlank), notBlank: Boolean(item?.validation?.NotBlank) }));
  } else {
    const type = /^Result<(\w+)>$/.exec(op.response)?.[1];
    const model = type && uniqueModel(contract.responses, type);
    if (!plain(model) || op.body != null) return null;
    columns = Object.entries(model).map(([name, item]) => ({ name, type: item?.jsonType }));
  }
  return { columns, successCode, forbiddenResponseFields, create, revisionField: undefined };
}

function validatedPageOperation(page, contract, route) {
  if (new Set(page.columns.map(c => c.name)).size !== page.columns.length) return null;
  if (page.bodyFields != null && (!Array.isArray(page.bodyFields) || page.bodyFields.some(c => !field(c?.name)))) return null;
  if (contract.kind && Object.values(contract.operations).filter(op =>
    op?.method === route.method && op.externalPath === route.path).length !== 1) return null;
  return page;
}

// Normalize only the selected operation. Never try the other project adapter
// when a declaration is incomplete or multiple handlers match a route.
function operation(contract, route, write) {
  if (contract?.schemaVersion !== 1 || !plain(route) || typeof route.path !== "string"
      || !routePath.test(route.path)) return null;
  if (!write) {
    const page = pageSpec(contract, route);
    if (page) return validatedPageOperation(page, contract, route);
  }
  if (write ? !["POST", "PUT", "PATCH"].includes(route.method) : route.method !== "GET") return null;
  let spec;
  if (contract.kind === "wl-api-contract" && !contract.routes && contract.protocolVersion === "1.0") {
    spec = contractOperation(contract, route, write);
  } else if (contract.kind === undefined && !contract.operations && Array.isArray(contract.routes)) {
    spec = projectOperation(contract, route, write);
  }
  return validatedRecordOperation(spec);
}

function validatedRecordOperation(spec) {
  if (!spec) return null;
  const { successCode, forbiddenResponseFields, columns } = spec;
  if (!Number.isSafeInteger(successCode) || !Array.isArray(forbiddenResponseFields) || !forbiddenResponseFields.every(field)
      || !Array.isArray(columns) || !columns.length || columns.some(c => !field(c?.name))
      || new Set(columns.map(c => c.name)).size !== columns.length) return null;
  return spec;
}

function validValue(column, value) {
  if (!column || !["string", "number", "integer", "boolean", "strings", "array"].includes(column.type)) return false;
  if (value === null) return !column.required;
  if (column.notBlank && (typeof value !== "string" || !value.trim())) return false;
  if (column.type === "integer") return Number.isSafeInteger(value);
  if (column.type === "number") return Number.isFinite(value);
  if (column.type === "array" || column.type === "strings") return Array.isArray(value) && value.every(v =>
    typeof v === "string" || (column.type === "array" && (Number.isFinite(v) || typeof v === "boolean")));
  return typeof value === column.type;
}

function expectations(columns, values) {
  return plain(values) && Object.keys(values).length > 0 && Object.entries(values).every(([key, value]) =>
    validValue(columns.find(c => c.name === key), value));
}

// Map response fields only from the independently confirmed subset. Reading
// from an observed body here would allow two modules to agree on a bad value.
function readExpectations(target, match, body) {
  const allowed = ["id", "rowKey", "fields", "fromBody"];
  if (target.list) allowed.push("params");
  if (!keys(match, allowed) || !target.columns.some(c => c.name === match.rowKey && c.type === "string")) return null;
  const { fields = {}, fromBody = {}, rowKey } = match;
  if (!plain(fields) || !plain(fromBody)) return null;
  const values = Object.assign(Object.create(null), fields);
  for (const [key, source] of Object.entries(fromBody)) {
    if (!field(source) || !Object.hasOwn(body, source) || Object.hasOwn(values, key)) return null;
    values[key] = body[source];
  }
  return !Object.hasOwn(values, rowKey) && expectations(target.columns, values) ? values : null;
}

function checkFields(columns, values, actual, code, path, fail) {
  if (!plain(actual)) return fail(code, path);
  for (const column of columns) {
    const { name, required } = column;
    const specified = Object.hasOwn(values, name);
    if (!specified && !required) continue;
    if (!Object.hasOwn(actual, name) || !validValue(column, actual[name])
        || specified && !isDeepStrictEqual(values[name], actual[name])) fail(code, path + "." + name);
  }
}

function checkExchange(target, spec, capture, id, path, fail) {
  const { route, basePath = "" } = target;
  const { request, response } = capture;
  const url = requestUrl(request.url);
  if (!url || request.method !== route.method || url.pathname !== basePath + route.path.replace("{id}", () => encodeURIComponent(id))
      || url.search || request.method === "GET" && request.body != null) fail("WRONG_OPERATION", path + ".request");
  checkForbidden(spec, response.body, (code, loc) => fail(code, path + "." + loc));
  if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
    return fail("HTTP_STATUS", path + ".response.status");
  }
  // An asynchronous acknowledgement can legitimately lack the final envelope.
  if (response.status === 202 && response.body?.code === undefined) return true;
  if (!plain(response.body) || response.body.code !== spec.successCode) return fail("SUCCESS_CODE", path + ".response.body.code");
  return true;
}

function routeKey(route, prefix = "") {
  return typeof route?.method === "string" && typeof route.path === "string" ? route.method + " " + prefix + route.path : null;
}

// A gateway prefix may be recorded separately from the route. Compare both
// the declared operation and the effective path, independent of read order.
function sourceRoutes({ contract, basePath = "", reads }) {
  const routes = contract.routes || Object.values(contract.operations).map(op => ({ method: op?.method, path: op?.externalPath }));
  const declared = new Map();
  const effective = new Map();
  for (const route of routes) {
    if (!routeKey(route)) continue;
    declared.set(routeKey(route), route);
    effective.set(routeKey(route, basePath), route);
  }
  for (const read of reads) {
    const source = declared.get(routeKey(read?.route));
    if (source && typeof read.basePath === "string") effective.set(routeKey(read.route, read.basePath), source);
  }
  return read => declared.get(routeKey(read.route)) || effective.get(routeKey(read.route, read.basePath));
}

// Labels, descriptions and field order are not wire constraints.
function readShape(spec) {
  if (!spec) return null;
  const shape = columns => columns && Object.fromEntries(columns.map(c => [c.name, [c.type, !!c.required]]));
  return { ...spec, columns: shape(spec.columns), bodyFields: shape(spec.bodyFields),
    forbiddenResponseFields: new Set(spec.forbiddenResponseFields) };
}

function requiredRoutes(entries, write, issue) {
  const required = new Map();
  if (entries === undefined) return required;
  if (!Array.isArray(entries) || !entries.length) {
    issue("INVALID_EXPECTED", "expected.linkedRoutes");
    return required;
  }
  for (const [i, entry] of entries.entries()) {
    if (!keys(entry, ["method", "path"]) || !["GET", "POST"].includes(entry.method)
        || typeof entry.path !== "string" || !routePath.test(entry.path) || required.has(routeKey(entry))
        || routeKey(entry) === routeKey(write)) {
      issue("INVALID_EXPECTED", "expected.linkedRoutes[" + i + "]", "请按实际契约列出各关联查询的 method 与 path，不能重复或填入写入路由。");
      break;
    }
    required.set(routeKey(entry), i);
  }
  return required;
}

// Only validated reads reach this step. Count each physical endpoint once,
// including when a capture splits the same gateway path in different places.
function checkCoverage(reads, sourceRoute, required, issue) {
  const destinations = new Set();
  let own = false;
  const declared = required.size > 0;
  for (const read of reads) {
    if (sourceRoute(read)) {
      own = true;
      continue;
    }
    if (!Object.keys(read.expected.fromBody || {}).length) continue;
    const key = routeKey(read.route);
    const destination = routeKey(read.route, read.basePath);
    if (declared && !required.has(key) || destinations.has(destination)) continue;
    required.delete(key);
    destinations.add(destination);
  }
  const missingLink = !declared && !destinations.size;
  if (!own || missingLink) issue("MISSING_LINKED_READ", "reads");
  for (const i of required.values()) issue("MISSING_LINKED_READ", "expected.linkedRoutes[" + i + "]",
    "第 " + (i + 1) + " 个关联查询尚未核实。请核对请求方法、路由和 fromBody 字段映射，重复查询不能代替。");
  return reads.length + required.size + Number(!own) + Number(missingLink);
}

const validBase = value => value === undefined || (typeof value === "string" && /^(?:\/[\w-]+)*$/.test(value));

// Sequence numbers are unique across the write and every read in one trace.
function traceOrder() {
  const seqs = new Set();
  function ordered({ request, response }) {
    const pair = [request.seq, response.seq];
    if (pair.some(n => !Number.isSafeInteger(n) || n < 0 || seqs.has(n)) || pair[0] >= pair[1]) return false;
    pair.forEach(n => seqs.add(n));
    return true;
  }

  return ordered;
}

function checkWriteEnvelope(input, spec, readbackScope, { issue }) {
  const { expected } = input || {};
  if (!["record", "cross-module"].includes(readbackScope)) issue("INVALID_SCOPE", "readbackScope");
  if (!spec || !validBase(input?.basePath)) issue("UNSUPPORTED_OPERATION", "route");
  else if (!keys(expected, ["id", "body", "linkedRoutes"]) || (!spec.create || expected.id !== undefined) && !validId(expected.id)
      || !expectations(spec.columns, expected.body)
      || spec.revisionField && !Object.hasOwn(expected.body, spec.revisionField)) issue("INVALID_EXPECTED", "expected");
}

function checkWriteSequence(writes, { issue, fail, ordered }) {
  if (Array.isArray(writes) && writes.length > 1) fail("DUPLICATE_WRITE", "writes");
  else if (!Array.isArray(writes) || !plain(writes[0]?.request)) issue("WRITE_MISSING", "writes");
  else if (!plain(writes[0].response)) issue("WRITE_UNCONFIRMED", "writes[0].response");
  else if (!ordered(writes[0])) issue("SEQUENCE", "writes[0]");
}

function checkAcknowledgement(input, spec, write, { issue, fail }) {
  if (checkExchange(input, spec, write, input.expected.id, "writes[0]", fail)) {
    const data = write.response.body?.data;
    if (data === false || !spec.create && plain(data) && Object.hasOwn(data, "affectedRows") && data.affectedRows !== 1) {
      fail("WRITE_REJECTED", "writes[0].response.body.data");
    } else if (write.response.status === 202) {
      issue("WRITE_UNCONFIRMED", "writes[0].response.status");
    } else if (!spec.create && data != null && data !== true && !(keys(data, ["affectedRows"]) && data.affectedRows === 1)) {
      issue("WRITE_RESULT_UNKNOWN", "writes[0].response.body.data");
    }
  }
}

function checkWriteResponse(input, spec, write, { issue, fail, issues }) {
  const { route, expected } = input;
  checkAcknowledgement(input, spec, write, { issue, fail });
  checkFields(spec.columns, expected.body, write.request.body, "WRITE_BODY", "writes[0].request.body", fail);
  const id = spec.create ? write.response.body?.data : expected.id;
  if (spec.create) {
    if (!issues.length && (!validId(id) || expected.id !== undefined && id !== expected.id)) fail("WRITE_ID", "writes[0].response.body.data");
  } else if ((!route.path.includes("{id}") || Object.hasOwn(write.request.body || {}, "id")) && write.request.body?.id !== id) {
    fail("WRITE_ID", "writes[0].request.body.id");
  }
  return id;
}

function readRow(read, target, id, path, { issue, fail }) {
  const match = read.expected;
  const key = match.rowKey;
  let row = read.response.body?.data;
  let location = path + ".response.body.data";
  if (target.list) {
    const expectedPage = { rowKey: key };
    if (Object.hasOwn(match, "params")) expectedPage.params = match.params;
    const page = validateHttpExchange({ ...read, expected: expectedPage });
    if (!page.ok) {
      const add = page.status === "failed" ? fail : issue;
      for (const item of page.issues) add(item.code, path + "." + item.location, item.message);
      return null;
    }
    const i = row[target.list].findIndex(value => value[key] === id);
    if (i < 0) {
      issue("READ_MISSING_ROW", location + "." + target.list);
      return null;
    }
    location += "." + target.list + "[" + i + "]";
    row = row[target.list][i];
  } else {
    if (!checkExchange(read, target, read, id, path, fail)) return null;
    if (!plain(row) || !Object.hasOwn(row, key) || row[key] !== id) {
      fail("READ_ID", location + "." + key);
      return null;
    }
  }
  return { row, location };
}

function checkRevision(input, spec, target, own, row, location, { issue, fail, issues }) {
  const { contract, expected } = input;
  // Only the generated resource's own detail has the revision + 1 contract.
  // A different module's projection or Robot response can have independent versions.
  if (spec.revisionField && !target.list && own && own.path === contract.operations.detail?.externalPath) {
    const next = expected.body[spec.revisionField] + 1;
    if (!Number.isSafeInteger(row.revision) || row.revision < next) {
      if (!issues.some(i => i.location === location + ".revision")) fail("READ_FIELD", location + ".revision");
    } else if (row.revision > next) issue("REVISION_GAP", location + ".revision");
  }
}

function sameReadContract(source, destination, target, route) {
  return source.kind === destination.kind
    && source.resource?.contractId === destination.resource?.contractId
    && isDeepStrictEqual(readShape(target), readShape(operation(source, route, false)));
}

function checkRead(read, index, context) {
  const { input, spec, id, sourceRoute, report } = context;
  const { contract, expected, writes } = input;
  const { issue, fail, ordered } = report;
  const path = "reads[" + index + "]";
  if (!plain(read?.request) || !plain(read?.response)) {
    issue("MISSING_READ", path);
    return false;
  }
  const target = operation(read.contract, read.route, false);
  if (!target || !validBase(read.basePath)) {
    issue("UNSUPPORTED_OPERATION", path + ".route");
    return false;
  }
  const match = read.expected;
  const own = sourceRoute(read);
  if (own && !sameReadContract(contract, read.contract, target, own)) {
    issue("READ_CONTRACT", path + ".contract");
    return false;
  }
  const fields = readExpectations(target, match, expected.body);
  if (!fields || own && contract.kind === "wl-api-contract" && match.rowKey !== "id") {
    issue("INVALID_EXPECTED", path + ".expected");
    return false;
  }
  if (match.id !== undefined && match.id !== id) {
    issue("READ_ID", path + ".expected.id");
    return false;
  }
  if (!ordered(read)) {
    issue("SEQUENCE", path);
    return false;
  }
  if (read.request.seq < writes[0].response.seq) {
    fail("READ_BEFORE_WRITE", path + ".request.seq");
    return false;
  }
  if (read.response.status === 202) {
    issue("READ_UNCONFIRMED", path + ".response.status");
    return false;
  }

  const found = readRow(read, target, id, path, report);
  if (!found) return false;
  const { row, location } = found;
  checkFields(target.columns, fields, row, "READ_FIELD", location, fail);
  checkRevision(input, spec, target, own, row, location, report);
  return true;
}

function validateWriteReadback(input, options = {}) {
  const { readbackScope = "record" } = options || {};
  const { contract, route, expected, writes, reads } = input || {};
  const issues = [];
  let failed = false, checkedReads = 0;
  const result = () => ({
    ok: !issues.length, status: failed ? "failed" : issues.length ? "unverified" : "passed",
    scope: "offline-write-readback", runtimeAuthorization: "unverified", liveIntegration: "unverified",
    checkedReads, requiredReads, issues,
  });
  function issue(code, location, message = messages[code]) {
    if (issues.length < 20) issues.push({ code, location, message });
  }
  function fail(...args) {
    failed = true;
    issue(...args);
  }
  const report = { issue, fail, issues, ordered: traceOrder() };
  const spec = operation(contract, route, true);
  checkWriteEnvelope(input, spec, readbackScope, report);
  const required = requiredRoutes(expected?.linkedRoutes, route, issue);
  const crossModule = readbackScope === "cross-module" || required.size > 0;
  let requiredReads = Array.isArray(reads) ? reads.length : 0;
  if (crossModule) requiredReads = Math.max(requiredReads, 2, 1 + required.size);
  checkWriteSequence(writes, report);
  if (issues.length) return result();

  const id = checkWriteResponse(input, spec, writes[0], report);
  // A rejected or uncertain write cannot be rescued by a later matching snapshot.
  if (issues.length) return result();
  if (!Array.isArray(reads) || !reads.length) {
    issue("MISSING_READ", "reads");
    return result();
  }
  const sourceRoute = sourceRoutes(input);
  const context = { input, spec, id, sourceRoute, report };
  for (const [index, read] of reads.entries()) {
    if (checkRead(read, index, context)) checkedReads++;
  }
  if (!issues.length && crossModule) requiredReads = checkCoverage(reads, sourceRoute, required, issue);
  return result();
}

module.exports = { validateWriteReadback };
