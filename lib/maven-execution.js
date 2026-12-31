"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { normalizeRel, resolveWithin } = require("./manifest");

const GOAL_PREFIX = Object.freeze({
  "maven-compiler-plugin": "compiler", "maven-surefire-plugin": "surefire", "maven-failsafe-plugin": "failsafe",
  "maven-checkstyle-plugin": "checkstyle", "maven-pmd-plugin": "pmd", "spotbugs-maven-plugin": "spotbugs",
  "spotless-maven-plugin": "spotless", "jacoco-maven-plugin": "jacoco", "spring-boot-maven-plugin": "spring-boot",
});

function normalizedGoal(value) {
  const parts = value.split(":");
  return `${GOAL_PREFIX[parts[0]] || parts[0]}:${parts[1]}`;
}

function mavenGoals(consoleText) {
  let artifact;
  let pom;
  const goals = [];
  for (const line of consoleText.replace(/\u001b\[[0-9;]*m/g, "").split(/\r?\n/)) {
    const banner = /^\[INFO\]\s+-+<\s*([\w.-]+:[\w.-]+)\s*>-+/.exec(line);
    if (banner) { artifact = banner[1]; pom = undefined; }
    const source = /^\[INFO\]\s+from\s+(.+\.xml)\s*$/.exec(line);
    if (source) pom = normalizeRel(source[1]);
    const execution = /---\s+([^\s(]+)(?:\s+\([^)]*\))?\s+@\s+([\w.-]+)\s+---/.exec(line);
    if (!execution) {
      if (goals.length && /^\[INFO\]\s+(?:No tests to run|Tests (?:are )?skipped|Tests run:\s*0\b)/i.test(line)) goals.at(-1).skipped = true;
      continue;
    }
    const parts = execution[1].split(":");
    const goal = normalizedGoal(`${parts[parts.length >= 3 ? parts.length - 3 : 0]}:${parts.at(-1)}`);
    goals.push({ goal, module: execution[2], artifact, pom });
  }
  return goals;
}

function localPath(root, value) {
  const rel = normalizeRel(path.relative(root, path.resolve(root, value)));
  if (!rel) return null;
  resolveWithin(root, rel);
  return rel;
}

function isolatedMavenRepository(root, argv) {
  const values = (argv || []).filter(arg => arg.startsWith("-Dmaven.repo.local="));
  if (values.length !== 1) throw new Error("须在 Maven 参数中提供唯一独立仓库 -Dmaven.repo.local");
  const repo = localPath(root, values[0].slice("-Dmaven.repo.local=".length));
  if (!repo || !fs.existsSync(resolveWithin(root, repo))) throw new Error("独立 Maven 仓库不存在，须保留本轮下载的仓库制品");
  const absolute = resolveWithin(root, repo);
  if (!fs.statSync(absolute).isDirectory() || fs.realpathSync(absolute) !== path.join(fs.realpathSync(root), repo)) {
    throw new Error("独立 Maven 仓库须是项目内固定目录，不能是符号链接");
  }
  return repo;
}

function verifyConsumerBuild(root, execution, log, consumerPom, coordinates) {
  const argv = execution.argv || [];
  if (!argv.some(arg => /^(?:test|package|verify)$/.test(arg))
    || argv.some(arg => /^(?:install|deploy|-o|--offline)$|^-D(?:skipTests|maven\.test\.skip|skipITs)(?:=true)?$/i.test(arg))) {
    throw new Error("须执行消费端 Maven test/package/verify 并运行测试，离线构建、install/deploy、validate 或跳过测试不能通过");
  }
  const pom = localPath(root, consumerPom);
  if (!pom || !coordinates?.groupId || !coordinates.artifactId) throw new Error("无法确认消费端 POM 坐标");
  const selected = argv.flatMap((arg, index) => arg === "-f" || arg === "--file" ? [argv[index + 1] ?? ""]
    : arg.startsWith("--file=") ? [arg.slice("--file=".length)] : []);
  const explicit = selected.length === 1 && localPath(root, selected[0]) === pom;
  const consumerArtifact = `${coordinates.groupId}:${coordinates.artifactId}`;
  const goals = mavenGoals(log).filter(item => item.module === coordinates.artifactId && (!item.artifact || item.artifact === consumerArtifact)
    && (item.pom === pom || (explicit || pom === "pom.xml") && (item.pom === "pom.xml" || !item.pom && item.artifact === consumerArtifact)));
  const reportDirs = goals.filter(item => !item.skipped && /^(?:surefire:test|failsafe:integration-test)$/.test(item.goal))
    .map(item => item.goal.split(":")[0] + "-reports");
  if (!goals.some(item => item.goal === "compiler:compile") || !reportDirs.length) {
    throw new Error(`本轮控制台未证明消费端 ${pom} 实际编译并运行测试，请用 -f 指定消费端 POM 并保留 Maven 日志`);
  }
  const reportRoot = path.posix.join(path.posix.dirname(pom), "target");
  if (execution.reports.some(report => !reportDirs.some(dir =>
    report.path.startsWith(`${reportRoot}/${dir}/`) && path.posix.normalize(report.path) === report.path)
    || fs.realpathSync(resolveWithin(root, report.path)) !== path.join(fs.realpathSync(root), report.path))) {
    throw new Error(`JUnit 报告须来自消费端 ${pom} 的 target/surefire-reports 或 target/failsafe-reports`);
  }
}

function hasJarDirectory(file, size) {
  if (size < 22) return false;
  const fd = fs.openSync(file, "r");
  try {
    // A nonempty JAR must have an actual local entry, central directory and
    // end record. Only read the ZIP headers and bounded end-of-directory tail.
    const tail = Buffer.alloc(Math.min(size, 22 + 65535));
    fs.readSync(fd, tail, 0, tail.length, size - tail.length);
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0 || end + 22 > tail.length || end + 22 + tail.readUInt16LE(end + 20) !== tail.length) return false;
    const record = tail.subarray(end);
    const entries = record.readUInt16LE(10);
    const directorySize = record.readUInt32LE(12), directoryOffset = record.readUInt32LE(16);
    if (!entries || record.readUInt32LE(4) !== 0 || record.readUInt16LE(8) !== entries
      || directorySize < 46 || directoryOffset + directorySize !== size - tail.length + end) return false;
    const entry = Buffer.alloc(46);
    if (fs.readSync(fd, entry, 0, entry.length, directoryOffset) !== entry.length || entry.readUInt32LE(0) !== 0x02014b50) return false;
    const nameLength = entry.readUInt16LE(28), localOffset = entry.readUInt32LE(42);
    if (!nameLength || entry.length + nameLength > directorySize || localOffset + 30 + nameLength > directoryOffset) return false;
    const local = Buffer.alloc(30);
    return fs.readSync(fd, local, 0, local.length, localOffset) === local.length && local.readUInt32LE(0) === 0x04034b50
      && local.readUInt16LE(26) === nameLength;
  } finally { fs.closeSync(fd); }
}

function downloadedArtifact(log, suffix) {
  return [...log.replace(/\u001b\[[0-9;]*m/g, "").matchAll(/^(?:\[INFO\]\s*)?Downloaded from [^:\r\n]+:\s*(\S+)/gm)].some(match => {
    try {
      const url = new URL(match[1]);
      return ["http:", "https:"].includes(url.protocol) && Boolean(url.hostname) && url.pathname.endsWith(suffix);
    } catch { return false; }
  });
}

module.exports = { downloadedArtifact, hasJarDirectory, isolatedMavenRepository, mavenGoals, normalizedGoal, verifyConsumerBuild };
