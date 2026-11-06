"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const cli = path.resolve(__dirname, "..", "bin", "wl-skills-bd.js");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-cli-"));

function run(args) {
  return spawnSync(process.execPath, [cli, ...args, ...(["init", "update", "diff"].includes(args[0]) ? ["--integration", "expanded", "--hosts", "all", "--mcp"] : [])], { encoding: "utf8", windowsHide: true });
}

try {
  const help = run(["help"]);
  assert.strictEqual(help.status, 0, help.stderr);
  assert.match(help.stdout, /\$\{VAR\} 占位符/);

  const preview = run(["init", "--target", root, "--dry-run", "--json"]);
  assert.strictEqual(preview.status, 0, preview.stderr);
  assert.match(preview.stdout, /"action": "add"/);
  const installPlan = JSON.parse(preview.stdout);
  assert.match(installPlan.planHash, /^[a-f0-9]{64}$/);
  assert.strictEqual(fs.existsSync(path.join(root, ".wl-skills/state/bd/manifest.json")), false);

  const installPreview = run(["init", "--target", root]);
  assert.strictEqual(installPreview.status, 0, installPreview.stderr);
  assert.strictEqual(fs.existsSync(path.join(root, ".wl-skills/state/bd/manifest.json")), false);
  const init = run(["init", "--target", root, "--plan-hash", installPlan.planHash, "--confirm", "--json"]);
  assert.strictEqual(init.status, 0, init.stderr);
  assert.strictEqual(JSON.parse(init.stdout).result.ok, true);
  assert.ok(fs.existsSync(path.join(root, ".wl-skills/state/bd/manifest.json")));

  const check = run(["check", "--target", root, "--json"]);
  assert.strictEqual(check.status, 0, check.stderr);
  assert.strictEqual(JSON.parse(check.stdout).ok, true);

  const diff = run(["diff", "--target", root]);
  assert.strictEqual(diff.status, 0, diff.stdout + diff.stderr);

  const contract = ".github/templates/examples/feature-category.contract.json";
  fs.mkdirSync(path.join(root, "docs", "db-spec"), { recursive: true });
  fs.writeFileSync(path.join(root, "docs", "db-spec", "feature-category.json"), `${JSON.stringify({
    tables: [{
      name: "MDM_FEATURE_CATEGORY",
      comment: "特征量分类",
      fields: [
        { name: "ID", dbType: "VARCHAR2(64 CHAR)", comment: "主键ID" },
        { name: "CATEGORY_CODE", dbType: "VARCHAR2(64 CHAR)", comment: "分类编码" },
        { name: "CATEGORY_NAME", dbType: "VARCHAR2(200 CHAR)", comment: "分类名称" },
        { name: "SORT_ORDER", dbType: "NUMBER(10)", comment: "排序号" },
        { name: "COMPANY_ID", dbType: "VARCHAR2(64 CHAR)", comment: "公司/租户ID" },
        { name: "DELETE_FLAG", dbType: "NUMBER(1)", comment: "有效标记：1=有效，0=已删除" },
        { name: "REVISION", dbType: "NUMBER(10)", comment: "乐观锁版本号" },
        { name: "CREATE_USER_NO", dbType: "VARCHAR2(64 CHAR)", comment: "创建人工号" },
        { name: "UPDATE_USER_NO", dbType: "VARCHAR2(64 CHAR)", comment: "更新人工号" },
        { name: "CREATE_DATE_TIME", dbType: "VARCHAR2(19 CHAR)", comment: "创建时间" },
        { name: "UPDATE_DATE_TIME", dbType: "VARCHAR2(19 CHAR)", comment: "更新时间" },
      ],
    }],
  }, null, 2)}\n`, "utf8");
  fs.mkdirSync(path.join(root, "contracts", "feature"), { recursive: true });
  fs.copyFileSync(path.join(root, contract), path.join(root, "contracts", "feature", "feature-category.json"));
  fs.writeFileSync(path.join(root, ".wl-skills-bd", "catalog.config.json"), `${JSON.stringify({
    schemaVersion: 1,
    project: { id: "wl-cli", name: "CLI 测试" },
    docsRoot: "docs/backend",
    commit: { types: ["feat", "fix", "docs"], requireDetailSeparator: true, maxHeaderLength: 100 },
    modules: {
      feature: { displayName: "特征", contractRoots: ["contracts/feature"], sourceRoots: ["src/main"], upstream: [], downstream: [], owners: ["test-team"] },
    },
  }, null, 2)}\n`, "utf8");

  const contractSeed = run(["contract", "seed", "--table", "MDM_FEATURE_CATEGORY", "--database", "oracle", "--target", root, "--json"]);
  assert.strictEqual(contractSeed.status, 0, contractSeed.stderr);
  const seed = JSON.parse(contractSeed.stdout);
  assert.strictEqual(seed.kind, "wl-backend-contract-seed");
  assert.strictEqual(seed.suggestions.fields.length, 3, "契约种子必须排除平台治理字段");
  assert.ok(seed.unresolved.length > 0, "无法由 DB Spec 证明的业务策略必须显式待确认");

  const implicitCatalog = run(["catalog", "plan", "--target", root, "--json"]);
  assert.strictEqual(implicitCatalog.status, 1, "目录不得隐式全量扫描");
  const catalogPreview = run(["catalog", "plan", "--module", "feature", "--target", root, "--json"]);
  assert.strictEqual(catalogPreview.status, 0, catalogPreview.stderr);
  const catalogPlan = JSON.parse(catalogPreview.stdout);
  assert.deepStrictEqual(catalogPlan.scannedModules, ["feature"]);
  const catalogApply = run(["catalog", "apply", "--module", "feature", "--target", root, "--plan-hash", catalogPlan.planHash, "--confirm", "--json"]);
  assert.strictEqual(catalogApply.status, 0, catalogApply.stderr);
  const catalogCheck = run(["catalog", "check", "--module", "feature", "--target", root, "--json"]);
  assert.strictEqual(catalogCheck.status, 0, catalogCheck.stderr);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(JSON.parse(catalogCheck.stdout), "catalog"), false, "Catalog 检查默认不得返回完整快照");
  const context = run(["context", "plan", "--module", "feature", "--task", "增加特征接口", "--max-tokens", "12000", "--target", root, "--json"]);
  assert.strictEqual(context.status, 0, context.stderr);
  assert.deepStrictEqual(JSON.parse(context.stdout).scanPolicy.scannedModules, ["feature"]);
  assert.ok(JSON.parse(context.stdout).selection.selectedTokens <= 12000);
  const commit = run(["commit", "validate", "--message", "feat(feature): 特征分类-增加幂等校验", "--target", root, "--json"]);
  assert.strictEqual(commit.status, 0, commit.stderr);

  const contractValidation = run(["codegen", "validate", contract, "--target", root, "--json"]);
  assert.strictEqual(contractValidation.status, 0, contractValidation.stderr);
  assert.strictEqual(JSON.parse(contractValidation.stdout).ok, true);

  const codegenPlan = run(["codegen", "plan", contract, "--target", root, "--json"]);
  assert.strictEqual(codegenPlan.status, 0, codegenPlan.stderr);
  const generatedPlan = JSON.parse(codegenPlan.stdout);
  assert.strictEqual(generatedPlan.actions.length, 17);

  const unconfirmed = run(["codegen", "apply", contract, "--target", root, "--plan-hash", generatedPlan.planHash, "--json"]);
  assert.strictEqual(unconfirmed.status, 2);
  assert.strictEqual(JSON.parse(unconfirmed.stdout).reason, "confirm-required");

  const generated = run(["codegen", "apply", contract, "--target", root, "--plan-hash", generatedPlan.planHash, "--confirm", "--json"]);
  assert.strictEqual(generated.status, 0, generated.stderr);
  assert.strictEqual(JSON.parse(generated.stdout).applied.length, 17);

  const contractShow = run(["contract", "show", contract, "--target", root, "--format", "json"]);
  assert.strictEqual(contractShow.status, 0, contractShow.stderr);
  assert.strictEqual(JSON.parse(contractShow.stdout).transport.successCode, 2000);

  const contractDiff = run(["contract", "diff", contract, "--target", root, "--frontend", "docs/contracts/mdm-feature-category.api.md", "--json"]);
  assert.strictEqual(contractDiff.status, 0, contractDiff.stderr);
  assert.strictEqual(JSON.parse(contractDiff.stdout).ok, true);
  const strictContractDiff = run(["contract", "diff", contract, "--target", root, "--frontend", "docs/contracts/mdm-feature-category.api.md", "--strict", "--json"]);
  assert.strictEqual(strictContractDiff.status, 0, strictContractDiff.stderr);
  assert.strictEqual(JSON.parse(strictContractDiff.stdout).ok, true);

  const permissionPreview = run(["permissions", "export", contract, "--target", root, "--output", "reports/SYS_PERMISSION_INFO.md", "--json"]);
  assert.strictEqual(permissionPreview.status, 0, permissionPreview.stderr);
  const permissionPlan = JSON.parse(permissionPreview.stdout);
  assert.strictEqual(fs.existsSync(path.join(root, "reports", "SYS_PERMISSION_INFO.md")), false, "权限预览不得写文件");
  const permissionApply = run(["permissions", "export", contract, "--target", root, "--output", "reports/SYS_PERMISSION_INFO.md", "--plan-hash", permissionPlan.planHash, "--confirm", "--json"]);
  assert.strictEqual(permissionApply.status, 0, permissionApply.stderr);
  assert.strictEqual(fs.existsSync(path.join(root, "reports", "SYS_PERMISSION_INFO.md")), true);

  const fixPlan = run(["fix", "plan", "src/main", "--rules", "B3,B5", "--target", root, "--json"]);
  assert.strictEqual(fixPlan.status, 0, fixPlan.stderr);
  assert.strictEqual(JSON.parse(fixPlan.stdout).mode, "preview");

  const unsafeFix = run(["fix", "plan", "src/main", "--rules", "B1", "--target", root, "--json"]);
  assert.strictEqual(unsafeFix.status, 1);
  assert.strictEqual(JSON.parse(unsafeFix.stdout).reason, "unsupported-rules");

  const report = run(["validate", ".", "--target", root, "--format", "sarif", "--output", "reports/backend.sarif"]);
  assert.ok([0, 1].includes(report.status), report.stderr);
  const sarif = JSON.parse(fs.readFileSync(path.join(root, "reports", "backend.sarif"), "utf8"));
  assert.strictEqual(sarif.version, "2.1.0");

  fs.writeFileSync(path.join(root, "SensitiveDTO.java"), "@ToString public class SensitiveDTO { private String accessToken; }\n");
  const scopedValidate = run(["validate", ".", "--target", root, "--rules", "B26", "--json"]);
  assert.strictEqual(scopedValidate.status, 0, scopedValidate.stderr);
  assert.ok(!JSON.parse(scopedValidate.stdout).issues.some((item) => item.rule === "B25"), "--rules 必须真实过滤规则");

  const testOutput = "generated/FeatureCategoryServiceTest.java";
  const testPreview = run(["test", "gen", contract, "--target", root, "--output", testOutput, "--json"]);
  assert.strictEqual(testPreview.status, 0, testPreview.stderr);
  const testPlan = JSON.parse(testPreview.stdout);
  assert.strictEqual(fs.existsSync(path.join(root, testOutput)), false, "test gen 预览必须零写入");
  const testApply = run(["test", "gen", contract, "--target", root, "--output", testOutput, "--plan-hash", testPlan.planHash, "--confirm", "--json"]);
  assert.strictEqual(testApply.status, 0, testApply.stderr);
  assert.strictEqual(fs.existsSync(path.join(root, testOutput)), true);

  const executedAt = new Date(Date.now() - 60 * 1000).toISOString();
  const ledgerArgs = ["db", "executed", "--table", "MDM_FEATURE_CATEGORY", "--column", "CATEGORY_NAME", "--ddl-plan-hash", "b".repeat(64), "--migration-hash", "c".repeat(64), "--approval-ref", "CHG-CLI-1", "--source-ref", "INC-CLI-1", "--executed-at", executedAt, "--target", root, "--json"];
  const ledgerPreview = run(ledgerArgs);
  assert.strictEqual(ledgerPreview.status, 0, ledgerPreview.stderr);
  const ledgerPlan = JSON.parse(ledgerPreview.stdout);
  assert.strictEqual(fs.existsSync(path.join(root, ".wl-skills-bd", ".state", "ddl-ledger.json")), false, "DDL 台账预览必须零写入");
  const ledgerApply = run([...ledgerArgs, "--plan-hash", ledgerPlan.planHash, "--confirm"]);
  assert.strictEqual(ledgerApply.status, 0, ledgerApply.stderr);
  assert.strictEqual(JSON.parse(ledgerApply.stdout).ok, true);

  const doctor = run(["doctor", "--target", root, "--json"]);
  assert.strictEqual(doctor.status, 1, "无 pom 的目录 doctor 必须失败");

  console.log("✅ CLI：安装、模块目录、一跳上下文、提交校验、契约生成门与 doctor 退出码通过");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
