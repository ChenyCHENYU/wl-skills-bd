"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { hashBuffer, resolveWithin } = require("./manifest");
const { hashJson } = require("./deterministic");
const { policy, sourceConfiguration, scanCopies, groupFindings } = require("./java-scan");
const entry = ".github/java-quality/check.cjs";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const version = require("../package.json").version;

function git(root, args) {
  const r = spawnSync("git", ["-C", root, ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 30000 });
  if (r.status !== 0) throw new Error("无法核对 Git 暂存区 " + args[0]);
  return r.stdout;
}

function indexSnapshot(root, modules, configFiles) {
  if (git(root, ["rev-parse", "--show-prefix"]).toString().trim()) throw new Error("请从 Git 根目录执行暂存检查");
  if (git(root, ["ls-files", "-u", "-z"]).length) throw new Error("存在尚未解决的合并冲突");
  const list = decoder.decode(git(root, ["diff", "--cached", "--no-renames", "--diff-filter=ACMT", "--name-only", "-z", "--"]));
  const changed = list.split("\0").filter(Boolean);
  const indexFiles = decoder.decode(git(root, ["ls-files", "--stage", "-z"]));
  const index = new Map();
  for (const line of indexFiles.split("\0").filter(Boolean)) {
    const split = line.indexOf("\t");
    const [mode, hash] = line.slice(0, split).split(" ");
    index.set(line.slice(split + 1), { mode, hash });
  }
  const read = rel => {
    const item = index.get(rel);
    if (!item || !/^100(644|755)$/.test(item.mode)) throw new Error("请先暂存普通文件 " + rel);
    return decoder.decode(git(root, ["cat-file", "blob", item.hash]));
  };
  const configs = [...modules.map(dir => path.posix.join(dir, "pom.xml")), entry, ...configFiles];
  for (const rel of configs) {
    const bytes = fs.readFileSync(resolveWithin(root, rel));
    if (read(rel).replace(/\r\n/g, "\n") !== decoder.decode(bytes).replace(/\r\n/g, "\n"))
      throw new Error("工程配置的暂存区与工作区不一致 " + rel);
  }
  const files = changed.filter(rel => rel.endsWith(".java"));
  return { files, read, identity: hashJson([list, indexFiles]) };
}

function projectSources(root, modules) {
  const files = [];
  function collect(rel) {
    const dir = resolveWithin(root, rel);
    if (!fs.existsSync(dir)) return;
    if (fs.realpathSync(dir) !== path.resolve(fs.realpathSync(root), rel)) throw new Error("源码目录含符号链接 " + rel);
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const name = rel + "/" + item.name;
      if (item.isSymbolicLink()) throw new Error("不扫描符号链接 " + name);
      if (item.isDirectory()) collect(name);
      else if (name.endsWith(".java")) {
        if (!item.isFile()) throw new Error("Java 源码不是普通文件 " + name);
        files.push(name);
      }
    }
  }
  for (const dir of modules) for (const type of ["main", "test"]) collect(path.posix.join(dir, "src", type, "java"));
  return { files: files.sort(), read: rel => decoder.decode(fs.readFileSync(resolveWithin(root, rel))) };
}

function checkSetup(root) {
  const setup = require("./java-setup").buildJavaSetupPlan(root);
  if (!setup.ok) throw new Error("Java 工程配置未通过核对 " + (setup.errors?.map(e => e.message).join(" / ") || setup.reason));
  const missing = setup.actions.filter(a => !/\.editorconfig$|\.md$/i.test(a.rel || a.path));
  if (missing.length || !fs.existsSync(resolveWithin(root, entry))) throw new Error("Java 工程未完整接入，请执行 java setup 预览并核对变更");
  return setup.modules;
}

function checkJava(root, options = {}) {
  root = path.resolve(root);
  const scope = options.outputs ? "draft" : options.prepare ? "prepare" : options.staged ? "staged" : "sources";
  const base = { kind: "java-check", scope, version, policyVersion: policy.policyVersion };
  try {
    const configuration = sourceConfiguration();
    const required = Object.keys(configuration.files).concat(".github/java-quality/spotbugs/spotbugs-exclude.xml");
    let inputs, snapshot, modules;
    if (scope === "prepare") {
      inputs = [{ rel: "src/main/java/sample/Ready.java", content: "package sample;\n\nfinal class Ready {}\n" }];
    } else {
      modules = checkSetup(root);
      if (scope === "draft") inputs = options.outputs.filter(x => x.rel.endsWith(".java"));
      else {
        snapshot = options.staged ? indexSnapshot(root, modules, required) : projectSources(root, modules);
        if (!snapshot.files.length && options.staged) return { ...base, ok: true, status: "skipped", files: [], reason: "本次暂存没有新增或修改的 Java 文件" };
        inputs = snapshot.files.map(rel => ({ rel, content: snapshot.read(rel) }));
      }
      for (const { rel } of inputs) {
        const match = /^(?:(.+)\/)?src\/(?:main|test)\/java\/.+\.java$/.exec(rel);
        if (!match || !modules.includes(match[1] || ".")) throw new Error("Java 文件不在已登记的 Maven 源目录 " + rel);
      }
    }
    const result = scanCopies(inputs, { draft: scope === "draft", configuration, online: scope === "prepare" && options.online === true });
    if (scope !== "prepare") {
      if (hashJson(checkSetup(root)) !== hashJson(modules)) throw new Error("检查期间 Maven 模块变化，请重试");
      if (scope === "staged" && snapshot.identity !== indexSnapshot(root, modules, required).identity)
        throw new Error("检查期间 Git 暂存区发生变化，请重新检查");
      if (scope === "sources") {
        const after = projectSources(root, modules);
        if (hashJson(after.files) !== hashJson(snapshot.files) || inputs.some(f => after.read(f.rel) !== f.content))
          throw new Error("检查期间源码发生变化，请重新检查");
      }
    }
    const findings = result.findings;
    const ok = !findings.some(item => item.severity === "error");
    const files = inputs.map(({ rel, content }) => ({ path: rel, sha256: hashBuffer(Buffer.from(content)) }));
    const fingerprint = hashJson({ config: configuration.fingerprint, version, files, modules: modules || [] });
    return { ...base, status: ok ? "pass" : "blocked", ok, files, modules, fingerprint, configHash: configuration.fingerprint,
      checks: result.versions, normalized: result.normalized, findings, groups: groupFindings(findings) };
  } catch (error) {
    return { ...base, ok: false, status: "invalid", reason: error.message };
  }
}

function inspectDraft(root, outputs) {
  if (!fs.existsSync(resolveWithin(root, entry))) {
    const pom = resolveWithin(root, "pom.xml");
    if (fs.existsSync(pom) && fs.readFileSync(pom, "utf8").includes("<!-- wl-java-setup:managed -->"))
      return { ok: false, status: "invalid", reason: "Java 自查入口丢失，请核对 java setup" };
    return { ok: true, status: "not-configured", reason: "项目未启用 Java 自查，未验证 Java 源码" };
  }
  return checkJava(root, { outputs });
}

module.exports = { checkJava, checkSetup, inspectDraft, indexSnapshot, projectSources };
