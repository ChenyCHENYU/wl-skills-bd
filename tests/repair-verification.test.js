"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { safeFix, configFix, policyAssertions } = require("..");
const { applyVerifiedEdits, repairFailure } = require("../lib/file-transaction");
const { hashBuffer } = require("../lib/manifest");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-recheck-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, content) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  return { root, write };
}

const service = "package demo;\npublic class DemoService {\n    public void save() {}\n}\n";
const file = "src/DemoService.java";
const apply = plan => safeFix.applyFixPlan(plan, { confirm: true, planHash: plan.planHash });

test("adding a transaction shifts an existing Javadoc warning without creating a regression or blessing unscanned files", t => {
  const f = fixture(t);
  f.write(file, service);
  f.write("other/OtherService.java", service.replace("DemoService", "OtherService"));
  const result = apply(safeFix.buildFixPlan(f.root, { rules: ["B5"], scanRel: "src" }));
  assert.equal(result.ok, true);
  assert.equal(result.closure.fixed, 1);
  assert.equal(result.closure.regressions, 0);
  assert.equal(result.closure.before.warn, result.closure.after.warn);
  assert.equal(result.closure.selectedOk, true);
  assert.equal(result.closure.scope, "src");
  assert.equal(result.closure.projectOk, false);
  assert.equal(safeFix.buildFixPlan(f.root, { rules: ["B5"], scanRel: "src" }).actions.length, 0);
  assert.equal(safeFix.buildFixPlan(f.root, { rules: ["B5"] }).actions.length, 1);
});

test("unchanged scan gaps cannot count as passed, even when the selected issue disappeared", t => {
  const f = fixture(t);
  f.write(file, service);
  fs.truncateSync(f.write("large.java", ""), 3 * 1024 * 1024);
  const result = apply(safeFix.buildFixPlan(f.root, { rules: ["B5"] }));
  assert.equal(result.ok, true);
  assert.equal(result.closure.selectedOk, false);
  assert.equal(result.closure.projectOk, false);
  assert.equal(result.closure.scanComplete, false);
  assert.match(fs.readFileSync(path.join(f.root, result.reportRel), "utf8"), /未完整覆盖/);
});

test("a real source that exceeds the scan limit after B5 insertion gets restored, never marked repaired", t => {
  const f = fixture(t);
  const original = service.padEnd(2 * 1024 * 1024, " ");
  const source = f.write(file, original);
  const result = apply(safeFix.buildFixPlan(f.root, { rules: ["B5"] }));
  assert.equal(result.reason, "verification-failed-rolled-back", JSON.stringify(result));
  assert.equal(fs.readFileSync(source, "utf8") === original, true);
  assert.deepEqual(result.unresolved, []);
  assert.match(repairFailure(result), /已回滚/);
});

test("report errors undo verified edits and retain a readable backup", t => {
  const f = fixture(t);
  const source = f.write(file, service);
  f.write("reports", "blocks-report-directory");
  const result = apply(safeFix.buildFixPlan(f.root, { rules: ["B5"] }));
  assert.equal(result.reason, "report-failed-rolled-back");
  assert.equal(fs.readFileSync(source, "utf8"), service);
  assert.equal(fs.readFileSync(path.join(f.root, ".wl-skills/state/bd/backups/fix", result.backupId, file), "utf8"), service);
});

test("an interrupted rescan restores every unchanged target and preserves a concurrent user edit", t => {
  const f = fixture(t);
  const original = "before";
  const content = "after";
  const actions = ["a.txt", "b.txt"].map(rel => {
    f.write(rel, original);
    return { rel, content, beforeHash: hashBuffer(Buffer.from(original)), afterHash: hashBuffer(Buffer.from(content)) };
  });
  const result = applyVerifiedEdits({ projectRoot: f.root, planHash: "test", actions }, "fix", () => {
    f.write("b.txt", "concurrent");
    throw new Error("interrupted");
  });
  assert.equal(result.reason, "verification-failed-rollback-failed");
  assert.deepEqual(result.unresolved, ["b.txt"]);
  assert.match(repairFailure(result), /无法安全恢复.+b.txt/);
  assert.equal(fs.readFileSync(path.join(f.root, "a.txt"), "utf8"), original);
  assert.equal(fs.readFileSync(path.join(f.root, "b.txt"), "utf8"), "concurrent");
});

function assertionFixture(t, replacement, dependent = false) {
  const f = fixture(t);
  const source = f.write(file, "marker OLD");
  const assertion = { id: "UPDATE_FLAG", module: "order", description: "test", evidenceRefs: [file],
    activateAnyOf: ["marker"], requireAnyOf: ["NEW"], message: "require NEW", owner: "test", sourceRef: "TEST-1" };
  const assertions = [{ ...assertion, safeReplacements: [{ file, ...replacement }] }];
  if (dependent) assertions.push({ ...assertion, id: "DELIVERY_FLAG", module: "delivery", requireAnyOf: ["OLD"] });
  f.write(".wl-skills-bd/quality-assertions.json", JSON.stringify({ schemaVersion: 1, assertions }));
  const plan = policyAssertions.buildAssertionFixPlan(f.root, { module: "order" });
  const result = policyAssertions.applyAssertionFixPlan(plan, { confirm: true, planHash: plan.planHash });
  return { result, contents: fs.readFileSync(source, "utf8") };
}

test("approved replacements cannot silently deactivate an assertion or break another module sharing the file", t => {
  for (const { result, contents } of [
    assertionFixture(t, { before: "marker OLD", after: "NEW" }),
    assertionFixture(t, { before: "OLD", after: "NEW" }, true),
    assertionFixture(t, { before: "OLD", after: "STILL_WRONG" }),
  ]) {
    assert.equal(result.reason, "verification-failed-rolled-back");
    assert.equal(contents, "marker OLD");
  }
  const literal = assertionFixture(t, { before: "OLD", after: "NEW-$&" });
  assert.equal(literal.result.ok, true);
  assert.equal(literal.contents, "marker NEW-$&");
});

test("config preview does not return adjacent secrets and unsupported syntax cannot look like no issues", t => {
  const f = fixture(t);
  f.write("application.yml", 'password: "private-quoted"\n');
  const first = configFix.buildFixPlan(f.root);
  assert.equal(first.summary.total, 1);
  assert.equal(first.actions.length, 0);
  const result = configFix.applyFixPlan(first, { confirm: true, planHash: first.planHash });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "manual-required");
  f.write("application.yml", 'password: "private-quoted"\nredis:\n  password: private-plain\n');
  const cli = spawnSync(process.execPath, [path.resolve(__dirname, "../bin/wl-skills-bd.js"), "config", "fix", "--target", f.root, "--plan", "--json"], { encoding: "utf8" });
  assert.equal(cli.status, 0, cli.stderr);
  const before = process.env.WL_PROJECT_ROOT;
  process.env.WL_PROJECT_ROOT = f.root;
  t.after(() => { if (before === undefined) delete process.env.WL_PROJECT_ROOT; else process.env.WL_PROJECT_ROOT = before; });
  const mcp = require("../mcp/tools/lifecycleTools").handleConfig({ subcommand: "fix" });
  for (const preview of [JSON.parse(cli.stdout), mcp.structuredContent]) {
    assert.equal(preview.actions.length, 1);
    assert.equal(preview.summary.total, 2);
    assert.doesNotMatch(JSON.stringify(preview), /private-|content/);
  }
});
