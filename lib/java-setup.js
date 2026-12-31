"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { isUtf8 } = require("node:buffer");
const { randomBytes } = require("node:crypto");
const { SaxesParser } = require("./vendor/saxes/saxes.js");
const { hashJson } = require("./deterministic");
const { hashBuffer, resolveWithin, writeTextAtomic } = require("./manifest");
const { rememberMissingParents, removeEmptyDirectories } = require("./file-transaction");
const { guardResult } = require("./write-guard");
const pkg = require("../package.json");

const QUALITY = ".github/java-quality";
const MARKER = "<!-- wl-java-setup:managed -->";
const COMMAND = "node " + QUALITY + "/check.cjs";
const TEMPLATES = ["quality", "quality-audit", "quality-unit", "p3c-legacy"];
const RULES = ["checkstyle/checkstyle.xml", "pmd/pmd-ruleset.xml", "spotbugs/spotbugs-exclude.xml"];
const lf = text => text.replace(/\r\n/g, "\n");
const asset = name => lf(fs.readFileSync(path.join(__dirname, "../assets/java-setup", name), "utf8"));
const template = name => lf(fs.readFileSync(path.join(__dirname, "../files", QUALITY, name), "utf8"));

function reject(rel, message, reason = "invalid-maven-project") {
  throw Object.assign(new Error(message), { rel, reason });
}

function failure(reason, message, rel = "pom.xml", fields = {}) {
  return { ok: false, kind: "java-setup", reason, errors: [{ path: rel, message }], applied: [], ...fields };
}

// Reject even dangling links or links to another file inside the project. In
// particular an install must never replace an unrelated hook via a path alias.
function inspect(root, rel) {
  let file;
  try { file = resolveWithin(root, rel); }
  catch (error) { reject(rel, error.message, "unsafe-path"); }
  let current = root;
  for (const part of path.relative(root, file).split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return { file, hash: null, mode: null, text: null };
    if (current !== file && stat.isDirectory()) continue;
    if (current !== file || !stat.isFile() || stat.size > 2 * 1024 * 1024) {
      reject(rel, "需要项目内的普通文件，禁止符号链接及超过 2 MiB 的文件", "unsafe-path");
    }
    const data = fs.readFileSync(file);
    if (!isUtf8(data) || data.includes(0)) reject(rel, "文件须使用 UTF-8 编码", "unsupported-encoding");
    return { file, hash: hashBuffer(data), mode: stat.mode & 0o777, text: data.toString("utf8") };
  }
}

// Saxes offsets let us splice the real top-level <profiles> without
// serializing unrelated XML, matching comments, or expanding external entities.
function parseXml(xml, rel) {
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  let root, start;
  parser.on("doctype", () => reject(rel, "POM 不支持 DOCTYPE"));
  parser.on("xmldecl", tag => {
    if (tag.encoding && !/^utf-?8$/i.test(tag.encoding)) reject(rel, "POM 须使用 UTF-8 编码");
  });
  parser.on("opentagstart", () => { start = xml.lastIndexOf("<", parser.position - 1); });
  parser.on("opentag", tag => {
    if (stack.length >= 128) reject(rel, "XML 嵌套过深");
    const node = { name: tag.name, start, text: "", children: [], empty: tag.isSelfClosing };
    if (!stack.length) {
      if (!["", "http://maven.apache.org/POM/4.0.0"].includes(tag.uri)) reject(rel, "不支持的 Maven 命名空间");
      root = node;
    } else if (stack.length < 4) stack.at(-1).children.push(node);
    stack.push(node);
  });
  const text = value => { if (stack.length) stack.at(-1).text += value; };
  parser.on("comment", value => {
    if (stack.length === 2 && stack[1].name === "profiles" && "<!--" + value + "-->" === MARKER) stack[1].managed = true;
  });
  parser.on("text", text);
  parser.on("cdata", text);
  parser.on("closetag", () => {
    const node = stack.pop();
    node.end = parser.position;
    node.close = node.empty ? node.end - 2 : xml.lastIndexOf("<", node.end - 1);
  });
  try { parser.write(xml).close(); }
  catch (error) { reject(rel, "POM XML 无效，" + error.message); }
  return root;
}

function one(node, name, rel) {
  const entries = node?.children.filter(item => item.name === name) || [];
  if (entries.length > 1) reject(rel, "重复的 Maven 元素 " + name);
  return entries[0];
}

function readReactor(root) {
  const poms = new Map();
  let bytes = 0;
  function visit(dir) {
    const rel = path.posix.join(dir, "pom.xml");
    if (poms.has(dir)) reject(rel, "模块重复或循环引用");
    const input = inspect(root, rel);
    if (!input.text) reject(rel, "请指定包含 pom.xml 的 Maven 工程，检查模块声明是否完整");
    bytes += Buffer.byteLength(input.text);
    if (poms.size >= 512 || bytes > 64 * 1024 * 1024) reject(rel, "模块数超过 512 或 POM 总量超过 64 MiB");
    const project = parseXml(input.text, rel);
    const value = (node, name) => one(node, name, rel)?.text.trim();
    if (project.name !== "project" || value(project, "modelVersion") !== "4.0.0") reject(rel, "需要 Maven 4.0.0 模型的 project");
    const parent = one(project, "parent", rel);
    const gav = ["groupId", "artifactId", "version"].map(key => value(project, key) || (key !== "artifactId" && value(parent, key)));
    if (!gav.every(Boolean)) reject(rel, "需要 groupId、artifactId 和 version，可从父 POM 继承 groupId 与 version");
    const profiles = one(project, "profiles", rel);
    const entries = new Map();
    for (const profile of profiles?.children || []) {
      const id = value(profile, "id") ?? "default";
      if (profile.name !== "profile" || !id || entries.has(id)) reject(rel, "无效或重复的 Maven profile " + id, "profile-conflict");
      if (one(profile, "modules", rel)) reject(rel, "请先明确 profile 动态模块的检查范围");
      entries.set(id, input.text.slice(profile.start, profile.end));
    }
    const packaging = value(project, "packaging") || "jar";
    const modules = one(project, "modules", rel)?.children || [];
    if (modules.length && packaging !== "pom") reject(rel, "聚合模块需要 packaging=pom");
    poms.set(dir, { rel, input, project, profiles, entries, gav, parent, packaging });
    for (const module of modules) {
      const name = module.text.trim().replaceAll("\\", "/");
      if (module.name !== "module" || module.children.length || !name || /^(?:\/|[A-Za-z]:)|[\p{Cc}${}]/u.test(name) || name.split("/").includes("..")) {
        reject(rel, "模块须使用工程内固定的相对路径，不能使用变量或越界路径");
      }
      const child = path.posix.join(dir, name).replace(/\/$/, "");
      visit(path.posix.basename(child) === "pom.xml" ? path.posix.dirname(child) : child);
    }
  }
  visit(".");
  return poms;
}

function readJavaModules(projectRoot) {
  return [...readReactor(path.resolve(projectRoot)).keys()];
}

function verifyInheritance(poms, ids) {
  // Aggregation alone does not inherit Maven plugins. Follow the declared
  // local parent, including modules which skip an intermediate aggregator.
  for (const [dir, pom] of poms) {
    if (dir === ".") continue;
    for (const id of ids) {
      if (pom.entries.has(id)) reject(pom.rel, "子模块已声明同名 profile " + id, "profile-conflict");
    }
    const seen = new Set();
    let current = dir;
    while (current !== ".") {
      const { parent, rel } = poms.get(current);
      const relative = one(parent, "relativePath", rel)?.text.trim().replaceAll("\\", "/") ?? "../pom.xml";
      const target = path.posix.join(current, relative);
      const next = path.posix.basename(target) === "pom.xml" ? path.posix.dirname(target) : target.replace(/\/$/, "");
      const candidate = poms.get(next);
      if (!parent || !relative || /^(?:\/|[A-Za-z]:)/.test(relative) || seen.has(next) || candidate?.packaging !== "pom" ||
          !["groupId", "artifactId", "version"].every((key, i) => candidate.gav[i] === one(parent, key, rel)?.text.trim())) {
        reject(rel, "未确认该模块通过本地 parent 继承根 pom.xml，请核对坐标、relativePath 与继承关系", "unverified-inheritance");
      }
      seen.add(current);
      current = next;
    }
  }
}

function patchPom(pom, ids) {
  const xml = pom.input.text;
  const additions = [];
  for (const [index, name] of TEMPLATES.entries()) {
    const file = "maven-snippets/" + name + "-profile.xml";
    const source = template(file);
    const profile = one(parseXml(source, file), "profile", file);
    const id = ids[index];
    if (one(profile, "id", file)?.text.trim() !== id) reject(file, "模板 profile 不匹配 " + id);
    const block = source.slice(profile.start, profile.end);
    const existing = pom.entries.get(id);
    const formatted = block.replace(/\n(?=.)/g, "\n  ");
    if (existing && ![block, formatted].includes(lf(existing))) reject(pom.rel, "已有同名 profile 与当前模板不一致，请人工核对 " + id, "profile-conflict");
    if (!existing) additions.push("    " + formatted);
  }
  if (!pom.profiles?.managed) additions.unshift("    " + MARKER);
  if (!additions.length) return xml;
  const { profiles, project } = pom;
  const eol = xml.includes("\r\n") ? "\r\n" : "\n";
  const body = additions.join("\n").replaceAll("\n", eol);
  const close = (profiles || project).close;
  if (profiles?.empty) return xml.slice(0, close) + ">" + eol + body + eol + "  </profiles>" + xml.slice(profiles.end);
  const chunk = profiles ? body : "  <profiles>" + eol + body + eol + "  </profiles>";
  const line = xml.lastIndexOf("\n", close) + 1;
  const between = xml.slice(line, close);
  return !between.trim() ? xml.slice(0, line) + chunk + eol + xml.slice(line)
    : xml.slice(0, close) + eol + chunk + eol + (profiles ? "  " : "") + xml.slice(close);
}

function hookTarget(root, warnings) {
  let configured = null;
  if (fs.existsSync(path.join(root, ".git"))) {
    const result = spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: root, encoding: "utf8", timeout: 5000, windowsHide: true });
    if (![0, 1].includes(result.status)) reject(".git", "无法核对 Git 钩子目录", "hook-config-error");
    if (result.status === 0) configured = result.stdout.trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
  }
  if (configured === null) warnings.push("尚未启用 .githooks，安装仅生成脚本，请按团队 Git 约定启用或在现有钩子中调用暂存检查。");
  else if (![".githooks", "scripts/quality/git-hooks"].includes(configured)) {
    reject("core.hooksPath", "已使用自定义钩子目录，去掉 --hook 并在现有钩子中调用 " + COMMAND + " --staged", "hook-conflict");
  }
  return { requested: true, configured, rel: (configured || ".githooks") + "/pre-commit" };
}

function publicJavaSetupPlan(plan) {
  if (!plan.ok) return plan;
  return { ...plan, actions: plan.actions.map(({ content, ...metadata }) => metadata) };
}

function buildJavaSetupPlan(projectRoot, options = {}) {
  try {
    const root = path.resolve(projectRoot);
    const poms = readReactor(root);
    const profiles = TEMPLATES.map(name => "wl-" + name);
    verifyInheritance(poms, profiles);
    const warnings = [], actions = [], observed = new Map();
    const hook = options.hook === true ? hookTarget(root, warnings) : { requested: false };
    for (const { rel, input } of poms.values()) observed.set(rel, [input.hash, input.mode]);

    function planFile(rel, content, existing = inspect(root, rel)) {
      observed.set(rel, [existing.hash, existing.mode]);
      if (existing.hash !== null) {
        if (rel === hook.rel && (existing.text !== content || (process.platform !== "win32" && !(existing.mode & 0o100)))) {
          reject(rel, "保留已有钩子，去掉 --hook 后在原脚本中调用 " + COMMAND + " --staged 并传递退出码", "hook-conflict");
        }
        if (lf(existing.text) === lf(content)) return;
        if (rel === ".editorconfig" || rel === QUALITY + "/IDEA.md") {
          warnings.push("保留现有 " + rel + "，请人工核对 Java 设置。");
          return;
        }
        if (rel !== "pom.xml") reject(rel, "已有文件与包内模板不同，请人工核对后再接入", "asset-conflict");
      }
      actions.push({ rel, action: existing.hash ? "update" : "add", beforeHash: existing.hash,
        afterHash: hashBuffer(Buffer.from(content)), mode: existing.mode ?? (rel === hook.rel ? 0o755 : 0o644), content });
    }

    const parent = poms.get(".");
    planFile("pom.xml", patchPom(parent, profiles), parent.input);
    for (const rule of RULES) planFile(QUALITY + "/" + rule, template(rule));
    const editor = asset("editorconfig.txt");
    planFile(".editorconfig", editor);
    planFile(QUALITY + "/IDEA.md", asset("IDEA.md").replace("{{editorconfig}}", editor.trim()));
    planFile(QUALITY + "/check.cjs", asset("check.cjs"));
    if (hook.requested) planFile(hook.rel, asset("pre-commit"));
    const plan = { ok: true, kind: "java-setup", version: pkg.version, projectRoot: root,
      modules: [...poms.keys()], profiles, actions, warnings, hook,
      commands: { check: COMMAND, staged: COMMAND + " --staged", format: "mvn -Pwl-quality spotless:apply" } };
    return { ...plan, planHash: hashJson({ ...publicJavaSetupPlan(plan), root: fs.realpathSync(root), observed: [...observed] }) };
  } catch (error) {
    return failure(error.reason || "java-setup-invalid", error.message, error.rel);
  }
}

// New files are linked into place without replacing a file that appeared after
// preview. The only replaceable file is the reviewed root POM.
function publish(root, rel, content, mode, expectedHash) {
  const { file } = inspect(root, rel);
  const temp = file + "." + randomBytes(12).toString("hex") + ".tmp";
  writeTextAtomic(temp, content, { projectRoot: root });
  try {
    fs.chmodSync(temp, mode);
    if (inspect(root, rel).hash !== expectedHash) throw new Error("文件在写入期间变化 " + rel);
    if (expectedHash === null) fs.linkSync(temp, file);
    else fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function applyJavaSetupPlan(plan, options = {}) {
  if (!plan?.ok || !plan.planHash) return failure(plan?.reason || "invalid-plan", "请先生成有效接入计划", undefined, { errors: plan?.errors || [] });
  if (options.confirm !== true) return failure("confirm-required", "需显式 --confirm");
  if (options.planHash !== plan.planHash) return failure("plan-hash-mismatch", "接入计划哈希不匹配", undefined, { expectedPlanHash: plan.planHash });
  const root = plan.projectRoot;
  const setup = { hook: plan.hook?.requested === true };
  const fresh = buildJavaSetupPlan(root, setup);
  if (!fresh.ok || fresh.planHash !== plan.planHash) return failure("plan-changed", "工程或接入模板已变化，请重新预览");
  const written = [], dirs = new Set();
  try {
    for (const rel of [".wl-skills-bd/config.json", "src/main/resources/bootstrap.yml"]) inspect(root, rel);
    const guard = guardResult(root, options);
    if (guard) return failure(guard.reason, guard.hint);
    for (const action of fresh.actions) {
      const before = inspect(root, action.rel);
      if (before.hash !== action.beforeHash || (before.hash && before.mode !== action.mode)) throw new Error("文件已变化 " + action.rel);
      rememberMissingParents(dirs, before.file, root);
      publish(root, action.rel, action.content, action.mode, action.beforeHash);
      written.push({ action, before });
      if (inspect(root, action.rel).hash !== action.afterHash) throw new Error("写入复核失败 " + action.rel);
    }
    const verified = buildJavaSetupPlan(root, setup);
    if (!verified.ok || verified.actions.length) throw new Error("接入后复核失败，请检查工程是否同时被修改");
    return { ...publicJavaSetupPlan(fresh), state: "applied",
      applied: fresh.actions.map(item => ({ rel: item.rel, result: item.action === "add" ? "created" : "updated" })) };
  } catch (error) {
    const unresolved = [];
    for (const { action, before } of written.reverse()) {
      try {
        const current = inspect(root, action.rel);
        if (current.hash !== action.afterHash) throw new Error("写后文件已变化");
        if (before.hash === null) fs.unlinkSync(current.file);
        else publish(root, action.rel, before.text, before.mode, current.hash);
      } catch { unresolved.push(action.rel); }
    }
    try { removeEmptyDirectories(dirs); } catch (issue) { unresolved.push(issue.message); }
    return failure(unresolved.length ? "write-failed-rollback-failed" : "write-failed-rolled-back", error.message,
      error.rel, { unresolved, rolledBack: unresolved.length === 0 });
  }
}

module.exports = { buildJavaSetupPlan, publicJavaSetupPlan, applyJavaSetupPlan, readJavaModules };
