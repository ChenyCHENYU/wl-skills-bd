"use strict";

const schema = require("../files/.wl-skills-bd/schemas/integration-behavior.schema.json");
let validate;

function requiredIntegrationScenarioKinds(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const needed = new Set(["happy-path"]);
  if (Array.isArray(value.steps) && value.steps.some(step => step && step.effect === "write")) {
    ["precondition-failure", "unknown-result", "duplicate"].forEach(kind => needed.add(kind));
  }
  if (value.payload || value.fields?.length || value.quantities?.length || value.time) needed.add("boundary");
  if (value.mappings?.length) needed.add("isolation");
  if (value.delivery?.mode === "outbox") {
    ["restart-after-commit", "restart-after-claim", "backlog-without-new-business", "completion-writeback-failure"].forEach(kind => needed.add(kind));
  }
  if (value.activation?.mode === "controlled") needed.add("disabled-visible");
  return [...needed];
}

function validateIntegrationBehavior(value, location, integration = {}) {
  if (value === undefined) return [];
  if (!validate) {
    const Ajv2020 = require("ajv/dist/2020");
    validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  }
  const issues = [];
  const add = (suffix, message) => issues.push({ code: "N160", path: `${location}${suffix}`, message, severity: "error" });
  if (!validate(value)) {
    for (const error of validate.errors) add(error.instancePath.replace(/\/(\d+)(?=\/|$)/g, "[$1]").replace(/\//g, "."), `集成行为契约：${error.message}`);
    return issues;
  }
  const known = new Set();
  for (const [index, step] of value.steps.entries()) {
    const here = `.steps[${index}]`;
    if (known.has(step.id)) add(`${here}.id`, "步骤ID重复");
    for (const previous of step.after) if (!known.has(previous)) add(`${here}.after`, "前置步骤必须存在且排在当前步骤之前，不能循环或自引用");
    known.add(step.id);
    if (step.effect === "write" && step.preconditions.length === 0) add(`${here}.preconditions`, "外部写必须声明真实前置条件");
    if (step.onUnknown === "retry" && step.idempotency !== "idempotent") add(`${here}.onUnknown`, "非幂等或幂等性未知的步骤不能在结果未知时自动重试");
    if (step.effect === "write" && step.idempotency !== "idempotent" && integration.retry?.maxAttempts > 0) {
      add(`${here}.idempotency`, "整体重试包含非幂等写；请拆分步骤并按阶段核验，不能重放整条链");
    }
  }
  if (value.payload && value.payload.maxBytes > value.payload.storageMaxBytes) add(".payload.maxBytes", "入口UTF-8字节上限超过持久化容量");
  for (const [index, field] of (value.fields || []).entries()) {
    if (field.maxChars > field.storageMaxChars) add(`.fields[${index}].maxChars`, "报文字段字符上限超过存储容量");
  }
  if (value.time) {
    try { new Intl.DateTimeFormat("en", { timeZone: value.time.timezone }); }
    catch { add(".time.timezone", "时间必须声明有效时区，不靠运行主机默认时区推断"); }
  }
  for (const [index, mapping] of (value.mappings || []).entries()) {
    if (mapping.unknown === "approved-default" && (!mapping.defaultValue || !mapping.approvalRef)) add(`.mappings[${index}]`, "默认业务归属必须有 defaultValue 与 approvalRef");
    if (mapping.unknown !== "approved-default" && (mapping.defaultValue !== undefined || mapping.approvalRef !== undefined)) add(`.mappings[${index}]`, "拒绝/待处理策略不能暗含默认归属");
  }
  for (const key of ["quantities", "fields", "mappings"]) {
    const fields = (value[key] || []).map(item => item.field);
    if (new Set(fields).size !== fields.length) add(`.${key}`, "同一字段不能重复声明");
  }
  for (const [index, guard] of (value.guards || []).entries()) {
    if (guard.owner === "provider" && guard.enforcedBy === "caller"
      && guard.purpose === "business" && guard.onMissing !== "continue" && !guard.delegationRef) {
      add(`.guards[${index}].delegationRef`, "调用方阻断提供方业务条件必须有明确委托依据，不能重复裁决远端业务");
    }
    if (guard.purpose === "enrichment" && guard.onMissing === "reject") {
      add(`.guards[${index}].onMissing`, "补充信息缺失不能直接拒绝原始事实；必需条件应按真实契约声明为校验或业务规则");
    }
  }
  if (value.guards && new Set(value.guards.map(item => item.id)).size !== value.guards.length) add(".guards", "前置条件ID重复");
  if (value.activation?.mode === "controlled") {
    if (value.activation.disabledOutcome === "silent-success") add(".activation.disabledOutcome", "开关关闭不能静默返回业务成功，必须暴露暂停或有效回退结果");
    if (!value.activation.defaultEnabled && value.activation.disabledOutcome !== "visible-pause") {
      add(".activation.defaultEnabled", "默认关闭必须有可见暂停结果及决策依据，不能让必经链路默认无行为");
    }
  }
  const scenarios = value.scenarios.map(item => item.id);
  if (new Set(scenarios).size !== scenarios.length) add(".scenarios", "场景ID重复");
  const kinds = new Set(value.scenarios.map(item => item.kind));
  for (const kind of requiredIntegrationScenarioKinds(value)) if (!kinds.has(kind)) add(".scenarios", `缺少 ${kind} 场景声明；声明不等于已执行，执行须有报告`);
  return issues;
}

module.exports = { requiredIntegrationScenarioKinds, validateIntegrationBehavior };
