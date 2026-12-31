"use strict";

const messages = {
  UNSUPPORTED_CONTRACT_OR_ROUTE: "请核对契约版本、唯一的分页路由及查询与响应模型。",
  BASE_PATH: "网关前缀应以 / 开头，末尾不加 /。",
  MISSING_REQUEST: "缺少本次请求，请从同一笔调用取证。",
  MISSING_RESPONSE: "缺少本次响应，请从同一笔调用取证。",
  INVALID_EXPECTED: "请使用契约已声明的请求参数和行键，核对名称与类型。",
  EXPECTED_PARAM: "请求与本次确认的分页或筛选条件不一致，请核对已提交的条件。",
  METHOD: "请求方法与目标操作不一致。",
  PATH: "请求路径与目标操作不一致，请核对网关前缀。",
  UNEXPECTED_BODY: "请把 GET 分页参数放在查询串中。",
  UNKNOWN_QUERY: "查询参数未在查询模型中声明，请核对字段名。",
  DUPLICATE_QUERY: "同一查询参数出现多次。",
  QUERY_INTEGER: "查询参数应为有效整数。",
  REQUEST_PAGE: "请按契约传入正整数分页参数并遵守页容量上限，只有声明可缺省的字段才能省略。",
  HTTP_STATUS: "未收到成功的 HTTP 状态，请先排查服务请求。",
  JSON_OBJECT: "请提供解析后的 JSON 响应对象。",
  SUCCESS_CODE: "业务码与当前契约的成功码不一致，请核对服务响应。",
  FORBIDDEN_FIELD: "响应包含契约禁止返回的字段，请检查序列化投影。",
  PAGE_DATA: "缺少分页数据对象。",
  PAGE_COUNTER: "分页计数必须是正整数。",
  PAGE_MISMATCH: "响应分页与请求不一致，请核对翻页参数及服务端限制。",
  TOTAL: "总条数必须是非负整数。",
  LIST: "契约指定的列表字段必须是数组。",
  PAGE_BOUNDS: "返回条数超出当前页容量或总条数。",
  ROW: "每条记录应为包含契约字段的对象。",
  ROW_FIELD: "记录缺少必填字段，或返回类型与字段声明不符。",
  ROW_KEY_MISSING: "记录缺少已指定的行键，或键值为空。",
  ROW_KEY_DUPLICATE: "本页出现重复行键，无法唯一定位这条记录。",
  DEPTH: "响应嵌套超过可核验范围。",
};

// The caller supplies a route independently of the observation. Never select a
// different operation because the client happened to send the wrong request.
function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function field(name) {
  return typeof name === "string" && /^[a-zA-Z_]\w{0,79}$/.test(name);
}

function robotPage(contract, route) {
  const { routes, envelope, forbiddenResponseFields, queryModels, responses } = contract;
  if (!Array.isArray(routes) || route.method !== "GET" || !object(envelope)
      || !Array.isArray(forbiddenResponseFields) || !forbiddenResponseFields.every(field)) return null;
  const matches = routes.filter(r => r?.method === route.method && r.path === route.path);
  const type = /^Result<PageResult<(\w+)>>$/.exec(matches[0]?.response || "")?.[1];
  if (matches.length !== 1 || !type || matches[0].body != null) return null;
  const { successCode, pageFields, numericCounters } = envelope;
  if (!Array.isArray(pageFields) || pageFields.length !== 4 || !pageFields.every(field)
      || new Set(pageFields).size !== 4 || !Number.isSafeInteger(successCode)
      || !Array.isArray(numericCounters) || numericCounters.length !== 3
      || !pageFields.slice(1).every(key => numericCounters.includes(key))) return null;
  const [list, total, page, size] = pageFields;
  // A PageQuery is bound as a model, so routes[].query can be empty.
  const queries = Object.values(queryModels || {});
  const rows = Object.entries(responses || {}).filter(([name]) => name.split(".").at(-1) === type);
  if (queries.length !== 1 || queries[0]?.[page] !== "Integer" || queries[0]?.[size] !== "Integer"
      || rows.length !== 1 || !object(rows[0][1])) return null;
  const columns = Object.entries(rows[0][1]).map(([name, def]) => ({ name, type: def?.jsonType }));
  return { successCode, list, total, page, size, echo: true, query: queries[0], columns, forbiddenResponseFields };
}

function manifestPage(contract, route) {
  const op = contract.operations?.page;
  const { successCode, pagination } = contract.transport || {};
  if (contract.protocolVersion !== "1.0" || op?.method !== "POST" || route.method !== op.method
      || route.path !== op.externalPath || !Number.isSafeInteger(successCode) || !object(pagination)) return null;
  const { requestCurrent: page, requestSize: size, recordsPath, totalPath, maxSize } = pagination;
  const list = /^data\.(\w+)$/.exec(recordsPath)?.[1];
  const total = /^data\.(\w+)$/.exec(totalPath)?.[1];
  if (![list, total, page, size].every(field) || new Set([list, total, page, size]).size !== 4
      || !Number.isSafeInteger(maxSize) || maxSize < 1) return null;
  return { successCode, list, total, page, size, maxSize, pagination, columns: contract.models?.[op.responseModel],
    bodyFields: contract.models?.[op.requestModel], forbiddenResponseFields: [] };
}

function pageSpec(contract, route) {
  if (contract?.schemaVersion !== 1 || !object(route) || typeof route.path !== "string"
      || !/^\/[\w./-]+$/.test(route.path)) return null;
  // Do not fall back to another adapter on an unknown or mixed declaration.
  const spec = contract.kind === "wl-api-contract" && !contract.routes
    ? manifestPage(contract, route)
    : contract.kind === undefined && !contract.operations && robotPage(contract, route);
  if (!Array.isArray(spec?.columns) || !spec.columns.length || !spec.columns.every(c => field(c?.name)
      && ["number", "integer", "string", "boolean", "array", "object"].includes(c.type))) return null;
  return spec;
}

function requestUrl(url) {
  if (typeof url !== "string" || !/^(?:https?:\/\/[^/]+)?\/(?!\/)/i.test(url)
      || /[\s\\#]/.test(url) || /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(url.split("?")[0])) return null;
  try { return new URL(url, "http://local.invalid"); } catch { return null; }
}

// Expectations come from a committed UI action, never inferred from the wire.
// Only consult the selected operation's model. Unknown keys must not leak.
function invalidExpectation(spec, expected) {
  if (!object(expected) || ![Object.prototype, null].includes(Object.getPrototypeOf(expected))
      || Object.keys(expected).some(k => !["params", "rowKey"].includes(k))) return "expected";
  const { params, rowKey } = expected;
  if (Object.hasOwn(expected, "rowKey") && (!field(rowKey) || !spec.columns.some(c =>
    c.name === rowKey && ["string", "integer", "number"].includes(c.type)))) return "expected.rowKey";
  if (!Object.hasOwn(expected, "params")) return Object.hasOwn(expected, "rowKey") ? null : "expected";
  if (!object(params) || ![Object.prototype, null].includes(Object.getPrototypeOf(params))
      || (!rowKey && !Object.keys(params).length)) return "expected.params";
  for (const [key, value] of Object.entries(params)) {
    if (!field(key)) return "expected.params";
    const bodyField = Array.isArray(spec.bodyFields) && spec.bodyFields.find(f => f?.name === key);
    const type = spec.query && Object.hasOwn(spec.query, key) ? spec.query[key] : bodyField?.type;
    if (!type) return "expected.params";
    if (key === spec.page || key === spec.size) {
      if (!Number.isSafeInteger(value) || value < 1 || (key === spec.size && value > spec.maxSize)) return "expected.params";
    } else if (value === null && !bodyField?.required) continue; // An explicitly absent optional filter.
    const valid = type === "Integer" ? Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
      : type === "integer" ? Number.isSafeInteger(value)
      : type === "number" ? Number.isFinite(value)
      : type === "boolean" ? typeof value === "boolean"
      : ["String", "string"].includes(type) && typeof value === "string";
    if (!valid) return "expected.params";
  }
  return null;
}

function checkRequest(spec, route, request, basePath, params, issue) {
  if (request.method !== route.method) issue("METHOD", "request.method");
  const url = requestUrl(request.url);
  if (!url || url.pathname !== basePath + route.path) issue("PATH", "request.url");
  const paging = {};
  if (spec.query) {
    if (request.body != null) issue("UNEXPECTED_BODY", "request.body");
    if (!url) return paging;
    const seen = new Set();
    for (const [key, value] of url.searchParams) {
      if (!Object.hasOwn(spec.query, key) || !field(key)) {
        issue("UNKNOWN_QUERY", "request.query");
        continue;
      }
      const location = "request.query." + key;
      if (seen.has(key)) issue("DUPLICATE_QUERY", location);
      seen.add(key);
      if (spec.query[key] === "Integer" && (!/^-?\d+$/.test(value) || +value < -2147483648 || +value > 2147483647)) {
        issue("QUERY_INTEGER", location);
      }
    }
  }
  for (const key of [spec.page, spec.size]) {
    let value = spec.query ? Number(url.searchParams.get(key)) : request.body?.[key];
    if (!spec.query && object(request.body) && [Object.prototype, null].includes(Object.getPrototypeOf(request.body))
        && !Object.hasOwn(request.body, key)) {
      // 缺省只适用于可选字段，模型和传输契约都要给出相同的默认值。显式 null 仍须拒绝。
      const model = Array.isArray(spec.bodyFields) && spec.bodyFields.find(f => f?.name === key);
      const fallback = key === spec.page ? spec.pagination.defaultCurrent : spec.pagination.defaultSize;
      value = model?.required === false && model.default === fallback ? fallback : undefined;
    }
    if (!Number.isSafeInteger(value) || value < 1 || (key === spec.size && value > spec.maxSize)) {
      issue("REQUEST_PAGE", (spec.query ? "request.query." : "request.body.") + key);
    } else paging[key] = value;
  }
  for (const [key, expected] of Object.entries(params || {})) {
    const present = spec.query ? url.searchParams.has(key) : object(request.body) && Object.hasOwn(request.body, key);
    const actual = spec.query ? url.searchParams.get(key) : request.body?.[key];
    const value = spec.query?.[key] === "Integer" ? Number(actual) : actual;
    if (expected === null ? present : !present || value !== expected) {
      issue("EXPECTED_PARAM", (spec.query ? "request.query." : "request.body.") + key);
    }
  }
  return paging;
}

function checkPage(spec, paging, data, rowKey, issue) {
  if (!object(data)) return issue("PAGE_DATA", "response.body.data");
  const { list, total, page, size, columns } = spec;
  const prefix = "response.body.data.";
  for (const key of [page, size]) {
    if (!spec.echo && !Object.hasOwn(data, key)) continue;
    if (!Number.isSafeInteger(data[key]) || data[key] < 1) issue("PAGE_COUNTER", prefix + key);
    else if (paging[key] && paging[key] !== data[key]) issue("PAGE_MISMATCH", prefix + key);
  }
  const validTotal = Number.isSafeInteger(data[total]) && data[total] >= 0;
  if (!validTotal) issue("TOTAL", prefix + total);
  const rows = data[list];
  if (!Array.isArray(rows)) return issue("LIST", prefix + list);
  if (rows.length > paging[size] || (validTotal && rows.length && (paging[page] - 1) * paging[size] + rows.length > data[total])) {
    issue("PAGE_BOUNDS", prefix + list);
  }
  const keys = rowKey && new Set();
  rows.forEach((row, index) => {
    const path = prefix + list + "[" + index + "]";
    if (!object(row)) return issue("ROW", path);
    if (rowKey) {
      const key = row[rowKey];
      if (!Object.hasOwn(row, rowKey) || key == null || (typeof key === "string" && !key.trim())) {
        issue("ROW_KEY_MISSING", path + "." + rowKey);
      } else if (keys.has(key)) issue("ROW_KEY_DUPLICATE", path + "." + rowKey);
      else keys.add(key);
    } else if (!columns.some(c => Object.hasOwn(row, c.name))) return issue("ROW", path);
    for (const { name, type, required } of columns) {
      const value = row[name];
      if (value == null && (!required || name === rowKey)) continue;
      const matches = type === "integer" ? Number.isSafeInteger(value)
        : type === "number" ? Number.isFinite(value)
        : type === "array" ? Array.isArray(value)
        : type === "object" ? object(value) : typeof value === type;
      if (!matches) issue("ROW_FIELD", path + "." + name);
    }
  });
}

// Only schema field names and indexes can appear in receipts, never dynamic
// map keys, submitted values, URLs, headers, or server error descriptions.
function checkForbidden(spec, body, issue) {
  if (!spec.forbiddenResponseFields.length) return;
  const forbidden = new Set(spec.forbiddenResponseFields);
  const known = new Set(["data", spec.list, ...spec.columns.map(c => c.name)]);
  const seen = new WeakSet();
  function visit(value, path, depth) {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    if (depth > 64) return issue("DEPTH", path);
    seen.add(value);
    if (Array.isArray(value)) return value.forEach((v, i) => visit(v, path + "[" + i + "]", depth + 1));
    for (const [key, child] of Object.entries(value)) {
      if (forbidden.has(key)) issue("FORBIDDEN_FIELD", path + "." + key);
      visit(child, path + (known.has(key) ? "." + key : ".*"), depth + 1);
    }
  }
  visit(body, "response.body", 0);
}

function validateHttpExchange(input) {
  const { contract, route, request, response, expected, basePath = "" } = input || {};
  const issues = [];
  const issue = (code, location) => {
    if (issues.length < 20) issues.push({ code, location, message: messages[code] });
  };
  const result = status => ({ ok: status === "passed", status, scope: "offline-page-exchange",
    runtimeAuthorization: "unverified", liveIntegration: "unverified", issues });
  const spec = pageSpec(contract, route);
  if (!spec) issue("UNSUPPORTED_CONTRACT_OR_ROUTE", "contract");
  if (spec && expected !== undefined) {
    const location = invalidExpectation(spec, expected);
    if (location) issue("INVALID_EXPECTED", location);
  }
  if (typeof basePath !== "string" || !/^(?:\/[\w-]+)*$/.test(basePath)) issue("BASE_PATH", "basePath");
  if (!object(request)) issue("MISSING_REQUEST", "request");
  if (!object(response)) issue("MISSING_RESPONSE", "response");
  if (issues.length) return result("unverified");
  const httpOk = Number.isInteger(response.status) && response.status >= 200 && response.status < 300;
  if (!httpOk) issue("HTTP_STATUS", "response.status");
  const body = response.body;
  if (!object(body)) issue("JSON_OBJECT", "response.body");
  else {
    if (httpOk && body.code !== spec.successCode) issue("SUCCESS_CODE", "response.body.code");
    checkForbidden(spec, body, issue);
  }
  const paging = checkRequest(spec, route, request, basePath, expected?.params, issue);
  // Error envelopes often omit pagination. Avoid masking the actual server error.
  if (httpOk && object(body) && body.code === spec.successCode) checkPage(spec, paging, body.data, expected?.rowKey, issue);
  return result(issues.length ? "failed" : "passed");
}

module.exports = { validateHttpExchange, field, object, requestUrl, pageSpec, checkForbidden };
