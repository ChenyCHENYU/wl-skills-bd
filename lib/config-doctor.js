"use strict";

const path = require("path");
const fs = require("fs");
const {
  detectBootstrapLayer, detectK8sManifests, detectPort,
  extractK8sConfigMapFields, listConfigFiles, scanPlaintextSecrets,
  checkPortRange, parseYamlKeyValue,
} = require("./config-layering");
const { readMatrix, getCustomerConfig } = require("./env-matrix");
const { normalizeEnvironment, recognizedEnvironments, PROTECTED_ENVS } = require("./write-guard");
const { discoverWorkspace } = require("./workspace");

const VALID_PROFILES = new Set(["dev", "sit", "uat", "pre", "prod"]);

const SECURITY_CONFIG_RULES = Object.freeze([
  {
    key: "spring.main.allow-bean-definition-overriding",
    unsafe: (value) => /^true$/iu.test(value),
    message: "禁止开启 Bean 定义覆盖；重复 Bean 应在装配阶段显式失败",
  },
  {
    key: "management.endpoints.web.exposure.include",
    unsafe: (value) => value.split(",").map((item) => item.trim()).includes("*"),
    message: "Actuator 不得暴露全部端点；使用 health,info,prometheus 等最小白名单",
  },
  {
    key: "management.endpoint.env.show-values",
    unsafe: (value) => /^always$/iu.test(value),
    message: "env 端点不得无条件展示配置值",
  },
  {
    key: "management.endpoint.configprops.show-values",
    unsafe: (value) => /^always$/iu.test(value),
    message: "configprops 端点不得无条件展示配置值",
  },
  {
    key: "server.error.include-stacktrace",
    unsafe: (value) => /^always$/iu.test(value),
    message: "响应不得无条件包含异常堆栈",
  },
  {
    key: "server.error.include-binding-errors",
    unsafe: (value) => /^always$/iu.test(value),
    message: "响应不得无条件包含绑定错误内部细节",
  },
]);

function scanSecurityConfig(files) {
  const issues = [];
  for (const file of files) {
    const content = readFileSyncSafe(file.abs);
    if (!content) continue;
    for (const entry of parseYamlKeyValue(content)) {
      const rule = SECURITY_CONFIG_RULES.find((candidate) => candidate.key === entry.path.toLowerCase());
      if (!rule || !rule.unsafe(String(entry.value).trim())) continue;
      issues.push({ file: file.rel, line: entry.line, key: entry.path, value: entry.value, message: rule.message });
    }
  }
  return issues;
}

function runConfigDoctorSingle(root, options = {}) {
  const checks = [];
  const add = (id, ok, detail, fix, severity) => checks.push({ id, ok, detail, fix, severity: severity || (ok ? "info" : "error") });

  // L0 config-skeleton：bootstrap.yml 存在
  const bootstrap = detectBootstrapLayer(root);
  if (!bootstrap) {
    add("config-skeleton", false, "缺 src/main/resources/bootstrap.yml", "运行 wl-skills-bd config init 生成标准骨架", "error");
    add("config-profile", false, "profile 未识别", "创建 bootstrap.yml 后重试", "error");
    add("config-nacos", false, "nacos 配置未识别", "创建 bootstrap.yml 后重试", "error");
  } else {
    add("config-skeleton", true, `bootstrap.yml 存在：${bootstrap.file}`);
    if (bootstrap.profile) {
      add("config-profile", true, bootstrap.profileRaw?.includes("${") ? `配置默认profile=${bootstrap.profile}；实际注入环境另行核对` : `profile=${bootstrap.profile}`);
      if (!VALID_PROFILES.has(bootstrap.profile)) {
        add("config-profile", false, `profile=${bootstrap.profile} 不在白名单 dev/sit/uat/pre/prod`, "修正 spring.profiles.active");
      }
    } else if (bootstrap.profileDeclared && /\$\{(?:PROFILES_ACTIVE|SPRING_PROFILES_ACTIVE)\}/.test(bootstrap.profileRaw || "")) {
      add("config-profile", true, `profile 由运行环境显式注入（${bootstrap.profileRaw}）`);
    } else {
      add("config-profile", false, "bootstrap.yml 缺 profiles.active", "补 profiles.active 声明");
    }
    if (bootstrap.nacosAddr && bootstrap.namespace && bootstrap.group) {
      add("config-nacos", true, `nacos: ${bootstrap.nacosAddr} | ns=${bootstrap.namespace} | group=${bootstrap.group} | sharedConfigs=${bootstrap.sharedConfigs ? "有" : "缺"}`);
      if (!bootstrap.sharedConfigs) {
        add("config-nacos", false, "bootstrap.yml 未声明 shared-configs（datasource/redis dataId）", "补 shared-configs 拉取动态配置");
      }
      const datasourceIds = bootstrap.datasourceDataIds || [];
      const datasourcePatternOk = datasourceIds.length === 1
        && datasourceIds[0].includes("${DB_CLUSTER")
        && datasourceIds[0].includes("${spring.profiles.active}");
      add(
        "config-datasource-dataid",
        datasourcePatternOk,
        datasourceIds.length ? `datasource dataId=${datasourceIds.join(", ")}` : "未声明 datasource dataId",
        "使用 datasource-${DATASOURCE:mysql}-${DB_CLUSTER:<cx|non_cx|pt>}-${spring.profiles.active}.yml，避免跨业务库误连",
      );
    } else {
      add("config-nacos", false, `nacos 配置不完整：addr=${bootstrap.nacosAddr || "?"} ns=${bootstrap.namespace || "?"} group=${bootstrap.group || "?"}`, "补全 nacos.config 的 server-addr/namespace/group");
    }
  }

  // L0 config-secret：明文密码扫描
  const configFiles = listConfigFiles(root);
  const secretIssues = scanPlaintextSecrets(configFiles);
  if (secretIssues.length === 0) {
    add("config-secret", true, `扫描 ${configFiles.length} 个配置文件，无明文敏感信息`);
  } else {
    const details = secretIssues.slice(0, 5).map((s) => `${s.file}:${s.line} ${s.key}`).join("; ");
    add("config-secret", false, `${secretIssues.length} 处明文敏感信息：${details}${secretIssues.length > 5 ? " ..." : ""}`, "运行 wl-skills-bd config fix 自动改为 ${VAR} 占位符");
  }

  const securityIssues = scanSecurityConfig(configFiles);
  if (securityIssues.length === 0) {
    add("config-security-posture", true, "Bean 覆盖、Actuator 暴露与错误详情配置符合最小暴露原则");
  } else {
    const details = securityIssues.slice(0, 5).map((item) => `${item.file}:${item.line} ${item.key}`).join("; ");
    add(
      "config-security-posture",
      false,
      `${securityIssues.length} 处高风险配置：${details}${securityIssues.length > 5 ? " ..." : ""}`,
      securityIssues.map((item) => `${item.key}: ${item.message}`).join("；"),
    );
  }

  // L1 config-placeholder：敏感字段占位符合规（与 config-secret 互补）
  if (bootstrap) {
    // bootstrap.yml 的 password 默认值检查（如 ${VAR:DO_NOT_COMMIT} 也是反例）
    const bootstrapContent = readFileSyncSafe(path.join(root, bootstrap.file));
    if (bootstrapContent) {
      const badDefault = bootstrapContent.match(/\$\{[A-Z_]+:[^}]*(JinG|password|secret|2025|admin)[^}]*\}/i);
      if (badDefault) {
        add("config-placeholder", false, `bootstrap.yml 占位符默认值疑似泄露敏感信息：${badDefault[0]}`, "移除默认值或改为 ${VAR} 无默认 / ${VAR:CHANGE_ME}");
      } else {
        add("config-placeholder", true, "占位符默认值合规");
      }
    }
  }

  // L2 env-matrix：矩阵存在 + current 客户有效
  const matrixResult = readMatrix(options.workspaceRoot || root);
  if (!matrixResult.ok) {
    if (matrixResult.reason === "not-found") {
      add("env-matrix", false, "缺 .wl-skills-bd/env-matrix.yml", "运行 wl-skills-bd config init 生成环境差异矩阵");
    } else {
      add("env-matrix", false, `env-matrix.yml 解析失败：${matrixResult.reason}`, (matrixResult.errors || []).map((e) => `${e.path}: ${e.message}`).join("; "));
    }
    add("env-completeness", false, "环境变量完整性无法校验（缺矩阵）", "先创建 env-matrix.yml");
    add("env-dbcluster", false, "dbCluster 无法校验（缺矩阵）", "先创建 env-matrix.yml");
    add("env-k8s-manifest", false, "K8s 校验跳过（缺矩阵）", "先创建 env-matrix.yml");
  } else {
    const { matrix } = matrixResult;
    add("env-matrix", true, `env-matrix.yml: current=${matrix.current}, ${Object.keys(matrix.customers).length} 个客户`);
    const literalProfile = bootstrap?.profileRaw && !bootstrap.profileRaw.includes("${") ? bootstrap.profile : null;
    const environmentSignals = [literalProfile, process.env.PROFILES_ACTIVE, process.env.SPRING_PROFILES_ACTIVE, process.env.WL_PROJECT_ENV].filter(value => value != null && value !== "");
    const environments = [...new Set(environmentSignals.flatMap(value => recognizedEnvironments(String(value))))];
    const probeEnvironment = environments.length === 1 && VALID_PROFILES.has(environments[0])
      && environmentSignals.every(value => recognizedEnvironments(String(value)).length === 1) ? environments[0] : null;
    // DEV is only a static matrix baseline. Never silently probe it when the
    // application's injected runtime environment is unknown or conflicting.
    const matrixEnvironment = probeEnvironment || bootstrap?.profile || "dev";
    const cfg = getCustomerConfig(matrix, matrix.current, matrixEnvironment);
    if (cfg) {
      const missing = [];
      if (!cfg.nacosHost) missing.push("NACOS_HOST");
      if (!cfg.nacosNamespace) missing.push("NACOS_*_NAMESPACE");
      if (!cfg.dbHost) missing.push(`DB_HOST (${matrix.current}.${matrixEnvironment})`);
      if (missing.length === 0) add("env-completeness", true, `客户 ${matrix.current} ${matrixEnvironment} 环境变量齐全${probeEnvironment ? "" : "（仅静态基线，运行环境未确认）"}`);
      else add("env-completeness", false, `缺：${missing.join(", ")}`, `在 env-matrix.yml 的 customers.${matrix.current} 补全对应环境`);

      // L4 db-cluster
      const clusterCheck = ["cx", "non_cx", "pt"].includes(cfg.dbCluster);
      add("env-dbcluster", clusterCheck, `dbCluster=${cfg.dbCluster}（${cfg.datasourceType}）`, clusterCheck ? "" : "dbCluster 只能 cx/non_cx/pt");
      if (bootstrap) {
        const datasourceId = (bootstrap.datasourceDataIds || [])[0] || "";
        const clusterDefault = (datasourceId.match(/\$\{DB_CLUSTER:([^}]+)\}/) || [])[1];
        const consistent = datasourceId.includes("${DB_CLUSTER")
          && (!clusterDefault || clusterDefault === cfg.dbCluster);
        add(
          "env-dbcluster-binding",
          consistent,
          consistent
            ? `bootstrap DB_CLUSTER${clusterDefault ? ` 默认=${clusterDefault}` : " 无默认"}，matrix=${cfg.dbCluster}`
            : `bootstrap datasource dataId 与 matrix dbCluster=${cfg.dbCluster} 不一致`,
          "统一 bootstrap datasource dataId 的 DB_CLUSTER 与 env-matrix datasource.cluster",
        );
      }

      // L5 k8s-manifest
      let manifests = [];
      try { manifests = detectK8sManifests(root); }
      catch (error) { add("env-k8s-scan", false, error.message, "核对清单权限/链接与扫描预算后重新检查"); }
      if (manifests.length === 0) {
        add("env-k8s-manifest", true, "无 K8s 部署清单（本地开发或未部署）");
      } else {
        let k8sOk = true;
        const k8sDetails = [];
        for (const m of manifests) {
          const fields = m.name.includes("ConfigMap") || m.content.includes("kind: ConfigMap") ? extractK8sConfigMapFields(m) : {};
          const profile = fields.PROFILES_ACTIVE;
          const ns = fields.NACOS_CONFIG_NAMESPACE;
          const dbCluster = fields.DB_CLUSTER;
          if (profile && !VALID_PROFILES.has(profile)) {
            k8sOk = false;
            k8sDetails.push(`${m.name}: PROFILES_ACTIVE=${profile} 不在白名单`);
          }
          if (ns && cfg.nacosNamespace && ns !== cfg.nacosNamespace) {
            k8sOk = false;
            k8sDetails.push(`${m.name}: NACOS_CONFIG_NAMESPACE=${ns} 与 env-matrix(${cfg.nacosNamespace}) 不一致`);
          }
          if (dbCluster && dbCluster !== cfg.dbCluster) {
            k8sOk = false;
            k8sDetails.push(`${m.name}: DB_CLUSTER=${dbCluster} 与 env-matrix(${cfg.dbCluster}) 不一致`);
          }
          if (/kind:\s*Deployment/i.test(m.content)) {
            const deploymentChecks = [
              [!/:latest["'\s]*$/im.test(m.content), "禁止 latest 镜像"],
              [/path:\s*\/actuator\/health\/readiness\b/.test(m.content), "缺独立 readinessProbe"],
              [/path:\s*\/actuator\/health\/liveness\b/.test(m.content), "缺独立 livenessProbe"],
              [/startupProbe\s*:/.test(m.content), "缺 startupProbe"],
              [/automountServiceAccountToken:\s*false/.test(m.content), "未关闭 ServiceAccount Token 自动挂载"],
              [/runAsNonRoot:\s*true/.test(m.content), "未启用 runAsNonRoot"],
              [/allowPrivilegeEscalation:\s*false/.test(m.content), "未禁止提权"],
              [/readOnlyRootFilesystem:\s*true/.test(m.content), "根文件系统未只读"],
              [/terminationGracePeriodSeconds:\s*[3-9]\d|terminationGracePeriodSeconds:\s*\d{3,}/.test(m.content), "优雅终止时间少于 30 秒"],
            ];
            for (const [passed, message] of deploymentChecks) {
              if (!passed) {
                k8sOk = false;
                k8sDetails.push(`${m.name}: ${message}`);
              }
            }
          }
        }
        add("env-k8s-manifest", k8sOk, `${manifests.length} 个 K8s 清单${k8sDetails.length ? "：" + k8sDetails.join("; ") : " 校验通过"}`, k8sOk ? "" : "同步 K8s ConfigMap 的 PROFILES_ACTIVE/NAMESPACE 与 env-matrix");
      }

      // L6 port-range
      const portInfo = detectPort(root);
      if (!portInfo) {
        add("env-port", true, "端口未识别（无 application.yml/K8s），跳过");
      } else {
        const rangeCheck = checkPortRange(matrix.module, portInfo.port, cfg.port);
        add("env-port", rangeCheck.ok, `${rangeCheck.detail}（${portInfo.file}: ${portInfo.raw}）`, rangeCheck.ok ? "" : "先核对现网端口，再同步 env-matrix 或 server.port；禁止盲改可用配置");
      }

      // L7 env-consistency：bootstrap profile = env-matrix current env = K8s PROFILES_ACTIVE
      const bootstrapProfile = probeEnvironment || bootstrap?.profile;
      const matrixCurrent = matrix.current;
      const k8sProfile = manifests.length > 0 ? (extractK8sConfigMapFields(manifests.find((m) => m.content.includes("ConfigMap")) || manifests[0]).PROFILES_ACTIVE) : null;
      if (bootstrapProfile && k8sProfile && bootstrapProfile !== k8sProfile) {
        add("env-consistency", false, `profile 不一致：bootstrap=${bootstrapProfile}, K8s=${k8sProfile}`, "三方对齐（bootstrap / env-matrix / K8s）");
      } else {
        add("env-consistency", true, `profile 一致性校验通过（bootstrap=${bootstrapProfile || "?"}, K8s=${k8sProfile || "?"}）`);
      }

      // L8 protected-write-guard（保留历史检查 id，避免现有报告消费者破坏）
      const env = normalizeEnvironment(process.env.WL_PROJECT_ENV || bootstrapProfile);
      if (process.env.WL_ALLOW_PRODUCTION_WRITES === "true") {
        add("env-production-guard", false, "已设置废弃的 WL_ALLOW_PRODUCTION_WRITES；该变量不会再放行写入", "移除该变量；需要时只对评审过的单次命令显式授权");
      } else if (PROTECTED_ENVS.has(env)) {
        add("env-production-guard", true, `受保护环境 ${env}（工程 apply 已阻断）`);
      } else {
        add("env-production-guard", true, `非受保护环境（${env || "unknown"}）`);
      }

      // 可选：连通性探测
      if (options.probe) {
        if (!probeEnvironment) add("probe-profile", false, "未确定唯一运行环境，未执行TCP探测", "显式提供一致的PROFILES_ACTIVE/SPRING_PROFILES_ACTIVE/WL_PROJECT_ENV；不能回退探测DEV");
        else {
          const probeResult = probeAllSync(cfg, options);
          for (const r of probeResult.results) {
            add(`probe-${r.kind}`, r.ok, `${r.label} ${r.host || ""}:${r.port || ""} ${r.ok ? `可达（${r.latencyMs}ms）` : "不可达：" + (r.reason || r.hint || "")}`, r.ok ? "" : (r.hint || `检查 ${r.host}:${r.port} 网络/服务`), r.ok ? "info" : "error");
          }
        }
      }
    }
  }

  return {
    ok: checks.every((c) => c.ok || c.severity !== "error"),
    root,
    checks,
    summary: {
      total: checks.length,
      ok: checks.filter((c) => c.ok).length,
      error: checks.filter((c) => !c.ok && c.severity === "error").length,
      warn: checks.filter((c) => !c.ok && c.severity === "warn").length,
    },
  };
}

function runConfigDoctor(rootInput, options = {}) {
  const root = path.resolve(rootInput);
  if (options.workspace !== false) {
    const workspace = discoverWorkspace(root);
    if (workspace.enabled) {
      const modules = workspace.modules.map((module) => ({
        id: module.id,
        rel: module.rel,
        result: runConfigDoctorSingle(module.root, { ...options, workspace: false, workspaceRoot: root }),
      }));
      const checks = modules.flatMap((module) => module.result.checks.map((check) => ({
        ...check,
        id: `${module.id}:${check.id}`,
        checkId: check.id,
        module: module.id,
      })));
      return {
        ok: checks.every((item) => item.ok || item.severity !== "error"),
        root,
        workspace: true,
        checks,
        modules: modules.map((module) => ({ id: module.id, root: module.rel, ...module.result.summary })),
        summary: {
          total: checks.length,
          ok: checks.filter((item) => item.ok).length,
          error: checks.filter((item) => !item.ok && item.severity === "error").length,
          warn: checks.filter((item) => !item.ok && item.severity === "warn").length,
        },
      };
    }
  }
  return runConfigDoctorSingle(root, options);
}

// Describe the actual configuration input boundary, not all application source.
// Content freshness remains in the existing checked/config snapshots; the list
// fingerprint additionally detects files appearing after a previous execution.
function inspectConfigInputs(rootInput) {
  const root = path.resolve(rootInput), files = new Set(), errors = [];
  let bytes = 0;
  const add = absolute => {
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    const file = require("./manifest").resolveWithin(root, relative);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error(`配置输入不是普通文件或超过2MiB：${relative}`);
    if (!files.has(relative)) { files.add(relative); bytes += stat.size; }
    if (files.size > 800 || bytes > 12 * 1024 * 1024) throw new Error("配置输入超过800文件/12MiB预算，请按模块收窄");
  };
  try {
    const workspace = discoverWorkspace(root);
    for (const relative of ["package.json", "pom.xml", ".wl-skills-bd/catalog.config.json", ".wl-skills-bd/env-matrix.yml", ".wl-skills-bd/env-matrix.yaml"]) {
      if (fs.existsSync(path.join(root, relative))) add(path.join(root, relative));
    }
    if (!workspace.ok && fs.existsSync(path.join(root, ".wl-skills-bd/catalog.config.json"))) throw new Error("声明的模块配置无效，配置检查范围未确定");
    for (const scope of workspace.enabled ? workspace.modules.map(module => module.root) : [root]) {
      for (const name of ["bootstrap.yml", "bootstrap.yaml", "application.yml", "application.yaml", "application.properties"]) {
        const direct = path.join(scope, "src/main/resources", name);
        if (fs.existsSync(direct)) add(direct);
      }
      for (const file of [...listConfigFiles(scope), ...detectK8sManifests(scope)]) add(file.abs);
    }
  } catch (error) { errors.push({ code: error.code || "CONFIG_INPUT_SCAN_INCOMPLETE", message: error.message }); }
  const sorted = [...files].sort();
  const fingerprint = require("./deterministic").hashJson({ files: sorted, errors,
    environment: [process.env.WL_PROJECT_ENV || null, process.env.WL_ALLOW_PRODUCTION_WRITES || null, process.env.PROFILES_ACTIVE || null, process.env.SPRING_PROFILES_ACTIVE || null] });
  return { files: sorted, errors, fingerprint };
}

function readFileSyncSafe(file) {
  try { return require("fs").readFileSync(file, "utf8"); } catch { return null; }
}

// Keep one TCP implementation. The child executes fixed code; config is argv data.
function probeAllSync(cfg, options = {}) {
  const { spawnSync } = require("child_process");
  const { DEFAULT_TIMEOUT_MS, validProbeTimeout } = require("./config-probe");
  const timeoutMs = options.probeTimeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.probeTimeoutMs;
  const selected = Object.fromEntries(["dbHost", "dbPort", "redisHost", "redisPort", "nacosHost", "nacosPort"].map(key => [key, cfg[key]]));
  if (!validProbeTimeout(timeoutMs)) return { ok: false, results: [{ kind: "input", label: "探测参数", ok: false, reason: "invalid-probe-input", hint: "超时须为1~30000ms；探测未执行" }] };
  const script = 'const [entry, config, options] = process.argv.slice(1); require(entry).probeAll(JSON.parse(config), JSON.parse(options)).then(result => process.stdout.write(JSON.stringify(result))).catch(error => { process.stderr.write(error.message); process.exitCode = 1; });';
  const result = spawnSync(process.execPath, ["-e", script, require.resolve("./config-probe"), JSON.stringify(selected), JSON.stringify({ timeoutMs })],
    { encoding: "utf8", timeout: timeoutMs * 3 + 2000, maxBuffer: 1024 * 1024, windowsHide: true });
  try {
    if (result.status !== 0) throw new Error("探测进程未正常结束");
    return JSON.parse(result.stdout);
  } catch {
    return { ok: false, results: [{ kind: "process", label: "探测进程", ok: false, reason: "probe-error", hint: "探测进程失败或超时，请核对地址与本机运行环境" }] };
  }
}

module.exports = { runConfigDoctor, runConfigDoctorSingle, inspectConfigInputs, probeAllSync, scanSecurityConfig };
