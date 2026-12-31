"use strict";
// Git dispatch, staged-only input, backed by actual JDK 8/Maven scans. Never
// creates a commit, touches a real checkout or requires a remote repository.
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-staged-test-"));
const tool = process.env.WL_BD_VERIFY_PACKAGE || path.resolve(__dirname, "..");
const source = "src/main/java/sample/Check.java";
const good = "package sample;\n\nfinal class Check {\n    boolean valid(String s) {\n        return s != null && !s.isEmpty();\n    }\n}\n";
const bad = good.replace("return s != null && !s.isEmpty();", 'if (s != null || !s.isEmpty()) return s == "yes";\n        return false;');
function put(rel, contents) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}
function run(exe, args, status = 0) {
  const r = spawnSync(exe, args, { cwd:root, encoding:"utf8", timeout: 210000 });
  assert.equal(r.status, status, r.error?.message || r.stderr + r.stdout);
  return r.stdout + r.stderr;
}
const bd = (args, status) => JSON.parse(run(process.execPath, [path.join(tool,"bin/wl-skills-bd.js"),...args,"--json"],status));
const git = (...args) => run("git",args);
const hook = status => run("git", ["hook","run","pre-commit"], status);
try {
  git("init","--quiet");
  const parent = path.join(root,"quality-tools/node_modules/@agile-team");
  fs.mkdirSync(parent,{recursive:true});
  fs.symlinkSync(tool, path.join(parent,"wl-skills-bd"), "junction");
  put("pom.xml","<project><modelVersion>4.0.0</modelVersion><groupId>sample</groupId><artifactId>test</artifactId><version>1</version></project>");
  const setup = ["java","setup","--hook"];
  const preview = bd(setup);
  assert.ok(bd([...setup, "--plan-hash",preview.planHash,"--confirm"]).ok);
  const inactive = bd(["java","doctor","--hook"],2);
  assert.equal(inactive.hook.status,"inactive");
  git("config","--local","core.hooksPath",".githooks");
  const active = bd(["java","doctor","--hook"]);
  assert.equal(active.hook.active,true);
  put(source,bad);
  git("add","--","pom.xml",".github",".githooks","src");
  put(source,good);
  const staged = git("ls-files","--stage");
  const advise = ["fix","advise","--staged"];
  const blocked = bd(advise,1);
  const text = hook(1);
  for(const id of ["checkstyle/NeedBraces","pmd/BrokenNullCheck","pmd/UseEqualsToCompareStrings"]) {
    assert.ok(blocked.source.some(item=>item.sources.includes(id) && item.remediation==="manual-required"));
    assert.ok(text.includes(id));
  }
  assert.equal(blocked.status,"blocked");
  assert.equal(staged,git("ls-files","--stage"));
  assert.equal(fs.readFileSync(path.join(root,source),"utf8"),good);
  git("add","--",source);
  const corrected = bd(advise);
  assert.equal(corrected.status,"pass");
  assert.notEqual(corrected.fingerprint,blocked.fingerprint);
  assert.match(hook(0),/pass/);
  assert.ok(!fs.existsSync(path.join(root,"quality-reports")));
  console.log(JSON.stringify({ inactive:inactive.hook, active:active.hook, noCommit:true,
    blocked:blocked.source, checkedStagedDraft:true, preservedFiles:true, corrected:corrected.status,
    gateReportCreated:false, status:"pass" }));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
