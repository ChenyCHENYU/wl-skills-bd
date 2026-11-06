"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const schema = require("../files/.wl-skills-bd/schemas/delivery-policy.schema.json");
const { hashFile, normalizeRel, resolveWithin } = require("./manifest");
const { verifyExecutionEvidence } = require("./execution-evidence");
const { version } = require("../package.json");

const CONFIG_REL = ".wl-skills-bd/delivery-policy.json";
let validate;
const SKIP = new Set([".git", "node_modules", "target", ".state"]);
const GOAL_PREFIX = Object.freeze({
  "maven-compiler-plugin": "compiler", "maven-surefire-plugin": "surefire", "maven-failsafe-plugin": "failsafe",
  "maven-checkstyle-plugin": "checkstyle", "maven-pmd-plugin": "pmd", "spotbugs-maven-plugin": "spotbugs",
  "spotless-maven-plugin": "spotless", "jacoco-maven-plugin": "jacoco", "spring-boot-maven-plugin": "spring-boot",
});

function normalizedGoal(value) {
  const parts = value.split(":");
  return `${GOAL_PREFIX[parts[0]] || parts[0]}:${parts[1]}`;
}

function snapshotInputs(root, policy) {
  const files = new Set([CONFIG_REL, "pom.xml", ...policy.inputRefs,
    ...policy.requiredPolicies.map(name => `.wl-skills-bd/${name}.json`)]);
  let bytes = 0;
  function visit(rel) {
    const file = resolveWithin(root, rel);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`输入不能是符号链接：${rel}`);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file).sort()) if (!SKIP.has(entry)) visit(normalizeRel(path.join(rel, entry)));
    } else if (stat.isFile()) files.add(rel);
    else throw new Error(`输入不是普通文件：${rel}`);
    if (files.size > 20000) throw new Error("交付输入超过20000文件预算，请按构建模块收窄");
  }
  for (const rel of policy.inputRoots) visit(rel);
  const inputs = {};
  for (const rel of [...files].sort()) {
    const file = resolveWithin(root, rel);
    const stat = fs.lstatSync(file);
    bytes += stat.size;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024 || bytes > 64 * 1024 * 1024) throw new Error(`输入不可验证或超过单文件2MiB/总64MiB预算：${rel}`);
    inputs[rel] = hashFile(file);
  }
  return inputs;
}

function readArtifact(root, artifact, binary = false) {
  if (!artifact || typeof artifact.path !== "string" || !/^[a-f0-9]{64}$/.test(artifact.sha256 || "")) throw new Error("证据附件缺少路径/SHA256");
  const file = resolveWithin(root, artifact.path);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > (binary ? 256 : 2) * 1024 * 1024 || stat.size === 0) throw new Error("证据附件为空、非普通文件或超过大小上限");
  if (hashFile(file) !== artifact.sha256) throw new Error(`附件指纹不一致：${artifact.path}`);
  return binary ? null : fs.readFileSync(file, "utf8").replace(/\u001b\[[0-9;]*m/g, "").replace(/<!--[\s\S]*?-->/g, "");
}

function javaMajor(value) {
  const match = /(?:^|\s)(?:1\.)?(\d+)/.exec(value || "");
  return match ? Number(match[1]) : null;
}

function inspectDeliveryAssurance(root, options = {}) {
  const findings = [];
  const add = (code, message, file = CONFIG_REL) => findings.push({ rule: code, code, severity: "error", file, line: 1, col: 1, message, source: "delivery", standard: "delivery-assurance" });
  let policy;
  let proof;
  let verification;
  const verifiedRequiredGoals = new Set();
  const checkedFiles = new Set([CONFIG_REL]);
  try {
    const file = resolveWithin(root, CONFIG_REL);
    if (!fs.existsSync(file)) return { configured: false, ok: true, state: "not-configured", findings };
    if (!validate) {
      const Ajv2020 = require("ajv/dist/2020");
      validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
    }
    if (fs.statSync(file).size > 1024 * 1024) throw new Error("交付策略超过1MiB");
    policy = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!validate(policy)) throw new Error(`交付策略结构无效：${validate.errors.map(item => `${item.instancePath} ${item.message}`).join("; ")}`);
    const inputHashes = snapshotInputs(root, policy);
    Object.keys(inputHashes).forEach(rel => checkedFiles.add(rel));
    const proofFile = resolveWithin(root, policy.executionRef);
    if (fs.statSync(proofFile).size > 2 * 1024 * 1024) throw new Error("交付回执超过2MiB");
    proof = JSON.parse(fs.readFileSync(proofFile, "utf8"));
    checkedFiles.add(policy.executionRef);
    verification = verifyExecutionEvidence(root, [policy.executionRef], { bindingId: "delivery", inputRefs: Object.keys(inputHashes), maxAgeHours: policy.maxAgeHours, now: options.now });
    verification.checkedFiles.forEach(rel => checkedFiles.add(rel));
    for (const error of verification.errors) add("DELIVERY_EXECUTION", error.message, error.file || policy.executionRef);
    if (JSON.stringify(Object.keys(proof.inputs || {}).sort()) !== JSON.stringify(Object.keys(inputHashes).sort())) add("DELIVERY_INPUTS", "输入清单发生新增、删除或范围变化，须从完整待交付快照重验");
    if (proof.checkerVersion !== version) add("DELIVERY_VERSION", `执行回执检查器版本与当前 ${version} 不一致`);
    for (const name of policy.requiredPolicies) {
      const raw = JSON.parse(fs.readFileSync(resolveWithin(root, `.wl-skills-bd/${name}.json`), "utf8"));
      const entries = name === "integration-adapters" ? raw.bindings : raw.assertions;
      if (!Array.isArray(entries) || entries.length === 0) add("DELIVERY_POLICY", `要求的 ${name} 策略没有实际绑定/断言`);
    }
    if (policy.requireTrackedInputs) {
      const tracked = spawnSync("git", ["ls-files", "--cached", "-z"], { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 10000 });
      const names = new Set((tracked.stdout || "").split("\0"));
      if (tracked.status !== 0 || Object.keys(inputHashes).some(rel => !names.has(rel))) add("DELIVERY_TRACKED", "交付输入包含未纳入 Git 的文件，或无法读取 Git 清单");
    }
    const artifacts = proof.artifacts || {};
    for (const value of Object.values(artifacts)) if (typeof value?.path === "string") {
      resolveWithin(root, value.path);
      checkedFiles.add(value.path);
    }
    const consoleText = readArtifact(root, artifacts.console);
    const toolchain = readArtifact(root, artifacts.toolchain);
    const pom = readArtifact(root, artifacts.effectivePom);
    const profiles = readArtifact(root, artifacts.activeProfiles);
    if (!/\bBUILD SUCCESS\b/.test(consoleText) || /\bBUILD FAILURE\b/.test(consoleText)
      || /requested profile[^\r\n]+could not be activated/i.test(consoleText)) add("DELIVERY_MAVEN", "Maven 未成功或请求的 profile 不存在；退出码0不能代替门禁执行");
    if (/(?:-D(?:skipTests|maven\.test\.skip|jacoco\.skip|checkstyle\.skip|pmd\.skip|spotbugs\.skip)(?:=true)?)(?=\s|$)/i.test(proof.command)
      || /Tests (?:are )?skipped|Skipping JaCoCo|Skipping[^\r\n]*(?:checkstyle|PMD|SpotBugs|Spotless)/i.test(consoleText)) add("DELIVERY_SKIPPED", "门禁或测试被跳过，不能作为交付通过证据");
    for (const profile of policy.requiredProfiles) {
      const active = profiles.split(/\r?\n/).some(line => line.trim().replace(/^\[INFO\]\s*/, "").startsWith(`- ${profile} (source:`));
      if (!active) add("DELIVERY_PROFILE", `要求的 Maven profile 未激活：${profile}`);
    }
    const goals = new Set([...consoleText.matchAll(/---\s+([^\s(]+)(?:\s+\([^)]*\))?\s+@/g)].map(match => {
      const parts = match[1].split(":");
      return normalizedGoal(`${parts[parts.length >= 3 ? parts.length - 3 : 0]}:${parts[parts.length - 1]}`);
    }));
    for (const goal of policy.requiredGoals) {
      const normalized = normalizedGoal(goal);
      if (goals.has(normalized)) verifiedRequiredGoals.add(normalized);
      else add("DELIVERY_GOAL", `缺少 Maven 目标执行记录：${goal}`);
    }
    const runtime = /Java version:\s*([^\s,]+)/i.exec(toolchain);
    if (!runtime || javaMajor(runtime[1]) !== policy.javaMajor) add("DELIVERY_JAVA", `Maven 实际 Java 与目标 ${policy.javaMajor} 不一致或缺少 -version 证据`);
    if (/<!DOCTYPE|<!ENTITY/i.test(pom) || !/<project\b/.test(pom)) throw new Error("effective POM 必须是无外部实体的完整项目 XML");
    const effective = pom.replace(/<profiles>[\s\S]*?<\/profiles>|<pluginManagement>[\s\S]*?<\/pluginManagement>/g, "");
    const compiler = [...effective.matchAll(/<plugin\b[^>]*>([\s\S]*?)<\/plugin>/g)].find(match => /<artifactId>\s*maven-compiler-plugin\s*<\/artifactId>/.test(match[1]));
    const config = compiler ? compiler[1] : "";
    const release = (/<release>\s*([^<]+)<\/release>/.exec(config) || /<maven\.compiler\.release>\s*([^<]+)<\/maven\.compiler\.release>/.exec(effective) || [])[1];
    const source = (/<source>\s*([^<]+)<\/source>/.exec(config) || /<maven\.compiler\.source>\s*([^<]+)<\/maven\.compiler\.source>/.exec(effective) || [])[1];
    const target = (/<target>\s*([^<]+)<\/target>/.exec(config) || /<maven\.compiler\.target>\s*([^<]+)<\/maven\.compiler\.target>/.exec(effective) || [])[1];
    const modelMatches = release ? javaMajor(release) === policy.javaMajor : javaMajor(source) === policy.javaMajor && javaMajor(target) === policy.javaMajor;
    const observedTargets = [...consoleText.matchAll(/\bjavac\s*\[[^\]]*\btarget\s+([^\s\]]+)/g)].map(match => javaMajor(match[1]));
    const overrides = Object.fromEntries((proof.argv || []).map(arg => /^-Dmaven\.compiler\.(source|target|release)=([^\s]+)$/.exec(arg))
      .filter(Boolean).map(match => [match[1], javaMajor(match[2])]));
    const overrideMatches = overrides.release ? overrides.release === policy.javaMajor : overrides.source === policy.javaMajor && overrides.target === policy.javaMajor;
    // Effective POM may retain model properties overridden by Maven user args.
    // Accept that difference only when the captured argv AND actual compiler
    // output agree; merely declaring -Dtarget is insufficient.
    if (observedTargets.some(major => major !== policy.javaMajor)
      || !modelMatches && !(overrideMatches && observedTargets.length > 0)) add("DELIVERY_TARGET", "编译 target/release 与目标不一致或证据未解析；POM与命令行不同须由实际编译输出核实");
    if (policy.requireArtifact) {
      if (!/\.(?:jar|war|zip)$/.test(artifacts.application?.path || "")) throw new Error("缺少明确的待交付构建产物");
      readArtifact(root, artifacts.application, true);
    }
  } catch (error) { add("DELIVERY_EVIDENCE", error.message); }
  const supported = new Set(["checkstyle", "pmd", "spotbugs", "spotless", "jacoco"]);
  const checks = findings.length ? [] : require("../files/.wl-skills-bd/rules/catalog.json").rules
    .filter(rule => /^J\d+$/.test(rule.id) && supported.has(rule.executor)
      && verifiedRequiredGoals.has(`${rule.executor}:check`))
    .map(rule => ({ id: rule.id, status: "pass", reason: `当前输入绑定的交付证据已核对实际${rule.executor}:check成功；仅本地证据一致，不证明部署` }));
  return { configured: true, ok: findings.length === 0, state: findings.length ? "unverified" : "evidence-consistent", findings, checks,
    checkedFiles: [...checkedFiles].sort(),
    verification: verification ? { status: verification.status, executions: verification.verified.length } : null,
    note: "核对本地交付证据及完整输入清单；不执行 Maven、不部署，也不代表真实外部系统已验收" };
}

module.exports = { CONFIG_REL, inspectDeliveryAssurance, snapshotInputs };
