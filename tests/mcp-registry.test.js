"use strict";

const assert = require("assert");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { HANDLERS, TOOLS } = require("../mcp/registry");
const { validateSchema } = require("../mcp/schema-validator");
const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-registry-"));
const source = path.resolve(__dirname, "..");
fs.cpSync(path.join(source, "files"), path.join(fixture, "files"), { recursive: true });
fs.cpSync(path.join(source, "files/.github"), path.join(fixture, ".github"), { recursive: true });
fs.cpSync(path.join(source, "files/.wl-skills-bd"), path.join(fixture, ".wl-skills-bd"), { recursive: true });
fs.writeFileSync(path.join(fixture, ".wl-skills-scope.json"), JSON.stringify({ schemaVersion: 1, projectType: "backend", packages: { bd: true } }));
process.on("exit", () => fs.rmSync(fixture, { recursive: true, force: true }));

(async () => {
  process.env.WL_PROJECT_ROOT = fixture;
  const expected = [
    "wls_be_capabilities",
    "wls_be_validate",
    "wls_be_review",
    "wls_be_doctor",
    "wls_be_codegen",
    "wls_be_contract",
    "wls_be_safe_fix",
    "wls_be_standards",
    "wls_be_templates",
    "wls_be_db_preview",
    "wls_be_export_permissions",
    "wls_be_config",
    "wls_be_troubleshoot",
    "wls_be_task",
    "wls_be_catalog",
    "wls_be_context",
    "wls_be_commit",
    "wls_be_test",
  ];
  assert.deepStrictEqual(TOOLS.map((tool) => tool.name), expected);
  assert.deepStrictEqual(Object.keys(HANDLERS), expected);

  const capabilitiesResult = await HANDLERS.wls_be_capabilities.handle({});
  assert.strictEqual(capabilitiesResult.structuredContent.ok, true);
  const manifest = JSON.parse(capabilitiesResult.text);
  assert.strictEqual(manifest.schemaVersion >= 2, true, "能力清单必须至少 schemaVersion 2");
  assert.ok(manifest.skills.items.every((skill) => Array.isArray(skill.triggers)), "每个 skill 必须携带触发词");
  assert.ok(manifest.skills.items.every((skill) => typeof skill.installedPath === "string" && !skill.installedPath.startsWith("files/")), "installedPath 必须是目标项目相对路径");
  assert.strictEqual(manifest.mcpTools.items.length, expected.length, "清单 MCP 工具数必须与 registry 一致");
  const capabilitiesSection = await HANDLERS.wls_be_capabilities.handle({ section: "skills" });
  assert.ok(capabilitiesSection.structuredContent.section === "skills");
  const routedWithPreflight = await HANDLERS.wls_be_task.handle({ input: "加个查询接口" });
  assert.ok(routedWithPreflight.structuredContent.preflight, "task 必须返回 Pre-flight 证据");
  assert.match(routedWithPreflight.structuredContent.preflight.preflightHash, /^[a-f0-9]{64}$/);

  const validate = await HANDLERS.wls_be_validate.handle({ quick: true });
  assert.ok(validate.structuredContent);
  assert.strictEqual(typeof validate.structuredContent.total, "number");
  const review = await HANDLERS.wls_be_review.handle({ mode: "run", limit: 5 });
  assert.strictEqual(review.structuredContent.decision, "block", "无Git基线不能把静态扫描当完整变更审查");
  assert.strictEqual(review.isError, true);
  const mqAdapters = await HANDLERS.wls_be_review.handle({ mode: "adapter-inspect" });
  assert.strictEqual(mqAdapters.structuredContent.readiness, "not-configured");
  const reviewSchema = TOOLS.find((tool) => tool.name === "wls_be_review").inputSchema;
  assert.strictEqual(validateSchema(reviewSchema, { mode: "run", base: "origin/main", module: "order" }).valid, true);
  assert.strictEqual(validateSchema(reviewSchema, { mode: "adapter-plan" }).valid, false);
  assert.strictEqual(validateSchema(reviewSchema, { mode: "adapter-plan", binding: "b", recipe: "r", variables: { className: "Consumer" } }).valid, true);
  assert.strictEqual(validateSchema(reviewSchema, { mode: "adapter-plan", binding: "b", recipe: "r", variables: { invalid: {} } }).valid, false);

  const standard = await HANDLERS.wls_be_standards.handle({ id: "04" });
  assert.match(standard.text, /^# 04/m);
  const latestStandard = await HANDLERS.wls_be_standards.handle({ id: "29" });
  assert.match(latestStandard.text, /^# 29/m);
  const template = await HANDLERS.wls_be_templates.handle({ name: "Controller" });
  assert.match(template.text, /class \{\{Entity\}\}Controller/);

  const contract = "files/.github/templates/examples/feature-category.contract.json";
  const codegen = await HANDLERS.wls_be_codegen.handle({ mode: "validate", contract });
  assert.strictEqual(codegen.structuredContent.ok, true);
  const contractShow = await HANDLERS.wls_be_contract.handle({ mode: "show", contract, format: "json" });
  assert.strictEqual(contractShow.structuredContent.manifest.kind, "wl-api-contract");
  assert.strictEqual(contractShow.structuredContent.manifest.protocolVersion, "1.0");
  assert.strictEqual(contractShow.structuredContent.manifest.completion.contractStatus, "confirmed");
  assert.strictEqual(contractShow.structuredContent.manifest.transport.successCode, 2000);
  const contractInspect = await HANDLERS.wls_be_contract.handle({ mode: "inspect", contract });
  assert.strictEqual(contractInspect.structuredContent.contractKind, "crud");
  assert.strictEqual(contractInspect.structuredContent.codegenSafe, true);
  const integrationInspect = await HANDLERS.wls_be_contract.handle({ mode: "integration-inspect", contract });
  assert.strictEqual(integrationInspect.structuredContent.readiness, "not-declared");
  const contractSchema = TOOLS.find((tool) => tool.name === "wls_be_contract").inputSchema;
  assert.strictEqual(validateSchema(contractSchema, { mode: "seed", table: "MDM_FEATURE_CATEGORY", database: "oracle" }).valid, true);
  assert.strictEqual(validateSchema(contractSchema, { mode: "show", contract }).valid, true);
  assert.strictEqual(validateSchema(contractSchema, { mode: "inspect", contract }).valid, true);
  assert.strictEqual(validateSchema(contractSchema, { mode: "impact", module: "mdm", field: "featureName", limit: 20, cursor: 0 }).valid, true);
  assert.strictEqual(validateSchema(contractSchema, { mode: "impact", field: "featureName" }).valid, false);
  assert.strictEqual(validateSchema(contractSchema, { mode: "seed", table: "MDM_FEATURE_CATEGORY" }).valid, false);
  assert.strictEqual(validateSchema(contractSchema, { mode: "show" }).valid, false);
  const missingContract = await HANDLERS.wls_be_contract.handle({ mode: "show" });
  assert.strictEqual(missingContract.structuredContent.state, "invalid-input");
  const fixPreview = await HANDLERS.wls_be_safe_fix.handle({ rules: ["B3"] });
  assert.strictEqual(fixPreview.structuredContent.mode, "preview");
  const doctor = await HANDLERS.wls_be_doctor.handle({});
  assert.ok(Array.isArray(doctor.structuredContent.checks));
  assert.ok(doctor.structuredContent.checks.some((item) => item.id === "contract-coverage"));
  const dbPreview = await HANDLERS.wls_be_db_preview.handle({ contract });
  assert.strictEqual(dbPreview.structuredContent.ok, true);
  assert.strictEqual(dbPreview.structuredContent.migrationKind, "CREATE");
  const exportPreview = await HANDLERS.wls_be_export_permissions.handle({ contract });
  assert.strictEqual(exportPreview.structuredContent.mode, "preview");
  assert.ok(exportPreview.structuredContent.inventory.rows.length >= 5);
  const routedTask = await HANDLERS.wls_be_task.handle({ input: "加个查询接口" });
  assert.strictEqual(routedTask.structuredContent.taskId, "add-api");
  assert.match(routedTask.text, /codegen plan/);

  const codegenSchema = TOOLS.find((tool) => tool.name === "wls_be_codegen").inputSchema;
  assert.strictEqual(validateSchema(codegenSchema, { mode: "wrong", contract }).valid, false);
  assert.strictEqual(validateSchema(codegenSchema, {
    mode: "apply",
    contract,
    confirmApply: true,
    requireComplete: true,
    allowProductionWrites: true,
  }).valid, true);
  assert.strictEqual(validateSchema(codegenSchema, { mode: "plan", contract, unexpected: true }).valid, false);
  const standardsSchema = TOOLS.find((tool) => tool.name === "wls_be_standards").inputSchema;
  assert.strictEqual(validateSchema(standardsSchema, { id: "30" }).valid, true, "最新标准必须通过真实 MCP schema");
  assert.strictEqual(validateSchema(standardsSchema, { id: "31" }).valid, false);
  const validateToolSchema = TOOLS.find((tool) => tool.name === "wls_be_validate").inputSchema;
  assert.strictEqual(validateSchema(validateToolSchema, { rules: ["B31"], severity: "error", maxIssues: 5, includeEndpoints: false }).valid, true);
  assert.strictEqual(validateSchema(validateToolSchema, { rules: ["B32"] }).valid, true);
  assert.strictEqual(validateSchema(validateToolSchema, { rules: ["B33"] }).valid, true);
  assert.strictEqual(validateSchema(validateToolSchema, { rules: ["B34"] }).valid, true);
  assert.strictEqual(validateSchema(validateToolSchema, { rules: ["B35"] }).valid, false);
  const taskSchema = TOOLS.find((tool) => tool.name === "wls_be_task").inputSchema;
  assert.strictEqual(validateSchema(taskSchema, { type: "add-field", targetFile: "src/Foo.java" }).valid, true);
  assert.strictEqual(validateSchema(taskSchema, { type: "add-field", apply: true }).valid, false, "task 不得暴露旁路写入口");
  const catalogSchema = TOOLS.find((tool) => tool.name === "wls_be_catalog").inputSchema;
  assert.strictEqual(validateSchema(catalogSchema, { mode: "show", module: "mdm", section: "apis", limit: 20, cursor: 0 }).valid, true);
  assert.strictEqual(validateSchema(catalogSchema, { mode: "integration-audit" }).valid, false);
  const escaped = await HANDLERS.wls_be_codegen.handle({ mode: "validate", contract: "../outside.json" });
  assert.strictEqual(escaped.structuredContent.ok, false);
  assert.strictEqual(escaped.structuredContent.state, "invalid-input");

  const generatedTest = await HANDLERS.wls_be_test.handle({ mode: "scenarios", contract });
  assert.strictEqual(generatedTest.structuredContent.ok, true);
  const generatedSourceSummary = await HANDLERS.wls_be_test.handle({ mode: "gen", contract });
  assert.strictEqual(generatedTest.structuredContent.scenarioCount, generatedSourceSummary.structuredContent.scenarioCount);
  assert.ok(generatedTest.structuredContent.standard.some(item => item.kind === "revision-replay"));
  assert.strictEqual(Object.prototype.hasOwnProperty.call(generatedSourceSummary.structuredContent, "content"), false);
  const generatedSourceFull = await HANDLERS.wls_be_test.handle({ mode: "gen", contract, includeSource: true });
  assert.match(generatedSourceFull.structuredContent.content, /class .*ServiceTest/);
  assert.doesNotMatch(generatedSourceFull.text, /class .*ServiceTest/, "生成源码只应传输一次");

  console.log("✅ MCP registry：18 工具（含 capabilities 清单）、严格 schema、路径边界及核心 handler 通过");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
