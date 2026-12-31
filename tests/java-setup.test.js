"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { spawnSync } = require("node:child_process");
const { buildJavaSetupPlan: plan, publicJavaSetupPlan, applyJavaSetupPlan, readJavaModules } = require("../lib/java-setup");

const command = ".github/java-quality/check.cjs";
const rules = ".github/java-quality/checkstyle/checkstyle.xml";
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const read = (root, file = "pom.xml") => fs.readFileSync(path.join(root, file), "utf8");
const install = (preview, options = {}) => applyJavaSetupPlan(preview, { confirm: true, planHash: preview.planHash, ...options });
const git = (root, args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
const pom = (extra = "", id = "sample", parent = "") =>
  '<project xmlns="http://maven.apache.org/POM/4.0.0">\n  <modelVersion>4.0.0</modelVersion>\n  ' +
  (parent || "<groupId>demo</groupId><version>1</version>") + "<artifactId>" + id + "</artifactId>\n" + extra + "</project>\n";
const parent = id => "<parent><groupId>demo</groupId><artifactId>" + id + "</artifactId><version>1</version></parent>";
const aggregate = dir => "<packaging>pom</packaging><modules><module>" + dir + "</module></modules>\n";
function project(t, content = pom()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd java setup "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  if (content) write(root, "pom.xml", content);
  return root;
}

test("preview is read-only, private contents are omitted, approval is exact and repeat installs are empty", t => {
  const root = project(t, pom("<description>private-data</description>"));
  const preview = plan(root);
  assert.equal(preview.ok, true);
  assert.equal(preview.actions.length, 7);
  assert.deepEqual(preview.modules, ["."]);
  assert.deepEqual(preview.profiles, ["wl-quality", "wl-quality-audit", "wl-quality-unit", "wl-p3c-legacy"]);
  assert.deepEqual(fs.readdirSync(root), ["pom.xml"]);
  assert.doesNotMatch(JSON.stringify(publicJavaSetupPlan(preview)), /private-data|content|<project/);
  assert.equal(plan(root).planHash, preview.planHash);
  assert.notEqual(plan(root, { hook: true }).planHash, preview.planHash);
  assert.equal(applyJavaSetupPlan(preview).reason, "confirm-required");
  assert.equal(install(preview, { planHash: "old" }).reason, "plan-hash-mismatch");
  assert.equal(install(preview, { confirm: "true" }).reason, "confirm-required");
  assert.deepEqual(fs.readdirSync(root), ["pom.xml"]);
  preview.actions[0].content = "<forged/>";
  const result = install(preview);
  assert.equal(result.ok, true);
  assert.doesNotMatch(JSON.stringify(result), /private-data|forged/);
  assert.match(read(root), /private-data/);
  assert.equal(read(root).split("<!-- wl-java-setup:managed -->").length, 2);
  for (const id of preview.profiles) assert.equal(read(root).split("<id>" + id + "</id>").length, 2);
  for (const rule of ["checkstyle/checkstyle.xml", "pmd/pmd-ruleset.xml", "spotbugs/spotbugs-exclude.xml"]) {
    const file = ".github/java-quality/" + rule;
    assert.ok(read(root).includes(file));
    assert.equal(read(root, file), read(path.join(__dirname, "../files"), file).replaceAll("\r\n", "\n"));
  }
  assert.match(read(root, ".editorconfig"), /\[\*\.java\]/);
  assert.match(read(root, ".github/java-quality/IDEA.md"), /Checkstyle-IDEA/);
  assert.ok(read(root, ".github/java-quality/IDEA.md").includes(read(root, ".editorconfig").trim()));
  assert.equal(fs.existsSync(path.join(root, ".githooks")), false);
  assert.deepEqual(plan(root).actions, []);
  assert.deepEqual(install(plan(root)).applied, []);
  assert.equal(install(preview).reason, "plan-changed");
});

test("append only to the project profiles, retaining BOM, CRLF, comments, permissions and local editor rules", t => {
  const original = "\uFEFF" + pom('  <!-- </project><profiles> -->\n  <profiles><profile><id>dev</id></profile></profiles>\n')
    .replaceAll("\n", "\r\n") + "<!-- </profiles> -->";
  const root = project(t, original);
  fs.chmodSync(path.join(root, "pom.xml"), 0o640);
  write(root, ".editorconfig", "[*.java]\nindent_size = 2\n");
  const preview = plan(root);
  assert.match(preview.warnings[0], /editorconfig/);
  const result = install(preview);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(read(root, ".editorconfig"), "[*.java]\nindent_size = 2\n");
  assert.ok(read(root).startsWith(original.slice(0, original.indexOf("</profiles>"))));
  assert.ok(read(root).endsWith("</profiles>\r\n</project>\r\n<!-- </profiles> -->"));
  assert.doesNotMatch(read(root), /(?<!\r)\n/);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(root, "pom.xml")).mode & 0o777, 0o640);
  assert.deepEqual(plan(root).actions, []);
  for (const profiles of ["<profiles />", "<profiles>\n  </profiles>"]) {
    const empty = project(t, pom(profiles));
    assert.equal(install(plan(empty)).ok, true);
    assert.deepEqual(plan(empty).actions, []);
  }
});

test("uses Maven parent inheritance across nested modules and binds all POM hashes to the preview", t => {
  const root = project(t, pom(aggregate("services")));
  const child = pom(aggregate("./core/"), "services", parent("sample"));
  const leaf = pom("", "core", parent("services"));
  write(root, "services/pom.xml", child);
  write(root, "services/core/pom.xml", leaf);
  assert.deepEqual(readJavaModules(root), [".", "services", "services/core"]);
  const before = plan(root);
  assert.equal(before.ok, true);
  write(root, "services/core/pom.xml", leaf + "\n");
  assert.equal(install(before).reason, "plan-changed");
  const directParent = parent("sample").replace("</parent>", "<relativePath>../../pom.xml</relativePath></parent>");
  const directLeaf = pom("", "core", directParent);
  write(root, "services/core/pom.xml", directLeaf);
  assert.equal(install(plan(root)).ok, true);
  assert.equal(read(root, "services/pom.xml"), child);
  assert.equal(read(root, "services/core/pom.xml"), directLeaf);
  for (const bad of [pom(), pom("", "core", parent("bad")), directLeaf.replace("../../pom.xml", "")]) {
    write(root, "services/core/pom.xml", bad);
    assert.equal(plan(root).reason, "unverified-inheritance");
  }
  write(root, "services/core/pom.xml", pom("<profiles><profile><id>wl-quality</id></profile></profiles>", "core", directParent));
  assert.equal(plan(root).reason, "profile-conflict");
});

test("invalid XML, external entities, duplicate, dynamic, empty, missing or escaping modules are rejected", t => {
  for (const invalid of ["", "<project/>", "<project>", "<!DOCTYPE project>" + pom(), pom(aggregate(".")),
    pom(aggregate("../elsewhere")), pom(aggregate("${name}")), pom(aggregate("/outside")), pom(aggregate("missing")),
    pom("<modules><module>empty</module></modules>"), pom("<profiles><profile><id>more</id><modules/></profile></profiles>"),
    pom("<profiles/><profiles/>"), pom("<profiles><profile><id>x</id></profile><profile><id>x</id></profile></profiles>")]) {
    const root = project(t, invalid);
    const result = plan(root);
    assert.equal(result.ok, false, invalid);
    assert.ok(result.errors[0].message);
    assert.equal(install(result).ok, false);
    assert.throws(() => readJavaModules(root));
  }
});

test("profile, rule or command conflicts never overwrite user customizations", t => {
  const conflict = pom("<profiles><profile><id>wl-quality</id></profile></profiles>");
  const root = project(t, conflict);
  assert.equal(plan(root).reason, "profile-conflict");
  assert.equal(read(root), conflict);
  write(root, "pom.xml", pom());
  assert.equal(install(plan(root)).ok, true);
  const installed = read(root);
  write(root, "pom.xml", installed.replace("<!-- wl-java-setup:managed -->", ""));
  assert.deepEqual(plan(root).actions.map(action => action.rel), ["pom.xml"]);
  assert.equal(install(plan(root)).ok, true);
  assert.equal(read(root).split("<!-- wl-java-setup:managed -->").length, 2);
  write(root, "pom.xml", installed.replace("<version>3.6.0</version>", "<version>0</version>"));
  assert.equal(plan(root).reason, "profile-conflict");
  write(root, "pom.xml", installed);
  for (const file of [rules, command]) {
    const original = read(root, file);
    write(root, file, "user-owned");
    assert.equal(plan(root).reason, "asset-conflict");
    assert.equal(read(root, file), "user-owned");
    write(root, file, original);
  }
});

test("an internal, broken or escaping symlink cannot be followed or replaced", { skip: process.platform === "win32" }, t => {
  const root = project(t), outside = project(t);
  const preview = plan(root);
  for (const dest of [outside, path.join(root, "missing"), root]) {
    fs.symlinkSync(dest, path.join(root, ".github"));
    assert.equal(plan(root).reason, "unsafe-path");
    assert.equal(install(preview).reason, "plan-changed");
    fs.unlinkSync(path.join(root, ".github"));
  }
  fs.symlinkSync(path.join(outside, "pom.xml"), path.join(root, ".editorconfig"));
  assert.equal(plan(root).reason, "unsafe-path");
  assert.deepEqual(fs.readdirSync(outside), ["pom.xml"]);
  assert.equal(read(root), pom());
});

test("protected writes are blocked and failures roll back without losing concurrent user changes", t => {
  const root = project(t);
  write(root, ".wl-skills-bd/config.json", '{"environment":"production"}');
  assert.equal(install(plan(root)).reason, "production-write-guard");
  assert.equal(read(root), pom());
  write(root, ".wl-skills-bd/config.json", "{}");
  const link = fs.linkSync;
  for (const concurrent of [false, true]) {
    const preview = plan(root);
    fs.linkSync = (from, to) => {
      if (to === path.join(root, command)) {
        if (concurrent) write(root, rules, "user update");
        throw new Error("injected failure");
      }
      return link(from, to);
    };
    let result;
    try { result = install(preview); } finally { fs.linkSync = link; }
    assert.equal(read(root), pom());
    assert.equal(result.rolledBack, !concurrent);
    if (concurrent) {
      assert.deepEqual(result.unresolved, [rules]);
      assert.equal(read(root, rules), "user update");
    } else {
      assert.equal(result.reason, "write-failed-rolled-back");
      assert.deepEqual(fs.readdirSync(root).sort(), [".wl-skills-bd", "pom.xml"]);
    }
  }
});

test("local script finds either installed CLI, runs from project root and propagates failure", t => {
  const root = project(t);
  assert.equal(install(plan(root)).ok, true);
  const run = (...args) => spawnSync(process.execPath, [path.join(root, command), ...args], { encoding: "utf8" });
  assert.equal(run().status, 2);
  for (const prefix of ["", "quality-tools/"]) {
    write(root, prefix + "node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js",
      "console.log(JSON.stringify([process.cwd(), ...process.argv.slice(2)])); process.exitCode = 7;");
    const result = run("--staged", "--json");
    assert.equal(result.status, 7);
    assert.deepEqual(JSON.parse(result.stdout), [fs.realpathSync(root), "java", "check", "--target", ".", "--staged", "--json"]);
  }
});

test("hook is optional, defaults to an inactive script, and never overwrites existing hooks or changes Git settings", t => {
  const root = project(t);
  const preview = plan(root, { hook: true });
  assert.equal(preview.hook.configured, null);
  assert.equal(preview.hook.rel, ".githooks/pre-commit");
  assert.equal(install(preview).ok, true);
  assert.deepEqual(plan(root, { hook: true }).actions, []);
  write(root, ".githooks/pre-commit", "user-owned");
  assert.equal(plan(root, { hook: true }).reason, "hook-conflict");
  assert.deepEqual(plan(root).actions, []);
  assert.equal(read(root, ".githooks/pre-commit"), "user-owned");
  assert.equal(git(root, ["init", "--quiet"]).status, 0);
  assert.equal(git(root, ["config", "--local", "core.hooksPath", ".hooks"]).status, 0);
  assert.equal(plan(root, { hook: true }).reason, "hook-conflict");
  assert.equal(git(root, ["config", "--local", "--get", "core.hooksPath"]).stdout.trim(), ".hooks");
});

test("active Gate hook directory is honored and real git hook run forwards the staged result", t => {
  const root = project(t);
  assert.equal(git(root, ["init", "--quiet"]).status, 0);
  const dir = "scripts/quality/git-hooks";
  write(root, dir + "/pre-push", "keep-push");
  write(root, dir + "/commit-msg", "keep-message");
  assert.equal(git(root, ["config", "--local", "core.hooksPath", dir]).status, 0);
  const preview = plan(root, { hook: true });
  assert.equal(preview.hook.rel, dir + "/pre-commit");
  assert.equal(install(preview).ok, true);
  assert.equal(git(root, ["config", "--local", "--get", "core.hooksPath"]).stdout.trim(), dir);
  assert.equal(read(root, dir + "/pre-push"), "keep-push");
  assert.equal(read(root, dir + "/commit-msg"), "keep-message");
  const cli = "quality-tools/node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js";
  for (const status of [0, 1]) {
    write(root, cli, 'if (process.argv.slice(2).join(" ") !== "java check --target . --staged") process.exit(3); process.exit(' + status + ');');
    const result = git(root, ["hook", "run", "pre-commit"]);
    assert.equal(result.status, status, result.stderr);
  }
});
