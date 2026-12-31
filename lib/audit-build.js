"use strict";

// Evidence from Robot's verify.sh is a local consistency check. Never run the
// project or open a path taken from the quality report, JUnit or a Maven log.
const fs = require("node:fs");
const path = require("node:path").posix;
const { resolveWithin, hashBuffer } = require("./manifest");
const { parseJUnit } = require("./execution-evidence");
const { maskJava, closingDelimiter, explicitJavaSymbol } = require("./java-source");

function mavenTests(text) {
  const log = text.replace(/\x1b\[[0-9;]*m/g, "");
  if (/^\[INFO\]\s+BUILD FAILURE\s*$/m.test(log) && !/\bBUILD SUCCESS\b/.test(log)) return { failed: true };
  if ((log.match(/\bBUILD SUCCESS\b/g) || []).length !== 1
      || (log.match(/\bScanning for projects\b/g) || []).length !== 1
      || /BUILD FAILURE|Tests (?:are )?skipped|requested profile[^\r\n]+could not be activated/i.test(log)) return null;
  const suites = new Map();
  let total = 0;
  for (const row of log.split(/\r?\n/)) {
    const match = /^\[INFO\]\s+Tests run: (\d+), Failures: 0, Errors: 0, Skipped: 0(.*)$/.exec(row.trim());
    if (!match) continue;
    const suffix = match[2];
    if (!suffix) total += Number(match[1]);
    const name = /\s-- in ([\w.$]+)$/.exec(suffix)?.[1];
    if (name) suites.set(name, suites.has(name) ? null : Number(match[1]));
  }
  return { total, suites };
}

// The two resource patterns in Robot's MVC tests. Only associate concrete
// @Test methods with their own XML cases. Unknown loaders stay unverified.
function contractMethods(source, classId) {
  const code = maskJava(source), literals = maskJava(source, { keepStrings: true });
  const resolves = explicitJavaSymbol(code);
  const packageName = /\bpackage\s+([\w$.]+)\s*;/.exec(code)?.[1];
  const className = /\bclass\s+([\w$]+)/.exec(code)?.[1];
  const result = new Map();
  if ([packageName, className].filter(Boolean).join(".") !== classId) return result;
  const checksRoutes = body => /\bassertEquals\s*\(\s*\w+\.path\s*\(\s*"routes"\s*\)\s*,\s*\w+\.valueToTree\s*\(\s*actualRoutes\s*\(/.test(body);
  const helper = /\bvoid\s+verifyContract\s*\([^{};]*\)\s*(?:throws[^{};]+)?\{/.exec(code);
  const body = match => {
    const start = match.index + match[0].length - 1;
    const end = closingDelimiter(code, start);
    return end > start ? literals.slice(start + 1, end) : "";
  };
  const loader = /\bload\s*\(\s*String\s+(\w+)\s*\)\s*(?:throws[^{};]+)?\{/.exec(code);
  const reads = text => /\.getResourceAsStream\s*\(\s*"\/contracts\/system\/"\s*\+\s*(\w+)\s*\+\s*"\.json"\s*\)/.exec(text)?.[1];
  const helperChecks = helper && checksRoutes(body(helper)) && loader && reads(body(loader)) === loader[1];
  for (const method of code.matchAll(/@([\w.]+)\s+(?:public\s+)?void\s+(\w+)\s*\(\s*\)\s*(?:throws[^{};]+)?\{/g)) {
    if (!resolves(method[1], "org.junit.jupiter.api.Test")) continue;
    const test = body(method);
    const single = helperChecks && /^\s*verifyContract\s*\(\s*load\s*\(\s*"([\w-]+)"\s*\)\s*\)\s*;\s*$/.exec(test);
    const group = checksRoutes(test) && /for\s*\(\s*String\s+resource\s*:\s*List\.of\s*\(([^()]*)\)\s*\)/.exec(test);
    if (single) result.set(method[2], [single[1]]);
    if (group && reads(test) === "resource") {
      result.set(method[2], [...group[1].matchAll(/"([\w-]+)"/g)].map(item => item[1]));
    }
  }
  return result;
}

function verifyContractTests({ contracts, read, sources, suites, maven }) {
  const matched = new Set();
  const expected = new Map(contracts.map(file => [file.path, file.sha256]));
  if (!expected.size) return { contractTests: "unverified" };
  let contractIssue;
  try {
    for (const { modulePath, classId, cases, time } of suites) {
      const java = path.join(modulePath, "src/test/java", classId.replaceAll(".", "/") + ".java");
      if (!sources.has(java) || maven.suites.get(classId) !== cases.length) continue;
      const source = read(java, { original: true });
      if (!source.bytes.includes("/contracts/system/") || hashBuffer(source.bytes) !== sources.get(java)) continue;
      for (const [method, names] of contractMethods(source.bytes.toString(), classId)) {
        if (cases.filter(row => row.id === classId + "#" + method).length !== 1) continue;
        for (const name of names) {
          const contract = "contracts/system/" + name + ".json";
          if (!expected.has(contract)) continue;
          contractIssue = contract;
          const copy = read(path.join(modulePath, "target/test-classes", contract));
          if (hashBuffer(copy.bytes) !== expected.get(contract)) return { contractTests: "inconsistent", contractIssue: contract };
          if (copy.time > time) return { contractTests: "stale", contractIssue: contract };
          matched.add(contract);
          contractIssue = undefined;
        }
      }
    }
  } catch (error) {
    return { contractTests: error.message === "stale" ? "stale" : "unverified", ...(contractIssue ? { contractIssue } : {}) };
  }
  const missing = [...expected.keys()].find(key => !matched.has(key));
  return { contractTests: missing ? "unverified" : "consistent", contractCount: expected.size, matchedContracts: matched.size,
    ...(missing && /^[\w./-]{1,128}$/.test(missing) ? { contractIssue: missing } : {}) };
}

function buildEvidence(root, planTime, sourceFiles, contracts) {
  const directory = "target/verification/";
  let budget = 16 * 1024 * 1024;
  const read = (relative, { original = false } = {}) => {
    const file = resolveWithin(root, relative);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024 || (budget -= stat.size) < 0) throw Error("unsupported evidence");
    if (!Number.isFinite(planTime) || (!original && stat.mtimeMs < planTime) || stat.mtimeMs > Date.now() + 1000) throw Error("stale");
    return { bytes: fs.readFileSync(file), time: stat.mtimeMs };
  };
  const incomplete = buildReports => ({ buildReports, contractTests: buildReports === "stale" ? "stale" : "unverified" });
  try {
    // The project's verify.sh exits immediately on a failed Maven or quality
    // command. Such a run may have no summary, or leave an older one.
    const log = directory + "maven-verify.log";
    const { bytes, time } = read(log);
    const maven = mavenTests(bytes.toString());
    if (maven?.failed) return incomplete("failed");
    const qualityFile = read(directory + "java-quality.json");
    const quality = JSON.parse(qualityFile.bytes);
    if (quality.ok === false) return incomplete("failed");
    if (quality.ok !== true || quality.errors?.length || quality.gate !== "robot-java17-quality-v1"
        || !Array.isArray(quality.evidence) || quality.evidence.length > 1000) return incomplete("unverified");
    const digests = new Map(quality.evidence.map(row => [row.path, row.sha256]));
    if (digests.size !== quality.evidence.length) return incomplete("inconsistent");
    if (hashBuffer(bytes) !== digests.get(log)) return incomplete("inconsistent");
    const summaryFile = read(directory + "summary.json");
    const summary = JSON.parse(summaryFile.bytes);
    if (!maven?.total) return incomplete("inconsistent");
    if (time > qualityFile.time || qualityFile.time > summaryFile.time) return incomplete("stale");
    // Compare both directions. A deleted test or module must not be credited
    // from the previous Maven invocation even if all remaining inputs match.
    const input = name => /(^|\/)pom\.xml$|(^|\/)src\/(?:main|test)\/.*\.java$|^quality\/[^/]+$/.test(name);
    const sources = new Map(sourceFiles.filter(file => input(file.path)).map(file => [file.path, file.sha256]));
    if (!sources.has("pom.xml") || ![...sources.keys()].some(name => name.endsWith(".java"))) return incomplete("unverified");
    if ([...digests.keys()].filter(input).length !== sources.size
        || [...sources].some(([name, hash]) => hash !== digests.get(name))) return incomplete("stale");
    const actual = { suites: 0, tests: 0, skipped: 0, failures: 0, errors: 0 };
    const suites = [];
    for (const pom of [...sources.keys()].filter(name => path.basename(name) === "pom.xml")) {
      const modulePath = path.dirname(pom);
      for (const kind of ["surefire", "failsafe"]) {
        const sub = path.join(modulePath, "target", kind + "-reports");
        const dir = resolveWithin(root, sub);
        if (!fs.existsSync(dir)) continue;
        if (!fs.lstatSync(dir).isDirectory()) return incomplete("unverified");
        for (const name of fs.readdirSync(dir).filter(name => /^TEST-.+\.xml$/.test(name))) {
          if (++actual.suites > 1000) return incomplete("unverified");
          const xml = read(sub + "/" + name);
          const { tests, cases } = parseJUnit(xml.bytes.toString());
          actual.tests += tests.total;
          for (const key of ["failures", "errors", "skipped"]) actual[key] += tests[key];
          if (tests.failures || tests.errors || tests.skipped) return incomplete("inconsistent");
          if (xml.time > time) return incomplete("stale");
          const classId = /^TEST-([\w$.]+)\.xml$/.exec(name)?.[1];
          if (classId && tests.total) suites.push({ classId, modulePath, cases, time: xml.time });
        }
      }
    }
    if (actual.tests !== maven.total || Object.keys(actual).some(key => actual[key] !== summary.actualXml?.[key])) return incomplete("inconsistent");
    return { buildReports: "consistent", ...verifyContractTests({ contracts, read, sources, suites, maven }) };
  } catch (error) {
    return incomplete(error.message === "stale" ? "stale" : "unverified");
  }
}

module.exports = { buildEvidence };
