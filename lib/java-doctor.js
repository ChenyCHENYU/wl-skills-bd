"use strict";

// Static inspection only. Never dispatch a project hook, trust its output, or
// install a package from a diagnostic command. A positive/negative hook trial
// is a distinct onboarding step, as is the Maven toolchain probe.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { hashBuffer } = require("./manifest");
const { checkSetup } = require("./java-check");
const { policy } = require("./java-scan");
const pkg = require("../package.json");

function gitPath(root, args) {
  const run = spawnSync("git", ["-C", root, "rev-parse", ...args], {
    encoding: "utf8", windowsHide: true, timeout: 5000,
  });
  if (run.status !== 0) throw new Error("请在 Git 仓库根目录运行，核对本机 Git 版本与访问权限。");
  return run.stdout.replace(/\r?\n$/, "");
}

function inspectHook(root) {
  const inactive = (status, hint, file = null) => ({ active: false, status, hint, path: file });
  if (!fs.existsSync(path.join(root, ".git")))
    return inactive("not-repository", "当前目录不是已初始化的 Git 根目录。");
  const real = fs.realpathSync(root);
  const top = fs.realpathSync(gitPath(root, ["--show-toplevel"]));
  if (top !== real) return inactive("wrong-root", "请从本工程的 Git 根目录运行。");
  const active = gitPath(root, ["--path-format=absolute", "--git-path", "hooks/pre-commit"]);
  const relative = path.relative(real, active).split(path.sep).join("/");
  if (![".githooks/pre-commit", "scripts/quality/git-hooks/pre-commit"].includes(relative)) {
    if (relative === ".git/hooks/pre-commit" && !fs.existsSync(active))
      return inactive("inactive", "尚未激活受管脚本。先检查 git config --get core.hooksPath，核对原有钩子再启用。", relative);
    return inactive("custom", "自定义入口需单独确认调用 check.cjs --staged 并传递退出码。请另行实测正反例。");
  }
  let file = real;
  for (const part of relative.split("/")) {
    file = path.join(file, part);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return inactive("missing", "在活动目录未找到受管脚本，请核对 java setup --hook 预览。", relative);
    if (stat.isSymbolicLink()) return inactive("custom", "受管脚本路径含符号链接，请人工核对。", relative);
  }
  const stat = fs.statSync(file);
  const expected = fs.readFileSync(path.join(__dirname, "../assets/java-setup/pre-commit"));
  if (!stat.isFile() || stat.size !== expected.length || !fs.readFileSync(file).equals(expected))
    return inactive("custom", "入口与 BD 受管脚本不同，保留原钩子并人工验证实际检查及退出码。", relative);
  if (process.platform !== "win32") {
    try { fs.accessSync(file, fs.constants.X_OK); }
    catch { return inactive("not-executable", "脚本缺少执行权限，请核对仓库文件模式。", relative); }
  }
  return { path: relative, active: true, status: "active", sha256: hashBuffer(expected) };
}

// Same search order as the generated check.cjs. Check actual installed files,
// not just a declared dependency or a globally available CLI.
function inspectTool(root) {
  const cli = "bin/wl-skills-bd.js";
  const locations = ["quality-tools", "."].map(dir => path.posix.join(dir, "node_modules", pkg.name));
  const rel = locations.find(dir => fs.statSync(path.join(root, dir, cli), { throwIfNoEntry: false })?.isFile());
  if (!rel) throw new Error("缺少本地 BD，请按工程的依赖锁文件恢复 quality-tools 或根目录的依赖。");
  const info = JSON.parse(fs.readFileSync(path.join(root, rel, "package.json"), "utf8"));
  if (info.name !== pkg.name || info.version !== pkg.version) throw new Error("项目入口实际使用的 BD 与诊断版本不一致，请核对项目依赖。");
  for (const file of [cli, "lib/java-check.js", "lib/java-scan.js", "assets/java-blocking-rules.json"]) {
    const localFile = path.join(root, rel, file);
    const reference = fs.readFileSync(path.join(__dirname, "..", file));
    if (fs.statSync(localFile).size !== reference.length || !fs.readFileSync(localFile).equals(reference))
      throw new Error("本地 BD 文件与诊断工具不同，请核对 " + file);
  }
  return { path: path.posix.join(rel, cli), version: info.version };
}

function javaDoctor(root, { hook = false } = {}) {
  root = path.resolve(root);
  const errors = [];
  function inspect(section, fn, fallback) {
    try { return fn(root); }
    catch (error) {
      errors.push({ section, message: error.message });
      return fallback;
    }
  }
  const modules = inspect("project", checkSetup, []);
  const local = inspect("tool", inspectTool, null);
  let hookState;
  try { hookState = inspectHook(root); }
  catch {
    hookState = { active: false, path: null, status: "unverified", hint: "无法核对活动钩子，请检查 Git 目录、版本与访问权限。" };
  }
  if (hook && !hookState.active) errors.push({ section: "hook", message: hookState.hint });
  const ok = !errors.length;
  return { kind: "java-doctor", version: pkg.version, policyVersion: policy.policyVersion,
    ok, status: ok ? "pass" : "invalid", modules, local, hook: { ...hookState, required: hook },
    errors, hookExecuted: false, sourceChecked: false };
}

module.exports = { javaDoctor };
