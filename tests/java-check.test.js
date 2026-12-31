"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { checkJava, inspectDraft, indexSnapshot } = require("../lib/java-check");
const { buildJavaSetupPlan, applyJavaSetupPlan } = require("../lib/java-setup");
const { policy, sourceConfiguration, groupFindings, readFindings } = require("../lib/java-scan");
const { parseXml } = require("../lib/java-report-xml");
const cli = require("../bin/wl-skills-bd.js");
const rel = "src/main/java/sample/Example.java";
const write = (root, file, content) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
};
function project(t, install = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-java-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>sample</groupId><artifactId>test</artifactId><version>1.0</version></project>");
  if (install) {
    const plan = buildJavaSetupPlan(root);
    assert.ok(applyJavaSetupPlan(plan, { planHash: plan.planHash, confirm: true }).ok);
  }
  return root;
}
test("独立模式明确未启用，新工程缺文件和配置漂移不显示通过", t => {
  const bare = project(t, false);
  assert.equal(inspectDraft(bare, []).status, "not-configured");
  assert.equal(checkJava(bare).status, "invalid");
  const root = project(t);
  assert.match(checkJava(root).reason, /未发现 Java/);
  write(root, ".github/java-quality/pmd/pmd-ruleset.xml", "<ruleset/>");
  assert.equal(inspectDraft(root, [{ rel, content: "class Example {}" }]).status, "invalid");
  assert.equal(checkJava(root).status, "invalid");
  assert.throws(() => cli.main(["java", "check", "--force"]), /未知选项/);
  assert.throws(() => cli.main(["java", "setup", "--online"]), /未知选项/);
});
test("暂存区按 Git 对象读取，保留部分暂存与工作区差异，未登记源码不能漏过", t => {
  const root = project(t);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("add", ".");
  assert.equal(checkJava(root,{staged:true}).status, "skipped");
  write(root, rel, "class Before {}");
  git("add", rel);
  write(root, rel, "class After {}");
  const s = indexSnapshot(root, ["."], Object.keys(sourceConfiguration().files));
  assert.deepEqual(s.files, [rel]);
  assert.equal(s.read(rel), "class Before {}");
  assert.equal(fs.readFileSync(path.join(root, rel), "utf8"), "class After {}");
  write(root, "outside/Skipped.java", "class Other {}");
  git("add", "outside/Skipped.java");
  assert.equal(checkJava(root, { staged: true }).status, "invalid");
  fs.appendFileSync(path.join(root, "pom.xml"), "\n");
  assert.match(checkJava(root, { staged: true }).reason, /暂存区与工作区/);
});
test("底线快照与 PMD、Checkstyle 选择逐项对照，可选对照 Gate 实际文件", () => {
  const {files, pom} = sourceConfiguration();
  const xml = Object.values(files).join("\n");
  for (const rule of policy.rules) {
    if (rule.format === "checkstyle") assert.ok(xml.includes('module name="' + rule.rule + '"'));
    if (rule.format === "pmd") assert.ok(xml.includes('.xml/' + rule.rule + '"'));
  }
  assert.ok(xml.includes("BrokenNullCheck") && !xml.includes("LoosePackageCoupling"));
  assert.ok(pom.includes("<includeTests>true") && pom.includes("<includeTestSourceDirectory>true"));
  assert.equal(policy.rules.filter(r => r.format === "pmd").length, 8);
  if (process.env.WL_GATE_PACKAGE) assert.deepEqual(policy, JSON.parse(fs.readFileSync(path.join(process.env.WL_GATE_PACKAGE, "assets/java-blocking-rules.json"))));
});
test("归并只影响展示，保留不同位置、原始发现及风险", () => {
  const item = {file: rel, line: 3, family: "unused-imports", tool:"checkstyle", rule:"UnusedImports",severity:"error"};
  const group = groupFindings([{...item,tool:"pmd",rule:"UnnecessaryImport"},item,{...item,line:4}]);
  assert.equal(group.length,2);
  assert.equal(group[0].sources.length,2);
  assert.equal(group[0].severity,"error");
});
test("拒绝坏报告、配置错误、空跑和版本不符", t => {
  for (const v of ["<a></b>", "<!DOCTYPE a><a/>", "<a>bad &foo;</a>"]) assert.throws(() => parseXml(v));
  const root = project(t,false);
  write(root, "target/checkstyle-result.xml", '<checkstyle version="9.3"/>');
  write(root, "target/pmd.xml", '<pmd version="7.17.0"><configerror/></pmd>');
  assert.throws(() => readFindings(root,new Map()), /失效/);
  write(root, "target/pmd.xml", '<pmd version="7.17.0"/>');
  assert.throws(() => readFindings(root,new Map()), /未命中/);
  write(root, "target/pmd.xml", '<pmd version="6.55.0"/>');
  assert.throws(() => readFindings(root,new Map()), /版本/);
});
test("生成预览逐类列出本次测试，不依赖默认 UnitTest 的通配", t => {
  const root = project(t, false);
  const codegen = require("../lib/codegen");
  const file = path.resolve(__dirname, "../files/.github/templates/examples/sale-order-master.contract.json");
  const plan = codegen.publicPlan(codegen.buildPlan(file, { projectRoot: root }));
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.deepEqual(plan.generatedTests, [
    "com.jhict.sale.order.service.SaleOrderMasterServiceTest",
    "com.jhict.sale.order.controller.SaleOrderMasterControllerTest",
  ]);
});
