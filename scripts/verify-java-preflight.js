"use strict";
// Exercises the same public code paths against two package contracts and a
// fresh Maven project. All project writes are confined to a temporary folder.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildPlan, applyPlan, publicPlan } = require("../lib/codegen");
const { buildJavaSetupPlan, applyJavaSetupPlan } = require("../lib/java-setup");
const { checkJava, inspectDraft } = require("../lib/java-check");
const { hashFile } = require("../lib/manifest");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-preflight-"));
const quality = path.join(root, ".github/java-quality");
const stats = [];
try {
  const probe = checkJava(root, { prepare: true, online: process.argv.includes("--online") });
  assert.equal(probe.status, "pass", JSON.stringify(probe));
  fs.writeFileSync(path.join(root,"pom.xml"), '<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>sample</artifactId><version>1.0</version></project>');
  const plan = buildJavaSetupPlan(root);
  assert.ok(plan.ok);
  assert.ok(applyJavaSetupPlan(plan, { planHash: plan.planHash, confirm: true }).ok);
  const negative = {
    rel: "src/main/java/sample/Invalid.java",
    content: 'package sample; final class Invalid { boolean test(String s){ if (s != null || !s.isEmpty()) return s == "a"; return false; } }',
  };
  const rejected = inspectDraft(root, [negative]);
  assert.equal(rejected.status, "blocked", JSON.stringify(rejected));
  for (const rule of ["NeedBraces","UseEqualsToCompareStrings","BrokenNullCheck"])
    assert.ok(rejected.findings.some(f => f.rule === rule && f.severity === "error"), rule);
  assert.ok(!fs.existsSync(path.join(root,negative.rel)));
  for (const name of ["feature-category", "sale-order-master"]) {
    const contract = path.resolve(__dirname, "../files/.github/templates/examples", name + ".contract.json");
    const preview = buildPlan(contract, { projectRoot: root });
    assert.ok(preview.ok, JSON.stringify(preview.errors));
    const evidence = publicPlan(preview).javaCheck;
    assert.equal(evidence.status, "pass");
    assert.equal(evidence.files.length, preview.outputs.filter(f => f.rel.endsWith(".java")).length);
    assert.ok(evidence.files.some(f => f.path.includes("src/test/java/")));
    const target = path.join(quality,"pmd/pmd-ruleset.xml");
    const before = fs.readFileSync(target);
    const options = { planHash: preview.planHash, confirm: true, questionsReviewed: true };
    fs.appendFileSync(target, "<!-- drift -->");
    assert.equal(applyPlan(preview, options).reason, "plan-changed");
    fs.writeFileSync(target, before);
    const result = applyPlan(preview, options);
    assert.ok(result.ok, JSON.stringify(result));
    for (const file of evidence.files) assert.equal(hashFile(path.join(root, file.path)),file.sha256);
    stats.push({ name, verified: evidence.files.length, formatted: evidence.normalized.length, fingerprint: evidence.fingerprint });
  }
  const result = checkJava(root);
  assert.equal(result.status, "pass", JSON.stringify(result.findings || result.reason));
  assert.equal(result.files.length, stats.reduce((sum,x) => sum+x.verified,0));
  console.log(JSON.stringify({ tools: result.checks, policy: result.policyVersion, java: stats, sourceFiles: result.files.length,
    rejected: rejected.findings.filter(i=>i.severity==="error").map(i=>i.rule), driftRejected: true, writtenHashesMatch: true }));
} finally {
  fs.rmSync(root, {recursive: true, force: true});
}
