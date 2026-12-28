"use strict";

const fs = require("fs");
const path = require("path");
const { discoverWorkspace } = require("./workspace");
const { spawnSync } = require("child_process");
const installer = require("./installer");
const { STATE_REL, readStatePath } = require("./codegen");
const { detectBootstrapLayer, listConfigFiles, parseYamlKeyValue } = require("./config-layering");
const { validateGovernance } = require("./governance");
const { resolveProfile } = require("./contract");
const { readProfile, isAuditProfile } = require("./project-policy");
const { normalizeEnvironment, PROTECTED_ENVS } = require("./write-guard");

function commandVersion(command, args) {
  const windowsScript = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  const executable = windowsScript ? (process.env.ComSpec || "cmd.exe") : command;
  const commandArgs = windowsScript ? ["/d", "/s", "/c", command, ...args] : args;
  const result = spawnSync(executable, commandArgs, {
    encoding: "utf8",
    windowsHide: true,
  });
  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  return {
    ok: result.status === 0,
    output: output.split(/\r?\n/)[0] || (result.error && result.error.message) || "不可用",
    fullOutput: output,
  };
}

function commandLocation(command) {
  if (process.env.JAVA_HOME && (command === "java" || command === "javac")) {
    return path.join(process.env.JAVA_HOME, "bin", process.platform === "win32" ? `${command}.exe` : command);
  }
  const resolver = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(resolver, [command], { encoding: "utf8", windowsHide: true });
  return result.status === 0 ? (result.stdout || "").split(/\r?\n/).find(Boolean) || command : command;
}

function javaMajor(output) {
  const text = String(output || "");
  const match = text.match(/version\s+"(?:1\.)?(\d+)/i)
    || text.match(/\bjavac\s+(?:1\.)?(\d+)/i)
    || text.match(/\bjava\s+(?:1\.)?(\d+)/i)
    || text.match(/^(?:1\.)?(\d+)/);
  return match ? Number(match[1]) : null;
}

function includesAll(file, tokens) {
  if (!fs.existsSync(file)) return false;
  const content = fs.readFileSync(file, "utf8");
  return tokens.every((token) => content.includes(token));
}

function treeContains(root, tokens) {
  if (!fs.existsSync(root)) return false;
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    const stat = fs.statSync(current);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) {
        if (["target", ".git", "node_modules"].includes(entry)) continue;
        pending.push(path.join(current, entry));
      }
      continue;
    }
    if (!/\.(java|xml|ya?ml|properties)$/.test(current)) continue;
    const content = fs.readFileSync(current, "utf8");
    if (tokens.some((token) => content.includes(token))) return true;
  }
  return false;
}

function treeContainsAll(root, tokens) {
  return tokens.every((token) => treeContains(root, [token]));
}

function listEntities(srcRoot) {
  const entityRoot = path.join(srcRoot, "main", "java");
  if (!fs.existsSync(entityRoot)) return [];
  const entities = [];
  const stack = [entityRoot];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(absolute);
      else if (entry.isFile() && entry.name.endsWith(".java")) {
        const className = entry.name.slice(0, -5);
        try {
          const content = fs.readFileSync(absolute, "utf8");
          if (new RegExp(`class\\s+${className}\\b[\\s\\S]*extends\\s+CoreEntity`).test(content)) {
            entities.push(className);
          }
        } catch { /* ignore */ }
      }
    }
  }
  return entities;
}

function contractCoverage(root) {
  const stateFile = readStatePath(root);
  const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : null;
  const contracts = state && state.contracts ? Object.keys(state.contracts) : [];
  const srcRoot = path.join(root, "src");
  const entities = fs.existsSync(srcRoot) ? listEntities(srcRoot) : [];
  if (entities.length === 0) return { ok: true, detail: "无 CoreEntity 子类（新工程或已迁移）", missing: [] };
  if (contracts.length === 0) {
    return { ok: true, detail: `${entities.length} 个 Entity，无 codegen 契约（手工编码模式）`, missing: entities };
  }
  const contractIds = new Set(contracts);
  const entityToContract = (name) => {
    const lower = name.toLowerCase();
    return contracts.find((id) => {
      const tail = id.split("-").slice(1).join("-");
      return id === lower || tail === lower || lower.endsWith(tail);
    });
  };
  const missing = entities.filter((name) => !entityToContract(name));
  if (missing.length === 0) return { ok: true, detail: `${entities.length} 个 Entity 全部覆盖契约`, missing: [] };
  return { ok: true, detail: `${entities.length} 个 Entity，${missing.length} 个无对应契约（建议补 wl-contract.json）`, missing };
}

function readBootstrapProfile(root) {
  const bootstrap = detectBootstrapLayer(root);
  if (!bootstrap) return null;
  const runtimeProfile = normalizeEnvironment(
    process.env.WL_PROJECT_ENV
      || process.env.PROFILES_ACTIVE
      || process.env.SPRING_PROFILES_ACTIVE,
  );
  return {
    file: path.join(root, bootstrap.file),
    profile: bootstrap.profile || (VALID_PROFILES.has(runtimeProfile) ? runtimeProfile : null),
    profileRaw: bootstrap.profileRaw,
    profileDeclared: bootstrap.profileDeclared,
  };
}

function detectDbClusterFromDatasource(root, profile) {
  const bootstrap = detectBootstrapLayer(root);
  for (const dataId of (bootstrap && bootstrap.datasourceDataIds) || []) {
    const placeholderDefault = (dataId.match(/\$\{DB_CLUSTER:([^}]+)\}/) || [])[1];
    if (["cx", "non_cx", "pt"].includes(placeholderDefault)) return placeholderDefault;
    const literalCluster = dataId.match(/^datasource-(?:[^-$]+-)?(cx|non_cx|pt)-/i);
    if (literalCluster) return literalCluster[1].toLowerCase();
  }
  const candidates = listConfigFiles(root).filter((file) => {
    if (!/^datasource-.*\.ya?ml$/i.test(file.name)) return false;
    return !profile || new RegExp(`-${profile}\\.ya?ml$`, "i").test(file.name);
  });
  for (const candidate of candidates) {
    try {
      const content = fs.readFileSync(candidate.abs, "utf8");
      if (/-non_cx[-.]/i.test(candidate.rel) || /url:.*non_cxdb/i.test(content)) return "non_cx";
      if (/-cx[-.]/i.test(candidate.rel) || /url:.*(?:hx_)?cxdb/i.test(content)) return "cx";
      if (/-pt[-.]/i.test(candidate.rel) || /url:.*(?:hx_)?ptdb/i.test(content)) return "pt";
    } catch { /* ignore */ }
  }
  return null;
}

const VALID_PROFILES = new Set(["dev", "sit", "uat", "pre", "prod"]);

function checkEnvironment(root, add) {
  const bootstrap = readBootstrapProfile(root);
  if (!bootstrap) {
    add("env-bootstrap", false, "缺 bootstrap.yml / profiles.active", "创建 src/main/resources/bootstrap.yml，按 standards/24 §3.1 配置");
    add("env-config", false, "环境配置未识别", "按 standards/24 配置 profile");
    return;
  }
  const profile = bootstrap.profile;
  if (!profile && bootstrap.profileDeclared && /\$\{(?:PROFILES_ACTIVE|SPRING_PROFILES_ACTIVE)\}/.test(bootstrap.profileRaw || "")) {
    add("env-bootstrap", true, `bootstrap.yml profile 由运行环境显式注入（${bootstrap.profileRaw}）`);
    add("env-config", true, "未在当前进程指定 profile；启动时必须显式设置 PROFILES_ACTIVE");
    const dynamicDbCluster = detectDbClusterFromDatasource(root, null);
    if (dynamicDbCluster) add("env-dbcluster", true, `dbCluster=${dynamicDbCluster}（bootstrap datasource dataId 识别）`);
    else add("env-dbcluster", false, "datasource dataId 未识别 dbCluster", "使用 ${DB_CLUSTER:<cx|non_cx|pt>} 或集群化 dataId");
    return;
  }
  add("env-bootstrap", true, `bootstrap.yml profile=${profile}`);
  if (!VALID_PROFILES.has(profile)) {
    add("env-config", false, `profile=${profile} 不在白名单 dev/sit/uat/pre/prod`, "修正 spring.profiles.active");
    return;
  }
  const env = normalizeEnvironment(process.env.WL_PROJECT_ENV || profile);
  if (process.env.WL_ALLOW_PRODUCTION_WRITES === "true") {
    add("env-config", false, "已设置废弃的 WL_ALLOW_PRODUCTION_WRITES；该变量不会再放行写入", "移除该变量；需要时只对评审过的单次命令显式授权");
  } else if (PROTECTED_ENVS.has(env)) {
    add("env-config", true, `profile=${profile}（受保护环境工程 apply 已阻断）`);
  } else {
    add("env-config", true, `profile=${profile}`);
  }
  const dbCluster = detectDbClusterFromDatasource(root, profile);
  if (dbCluster) add("env-dbcluster", true, `dbCluster=${dbCluster}（datasource profile 识别）`);
  else add("env-dbcluster", false, "datasource profile 未识别 dbCluster", "datasource dataId 命名加 -cx/-non_cx/-pt 后缀");
}

function listPomJavaTargets(root) {
  const targets = [];
  const pending = [root];
  while (pending.length) {
    const current = pending.pop();
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (["target", ".git", "node_modules"].includes(entry.name)) continue;
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      else if (entry.isFile() && entry.name === "pom.xml") {
        const content = fs.readFileSync(absolute, "utf8");
        const values = [];
        const regex = /<(?:maven\.compiler\.(?:source|target|release)|java\.version)>\s*(\d+(?:\.\d+)?)\s*<\/[^>]+>/g;
        let match;
        while ((match = regex.exec(content)) !== null) {
          values.push(Number(match[1] === "1.8" ? 8 : match[1]));
        }
        if (values.length) {
          const relative = normalizePath(path.relative(root, absolute));
          targets.push({
            file: relative,
            values: [...new Set(values)],
            isolatedRunner: /(?:^|\/)db\/flyway-runner\/pom\.xml$/.test(relative),
          });
        }
      }
    }
  }
  return targets;
}

function detectIdeaJavaTargets(root) {
  const files = [path.join(root, ".idea", "compiler.xml"), path.join(root, ".idea", "misc.xml")];
  const values = [];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, "utf8");
    const regexes = [
      /(?:target|target-bytecode)="(?:1\.)?(\d+)"/gi,
      /languageLevel="JDK_(?:1_)?(\d+)"/gi,
    ];
    for (const regex of regexes) {
      let match;
      while ((match = regex.exec(content)) !== null) values.push(Number(match[1]));
    }
  }
  return [...new Set(values)];
}

function normalizePath(value) {
  return value.replace(/\\/g, "/");
}

function detectRuntimeSoftDelete(root) {
  const active = new Set();
  const deleted = new Set();
  const evidence = [];
  let unresolved = false;
  for (const file of listConfigFiles(root)) {
    let content;
    try { content = fs.readFileSync(file.abs, "utf8"); }
    catch { unresolved = true; evidence.push(file.rel); continue; }
    for (const entry of parseYamlKeyValue(content)) {
      const key = entry.key.split(".").pop().replace(/-/g, "").toLowerCase();
      if (key !== "logicnotdeletevalue" && key !== "logicdeletevalue") continue;
      evidence.push(`${file.rel}:${entry.line}`);
      if (/^-?\d+$/.test(entry.value) && Number.isSafeInteger(Number(entry.value))) {
        (key === "logicnotdeletevalue" ? active : deleted).add(Number(entry.value));
      } else unresolved = true;
    }
  }
  return {
    activeValue: active.size === 1 ? [...active][0] : null,
    deletedValue: deleted.size === 1 ? [...deleted][0] : null,
    conflict: active.size > 1 || deleted.size > 1, unresolved, evidence,
  };
}

function checkGovernance(root, profile, add, policyRoot = root) {
  if (root !== policyRoot) {
    const { loadConfig } = require("./be-rules");
    const parent = loadConfig(policyRoot);
    const child = loadConfig(root, parent);
    const errors = [...parent.diagnostics, ...child.diagnostics];
    if (errors.length) {
      add("governance-rules", false, errors.map(row => row.message).join("；"), "修正项目或模块配置后重新检查");
      return;
    }
    profile = { ...profile, softDelete: child.softDelete };
  }
  const validation = validateGovernance(profile);
  add(
    "governance-profile",
    validation.ok,
    validation.ok
      ? `软删除 ${validation.governance.softDelete.activeValue}/${validation.governance.softDelete.deletedValue}，审计时间 ${validation.governance.auditTime.mysqlType}`
      : validation.errors.join("；"),
    "修正当前 profile 的 softDelete/auditTime 治理契约",
  );
  if (!validation.ok) return;

  const expected = validation.governance.softDelete;
  const { readRules, effectiveDeletePolicy } = require("./project-policy");
  try {
    effectiveDeletePolicy(expected, readRules(root));
    add("governance-rules", true, `当前工程扫描使用 ${expected.column}，有效 ${expected.activeValue}，删除 ${expected.deletedValue}`);
  } catch (error) {
    add("governance-rules", false, error.message, "统一到 profile.local.json，移除 rules.local.json 中冲突的 softDelete");
  }

  const runtime = detectRuntimeSoftDelete(root);
  if (runtime.conflict || runtime.unresolved) {
    add("governance-runtime", false,
      `MyBatis-Plus 软删除值${runtime.conflict ? "存在冲突" : "无法从本地静态确认"}（${runtime.evidence.slice(0, 6).join(", ")}）`,
      "按目标环境核对实际生效值，保留配置证据");
    return;
  }
  if (runtime.activeValue === null && runtime.deletedValue === null) {
    add(
      "governance-runtime",
      true,
      "本地未发现 MyBatis-Plus 软删除运行值；若由 Nacos 下发，联调前须保留配置证据",
      "在 Nacos/运行时确认 logic-not-delete-value 与 logic-delete-value",
    );
    return;
  }
  const runtimeMatches = runtime.activeValue === expected.activeValue
    && runtime.deletedValue === expected.deletedValue;
  add(
    "governance-runtime",
    runtimeMatches,
    runtimeMatches
      ? `MyBatis-Plus 运行值与 profile 一致（${runtime.evidence.join(", ")}）`
      : `MyBatis-Plus 运行值 ${runtime.activeValue}/${runtime.deletedValue} 与 profile ${expected.activeValue}/${expected.deletedValue} 不一致`,
    "核对 MyBatis-Plus 和项目生效的软删除口径",
  );
}

function checkPlatformTemplates(root, policyRoot, pom, add) {
  add(
    "quality-config",
    [
      ["checkstyle", "checkstyle.xml"],
      ["pmd", "pmd-ruleset.xml"],
      ["spotbugs", "spotbugs-exclude.xml"],
      ["jacoco", "README.md"],
      ["maven-snippets", "quality-profile.xml"],
    ].every((parts) => fs.existsSync(path.join(policyRoot, ".github", "java-quality", ...parts))),
    "J1~J5/J8 配置",
    "运行 wl-skills-bd update",
  );
  add(
    "maven-gates",
    includesAll(pom, ["maven-checkstyle-plugin", "maven-pmd-plugin", "spotbugs-maven-plugin", "spotless-maven-plugin", "jacoco-maven-plugin"]),
    "Checkstyle/PMD7/SpotBugs/Spotless/JaCoCo",
    "接入 java-quality/maven-snippets/quality-profile.xml",
  );
  add(
    "archunit",
    fs.existsSync(pom) && includesAll(pom, ["archunit-junit5"]) && treeContains(path.join(root, "src", "test"), ["class LayerRulesTest"]),
    "ArchUnit 依赖与 LayerRulesTest",
    "接入 ArchUnit 并复制、渲染 LayerRulesTest",
  );
}

function runDoctorSingle(projectRootInput, options = {}) {
  const root = path.resolve(projectRootInput);
  const policyRoot = path.resolve(options.workspaceRoot || root);
  const pom = path.join(root, "pom.xml");
  const checks = [];
  const add = (id, ok, detail, fix) => checks.push({ id, ok, detail, fix });
  const install = installer.check(policyRoot);
  add("installation", install.ok, install.ok ? `manifest v${install.version}` : "未安装或文件漂移", "运行 init/update 并处理冲突");
  add("maven-project", fs.existsSync(pom), "pom.xml", "在 Maven 工程根目录执行");
  const configFile = path.join(policyRoot, ".wl-skills-bd", "config.json");
  let profile = null;
  let profileError = null;
  if (fs.existsSync(configFile)) {
    try {
      const selected = readProfile(policyRoot).profile;
      profile = isAuditProfile(selected) ? selected : resolveProfile(selected.id, policyRoot).profile;
    } catch (error) {
      profile = null;
      profileError = error.message;
    }
  }
  const localProfile = fs.existsSync(path.join(policyRoot, ".wl-skills-bd", "profile.local.json"));
  add(
    "profile",
    Boolean(profile && profile.status === "supported"),
    profile ? `${profile.id} (${profile.status}${localProfile ? " + local override" : ""})` : `profile 缺失或损坏${profileError ? `：${profileError}` : ""}`,
    isAuditProfile(profile)
      ? "已识别仅审计预设，生成检查不适用。按实际项目约定核对权限、接口与构建证据。"
      : "运行 update 并选择 supported profile；项目差异写 profile.local.json",
  );
  if (profile) checkGovernance(root, profile, add, policyRoot);
  const java = commandVersion("java", ["-version"]);
  const javac = commandVersion("javac", ["-version"]);
  const maven = commandVersion(process.platform === "win32" ? "mvn.cmd" : "mvn", ["-version"]);
  const currentJavaMajor = javaMajor(java.fullOutput);
  const currentJavacMajor = javaMajor(javac.fullOutput);
  const requiredJava = (profile && Number(profile.java)) || 8;
  add("java", java.ok && currentJavaMajor === requiredJava, `${java.output}；major=${currentJavaMajor || "unknown"}；path=${commandLocation("java")}`, `安装并激活 profile 要求的 Java ${requiredJava}`);
  add("javac", javac.ok && currentJavacMajor === requiredJava, `${javac.output}；major=${currentJavacMajor || "unknown"}；path=${commandLocation("javac")}`, `让 javac 与 java 使用同一 JDK ${requiredJava}，不要只切换运行时 java`);
  const pomTargets = listPomJavaTargets(root);
  const mismatchedPomTargets = requiredJava
    ? pomTargets.filter((entry) => !entry.isolatedRunner && entry.values.some((value) => value !== requiredJava))
    : [];
  add(
    "maven-java-target",
    mismatchedPomTargets.length === 0,
    pomTargets.length
      ? pomTargets.map((entry) => `${entry.file}=${entry.values.join("/")}${entry.isolatedRunner ? " (isolated runner)" : ""}`).join(", ")
      : "pom 未显式覆盖 Java target（继承父 POM）",
    `所有模块保持 Java ${requiredJava || 8}；独立迁移 runner 必须物理隔离，不得改变业务模块 target`,
  );
  const ideaTargets = detectIdeaJavaTargets(root);
  const ideaMismatch = requiredJava && ideaTargets.some((value) => value !== requiredJava);
  add(
    "idea-java-target",
    !ideaMismatch,
    ideaTargets.length ? `IntelliJ target=${ideaTargets.join("/")}` : "未发现项目级 IntelliJ target 覆盖",
    `在 Project Structure、Java Compiler 与 Maven importer 中统一使用 JDK ${requiredJava || 8}，删除错误的 target bytecode 覆盖后重新导入 Maven`,
  );
  const wrapper = fs.existsSync(path.join(root, process.platform === "win32" ? "mvnw.cmd" : "mvnw"))
    || fs.existsSync(path.join(policyRoot, process.platform === "win32" ? "mvnw.cmd" : "mvnw"));
  const mavenJavaVersion = (maven.fullOutput.match(/Java version:\s*([^\s]+)/i) || [])[1] || null;
  const mavenJavaHome = (maven.fullOutput.match(/Java home:\s*(.+)/i) || maven.fullOutput.match(/runtime:\s*([^\s,]+)/i) || [])[1] || null;
  const mavenMajor = mavenJavaVersion ? javaMajor(mavenJavaVersion) : null;
  add("maven", maven.ok || wrapper, maven.ok ? `${maven.output}${mavenMajor ? `；Java major=${mavenMajor}` : ""}${mavenJavaHome ? `；Java home=${mavenJavaHome.trim()}` : ""}` : (wrapper ? "Maven Wrapper" : maven.output), "安装 Maven 3.6.3+ 或提交 Maven Wrapper");
  if (maven.ok && mavenMajor !== null) {
    add("maven-java", mavenMajor === requiredJava, `Maven 实际使用 Java ${mavenMajor}${mavenJavaHome ? `（${mavenJavaHome.trim()}）` : ""}`, `修正 JAVA_HOME/Maven toolchain，使 Maven 使用 Java ${requiredJava}`);
  }
  const externalAudit = isAuditProfile(profile) && !profile.jh4jCloud;
  const audit = require("./audit-context").auditContext(policyRoot, profile);
  if (audit) {
    for (const [key, fact] of Object.entries(audit.facts)) {
      add("audit-" + key, fact.status === "consistent",
        `${key} 预设 ${fact.declared}，POM ${fact.observed || "未确认"}（${audit.inputs.filter(p => p.endsWith("pom.xml")).join("、")}）`,
        "按项目真实构建核对版本与预设，保留静态结果，不自动修改 POM");
    }
    if (audit.envelope) add("audit-envelope", audit.envelope.status === "consistent",
      `响应声明 ${audit.envelope.status}，${audit.envelope.conflicts?.join("、") || "contracts/system"}`,
      "对照预设成功码和分页路径与机器契约，另验运行响应");
    checks.push({ id: "audit-contract", ok: false, status: "unverified", detail: audit.summary,
      fix: "按项目检查和行为测试核对权限、响应与分页，保留原始 B1 记录" });
  }
  if (!externalAudit) checkPlatformTemplates(root, policyRoot, pom, add);
  const tenantInterceptor = treeContainsAll(root, ["TenantLineInnerInterceptor", "addInnerInterceptor"]);
  const explicitTenant = treeContainsAll(root, ["AuthUtil.getLoginCompanyId", "COMPANY_ID", "updateAtomic"]);
  add(
    "tenant",
    tenantInterceptor || explicitTenant,
    tenantInterceptor ? "TenantLineInnerInterceptor 已注册" : (explicitTenant ? "显式租户读写 + 原子更新证据" : "缺少可验证的租户读写链"),
    externalAudit ? "按项目约定验证租户拦截或显式读写条件" : "注册 TenantLineInnerInterceptor，或使用 AuthUtil + Mapper XML COMPANY_ID + updateAtomic 显式模式",
  );
  const optimistic = treeContainsAll(root, ["OptimisticLockerInnerInterceptor", "addInnerInterceptor"])
    || treeContainsAll(root, ["REVISION = REVISION + 1", "expectedRevision", "updateAtomic"]);
  add("optimistic-write", optimistic, optimistic ? "乐观锁拦截器或显式原子版本写已接入" : "未验证乐观锁写链", "注册 OptimisticLockerInnerInterceptor，或使用 REVISION 原子条件更新");
  const blockAttack = treeContainsAll(root, ["BlockAttackInnerInterceptor", "addInnerInterceptor"]);
  add("block-attack", blockAttack, blockAttack ? "BlockAttackInnerInterceptor 已注册" : "未验证 MyBatis-Plus 全表更新/删除拦截器", "在 MybatisPlusInterceptor 中注册 BlockAttackInnerInterceptor，作为 B18 运行时第二道防线");
  if (!externalAudit) {
    const coverage = contractCoverage(root);
    add("contract-coverage", coverage.ok, coverage.detail, "为新增 Entity 补 wl-contract.json 并 codegen apply，避免手工编码漂移");
  }
  checkEnvironment(root, add);
  return { ok: checks.every((item) => item.ok), root, checks, ...(externalAudit ? { auditOnly: true, audit } : {}) };
}

function runDoctor(projectRootInput, options = {}) {
  const root = path.resolve(projectRootInput);
  if (options.workspace !== false) {
    const workspace = discoverWorkspace(root);
    if (workspace.enabled) {
      const modules = workspace.modules.map((module) => ({
        id: module.id,
        rel: module.rel,
        result: runDoctorSingle(module.root, { workspaceRoot: root }),
      }));
      const checks = modules.flatMap((module) => module.result.checks.map((check) => ({
        ...check,
        id: `${module.id}:${check.id}`,
        checkId: check.id,
        module: module.id,
      })));
      return {
        ok: checks.every((item) => item.ok),
        root,
        workspace: true,
        checks,
        modules: modules.map((module) => ({
          id: module.id,
          root: module.rel,
          ok: module.result.ok,
          checks: module.result.checks,
        })),
      };
    }
  }
  return runDoctorSingle(root, options);
}

module.exports = {
  checkEnvironment,
  checkGovernance,
  contractCoverage,
  detectDbClusterFromDatasource,
  detectRuntimeSoftDelete,
  detectIdeaJavaTargets,
  listPomJavaTargets,
  listEntities,
  readBootstrapProfile,
  runDoctor,
  runDoctorSingle,
};
