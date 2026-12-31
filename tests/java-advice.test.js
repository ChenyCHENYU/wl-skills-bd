"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const { buildJavaSetupPlan, applyJavaSetupPlan } = require("../lib/java-setup");
const { javaDoctor } = require("../lib/java-doctor");
const { stagedAdvice, printAdvice } = require("../lib/java-advice");
const { groupFindings, policy } = require("../lib/java-scan");
const { main } = require("../bin/wl-skills-bd");

const cli = path.resolve(__dirname, "../bin/wl-skills-bd.js");
const run = (root, command, args) => spawnSync(command, args, { cwd: root, encoding: "utf8" });
const bd = (root, args) => run(root, process.execPath, [cli, ...args, "--json"]);
function git(root, ...args) {
  const r = run(root, "git", args);
  assert.equal(r.status, 0, r.stderr);
}
function write(root, rel, contents) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}
function fixture(t, hookDir) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-doctor "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(root, "pom.xml", "<project><modelVersion>4.0.0</modelVersion><groupId>sample</groupId><artifactId>probe</artifactId><version>1</version></project>");
  git(root, "init", "-q");
  if (hookDir) git(root, "config", "--local", "core.hooksPath", hookDir);
  const p = buildJavaSetupPlan(root, { hook: true });
  assert.ok(applyJavaSetupPlan(p, { planHash: p.planHash, confirm: true }).ok);
  const location = path.join(root, "quality-tools/node_modules/@agile-team");
  fs.mkdirSync(location, { recursive: true });
  fs.symlinkSync(path.resolve(__dirname, ".."), path.join(location, "wl-skills-bd"), "junction");
  return root;
}

test("doctor distinguishes prepared, active, disabled and replaced hooks without touching project files", t => {
  const root = fixture(t);
  const before = run(root, "git", ["status", "--short"]).stdout;
  const inactive = javaDoctor(root, { hook: true });
  assert.equal(inactive.ok, false);
  assert.equal(inactive.hook.status, "inactive");
  assert.equal(inactive.hook.active, false);
  assert.equal(javaDoctor(root).ok, true);
  assert.equal(bd(root, ["java","doctor","--hook"]).status, 2);
  assert.equal(run(root, "git", ["status", "--short"]).stdout, before);
  git(root, "config", "--local", "core.hooksPath", "./.githooks");
  const active = bd(root, ["java", "doctor", "--hook"]);
  assert.equal(active.status, 0, active.stdout);
  const state = JSON.parse(active.stdout);
  assert.equal(state.hook.path, ".githooks/pre-commit");
  assert.equal(state.hook.status, "active");
  assert.equal(state.hookExecuted, false);
  assert.equal(state.sourceChecked, false);
  assert.ok(state.local.path.includes("quality-tools"));
  const script = path.join(root, state.hook.path);
  if (process.platform !== "win32") {
    fs.chmodSync(script, 0o644);
    assert.equal(javaDoctor(root, { hook: true }).hook.status,"not-executable");
    fs.chmodSync(script, 0o755);
  }
  write(root, state.hook.path, "#!/bin/sh\ntouch must-not-run\n");
  assert.equal(javaDoctor(root, { hook: true }).hook.status, "custom");
  assert.ok(!fs.existsSync(path.join(root, "must-not-run")));
  fs.unlinkSync(script);
  assert.equal(javaDoctor(root, { hook: true }).hook.status, "missing");
  fs.symlinkSync(path.resolve(__dirname, "../assets/java-setup/pre-commit"), script);
  assert.equal(javaDoctor(root, { hook: true }).hook.status, "custom");
  git(root, "config", "--local", "core.hooksPath", ".custom");
  assert.equal(javaDoctor(root, { hook: true }).hook.status,"custom");
});

test("doctor confirms the Gate path and the local BD runner, rejects missing assets and mismatched versions", t => {
  const root = fixture(t, "scripts/quality/git-hooks");
  assert.equal(javaDoctor(root, { hook: true }).ok,true);
  const local = "quality-tools/node_modules/@agile-team/wl-skills-bd";
  fs.unlinkSync(path.join(root, local));
  assert.ok(javaDoctor(root).errors.some(e => e.section === "tool"));
  write(root, local + "/bin/wl-skills-bd.js", "throw new Error('must not run')");
  write(root, local + "/package.json", JSON.stringify({ name:"@agile-team/wl-skills-bd",version:"0.0.0" }));
  assert.match(javaDoctor(root).errors[0].message,/版本不一致/);
  write(root, local + "/package.json", JSON.stringify(require("../package.json")));
  assert.match(javaDoctor(root).errors[0].message,/文件与诊断工具不同/);
  write(root, ".github/java-quality/check.cjs", "process.exit(0);");
  assert.ok(javaDoctor(root).errors.some(e => e.section === "project"));
});

test("advice combines equivalent findings, keeps sources and does not suggest changing logic via format", () => {
  const hit = { file:"src/main/java/demo/Demo.java", line:5, severity:"error", message:"native", tool:"checkstyle", rule:"UnusedImports", family:"unused-imports" };
  const findings = [hit, {...hit, tool:"pmd", rule:"UnnecessaryImport"},
    {...hit, family:"format", tool:"spotless",rule:"Format"},
    {...hit, family:"null-safety", tool:"pmd",rule:"BrokenNullCheck"},
    {...hit, family:"bd/B13", tool:"bd",rule:"B13"}];
  const check = {scope:"staged", ok:false, status:"blocked",fingerprint:"current", groups:groupFindings(findings), findings};
  const advice = stagedAdvice(check);
  assert.deepEqual(advice.summary, {groups:4,raw:5,blockingGroups:4});
  assert.deepEqual(advice.source[0].sources, ["checkstyle/UnusedImports","pmd/UnnecessaryImport"]);
  assert.deepEqual(advice.source.map(i=>i.remediation),["review-format","review-format","manual-required","manual-required"]);
  assert.equal(advice.source[2].optionalCommand,undefined);
  assert.match(advice.source[2].verify,/null/);
  assert.match(advice.source[3].suggestion,/Redis/);
  assert.equal(advice.mutated,false);
  assert.equal(advice.fingerprint,"current");
  const lines = [], original = console.log;
  try { console.log = line=>lines.push(line); printAdvice(advice); } finally { console.log = original; }
  assert.equal(lines.filter(s=>s.includes("spotless:apply")).length,1);
  assert.equal(lines.filter(s=>s.includes("UnusedImports")).length,1);
  assert.throws(()=>stagedAdvice({...check,scope:"sources"}));
  for(const row of policy.rules) {
    const one = {...hit,...row};
    const action = stagedAdvice({...check,groups:groupFindings([one]),findings:[one]}).source[0];
    assert.ok(action.suggestion && action.suggestion!=="native" && action.verify);
  }
});

test("staged advice rejects invalid scans, no Java is skipped and no apply flag can be mixed in", t => {
  const root = fixture(t);
  const invalid = bd(root, ["fix", "advise", "--staged"]);
  assert.equal(invalid.status,2);
  assert.equal(JSON.parse(invalid.stdout).status,"invalid");
  git(root,"add","pom.xml",".github");
  const r = bd(root, ["fix","advise","--staged"]);
  assert.equal(r.status,0);
  assert.equal(JSON.parse(r.stdout).status,"skipped");
  assert.throws(()=>main(["fix","advise","--staged","--confirm"]), /未知选项/);
  assert.throws(()=>main(["fix","advise","--staged","--rules","B3"]), /未知选项/);
  assert.throws(()=>main(["fix","apply","--staged"]), /仅支持/);
  assert.throws(()=>main(["java","doctor","--confirm"]), /未知选项/);
});

test("commit-msg resolves quality-tools first, then root, then global, with no fallback after rejection", {skip: process.platform === "win32"}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-commit-message "));
  t.after(() => fs.rmSync(root, { recursive:true, force:true }));
  git(root,"init","-q");
  const hook = path.resolve(__dirname,"../files/.githooks/commit-msg");
  const cliPath = "node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js";
  const local = "quality-tools/" + cliPath;
  write(root,"bin/wl-skills-bd","#!/bin/sh\necho global\n");
  fs.chmodSync(path.join(root,"bin/wl-skills-bd"),0o755);
  const dispatch = () => spawnSync("sh", [hook,"input file"], { cwd: root, encoding:"utf8",
    env: { ...process.env, PATH: path.join(root,"bin")+path.delimiter+process.env.PATH } });
  assert.equal(dispatch().stdout.trim(),"global");
  write(root,cliPath,'console.log("project")');
  assert.equal(dispatch().stdout.trim(),"project");
  write(root,local,'console.log(JSON.stringify(process.argv.slice(2)));process.exitCode=1');
  const rejected = dispatch();
  assert.equal(rejected.status,1);
  assert.deepEqual(JSON.parse(rejected.stdout),["commit","validate","--file","input file","--target",fs.realpathSync(root)]);
});
