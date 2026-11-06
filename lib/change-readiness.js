"use strict";

// A bounded, read-only complement to B rules. Source changes select checks;
// successful local evidence is never an attestation of a remote deployment.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { hashFile, resolveWithin, normalizeRel } = require("./manifest");
const { verifyExecutionEvidence } = require("./execution-evidence");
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
    for (const rel of guarded) {
      const record = proof.configuration?.find(item => item.file === rel);
      if (!record?.owner?.trim() || !record.authorizationRef) throw new Error(`配置归属/本次授权未确认：${rel}`);
      if (!read(root, record.authorizationRef).trim()) throw new Error(`授权来源为空：${rel}`);
      const file = resolveWithin(root, rel);
      const current = fs.existsSync(file) ? hashFile(file) : null;
      if (!Object.hasOwn(proof.inputs, rel) || proof.inputs[rel] !== current) throw new Error(`配置授权输入已变化：${rel}`);
      if (proof.inputs[record.authorizationRef] !== hashFile(resolveWithin(root, record.authorizationRef))) throw new Error(`授权来源指纹已变化：${rel}`);
    }
    return { ok: true, files: guarded, evidenceHash: hashFile(resolveWithin(root, EVIDENCE)) };
  } catch (error) { return { ok: false, reason: "configuration-ownership-unverified", files: guarded, message: error.message }; }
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
  const add = (code, message, file = EVIDENCE) => findings.push({ rule: code, code, severity: "error", file, line: 1, col: 1, message, source: "change-readiness", standard: "change-readiness" });
  let discovery;
  let proof;
  try {
    discovery = options.changeSet || discoverChanges(root, options);
    options = { ...options, changeSet: discovery, sourceCache: new Map(), pomCache: new Map() };
    if (!discovery.observed && !options.changedFiles) return { ok: true, state: "unverified", findings: [], checks: [], checkedFiles: [], note: "没有Git变更基线，不能证明本次变更已审查" };
    const selected = { "spring-context": [], "dependency-clean-build": [], "environment-ddl": [], "configuration-ownership": [] };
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
          || rel.endsWith(".sql") && /\b(?:ALTER\s+TABLE|CREATE\s+TABLE|DROP\s+TABLE)\b/i.test(before || "")
          || rel.endsWith(".java") && /@(?:[\w.]+\.)?(?:Component|Service|Repository|Controller|RestController|Configuration)\b/.test(maskJava(before || ""))) add("CHANGE_DELETED_SOURCE", `已删除高风险源码：${rel}；须审查引用/迁移历史并实际回归，删除不能跳过交付检查`, rel);
        if (rel.endsWith(".java") && before && contractShape(before)) {
          const pomRef = nearestPom(root, rel);
          if (fs.existsSync(resolveWithin(root, pomRef)) && /(?:^|-)api(?:-|$)/i.test(projectCoordinates(read(root, pomRef, checked), options)?.artifactId || "")) add("CHANGE_DELETED_SOURCE", `已删除公共API源码：${rel}；须验证新的不可变发布版本与消费端兼容性`, rel);
        }
        continue;
      }
      if (!/\.(?:java|sql)$/.test(rel) && !/(?:^|\/)pom\.xml$/.test(rel)) continue;
      const original = read(root, rel, checked);
      const source = rel.endsWith(".java") ? maskJava(original, { keepStrings: true }) : original.replace(/\/\*[\s\S]*?\*\/|^\s*--[^\n]*/gm, "");
      if (rel.endsWith(".java") && !/(?:^|\/)src\/test\//.test(rel)) {
        const previous = gitSource(root, rel, options, true);
        const spring = text => /@(?:[\w.]+\.)?(?:Component|Service|Repository|Controller|RestController|Configuration)\b/.test(maskJava(text || ""));
        if ((spring(source) || spring(previous)) && assemblyShape(previous) !== assemblyShape(source)) selected["spring-context"].push(rel);
        if (/(?:^|\/)(?:api|dto|vo)\//i.test(rel) || /(?:^|\/)[^/]*-api[^/]*\//i.test(rel) || /(?:^|-)api(?:-|$)/i.test(path.basename(root))) {
          const pomRef = nearestPom(root, rel), currentPom = read(root, pomRef, checked);
          if (contractShape(previous) !== contractShape(source) && /(?:^|-)api(?:-|$)/i.test(projectCoordinates(currentPom, options)?.artifactId || "")) {
            selected["dependency-clean-build"].push(rel);
            const oldPom = gitSource(root, pomRef, options, true);
            const before = releaseVersion(oldPom, options), after = releaseVersion(currentPom, options);
            if (!after || oldPom !== null && !before) add("CHANGE_API_VERSION_UNVERIFIED", "无法解析项目或父POM的发布版本；须提供可获取的effective POM和实际消费端验证，不能猜依赖version为项目version", pomRef);
            if (before && before === after && !/-SNAPSHOT$/.test(after)) add("CHANGE_API_RELEASE_VERSION", `公共接口形状变化但release版本仍为${after}；须发布新的不可变版本并验证消费端，不能覆盖同版本或只install到本机`, pomRef);
          }
        }
        const columns = text => [...maskJava(String(text || ""), { keepStrings: true }).matchAll(/@(?:[\w.]+\.)?(?:TableField|Column)\s*\([^)]*\)/g)].map(match => match[0]).sort().join("\n");
        if (columns(previous) !== columns(source)) selected["environment-ddl"].push(rel);
      }
      if (/(?:^|\/)pom\.xml$/.test(rel) && pomDelta(root, rel, options).length) selected["dependency-clean-build"].push(rel);
      if (rel.endsWith(".sql") && /\b(?:ALTER\s+TABLE|CREATE\s+TABLE|DROP\s+(?:TABLE|COLUMN))\b/i.test(source)) selected["environment-ddl"].push(rel);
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
        } else if (id === "environment-ddl") verifyDdl(root, proof, refs, checked, options);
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
    if (!source || !/@SpringBootTest\b|new\s+(?:AnnotationConfigApplicationContext|ApplicationContextRunner)\b/.test(source)) throw new Error("报告与真实Spring上下文测试类不匹配，只有mock不够");
    const packageName = /\bpackage\s+([\w.]+)\s*;/.exec(source)?.[1];
    if ((packageName ? `${packageName}.` : "") + expectedClass !== className) throw new Error("JUnit测试类包名与源码不一致");
    const declaration = new RegExp(`\\bvoid\\s+${escape(method)}\\s*\\([^)]*\\)\\s*(?:throws[^{}]+)?\\{`).exec(source);
    if (!declaration) throw new Error("报告中的上下文测试方法不在所绑定源码中");
    const start = declaration.index + declaration[0].length - 1;
    const end = closingDelimiter(source, start);
    const body = source.slice(start + 1, end);
    if (!/\bassert\w*\s*\(/.test(body)) throw new Error("上下文测试方法缺少断言");
    for (const ref of refs) {
      const name = path.basename(ref, ".java");
      if (!new RegExp(`\\bgetBean\\s*\\(\\s*${escape(name)}\\.class`).test(body) || new RegExp(`@(?:[\\w.]+\\.)?(?:MockBean|MockitoBean)[^;]*\\b${escape(name)}\\b`).test(source)) throw new Error(`执行的测试须获取并断言真实Bean，不能mock替换：${name}`);
    }
  } else {
    if (!execution.argv?.some(arg => /^-Dmaven\.repo\.local=.+/.test(arg)) || execution.argv.some(arg => /^(?:install|deploy)$/.test(arg))) throw new Error("须用独立Maven仓库从私服解析依赖后构建；先install/deploy会掩盖依赖缺失");
    const consoleRef = execution.artifacts?.console;
    if (!consoleRef || consoleRef.sha256 !== hashFile(resolveWithin(root, consoleRef.path))) throw new Error("缺少本轮构建日志指纹");
    const log = read(root, consoleRef.path, checked);
    if (!/\bBUILD SUCCESS\b/.test(log) || /BUILD FAILURE|Tests (?:are )?skipped/.test(log) || !/Downloaded from [^\r\n]+\.(?:jar|pom)\b/.test(log)) throw new Error("日志未证明成功构建及从仓库下载制品");
    if (!record.consumerPomRef || !Array.isArray(record.requiredArtifacts) || !record.requiredArtifacts.length || record.requiredArtifacts.length > 100) throw new Error("须明确实际消费端POM与1~100个受影响制品坐标/指纹，任意依赖下载不算验证");
    read(root, record.consumerPomRef, checked);
    if (execution.inputs[record.consumerPomRef] !== hashFile(resolveWithin(root, record.consumerPomRef))) throw new Error("消费端POM未绑定本轮构建");
    const deps = require("./supply-chain").parsePom(root, resolveWithin(root, record.consumerPomRef)).dependencies;
    const parent = projectCoordinates(read(root, record.consumerPomRef, checked), options, true);
    if (Object.values(parent).every(Boolean)) deps.push({ coordinate: `${parent.groupId}:${parent.artifactId}`, version: parent.version, type: "pom" });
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
    for (const artifact of record.requiredArtifacts) {
      const parts = String(artifact.coordinate || "").split(":");
      if (parts.length !== 3 || parts.some(part => !/^[\w.-]+$/.test(part))) throw new Error("依赖须为可确定的groupId:artifactId:version");
      const [group, name, version] = parts;
      const type = artifact.type || "jar";
      if (!["jar", "pom"].includes(type) || !deps.some(dep => dep.coordinate === `${group}:${name}` && dep.version === version && dep.type === type)) throw new Error(`消费端POM未解析到目标依赖：${artifact.coordinate}`);
      const suffix = `/${group.replace(/\./g, "/")}/${name}/${version}/${name}-${version}.${type}`;
      if (!log.split(/\r?\n/).some(line => /^.*Downloaded from /.test(line) && line.includes(suffix))) throw new Error(`缺少受影响JAR下载记录：${artifact.coordinate}`);
      const jar = resolveWithin(root, artifact.path);
      const stat = fs.lstatSync(jar);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024 * 1024 || stat.size < 4 || hashFile(jar) !== artifact.sha256) throw new Error("受影响JAR缺失、越界或指纹不一致");
      checked.add(artifact.path);
    }
  }
}
function verifyDdl(root, proof, refs, checked, options) {
  const ddl = proof.ddl;
  if (!ddl?.sourceRef || !ddl.releaseNoteRef || !Array.isArray(ddl.environments) || !ddl.environments.length || ddl.environments.length > 20 || !Array.isArray(ddl.migrationRefs) || !ddl.migrationRefs.length || ddl.migrationRefs.length > 100) throw new Error("DDL缺少环境事实来源、发布说明、有界迁移清单或逐环境快照；Flyway文件存在不代表已执行");
  const source = read(root, ddl.sourceRef, checked);
  const note = read(root, ddl.releaseNoteRef, checked);
  for (const ref of [ddl.sourceRef, ddl.releaseNoteRef]) if (proof.inputs[ref] !== hashFile(resolveWithin(root, ref))) throw new Error(`环境事实/发布说明指纹已变化：${ref}`);
  const now = options.now === undefined ? Date.now() : Number(options.now);
  const names = new Set();
  const migrations = ddl.migrationRefs.map(rel => {
    const text = read(root, rel, checked);
    if (proof.inputs[rel] !== hashFile(resolveWithin(root, rel)) || !note.includes(rel)) throw new Error(`发布说明缺迁移路径或指纹已变化：${rel}`);
    return text.replace(/\/\*[\s\S]*?\*\/|--[^\n]*/g, "");
  }).join("\n");
  if (refs.filter(rel => rel.endsWith(".sql")).some(rel => !ddl.migrationRefs.includes(rel))) throw new Error("本次DDL未全部登记");
  const identifier = '(?:[A-Za-z_][\\w$]*|"[A-Za-z_][\\w$]*"|`[A-Za-z_][\\w$]*`)';
  const pattern = new RegExp(`^ALTER\\s+TABLE\\s+(${identifier}(?:\\.${identifier})?)\\s+ADD\\s+(?:COLUMN\\s+)?(${identifier})\\s+([A-Za-z]+(?:\\s*\\(\\s*\\d+(?:\\s*,\\s*\\d+)?\\s*\\))?)(\\s+(?:NOT\\s+NULL|NULL))?\\s*$`, "i");
  const statements = migrations.split(";").map(text => text.trim()).filter(Boolean);
  const columns = statements.map(sql => {
    const match = pattern.exec(sql);
    if (!match) throw new Error("此迁移包含工具未完整理解的DDL/其他语句，请走既有db drift/结构审查并补充人工验收，不能自动宣称通过");
    return { table: match[1].replace(/["`]/g, "").toLowerCase(), column: match[2].replace(/["`]/g, "").toLowerCase(), type: match[3].replace(/\s+/g, "").toUpperCase(), nullable: !/NOT\s+NULL/i.test(match[4] || "") };
  });
  if (!columns.length) throw new Error("没有可核对的迁移语句");
  for (const env of ddl.environments) {
    if (!env?.name || names.has(env.name) || !["manual", "flyway"].includes(env.mode) || !source.includes(env.name) || !note.includes(env.name)) throw new Error("环境名称重复、模式未知或与项目说明/发布说明未对应");
    names.add(env.name);
    if (proof.inputs[env.snapshotRef] !== hashFile(resolveWithin(root, env.snapshotRef))) throw new Error(`快照指纹不一致：${env.name}`);
    const raw = JSON.parse(read(root, env.snapshotRef, checked));
    const at = Date.parse(raw.exportedAt);
    if (raw.environment !== env.name || !Number.isFinite(at) || at > now + 60000 || now - at > 86400000) throw new Error(`快照环境不匹配、过期或缺时间：${env.name}`);
    const snapshot = require("./db-drift").loadSnapshot(resolveWithin(root, env.snapshotRef));
    for (const { table, column, type, nullable } of columns) {
      const actual = snapshot.tables.get(table)?.fields.find(field => field.key === column);
      if (!actual) throw new Error(`环境${env.name}缺少${table}.${column}`);
      if (String(actual.dbType || "").replace(/\s+/g, "").toUpperCase() !== type || actual.nullable !== nullable) throw new Error(`环境${env.name}的${table}.${column}类型/可空性不一致或缺少完整结构证据`);
    }
    if (env.mode === "manual" && !/manual|手动|人工/i.test(source)) throw new Error("手动DDL模式未写入项目说明");
  }
  // The target list is an explicit project fact, not inferred from DEV success.
  const declared = /<!--\s*wl-ddl-environments:\s*([\w, -]+)\s*-->/.exec(source);
  if (!declared || declared[1].split(",").map(item => item.trim()).filter(Boolean).some(name => !names.has(name))) throw new Error("项目说明须声明完整目标环境：<!-- wl-ddl-environments: dev,sit -->；缺少任一环境不能完成");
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
module.exports = { EVIDENCE, checkOwnership, configPath, discoverChanges, inspectChangeReadiness, ownershipFingerprint };
