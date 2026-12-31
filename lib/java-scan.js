"use strict";

// Work only on UTF-8 copies. Never execute a project POM, modify the index or
// install hooks from a read-only generation plan or a staged check.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { parseXml } = require("./java-report-xml");
const { hashBuffer, resolveWithin } = require("./manifest");
const { hashJson } = require("./deterministic");
const policy = require("../assets/java-blocking-rules.json");
const configRoot = path.join(__dirname, "../files/.github/java-quality");
const rules = ["checkstyle/checkstyle.xml", "pmd/pmd-ruleset.xml"];
const monitor = "src/main/java/wlprobe/QualityControl.java";
const monitorCode = 'package wlprobe; class QualityControl { boolean present(String s){ if(s!=null || !s.isEmpty()) return true; return false; } }\n';
const read = file => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

function isolatedPom() {
  const profile = read(path.join(configRoot, "maven-snippets/quality-profile.xml"))
    .match(/<profile>[\s\S]*?<\/profile>/)[0]
    .replace("<includeTestSourceDirectory>false", "<includeTestSourceDirectory>true")
    .replace("</linkXRef>", "</linkXRef><includeTests>true</includeTests>");
  return '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>' +
    '<groupId>wlcheck</groupId><artifactId>java-sources</artifactId><version>1.0</version>' +
    '<properties><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>' +
    '<maven.compiler.source>1.8</maven.compiler.source><maven.compiler.target>1.8</maven.compiler.target></properties>' +
    '<profiles>' + profile + '</profiles></project>\n';
}

function sourceConfiguration() {
  const files = Object.fromEntries(rules.map(rel => [".github/java-quality/" + rel, read(path.join(configRoot, rel))]));
  const pom = isolatedPom();
  return { files, pom, fingerprint: hashJson({ policy, files, pom }) };
}

function runMaven(cwd, { draft, online }) {
  const goals = ["checkstyle:checkstyle", "pmd:pmd"];
  // The draft must be scanned AFTER normalization. In review mode scan the
  // original bytes first, then compare with the normalized temporary copy.
  if (draft) goals.unshift("spotless:apply");
  else goals.push("spotless:apply");
  goals.push("spotless:check");
  const args = ["-B", "-ntp", ...(online ? [] : ["-o"]), "-Pwl-quality",
    "-Dmaven.compiler.source=1.8", "-Dmaven.compiler.target=1.8", ...goals];
  const env = { ...process.env };
  for (const key of ["MAVEN_ARGS", "MAVEN_PROJECTBASEDIR", "MAVEN_CMD_LINE_ARGS", "MAVEN_BASEDIR"]) delete env[key];
  if (env.WL_BUILD_JAVA_HOME) env.JAVA_HOME = env.WL_BUILD_JAVA_HOME;
  if (env.JAVA_HOME) env.PATH = path.join(env.JAVA_HOME, "bin") + path.delimiter + env.PATH;
  const win = process.platform === "win32";
  const result = spawnSync(win ? (env.ComSpec || "cmd.exe") : "mvn",
    win ? ["/d", "/c", "mvn.cmd", ...args] : args,
    { cwd, env, timeout: 180000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) {
    const msg = result.error?.message || result.stdout?.split(/\r?\n/).find(line => line.startsWith("[ERROR] Failed")) ||
      result.stderr?.split(/\r?\n/).find(Boolean) || "exit=" + result.status;
    throw new Error("Java 自查未完成，核对 JDK 8、Maven 和离线依赖（可执行 java prepare --online）。" +
      msg.slice(0, 650).replaceAll(cwd, "<临时工程>").replace(/(https?:\/\/)[^/@\s]+@/g, "$1***@"));
  }
  for (const goal of goals) {
    const [name, action] = goal.split(":");
    if (!result.stdout.includes(":" + action + " (default-cli) @ java-sources") ||
        !result.stdout.match(new RegExp("--- (?:maven-)?" + name + "(?:-maven-plugin|-plugin)?:[\\w.-]+:" + action + " "))) {
      throw new Error("缺少 Maven 实际执行记录 " + goal);
    }
  }
}

function readFindings(cwd, files) {
  const findings = [], controls = new Set();
  const versions = {};
  for (const [format, filename, version] of [["checkstyle", "checkstyle-result.xml", "9.3"], ["pmd", "pmd.xml", "7.17.0"]]) {
    const root = parseXml(read(path.join(cwd, "target", filename)));
    if (root.name !== format || root.attrs.version !== version) throw new Error(format + " 报告或工具版本不匹配");
    versions[format] = version;
    const seen = new Set();
    for (const node of root.children) {
      if (node.name !== "file" || !node.attrs.name) throw new Error(format + " 分析或规则配置失效");
      const rel = path.relative(cwd, path.resolve(cwd, node.attrs.name)).split(path.sep).join("/");
      if (!files.has(rel) || seen.has(rel)) throw new Error(format + " 源文件不在本轮清单或重复");
      seen.add(rel);
      for (const hit of node.children) {
        const cs = format === "checkstyle";
        const source = cs ? hit.attrs.source : hit.attrs.rule;
        const rule = cs ? source?.split(".").pop().replace(/Check$/, "") : source;
        const line = Number(cs ? hit.attrs.line : hit.attrs.beginline);
        const message = cs ? hit.attrs.message : hit.text.trim();
        if (hit.name !== (cs ? "error" : "violation") || !rule || !message || !Number.isSafeInteger(line) || line < 1 ||
          (cs && !source.startsWith("com.puppycrawl.tools.checkstyle.checks."))) throw new Error(format + " 检查失效或缺少文件定位");
        if (rel === monitor) { controls.add(rule); continue; }
        const floor = policy.rules.find(item => item.format === format && item.rule === rule && (!item.source || item.source === source));
        findings.push({ file: files.get(rel).rel, line, tool: format, rule, severity: floor ? "error" : "warning",
          family: floor?.family || format + "/" + rule, message, suggestion: floor?.reason || null,
          native: cs ? hit.attrs.severity : hit.attrs.priority });
      }
    }
    if (format === "checkstyle" && seen.size !== files.size) throw new Error("Checkstyle 输入清单不完整");
  }
  if (!controls.has("NeedBraces") || !controls.has("BrokenNullCheck")) throw new Error("自查对照样例未命中，检查无效");
  return { findings, versions };
}

function groupFindings(findings) {
  const groups = new Map();
  for (const item of findings) {
    const key = JSON.stringify([item.file, item.line, item.family]);
    if (!groups.has(key)) groups.set(key, { file: item.file, line: item.line, family: item.family, severity: item.severity, sources: [] });
    const group = groups.get(key);
    group.sources.push(item.tool + "/" + item.rule);
    if (item.severity === "error") group.severity = "error";
  }
  return [...groups.values()];
}

// These checks depend only on the selected Java source. Cross-file BD checks
// stay in review run, where the complete module and its policies are present.
const localRules = ["B13", "B15", "B19", "B25", "B34"];
function localFindings(cwd, files) {
  const stagedFiles = [...files.keys()].filter(file => file !== monitor);
  const result = require("./be-rules").runBeRulesSingle(cwd, { stagedFiles, rules: localRules });
  const seen = new Set(result.execution.checkedFiles);
  if (!result.coverage.scanComplete || result.coverage.scanDiagnostics || stagedFiles.some(f => !seen.has(f)))
    throw new Error("BD 文件级检查未完整执行");
  return result.issues.map(issue => ({
    file: files.get(issue.file)?.rel || issue.file, line: issue.line, rule: issue.rule, family: "bd/" + issue.rule,
    tool: "bd", severity: issue.severity === "warn" ? "warning" : issue.severity, message: issue.message,
  }));
}

function scanCopies(inputs, { draft = false, online = false, configuration = sourceConfiguration() } = {}) {
  if (!inputs.length) throw new Error("未发现 Java 源文件，不能认定通过");
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wl-java-check-")));
  try {
    const write = (rel, content) => {
      const dest = resolveWithin(cwd, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, { flag: "wx" });
    };
    write("pom.xml", configuration.pom);
    for (const [rel, content] of Object.entries(configuration.files)) write(rel, content);
    const files = new Map([[monitor, { rel: monitor, content: monitorCode }]]);
    write(monitor, monitorCode);
    for (const item of inputs) {
      const { rel, content } = item;
      if (!rel.endsWith(".java") || /[\\\0\r\n]/.test(rel) || rel.split("/").some(x => !x || x === "." || x === "..") ||
          content.includes("\0") || Buffer.byteLength(content) > 2 * 1024 * 1024) throw new Error("Java 路径、大小或编码不符合要求 " + rel);
      const scope = /(^|\/)src\/test\/java\//.test(rel) ? "test" : "main";
      const local = "src/" + scope + "/java/input/" + rel;
      write(local, content);
      files.set(local, item);
    }
    const original = draft ? null : localFindings(cwd, files);
    runMaven(cwd, { draft, online });
    if (read(path.join(cwd, monitor)) === monitorCode) throw new Error("Spotless 对照样例未格式化");
    const { findings, versions } = readFindings(cwd, files);
    findings.push(...(original || localFindings(cwd, files)));
    versions.bd = localRules;
    versions.spotless = "2.30.0";
    const normalized = new Map();
    for (const [rel, item] of files) {
      if (rel === monitor) continue;
      const after = fs.readFileSync(path.join(cwd, rel), "utf8");
      if (after === item.content) continue;
      normalized.set(item.rel, after);
      if (!draft) {
        const before = item.content.split("\n"), lines = after.split("\n");
        const i = before.findIndex((line, at) => line !== lines[at]);
        findings.push({ file: item.rel, line: i < 0 ? before.length : i + 1, tool: "spotless", rule: "Format",
          severity: "error", family: "format", message: "格式不一致，请在本地核对 Spotless 格式化差异后重新暂存。" });
      }
    }
    if (draft && !findings.some(item => item.severity === "error")) {
      for (const item of inputs) if (normalized.has(item.rel)) {
        item.content = normalized.get(item.rel);
        item.generatedHash = hashBuffer(Buffer.from(item.content));
      }
    }
    return { findings, versions, normalized: [...normalized.keys()] };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

module.exports = { policy, sourceConfiguration, scanCopies, groupFindings, readFindings };
