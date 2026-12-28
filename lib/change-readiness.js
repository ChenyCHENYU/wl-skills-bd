"use strict";

// A bounded, read-only complement to B rules. Source changes select checks;
// successful local evidence is never an attestation of a remote deployment.
const fs = require("fs");
const path = require("path");
const { createHash } = require("node:crypto");
const { spawnSync } = require("child_process");
const { hashFile, resolveWithin, normalizeRel } = require("./manifest");
const { collectExecutionEvidence, verifyExecutionEvidence } = require("./execution-evidence");
const { maskJava, closingDelimiter } = require("./java-source");

const EVIDENCE = ".wl-skills-bd/change-evidence.json";
const LIMIT = 2 * 1024 * 1024;
function read(root, rel, checked) {
  const file = resolveWithin(root, rel);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > LIMIT) throw new Error(`输入不是普通文件或超过2MiB：${rel}`);
  if (checked && !checked.has(rel)) {
    checked.bytes = (checked.bytes || 0) + stat.size;
    if (checked.bytes > 64 * 1024 * 1024) throw new Error("变更证据超过总64MiB读取预算，请收窄提交或证据范围");
    checked.add(rel);
  }
  return fs.readFileSync(file, "utf8");
}
function load(root, checked) {
  if (!fs.existsSync(resolveWithin(root, EVIDENCE))) return {};
  const value = JSON.parse(read(root, EVIDENCE, checked));
  if (value.schemaVersion !== 1 || !value.inputs || Array.isArray(value.inputs) || typeof value.inputs !== "object") throw new Error("change-evidence需要schemaVersion=1与inputs指纹");
  return value;
}
function configPath(rel) {
  // This shipped renderer input is not loaded by the target project.
  if (rel === ".wl-skills-bd/templates/config/.env.example.tmpl") return false;
  return /\.(?:ya?ml|properties)$/i.test(rel) || /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|Jenkinsfile(?:\.[^/]+)?|\.env(?:\.[^/]+)?)$/i.test(rel)
    || /(?:^|\/)(?:deploy|k8s|kubernetes|helm|charts)\//i.test(rel) && /\.tpl$/i.test(rel);
}
function checkOwnership(root, paths) {
  const guarded = [...new Set(paths.filter(configPath))];
  if (!guarded.length) return { ok: true, files: [] };
  try {
    const proof = load(root);
    const owners = new Set();
    for (const rel of guarded) {
      const records = proof.configuration?.filter(item => item.file === rel) || [];
      if (records.length > 1) throw new Error(`配置归属重复登记，请确认唯一负责人：${rel}`);
      const [record] = records;
      if (!record?.owner?.trim() || !record.authorizationRef) throw new Error(`配置归属/本次授权未确认：${rel}`);
      owners.add(record.owner.trim().replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 96));
      if (!read(root, record.authorizationRef).trim()) throw new Error(`授权来源为空：${rel}`);
      const file = resolveWithin(root, rel);
      const current = fs.existsSync(file) ? hashFile(file) : null;
      if (!Object.hasOwn(proof.inputs, rel) || proof.inputs[rel] !== current) throw new Error(`配置授权输入已变化：${rel}`);
      if (proof.inputs[record.authorizationRef] !== hashFile(resolveWithin(root, record.authorizationRef))) throw new Error(`授权来源指纹已变化：${rel}`);
    }
    return { ok: true, files: guarded, owners: [...owners], evidenceHash: hashFile(resolveWithin(root, EVIDENCE)) };
  } catch (error) { return { ok: false, reason: "configuration-ownership-unverified", files: guarded, message: error.message }; }
}
function additionalReadinessFindings(readiness, scanIssues) {
  const mapperFiles = new Set(scanIssues.filter(item => item.rule === "WLS_MAPPER_INPUT").map(item => item.file));
  return readiness.findings.filter(item => item.rule !== "CHANGE_MAPPER_INPUT" || !mapperFiles.has(item.file));
}
function git(root, args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true, maxBuffer: LIMIT, timeout: 10000 });
}
function discoverChanges(root, options = {}) {
  const prefixResult = git(root, ["rev-parse", "--show-prefix"]);
  const mode = options.staged ? "staged" : options.base ? "base" : "working-tree";
  const missing = error => ({ observed: false, mode: options.changedFiles ? "explicit" : "unverified", files: options.changedFiles || [], deletedFiles: [], previousRef: null, currentRef: null, prefix: "", error });
  if (prefixResult.status !== 0) return missing("没有可读取的Git变更基线");
  let previousRef = "HEAD";
  if (options.base) {
    const mergeBase = git(root, ["merge-base", options.base, "HEAD"]);
    if (mergeBase.status !== 0) return missing("无法读取审查分支的共同基线");
    previousRef = mergeBase.stdout.trim();
  }
  const args = options.staged ? ["diff", "--cached"] : options.base ? ["diff", previousRef, "HEAD"] : ["diff", "HEAD"];
  const result = git(root, [...args, "--no-renames", "--relative", "--name-status", "-z", "--", "."]);
  if (result.status !== 0) return missing("无法读取Git变更清单");
  const parts = result.stdout.split("\0").filter(Boolean), files = [], deletedFiles = [];
  for (let index = 0; index < parts.length; index += 2) {
    if (!parts[index + 1]) throw new Error("Git变更清单不完整");
    files.push(parts[index + 1]);
    if (parts[index] === "D") deletedFiles.push(parts[index + 1]);
  }
  if (!options.base && !options.staged) {
    const extra = git(root, ["ls-files", "--others", "--exclude-standard", "-z", "--", "."]);
    if (extra.status !== 0) throw new Error("无法读取未跟踪变更");
    files.push(...extra.stdout.split("\0").filter(Boolean));
  }
  if (Array.isArray(options.changedFiles)) files.push(...options.changedFiles);
  if (files.length > 2000) throw new Error("变更超过2000文件，请按提交收窄");
  return { files: [...new Set(files.map(normalizeRel))].sort(), deletedFiles: deletedFiles.map(normalizeRel).sort(), observed: true, mode,
    previousRef, currentRef: options.staged ? "" : "HEAD", prefix: prefixResult.stdout.trim() };
}
function gitSource(root, rel, options, previous = false) {
  const snapshot = options.changeSet;
  if (!snapshot.observed) return null;
  const ref = previous ? snapshot.previousRef : snapshot.currentRef;
  const key = `${ref}:${snapshot.prefix}${rel}`;
  if (options.sourceCache.has(key)) return options.sourceCache.get(key);
  const result = git(root, ["show", key]);
  if (result.status !== 0 && !/does not exist|exists on disk, but not in|not in the index/i.test(result.stderr || "")) throw new Error(`无法读取Git源码快照：${rel}`);
  const text = result.status === 0 ? result.stdout : null;
  options.sourceCache.set(key, text);
  return text;
}
function contractShape(source) {
  const code = maskJava(String(source || ""));
  const declarations = [...code.matchAll(/\b(?:public|protected|private)\s+(?:(?:static|final|abstract)\s+)*[\w<>?, .\[\]]+?\s+\w+\s*(?:\([^{};]*\)|(?=[;=]))/g)]
    .map(match => match[0]).filter(text => !/^private\s/.test(text) || !text.includes("("));
  // Interface methods are public even when their declarations omit modifiers.
  for (const match of code.matchAll(/\binterface\s+\w+[^{};]*\{/g)) {
    const start = match.index + match[0].length - 1, end = closingDelimiter(code, start);
    if (end >= 0) declarations.push(...[...code.slice(start + 1, end).matchAll(/(?:^|[;{}])\s*([^;{}]+\([^;{}]*\)\s*(?:throws\s+[^;{}]+)?)(?=[;{])/g)].map(item => item[1]));
  }
  return declarations.map(text => text.replace(/\s+/g, " ").trim()).sort().join("\n");
}
function assemblyShape(source) {
  let code = maskJava(String(source || ""), { keepStrings: true });
  const masked = maskJava(code);
  const classes = new Set([...masked.matchAll(/\bclass\s+(\w+)/g)].map(match => match[1]));
  const method = /\b(\w+)\s*\([^;{}]*\)\s*(?:throws\s+[\w.,\s]+)?\s*\{/g;
  const removals = [];
  for (let match; (match = method.exec(masked)) !== null;) {
    const start = match.index + match[0].length - 1, end = closingDelimiter(masked, start);
    if (end < 0) break;
    const header = code.slice(Math.max(code.lastIndexOf(";", match.index), code.lastIndexOf("}", match.index), code.lastIndexOf("{", match.index)) + 1, match.index);
    if (!classes.has(match[1]) && !/@(?:[\w.]+\.)?(?:Bean|Autowired|Inject|PostConstruct|PreDestroy)\b/.test(header)) removals.push([start + 1, end]);
    method.lastIndex = end + 1;
  }
  for (const [start, end] of removals.reverse()) code = code.slice(0, start) + code.slice(end);
  let normalized = "", cursor = 0;
  for (const literal of code.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)) {
    normalized += code.slice(cursor, literal.index).replace(/\s+/g, "") + literal[0];
    cursor = literal.index + literal[0].length;
  }
  return normalized + code.slice(cursor).replace(/\s+/g, "");
}
function projectCoordinates(pom, options, parentOnly = false) {
  if (pom === null) return null;
  const cacheKey = `${parentOnly}:${pom}`;
  if (options?.pomCache.has(cacheKey)) return options.pomCache.get(cacheKey);
  const { SaxesParser } = require("./vendor/saxes/saxes.js");
  const parser = new SaxesParser({ xmlns: true }), stack = [], versions = new Map();
  parser.on("doctype", () => { throw new Error("POM不允许外部实体"); });
  parser.on("opentag", tag => {
    if (stack.length > 100) throw new Error("POM嵌套过深");
    if (!["", "http://maven.apache.org/POM/4.0.0"].includes(tag.uri)) throw new Error("POM命名空间无法核对");
    stack.push({ name: tag.local, text: "" });
  });
  parser.on("text", value => { if (stack.length) stack.at(-1).text += value; });
  parser.on("closetag", () => {
    const key = stack.map(item => item.name).join("/"); const node = stack.pop();
    if (/^project\/(?:parent\/)?(?:version|artifactId|groupId)$/.test(key)) {
      if (versions.has(key)) throw new Error("POM版本重复"); versions.set(key, node.text.trim());
    }
  });
  parser.write(pom).close();
  const coordinates = Object.fromEntries(["groupId", "artifactId", "version"].map(name => {
    const value = parentOnly ? versions.get(`project/parent/${name}`) : versions.get(`project/${name}`) || (name !== "artifactId" ? versions.get(`project/parent/${name}`) : null);
    return [name, value && /^[\w.-]+$/.test(value) ? value : null];
  }));
  options?.pomCache.set(cacheKey, coordinates);
  return coordinates;
}
const releaseVersion = (pom, options) => projectCoordinates(pom, options)?.version;
function nearestPom(root, rel) {
  let dir = path.posix.dirname(rel);
  while (dir !== "." && !fs.existsSync(resolveWithin(root, `${dir}/pom.xml`))) dir = path.posix.dirname(dir);
  return dir === "." ? "pom.xml" : `${dir}/pom.xml`;
}
function pomDelta(root, rel, options) {
  const file = resolveWithin(root, rel), parse = require("./supply-chain").parsePom;
  const currentText = read(root, rel), previousText = gitSource(root, rel, options, true);
  const model = text => {
    const key = `dependencies:${text}`;
    if (!options.pomCache.has(key)) options.pomCache.set(key, parse(root, file, text || "").dependencies);
    return options.pomCache.get(key);
  };
  const current = model(currentText).filter(dep => ["jar", "pom"].includes(dep.type));
  const previous = model(previousText);
  const delta = current.filter(dep => !previous.some(old => old.coordinate === dep.coordinate && old.version === dep.version && old.type === dep.type));
  const parent = projectCoordinates(currentText, options, true), oldParent = projectCoordinates(previousText, options, true);
  if (Object.values(parent).some(Boolean) && JSON.stringify(parent) !== JSON.stringify(oldParent)) delta.push({ coordinate: `${parent.groupId}:${parent.artifactId}`, version: parent.version, type: "pom" });
  if (delta.some(dep => !dep.version || /[${}]/.test(dep.version))) throw new Error(`新增/变更依赖版本无法解析，须核对effective POM：${rel}`);
  return delta.map(dep => ({ coordinate: `${dep.coordinate}:${dep.version}`, type: dep.type }));
}
function inspectChangeReadiness(root, options = {}) {
  const checked = new Set();
  const findings = [];
  const checks = [];
  const add = (code, message, file = EVIDENCE, { line = 1, col = 1, reason } = {}) => findings.push({ rule: code, code, severity: "error", file, line, col, message, ...(reason ? { reason } : {}), source: "change-readiness", standard: "change-readiness" });
  let discovery;
  let proof;
  try {
    discovery = options.changeSet || discoverChanges(root, options);
    options = { ...options, changeSet: discovery, sourceCache: new Map(), pomCache: new Map() };
    if (!discovery.observed && !options.changedFiles) return { ok: true, state: "unverified", findings: [], checks: [], checkedFiles: [], note: "没有Git变更基线，不能证明本次变更已审查" };
    const selected = { "spring-context": [], "dependency-clean-build": [], "environment-ddl": [], "configuration-ownership": [] };
    // Determine a published API from its owning Maven module, never its directory name alone.
    const apiModules = new Map();
    const apiModule = rel => {
      const pomRef = nearestPom(root, rel);
      if (!apiModules.has(pomRef)) {
        const pom = fs.existsSync(resolveWithin(root, pomRef)) && read(root, pomRef, checked);
        const api = pom && /(?:^|-)api(?:-|$)/i.test(projectCoordinates(pom, options)?.artifactId || "");
        apiModules.set(pomRef, api ? { pomRef, pom } : null);
      }
      return apiModules.get(pomRef);
    };
    const affectedColumns = [];
    const addAffectedColumns = (rel, references) => {
      if (!references.length) return;
      selected["environment-ddl"].push(rel);
      affectedColumns.push(...references.map(reference => ({ ...reference, file: rel })));
    };
    for (const rel of discovery.files) {
      const full = resolveWithin(root, rel);
      if (configPath(rel)) selected["configuration-ownership"].push(rel);
      if (options.base || options.staged) {
        const reviewed = gitSource(root, rel, options);
        if (reviewed !== null && (!fs.existsSync(full) || reviewed !== read(root, rel, checked)) || reviewed === null && fs.existsSync(full)) throw new Error(`工作区与受审查的${options.staged ? "暂存区" : "HEAD"}内容不同，请统一快照后重验：${rel}`);
      }
      if (!fs.existsSync(full)) {
        const before = gitSource(root, rel, options, true);
        if (/(?:^|\/)pom\.xml$/.test(rel)
          || rel.endsWith(".sql") && require("./change-ddl").affectsDdl(rel, before || "")
          || rel.endsWith(".java") && /@(?:[\w.]+\.)?(?:Component|Service|Repository|Controller|RestController|Configuration)\b/.test(maskJava(before || ""))) add("CHANGE_DELETED_SOURCE", `已删除高风险源码：${rel}；须审查引用/迁移历史并实际回归，删除不能跳过交付检查`, rel);
        if (rel.endsWith(".java") && before && !/(?:^|\/)src\/test\//.test(rel) && apiModule(rel) && contractShape(before)) {
          add("CHANGE_DELETED_SOURCE", `已删除公共API源码：${rel}；须验证新的不可变发布版本与消费端兼容性`, rel);
        }
        continue;
      }
      const mapper = rel.endsWith(".xml") && /(?:^|\/)mapper(?:\/|$)|Mapper\.xml$/i.test(rel) && !/(?:^|\/)src\/test\//.test(rel);
      if (!mapper && !/\.(?:java|sql)$/.test(rel) && !/(?:^|\/)pom\.xml$/.test(rel)) continue;
      const original = read(root, rel, checked);
      if (rel.endsWith(".java") && !/(?:^|\/)src\/test\//.test(rel)) {
        const previous = gitSource(root, rel, options, true);
        const spring = text => /@(?:[\w.]+\.)?(?:Component|Service|Repository|Controller|RestController|Configuration)\b/.test(maskJava(text || ""));
        if ((spring(original) || spring(previous)) && assemblyShape(previous) !== assemblyShape(original)) selected["spring-context"].push(rel);
        const api = apiModule(rel);
        if (api && contractShape(previous) !== contractShape(original)) {
          const { pomRef, pom: currentPom } = api;
          selected["dependency-clean-build"].push(rel);
          const oldPom = gitSource(root, pomRef, options, true);
          const before = releaseVersion(oldPom, options), after = releaseVersion(currentPom, options);
          if (!after || oldPom !== null && !before) add("CHANGE_API_VERSION_UNVERIFIED", "无法解析项目或父POM的发布版本；须提供可获取的effective POM和实际消费端验证，不能猜依赖version为项目version", pomRef);
          if (before && before === after && !/-SNAPSHOT$/.test(after)) add("CHANGE_API_RELEASE_VERSION", `公共接口形状变化但release版本仍为${after}；须发布新的不可变版本并验证消费端，不能覆盖同版本或只install到本机`, pomRef);
        }
        addAffectedColumns(rel, require("./change-ddl").entityColumnChanges(previous, original));
      }
      if (mapper) {
        const { mapperColumnReferences, parseMapperStatements } = require("./mapper-sql");
        const current = parseMapperStatements(original);
        if (current.diagnostic) add("CHANGE_MAPPER_INPUT", current.diagnostic.message, rel, current.diagnostic);
        else {
          const previous = gitSource(root, rel, options, true);
          const before = previous ? mapperColumnReferences(parseMapperStatements(previous).statements) : new Map();
          const after = mapperColumnReferences(current.statements);
          addAffectedColumns(rel, [...after].filter(([key]) => !before.has(key)).map(([, reference]) => reference));
        }
      }
      if (/(?:^|\/)pom\.xml$/.test(rel) && pomDelta(root, rel, options).length) selected["dependency-clean-build"].push(rel);
      if (rel.endsWith(".sql") && require("./change-ddl").affectsDdl(rel, original)) selected["environment-ddl"].push(rel);
    }
    if (!Object.values(selected).some(items => items.length)) return { ok: findings.length === 0, state: findings.length || !discovery.observed ? "unverified" : "not-affected", findings, checks, checkedFiles: [...checked], deletedFiles: discovery.deletedFiles, observed: discovery.observed };
    proof = load(root, checked);
    for (const [id, refs] of Object.entries(selected)) {
      if (!refs.length) continue;
      try {
        for (const rel of refs) {
          const file = resolveWithin(root, rel);
          const current = fs.existsSync(file) ? hashFile(file) : null;
          if (current !== null) checked.add(rel);
          if (!Object.hasOwn(proof.inputs || {}, rel) || proof.inputs[rel] !== current) throw new Error(`缺少当前输入指纹：${rel}`);
        }
        if (id === "configuration-ownership") {
          const owner = checkOwnership(root, refs);
          if (!owner.ok) throw new Error(owner.message);
          for (const rel of refs) checked.add(proof.configuration.find(item => item.file === rel).authorizationRef);
        } else if (id === "environment-ddl") verifyDdl(root, proof, refs, affectedColumns, checked, options);
        else verifyBuild(root, proof, id, refs, checked, options);
        checks.push({ id, status: "pass", files: refs, evidenceLevel: "local-evidence-consistent" });
      } catch (error) {
        checks.push({ id, status: "unverified", files: refs });
        add(`CHANGE_${id.replace(/-/g, "_").toUpperCase()}`, error.message, refs[0]);
      }
    }
  } catch (error) { add("CHANGE_EVIDENCE", error.message); }
  return { ok: findings.length === 0, state: findings.length || !discovery?.observed ? "unverified" : "evidence-consistent", findings, checks,
    checkedFiles: [...checked].sort(), deletedFiles: discovery?.deletedFiles || [], observed: discovery?.observed || false,
    note: "只检查当前变更和本地证据一致性；不启动服务、不访问私服/数据库，不证明真实环境已发布或不会再出错" };
}
function mavenConsumerFacts(root, execution, consumerPomRef, checked, options) {
  const { verifyConsumerBuild, isolatedMavenRepository } = require("./maven-execution");
  const consoleRef = execution.artifacts?.console;
  if (!consoleRef || consoleRef.sha256 !== hashFile(resolveWithin(root, consoleRef.path))) throw new Error("缺少本轮构建日志指纹");
  const log = read(root, consoleRef.path, checked);
  if (!/\bBUILD SUCCESS\b/.test(log) || /BUILD FAILURE/.test(log) || !/Downloaded from [^\r\n]+\.(?:jar|pom)\b/.test(log)) throw new Error("日志未证明成功构建及从仓库下载制品");
  const consumerPom = read(root, consumerPomRef, checked);
  if (execution.inputs[consumerPomRef] !== hashFile(resolveWithin(root, consumerPomRef))) throw new Error("消费端POM未绑定本轮构建");
  verifyConsumerBuild(root, execution, log, consumerPomRef, projectCoordinates(consumerPom, options));
  const repo = isolatedMavenRepository(root, execution.argv);
  const deps = require("./supply-chain").parsePom(root, resolveWithin(root, consumerPomRef), consumerPom).dependencies;
  const parent = projectCoordinates(consumerPom, options, true);
  if (Object.values(parent).every(Boolean)) deps.push({ coordinate: `${parent.groupId}:${parent.artifactId}`, version: parent.version, type: "pom" });
  return { log, repo, deps };
}

function mavenArtifactFacts(root, { log, repo, deps }, artifact, checked, options, verify = false) {
  const { downloadedArtifact, hasJarDirectory } = require("./maven-execution");
  const parts = String(artifact.coordinate || "").split(":");
  if (parts.length !== 3 || parts.some(part => !/^[\w][\w.-]*$/.test(part)) || parts[0].includes("..")) throw new Error("依赖须为可确定的groupId:artifactId:version");
  const [group, name, version] = parts;
  const type = artifact.type || "jar";
  if (!["jar", "pom"].includes(type) || !deps.some(dep => dep.coordinate === `${group}:${name}` && dep.version === version && dep.type === type)) throw new Error(`消费端POM未解析到目标依赖：${artifact.coordinate}`);
  const suffix = `/${group.replace(/\./g, "/")}/${name}/${version}/${name}-${version}.${type}`;
  if (!downloadedArtifact(log, suffix)) throw new Error(`缺少实际坐标下载记录：${artifact.coordinate}`);
  const expectedPath = repo + suffix;
  if (verify && normalizeRel(artifact.path || "") !== expectedPath) throw new Error(`制品须在本轮独立 Maven 仓库的实际坐标位置：${expectedPath}`);
  const file = resolveWithin(root, expectedPath);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || fs.realpathSync(file) !== path.join(fs.realpathSync(root), expectedPath)
    || stat.size > 256 * 1024 * 1024 || stat.size < 4) throw new Error("受影响制品缺失、越界或指纹不一致");
  const sha256 = hashFile(file);
  if (verify && sha256 !== artifact.sha256) throw new Error("受影响制品缺失、越界或指纹不一致");
  if (type === "jar") {
    if (!hasJarDirectory(file, stat.size)) throw new Error(`实际坐标文件不是可核对的 JAR：${expectedPath}`);
  } else {
    const actual = projectCoordinates(read(root, expectedPath, checked), options);
    if (actual?.groupId !== group || actual.artifactId !== name || actual.version !== version) throw new Error(`下载的 POM 实际坐标与证明不一致：${artifact.coordinate}`);
  }
  checked?.add(expectedPath);
  return { coordinate: artifact.coordinate, type, path: expectedPath, sha256 };
}

function collectMavenChangeEvidence(root, options) {
  const { execution, inputHashes, reportRefs, consumerPomRef, consoleRef, executionRef, requiredArtifacts, caseId } = options;
  if (!consumerPomRef || !consoleRef || !executionRef || !caseId || !Array.isArray(requiredArtifacts) || !requiredArtifacts.length || requiredArtifacts.length > 100) {
    throw new Error("须提供消费端 POM、真实 Maven 日志与报告、成功测试 ID、输出回执路径及1~100个受影响制品坐标");
  }
  const dest = resolveWithin(root, executionRef);
  if (path.extname(dest) !== ".json" || [EVIDENCE, consumerPomRef, consoleRef, ...(reportRefs || [])].some(rel => resolveWithin(root, rel) === dest)) {
    throw new Error("Maven 回执须使用独立 JSON 路径");
  }
  const consoleTime = fs.statSync(resolveWithin(root, consoleRef)).mtimeMs;
  if (consoleTime < execution?.startedAt - 1000 || consoleTime > execution?.finishedAt + 1000) throw new Error("Maven 日志不是本轮生成");
  const scenarios = { "dependency-clean-build": caseId };
  const executionEvidence = collectExecutionEvidence(root, { bindingId: "change-readiness", execution, inputHashes,
    reportRefs, scenarios, requireSuccessful: true, artifactRefs: { console: consoleRef } });
  const facts = mavenConsumerFacts(root, executionEvidence, consumerPomRef);
  const artifacts = requiredArtifacts.map(item => mavenArtifactFacts(root, facts, item));
  if (new Set(artifacts.map(item => item.path)).size !== artifacts.length) throw new Error("Maven 受影响制品坐标重复");
  const previous = load(root);
  const changeEvidence = { ...previous, schemaVersion: 1, inputs: { ...previous.inputs, ...executionEvidence.inputs },
    "dependency-clean-build": { consumerPomRef, executionRef, requiredArtifacts: artifacts } };
  return { executionRef, executionEvidence, changeEvidence, note: "仅根据本轮输入和已有 Maven 输出组装回执，交付仍需通过 review" };
}

function verifyBuild(root, proof, id, refs, checked, options) {
  const record = proof[id];
  if (!record?.executionRef) throw new Error(`${id}缺少实际执行证据；mock通过/本地缓存编译不替代此检查`);
  const testRefs = id === "spring-context" ? record.testRefs : [];
  if (id === "spring-context" && (!Array.isArray(testRefs) || !testRefs.length || testRefs.length > 20)) throw new Error("需要1~20份真实Spring上下文测试源码");
  const verification = verifyExecutionEvidence(root, [record.executionRef], { bindingId: "change-readiness", inputRefs: [...refs, ...testRefs], requiredScenarios: [id], now: options.now });
  verification.checkedFiles.forEach(rel => checked.add(rel));
  if (verification.status !== "verified") throw new Error(verification.errors.map(item => item.message).join("；"));
  const execution = JSON.parse(read(root, record.executionRef, checked));
  if (id === "spring-context") {
    const caseId = execution.scenarios["spring-context"];
    const [className, method] = caseId.split("#");
    const expectedClass = className.split(".").pop();
    const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const candidates = testRefs.map(rel => maskJava(read(root, rel, checked)));
    const source = candidates.find(text => new RegExp(`\\bclass\\s+${escape(expectedClass)}\\b`).test(text));
    if (!source || !/@(?:[\w.]+\.)?SpringBootTest\b|new\s+(?:[\w.]+\.)?(?:AnnotationConfigApplicationContext|ApplicationContextRunner)\b/.test(source)) throw new Error("报告与真实Spring上下文测试类不匹配，只有mock不够");
    const packageName = /\bpackage\s+([\w.]+)\s*;/.exec(source)?.[1];
    if ((packageName ? `${packageName}.` : "") + expectedClass !== className) throw new Error("JUnit测试类包名与源码不一致");
    const beans = refs.map(ref => {
      const name = path.basename(ref, ".java");
      const java = maskJava(read(root, ref, checked));
      const declaredPackage = /\bpackage\s+([\w.]+)\s*;/.exec(java)?.[1];
      return { name, qualified: declaredPackage ? `${declaredPackage}.${name}` : name };
    });
    const verified = require("./spring-context-evidence").springContextAssertions(source, className, method, beans);
    for (const { name, qualified } of beans) {
      if (new RegExp(`@(?:[\\w.]+\\.)?(?:MockBean|MockitoBean)[^;]*\\b${escape(name)}\\b`).test(source)) throw new Error(`装配验收不能用mock替换真实Bean：${name}`);
      if (!verified.has(qualified)) throw new Error(`Bean ${qualified} 缺少报告对应测试中可核对的正向实例断言；请明确导入真实 Spring 上下文类型，并执行 assertNotNull(context.getBean(${name}.class))，或对同一实例使用 AssertJ/JUnit 正向断言`);
    }
  } else {
    if (!record.consumerPomRef || !Array.isArray(record.requiredArtifacts) || !record.requiredArtifacts.length || record.requiredArtifacts.length > 100) throw new Error("须明确实际消费端POM与1~100个受影响制品坐标/指纹，任意依赖下载不算验证");
    const facts = mavenConsumerFacts(root, execution, record.consumerPomRef, checked, options);
    const required = new Map();
    const requireArtifact = value => required.set(`${value.coordinate}:${value.type}`, value);
    for (const ref of refs) {
      if (/(?:^|\/)pom\.xml$/.test(ref)) pomDelta(root, ref, options).forEach(requireArtifact);
      else if (ref.endsWith(".java")) {
        const pomRef = nearestPom(root, ref), coordinates = projectCoordinates(read(root, pomRef, checked), options);
        if (!coordinates || Object.values(coordinates).some(value => !value)) throw new Error("公共包GAV无法解析，不能猜测实际制品");
        requireArtifact({ coordinate: `${coordinates.groupId}:${coordinates.artifactId}:${coordinates.version}`, type: "jar" });
      }
    }
    if (!required.size) throw new Error("无法确定受影响依赖坐标，不能用任意JAR下载消项");
    for (const { coordinate, type } of required.values()) if (!record.requiredArtifacts.some(item => item.coordinate === coordinate && (item.type || "jar") === type)) throw new Error(`未验证实际变化的依赖：${coordinate} (${type})`);
    for (const artifact of record.requiredArtifacts) mavenArtifactFacts(root, facts, artifact, checked, options, true);
  }
}
function trustedDdlSource(root, refs, checked, options) {
  const { projectDdlTargets } = require("./change-ddl");
  const directorySources = new Map();
  function declaration(dir, previous) {
    const key = `${previous}:${dir}`;
    if (!directorySources.has(key)) {
      const declarations = ["AGENTS.md", "README.md"].flatMap(name => {
        const rel = path.posix.join(dir, name);
        const file = resolveWithin(root, rel);
        const source = previous ? gitSource(root, rel, options, true) : fs.existsSync(file) ? read(root, rel, checked) : null;
        const targets = source && projectDdlTargets(source, false);
        return targets ? [{ rel, targets }] : [];
      });
      if (declarations.length > 1) throw new Error(`同一个工程目录 ${dir} 只能在 AGENTS.md 或 README.md 中声明一份迁移环境`);
      directorySources.set(key, declarations[0]);
    }
    return directorySources.get(key);
  }
  function pick(dirs, previous) {
    for (const dir of dirs) {
      const value = declaration(dir, previous);
      if (value) return value;
    }
    return null;
  }
  const selected = new Map();
  const removed = new Set(options.changeSet.deletedFiles || []);
  const keys = value => JSON.stringify(value && [...value.targets].sort(([left], [right]) => left.localeCompare(right)));
  for (const ref of refs) {
    const dirs = [];
    for (let dir = path.posix.dirname(ref); dir !== "."; dir = path.posix.dirname(dir)) {
      const pom = path.posix.join(dir, "pom.xml");
      if (fs.existsSync(resolveWithin(root, pom)) || removed.has(pom)) dirs.push(dir);
    }
    dirs.push(".");
    const current = pick(dirs, false);
    const previous = pick(dirs, true);
    if (previous && keys(previous) !== keys(current)) {
      throw new Error(`迁移目标与受审查基线不一致（${previous.rel}）；先审查环境声明，再对本次 DDL 取证`);
    }
    if (!current) throw new Error(`请在 ${ref} 所属 Maven 模块或项目的 AGENTS.md / README.md 声明完整目标环境`);
    selected.set(current.rel, current);
  }
  if (selected.size !== 1) throw new Error("本次 DDL 涉及不同模块的独立环境声明，须按各声明的所属工程分开核验");
  return [...selected.values()][0];
}

function verifyDdl(root, proof, refs, affectedColumns, checked, options) {
  const { ddlReleaseEntries, keyOf, migrationColumnChanges } = require("./change-ddl");
  const { parseSnapshot } = require("./db-drift");
  const ddl = proof.ddl;
  const changedMigrations = refs.filter(rel => rel.endsWith(".sql"));
  if (!ddl?.sourceRef || !ddl.releaseNoteRef || !Array.isArray(ddl.environments) || !ddl.environments.length || ddl.environments.length > 20 || !Array.isArray(ddl.migrationRefs) || ddl.migrationRefs.length > 100) throw new Error("DDL缺少环境事实来源、发布说明、有界迁移清单或逐环境快照；Flyway文件存在不代表已执行");
  const readEvidence = ref => {
    const text = read(root, ref, checked);
    if (proof.inputs[ref] !== createHash("sha256").update(text).digest("hex")) throw new Error(`DDL 证据指纹已变化：${ref}`);
    return text;
  };
  const entries = ddlReleaseEntries(readEvidence(ddl.releaseNoteRef));
  const { rel: trustedRef, targets: declaredTargets } = trustedDdlSource(root, [...new Set([...refs, ...ddl.migrationRefs])], checked, options);
  if (ddl.sourceRef !== trustedRef) throw new Error(`DDL 环境证据须使用项目或所属模块的正式声明：${trustedRef}`);
  readEvidence(trustedRef);
  if (declaredTargets.size !== ddl.environments.length || ddl.environments.some(env => !declaredTargets.has(env?.name))) throw new Error("项目说明须声明完整目标环境，缺少任一环境不能完成验收");
  const now = options.now === undefined ? Date.now() : Number(options.now);
  const names = new Set();
  if (changedMigrations.some(rel => !ddl.migrationRefs.includes(rel))) throw new Error("本次DDL未全部登记");
  const columns = new Map();
  const migrationPaths = new Set(ddl.migrationRefs);
  if (migrationPaths.size !== ddl.migrationRefs.length) throw new Error("核对迁移清单时发现重复路径");
  for (const rel of migrationPaths) {
    const text = readEvidence(rel);
    const changes = migrationColumnChanges(text);
    if (!changes?.length) throw new Error(`此迁移包含未核验的DDL或其他阶段：${rel}；回填、索引与动态SQL请分阶段走现有db drift/发布验收`);
    for (const reference of changes) {
      const key = keyOf(reference);
      if (columns.has(key)) throw new Error(`${key} 有多个列结构变更阶段，须分阶段提供快照，不能用一次核对代替各阶段验收`);
      columns.set(key, reference);
    }
  }
  for (const reference of affectedColumns) {
    if (!reference.table || !reference.column) throw new Error(`${reference.file} 的新增数据库映射无法唯一绑定表和列，请补齐显式映射或专项核验`);
    const key = keyOf(reference);
    const expected = columns.get(key);
    if (!expected && reference.file.endsWith(".java")) throw new Error(`${reference.file} 引用 ${key}，当前发布迁移未声明同表同列；其他列的迁移不能代替该列证据`);
    if (expected && reference.nullable !== undefined && expected.nullable !== reference.nullable) throw new Error(`${reference.file} 的 ${key} 与当前迁移可空性不一致`);
    if (!expected) columns.set(key, reference);
  }
  if (!columns.size) throw new Error("没有可核对的受影响表列或迁移语句");
  const observedColumns = new Map();
  for (const env of ddl.environments) {
    if (!env?.name || names.has(env.name)) throw new Error("环境名称缺失或重复");
    names.add(env.name);
    const expectedTarget = declaredTargets.get(env.name);
    if (!expectedTarget.mode || !expectedTarget.targetId) throw new Error(`项目说明缺少环境 ${env.name} 的迁移模式和数据库目标标识，环境尚未验证`);
    if (env.mode !== expectedTarget.mode) throw new Error(`环境 ${env.name} 的迁移模式与项目声明不一致`);
    for (const migration of migrationPaths.size ? migrationPaths : ["none"]) {
      const release = entries.get(`${env.name}:${migration}`);
      if (!release || release.mode !== expectedTarget.mode || release.mode === "manual" && migration !== "none" && !release.owner) {
        throw new Error(`发布说明缺少 ${env.name} / ${expectedTarget.mode} / ${migration} 的明确登记，手动迁移须注明负责人`);
      }
    }
    const raw = JSON.parse(readEvidence(env.snapshotRef));
    const at = Date.parse(raw?.exportedAt);
    if (raw?.environment !== env.name || !Number.isFinite(at) || at > now + 60000 || now - at > 86400000) throw new Error(`快照环境不匹配、过期或缺时间：${env.name}`);
    if (raw.targetId !== expectedTarget.targetId) throw new Error(`环境 ${env.name} 的快照数据库目标标识缺失或不匹配`);
    const snapshot = parseSnapshot(raw);
    if (!snapshot.ok) throw new Error(`环境 ${env.name} 的数据库快照结构无效`);
    const tables = new Set();
    for (const row of raw.tables ?? []) {
      const name = String(row?.table || row?.name || "").toLowerCase();
      if (tables.has(name)) throw new Error(`环境${env.name}快照重复声明表 ${name}`);
      tables.add(name);
    }
    for (const [key, { table, column, type, nullable, comment }] of columns) {
      const fields = snapshot.tables.get(table)?.fields.filter(field => field.key === column);
      if (!fields?.length) throw new Error(`环境${env.name}缺少${key}`);
      if (fields.length > 1) throw new Error(`环境${env.name}快照重复声明列 ${key}`);
      const actual = fields[0];
      const actualType = typeof actual.dbType === "string" && actual.dbType.replace(/\s+/g, "").toUpperCase();
      const prior = observedColumns.get(key);
      if (!actualType || typeof actual.nullable !== "boolean" || type && (actualType !== type || actual.nullable !== nullable)
        || prior && (actualType !== prior.type || actual.nullable !== prior.nullable)) throw new Error(`环境${env.name}的${key}类型/可空性不一致或缺少完整结构证据`);
      if (comment !== undefined && actual.comment !== comment) throw new Error(`环境 ${env.name} 的 ${key} 列注释缺失或与迁移不一致`);
      observedColumns.set(key, { type: actualType, nullable: actual.nullable });
    }
  }
}

function ownershipFingerprint(root, paths = []) {
  const guarded = [...new Set(paths.filter(configPath))].sort();
  if (!guarded.length) return null;
  const { hashJson } = require("./deterministic");
  try {
    const proof = load(root);
    return hashJson(guarded.map(file => {
      const record = proof.configuration?.find(item => item.file === file);
      if (!record) return { file, state: "ownership-unverified" };
      const authorization = read(root, record.authorizationRef);
      return { file, owner: record.owner, authorizationRef: record.authorizationRef, beforeHash: proof.inputs[file],
        authorizationHash: proof.inputs[record.authorizationRef], actualAuthorization: hashJson(authorization) };
    }));
  } catch {
    // Damaged authorization must still invalidate plans without turning a
    // preview into an unhandled exception. checkOwnership blocks the write.
    const file = resolveWithin(root, EVIDENCE);
    return hashJson({ invalid: true, paths: guarded, evidenceHash: fs.existsSync(file) ? hashFile(file) : null });
  }
}
module.exports = { EVIDENCE, additionalReadinessFindings, checkOwnership, collectMavenChangeEvidence, configPath, discoverChanges, inspectChangeReadiness, ownershipFingerprint };
