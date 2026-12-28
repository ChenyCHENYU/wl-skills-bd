"use strict";

const fs = require("fs");
const { hashFile, resolveWithin } = require("./manifest");

const MAX_BYTES = 2 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
let validate;

function validateProof(proof) {
  if (!validate) {
    const Ajv2020 = require("ajv/dist/2020");
    validate = new Ajv2020({ allErrors: true, strict: true }).compile(require("../files/.wl-skills-bd/schemas/execution-evidence.schema.json"));
  }
  if (!validate(proof)) throw new Error(`执行证据结构无效：${validate.errors.map(item => `${item.instancePath} ${item.message}`).join("; ")}`);
}

function attributes(source) {
  const result = {};
  let rest = source.trim();
  while (rest) {
    const match = /^([\w:.-]+)\s*=\s*(["'])([\s\S]*?)\2\s*/.exec(rest);
    if (!match || Object.hasOwn(result, match[1])) throw new Error("XML 属性无效或重复");
    result[match[1]] = match[3].replace(/&(?:amp|lt|gt|quot|apos);/g, value => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&apos;": "'" }[value]));
    rest = rest.slice(match[0].length);
  }
  return result;
}

// Read JUnit without entities, external resources or executable XML. Count actual
// testcase elements rather than trusting a suite's summary attributes.
function parseJUnit(xml) {
  if (Buffer.byteLength(xml, "utf8") > MAX_BYTES) throw new Error("JUnit XML 超过2MiB");
  const stack = [];
  const cases = [];
  const tags = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^"'<>]|"[^"]*"|'[^']*')*>/g;
  let cursor = 0;
  let roots = 0;
  let current = null;
  for (const match of xml.matchAll(tags)) {
    if (xml.slice(cursor, match.index).includes("<")) throw new Error("XML 标记未闭合");
    if (stack.length === 0 && xml.slice(cursor, match.index).trim()) throw new Error("XML 根节点外存在内容");
    cursor = match.index + match[0].length;
    const tag = match[0];
    if (tag.startsWith("<!--") || tag.startsWith("<![CDATA[") || tag.startsWith("<?xml ")) continue;
    if (/^<!|^<\?/.test(tag)) throw new Error("不允许 DTD、实体或处理指令");
    const close = /^<\/([\w:.-]+)\s*>$/.exec(tag);
    if (close) {
      if (stack.pop() !== close[1]) throw new Error("XML 闭合标签不一致");
      if (close[1].split(":").pop() === "testcase") { cases.push(current); current = null; }
      continue;
    }
    const open = /^<([\w:.-]+)\b([\s\S]*?)(\/?)>$/.exec(tag);
    if (!open) throw new Error("XML 元素无效");
    const name = open[1].split(":").pop();
    const attrs = attributes(open[2]);
    if (["testsuite", "testsuites"].includes(name) && ["errors", "failures"].some(key => Number(attrs[key]) > 0)) throw new Error("JUnit 套件报告失败或错误");
    if (stack.length === 0) {
      roots += 1;
      if (roots !== 1 || !["testsuite", "testsuites"].includes(name)) throw new Error("必须是单一 JUnit testsuite(s) 根");
    }
    if (name === "testcase") {
      if (current || !attrs.name || stack.at(-1)?.split(":").pop() !== "testsuite" || !stack.every(item => ["testsuite", "testsuites"].includes(item.split(":").pop()))) throw new Error("testcase 缺少名称/套件或发生嵌套");
      current = { id: `${attrs.classname || ""}#${attrs.name}`, failed: false, error: false, skipped: false };
      if (open[3]) { cases.push(current); current = null; }
    } else if (current) {
      if (["failure", "flakyFailure", "rerunFailure"].includes(name)) current.failed = true;
      if (["error", "flakyError", "rerunError"].includes(name)) current.error = true;
      if (name === "skipped") current.skipped = true;
    }
    if (!open[3]) stack.push(open[1]);
  }
  if (stack.length || roots !== 1 || xml.slice(cursor).trim()) throw new Error("JUnit XML 不完整");
  return { cases, tests: { total: cases.length, failures: cases.filter(item => item.failed).length,
    errors: cases.filter(item => item.error).length, skipped: cases.filter(item => item.skipped).length } };
}

function readBounded(root, rel) {
  const file = resolveWithin(root, rel);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw new Error("证据必须是非链接文件，且不超过2MiB");
  return { file, text: fs.readFileSync(file, "utf8") };
}

function verifyExecutionEvidence(root, refs, options = {}) {
  const errors = [];
  const verified = [];
  const required = new Set(options.requiredScenarios || []);
  const covered = new Set();
  const checkedFiles = new Set();
  const caseOwners = new Map();
  const testSourceRefs = options.testSourceRefs;
  const inputRefs = new Set([...(options.inputRefs || []), ...(testSourceRefs || [])]);
  const testSourceCache = new Map();
  for (const rel of refs) {
    try {
      const { text } = readBounded(root, rel);
      checkedFiles.add(rel);
      const proof = JSON.parse(text);
      validateProof(proof);
      if (proof.schemaVersion !== 1 || proof.kind !== "test-execution" || proof.bindingId !== options.bindingId
        || proof.exitCode !== 0 || typeof proof.command !== "string" || !proof.command.trim()) throw new Error("需要成功的 test-execution 记录及匹配的 bindingId/command/exitCode");
      const date = typeof proof.executedAt === "string" ? Date.parse(proof.executedAt) : NaN;
      const now = options.now === undefined ? Date.now() : Number(options.now);
      if (!Number.isFinite(date) || date > now + 60000 || now - date > (options.maxAgeHours || 24) * 3600000) throw new Error("执行时间缺失、过期或在未来");
      if (!proof.inputs || typeof proof.inputs !== "object" || Array.isArray(proof.inputs)) throw new Error("缺少源码/配置输入指纹");
      for (const input of inputRefs) {
        checkedFiles.add(input);
        const loaded = readBounded(root, input);
        if (!HASH.test(proof.inputs[input] || "") || hashFile(loaded.file) !== proof.inputs[input]) throw new Error(`输入指纹不一致：${input}`);
        if (testSourceRefs?.includes(input) && input.endsWith(".java") && testSourceCache.get(input)?.hash !== proof.inputs[input]) {
          testSourceCache.set(input, { hash: proof.inputs[input], source: require("./integration-test-evidence").prepareTestSource(loaded.text) });
        }
      }
      if (!Array.isArray(proof.reports) || proof.reports.length < 1 || proof.reports.length > 20) throw new Error("需要1~20份 JUnit XML 报告");
      const cases = [];
      const reports = new Set();
      for (const report of proof.reports) {
        if (!report || typeof report.path !== "string" || !report.path.endsWith(".xml") || !HASH.test(report.sha256 || "")) throw new Error("报告须提供 XML 路径与 SHA256");
        if (reports.has(report.path)) throw new Error("同一报告重复引用");
        reports.add(report.path);
        const loaded = readBounded(root, report.path);
        checkedFiles.add(report.path);
        if (hashFile(loaded.file) !== report.sha256) throw new Error(`JUnit 报告指纹不一致：${report.path}`);
        cases.push(...parseJUnit(loaded.text).cases);
      }
      const tests = { total: cases.length, failures: cases.filter(item => item.failed).length,
        errors: cases.filter(item => item.error).length, skipped: cases.filter(item => item.skipped).length };
      if (!proof.tests || Object.keys(tests).some(key => proof.tests[key] !== tests[key])) throw new Error("执行摘要与 JUnit 实际用例不一致");
      if (tests.total === 0 || tests.failures || tests.errors || tests.skipped && !options.allowSkipped) throw new Error("零用例、失败或未批准的跳过不能证明测试通过");
      const scenarioMap = proof.scenarios || {};
      if (!scenarioMap || typeof scenarioMap !== "object" || Array.isArray(scenarioMap)) throw new Error("scenarios 必须映射场景ID到 testcase classname#name");
      if (testSourceRefs && !Object.keys(scenarioMap).length) throw new Error("请为本次集成验证绑定实际执行的场景，填写 scenarios 中的报告用例ID");
      const proofCases = new Map();
      for (const [scenario, caseId] of Object.entries(scenarioMap)) {
        const found = cases.filter(item => item.id === caseId);
        if (found.length !== 1 || found[0].failed || found[0].error || found[0].skipped) throw new Error(`场景 ${scenario} 未对应唯一成功用例`);
        const owner = proofCases.get(caseId) || caseOwners.get(caseId);
        if (owner && owner !== scenario) throw new Error(`场景 ${owner} 与 ${scenario} 复用了同一 JUnit 用例 ${caseId}；请分别绑定独立成功用例或不同的参数化执行记录`);
        proofCases.set(caseId, scenario);
      }
      if (testSourceRefs) {
        const testSources = [...testSourceCache.values()].map(item => item.source);
        const { checkScenarioTest } = require("./integration-test-evidence");
        for (const [caseId, scenario] of proofCases) if (!checkScenarioTest(testSources, caseId)) {
          throw new Error(`场景 ${scenario}（${caseId}）缺少可核对的测试源码与行为断言；请在 testRefs 中提供该 Java 用例，并断言实际调用结果、状态或预期拒绝`);
        }
      }
      for (const [caseId, scenario] of proofCases) { caseOwners.set(caseId, scenario); covered.add(scenario); }
      verified.push({ file: rel, executedAt: proof.executedAt, tests, scenarios: [...proofCases.values()] });
    } catch (error) { errors.push({ file: rel, message: error.message }); }
  }
  for (const scenario of required) if (!covered.has(scenario)) errors.push({ message: `缺少已执行场景：${scenario}` });
  if (refs.length === 0) errors.push({ message: "未提供执行证据" });
  return { status: errors.length ? "unverified" : "verified", level: "junit-and-input-fingerprints", verified, errors, checkedFiles: [...checkedFiles].sort(),
    note: "仅核对本地执行证据一致性，不证明真实远程服务、部署或业务数据已验证" };
}

function collectExecutionEvidence(root, options) {
  const { execution, inputHashes, reportRefs } = options;
  if (!execution || !Number.isInteger(execution.exitCode) || typeof execution.command !== "string" || !execution.command.trim()
    || !Number.isFinite(execution.startedAt) || !Number.isFinite(execution.finishedAt)
    || execution.startedAt > execution.finishedAt || execution.finishedAt > Date.now() + 60000) throw new Error("需要实际命令结果与有效起止时间；采集器不执行命令");
  if (!inputHashes || typeof inputHashes !== "object" || Array.isArray(inputHashes)) throw new Error("必须传入执行前的输入指纹");
  for (const [rel, hash] of Object.entries(inputHashes)) if (!HASH.test(hash) || hashFile(readBounded(root, rel).file) !== hash) throw new Error(`检查期间输入漂移：${rel}`);
  const cases = [];
  const reports = [];
  if (!Array.isArray(reportRefs) || reportRefs.length === 0 || reportRefs.length > 20 || new Set(reportRefs).size !== reportRefs.length) throw new Error("需要1~20份不重复的本轮 JUnit 报告");
  for (const rel of reportRefs) {
    const loaded = readBounded(root, rel);
    const time = fs.statSync(loaded.file).mtimeMs;
    if (time < execution.startedAt - 1000 || time > execution.finishedAt + 1000) throw new Error(`不是本轮生成的报告：${rel}`);
    cases.push(...parseJUnit(loaded.text).cases);
    reports.push({ path: rel, sha256: hashFile(loaded.file) });
  }
  const proof = { schemaVersion: 1, kind: "test-execution", bindingId: options.bindingId,
    checkerVersion: require("../package.json").version, executedAt: new Date(execution.finishedAt).toISOString(),
    command: execution.command, exitCode: execution.exitCode, inputs: inputHashes, reports,
    tests: { total: cases.length, failures: cases.filter(item => item.failed).length, errors: cases.filter(item => item.error).length, skipped: cases.filter(item => item.skipped).length },
    scenarios: options.scenarios || {} };
  if (execution.argv !== undefined) proof.argv = execution.argv;
  if (options.requireSuccessful) {
    const { total, failures, errors, skipped } = proof.tests;
    if (proof.exitCode !== 0 || !total || failures || errors || skipped
      || Object.values(proof.scenarios).some(id => cases.filter(item => item.id === id).length !== 1)) {
      throw new Error("本轮执行或回执绑定用例未通过，不能采集成功证据");
    }
  }
  if (options.artifactRefs) {
    proof.artifacts = {};
    for (const [key, rel] of Object.entries(options.artifactRefs)) {
      const file = resolveWithin(root, rel);
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024 * 1024 || stat.size === 0) throw new Error(`证据附件无效：${rel}`);
      proof.artifacts[key] = { path: rel, sha256: hashFile(file) };
    }
  }
  validateProof(proof);
  return proof;
}

module.exports = { collectExecutionEvidence, parseJUnit, verifyExecutionEvidence };
