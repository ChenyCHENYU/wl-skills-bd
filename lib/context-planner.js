"use strict";

const fs = require("fs");
const path = require("path");
const { hashJson } = require("./deterministic");
const { hashBuffer, normalizeRel, resolveWithin } = require("./manifest");
const { detectTask } = require("./task-router");
const {
  checkModuleFreshness,
  DEFAULT_CONFIG_REL,
  loadCatalogConfig,
  moduleCatalogRel,
  readModuleCatalog,
  snapshotMatches,
} = require("./project-catalog");

const DEFAULT_MAX_FILES = 40;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_MAX_TOKENS = 16000;

function boundedInteger(value, fallback, minimum, maximum) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) return null;
  return parsed;
}

function estimateTokens(content) {
  let cjk = 0;
  let other = 0;
  for (const character of String(content || "")) {
    if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(character)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

function lexicalTokens(value) {
  const result = [];
  const normalized = String(value || "").toLowerCase();
  for (const chunk of normalized.split(/[\s,，。；;、:/\\|()[\]{}<>_-]+/u).filter(Boolean)) {
    result.push(chunk);
    for (const word of chunk.match(/[a-z0-9]+/g) || []) result.push(word);
    for (const sequence of chunk.match(/[\p{Script=Han}]+/gu) || []) {
      for (let width = 2; width <= Math.min(4, sequence.length); width += 1) {
        for (let index = 0; index + width <= sequence.length; index += 1) result.push(sequence.slice(index, index + width));
      }
    }
  }
  return result;
}

function tokenize(task, keywords) {
  const explicit = Array.isArray(keywords) ? keywords : String(keywords || "").split(",");
  const routed = detectTask(String(task || ""));
  const parts = [String(task || ""), ...explicit, ...(routed ? [routed.task.id, routed.task.name] : [])]
    .flatMap(lexicalTokens)
    .map((value) => value.trim())
    .filter((value) => value.length >= 2);
  return [...new Set(parts)].sort();
}

function fileCandidate(projectRoot, rel, extra, onRead) {
  const normalized = normalizeRel(rel);
  let file;
  try { file = resolveWithin(projectRoot, normalized); } catch { return null; }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return null;
  const bytes = fs.readFileSync(file);
  if (onRead) onRead(normalized);
  return {
    rel: normalized,
    bytes: bytes.length,
    estimatedTokens: estimateTokens(bytes.toString("utf8")),
    hash: hashBuffer(bytes),
    ...extra,
  };
}

function scoreCandidate(candidate, tokens) {
  let score = candidate.baseScore || 0;
  const haystack = `${candidate.rel} ${candidate.contractId || ""} ${candidate.entity || ""} ${candidate.description || ""}`.toLowerCase();
  for (const token of tokens) {
    if (haystack.includes(token)) score += token.length >= 4 ? 12 : 7;
  }
  return score;
}

function pushUnique(map, candidate) {
  if (!candidate) return;
  const existing = map.get(candidate.rel);
  if (!existing || candidate.score > existing.score) map.set(candidate.rel, candidate);
}

function refreshRequired(projectRoot, module, reason, message) {
  return { ok: false, projectRoot, module, reason, errors: [{ path: moduleCatalogRel(module), message }],
    refreshCommand: "wl-skills-bd catalog plan --module " + module };
}

function relevantLinkedContracts(targetCatalog, linkedCatalog, tokens) {
  const targetIds = new Set((targetCatalog.resources || []).map((resource) => resource.contractId));
  const linkedIds = new Set();
  for (const relation of targetCatalog.relations || []) {
    if (relation.targetContractId) linkedIds.add(relation.targetContractId);
  }
  for (const relation of linkedCatalog.relations || []) {
    if (targetIds.has(relation.targetContractId)) linkedIds.add(relation.fromContractId);
  }
  for (const resource of linkedCatalog.resources || []) {
    const haystack = [
      resource.contractId,
      resource.entity,
      resource.description,
      ...(resource.operations || []).flatMap((operation) => [operation.name, operation.externalPath, operation.permission]),
    ].join(" ").toLowerCase();
    if (tokens.some((token) => haystack.includes(token))) linkedIds.add(resource.contractId);
  }
  return linkedIds;
}

function snapshotSummary(catalog, role, relevantIds) {
  const resources = (catalog.resources || []).filter((resource) => relevantIds.has(resource.contractId));
  return {
    module: catalog.module.id,
    role,
    snapshot: moduleCatalogRel(catalog.module.id),
    catalogHash: catalog.catalogHash,
    selectionRule: "explicit-contract-relation-or-task-keyword",
    resources: resources.map((resource) => ({
      contractId: resource.contractId,
      entity: resource.entity,
      description: resource.description,
      operations: resource.operations,
      database: resource.database,
    })),
    relations: (catalog.relations || []).filter((relation) =>
      relevantIds.has(relation.fromContractId) || relevantIds.has(relation.targetContractId)),
  };
}

function buildContextPlan(projectRootInput, options = {}) {
  return buildContextPlanInternal(projectRootInput, options);
}

function buildContextPlanInternal(projectRootInput, options = {}, onRead) {
  const projectRoot = path.resolve(projectRootInput || process.cwd());
  const loaded = loadCatalogConfig(projectRoot, options.configRel);
  if (loaded.file && onRead) onRead(normalizeRel(path.relative(projectRoot, loaded.file)));
  if (!loaded.ok) return { ok: false, projectRoot, reason: "catalog-config-invalid", errors: loaded.errors };
  const moduleId = options.module;
  if (!moduleId || !loaded.config.modules[moduleId]) {
    return { ok: false, projectRoot, reason: "module-required", errors: [{ path: "$.module", message: "必须指定 catalog.config.json 中存在的当前模块" }] };
  }
  const maxHops = boundedInteger(options.maxHops, 1, 0, 1);
  const maxFiles = boundedInteger(options.maxFiles, DEFAULT_MAX_FILES, 3, 200);
  const maxBytes = boundedInteger(options.maxBytes, DEFAULT_MAX_BYTES, 16 * 1024, 10 * 1024 * 1024);
  const maxTokens = boundedInteger(options.maxTokens, DEFAULT_MAX_TOKENS, 512, 200000);
  if (maxHops === null || maxFiles === null || maxBytes === null || maxTokens === null) {
    return { ok: false, projectRoot, reason: "invalid-limit", errors: [{ path: "$.limits", message: "maxHops 仅允许 0~1；maxFiles 允许 3~200；maxBytes 允许 16KiB~10MiB；maxTokens 允许 512~200000" }] };
  }

  const freshness = checkModuleFreshness(projectRoot, moduleId, { configRel: options.configRel });
  if (onRead) {
    onRead(moduleCatalogRel(moduleId));
    for (const item of freshness.catalog?.sourceEvidence || []) onRead(item.rel);
  }
  if (!freshness.ok) {
    return {
      ok: false,
      projectRoot,
      module: moduleId,
      reason: freshness.reason || "module-catalog-stale",
      errors: freshness.errors || [{ path: "$.catalog", message: "当前模块目录缺失或已过期，请先仅刷新当前模块" }],
      refreshCommand: `wl-skills-bd catalog plan --module ${moduleId}`,
    };
  }

  const targetCatalog = freshness.catalog;
  const moduleConfig = loaded.config.modules[moduleId];
  const tokens = tokenize(options.task, options.keywords);
  const links = maxHops === 0 ? [] : [...new Set([...moduleConfig.upstream, ...moduleConfig.downstream])].sort();
  const linkedSnapshots = [];
  const missingSnapshots = [];
  for (const linkedId of links) {
    const catalog = readModuleCatalog(projectRoot, linkedId);
    if (onRead) onRead(moduleCatalogRel(linkedId));
    if (!catalog) {
      missingSnapshots.push(linkedId);
      continue;
    }
    if (!snapshotMatches(catalog, loaded.config, linkedId)) {
      return refreshRequired(projectRoot, linkedId, "linked-catalog-invalid", "关联快照与模块配置或来源清单不一致，请先刷新该快照");
    }
    const role = moduleConfig.upstream.includes(linkedId) ? "upstream" : "downstream";
    linkedSnapshots.push({ catalog, role, relevantIds: relevantLinkedContracts(targetCatalog, catalog, tokens) });
  }

  const candidates = new Map();
  const targetResources = new Map(targetCatalog.resources.map(item => [item.contractFile, item]));
  const targetDocRel = `${loaded.config.docsRoot}/modules/${moduleId}.md`;
  for (const base of [
    fileCandidate(projectRoot, moduleCatalogRel(moduleId), { module: moduleId, role: "target-catalog", reason: "当前模块结构化事实入口", baseScore: 1000 }, onRead),
    fileCandidate(projectRoot, targetDocRel, { module: moduleId, role: "target-doc", reason: "当前模块人读事实入口", baseScore: 990 }, onRead),
  ]) {
    if (base) pushUnique(candidates, { ...base, score: scoreCandidate(base, tokens) });
  }

  for (const evidence of targetCatalog.sourceEvidence || []) {
    const resource = targetResources.get(evidence.rel);
    const candidate = fileCandidate(projectRoot, evidence.rel, {
      module: moduleId,
      role: evidence.kind === "contract" ? "target-contract" : "target-source",
      reason: evidence.kind === "contract" ? "当前模块契约事实" : "当前模块候选实现",
      contractId: resource && resource.contractId,
      entity: resource && resource.entity,
      description: resource && resource.description,
      baseScore: evidence.kind === "contract" ? 150 : 20,
    }, onRead);
    if (candidate?.hash !== evidence.hash) return refreshRequired(projectRoot, moduleId, "catalog-stale", "读取期间模块来源已变化");
    pushUnique(candidates, { ...candidate, score: scoreCandidate(candidate, tokens) });
  }

  const linked = [];
  for (const snapshot of linkedSnapshots) {
    const linkedId = snapshot.catalog.module.id;
    const hashes = new Map(snapshot.catalog.sourceEvidence.filter(item => item.kind === "contract").map(item => [item.rel, item.hash]));
    linked.push(snapshotSummary(snapshot.catalog, snapshot.role, snapshot.relevantIds));
    for (const resource of snapshot.catalog.resources || []) {
      if (!snapshot.relevantIds.has(resource.contractId)) continue;
      const candidate = fileCandidate(projectRoot, resource.contractFile, {
        module: linkedId,
        role: `${snapshot.role}-contract`,
        reason: "一跳关系命中的契约；未扫描关联模块源码目录",
        contractId: resource.contractId,
        entity: resource.entity,
        description: resource.description,
        baseScore: snapshot.relevantIds.has(resource.contractId) ? 240 : 80,
      }, onRead);
      if (!candidate || candidate.hash !== hashes.get(resource.contractFile)) {
        return refreshRequired(projectRoot, linkedId, "linked-contract-stale", "选中的关联契约已缺失或内容与快照不符，请先刷新关联模块快照");
      }
      pushUnique(candidates, { ...candidate, score: scoreCandidate(candidate, tokens) });
    }
  }

  const ordered = [...candidates.values()].sort((left, right) =>
    right.score - left.score || left.rel.localeCompare(right.rel));
  const selected = [];
  const omitted = [];
  let selectedBytes = 0;
  let selectedTokens = 0;
  for (const candidate of ordered) {
    const publicCandidate = {
      rel: candidate.rel,
      module: candidate.module,
      role: candidate.role,
      reason: candidate.reason,
      bytes: candidate.bytes,
      estimatedTokens: candidate.estimatedTokens,
      hash: candidate.hash,
      score: candidate.score,
      ...(candidate.contractId ? { contractId: candidate.contractId } : {}),
    };
    if (selected.length >= maxFiles
      || selectedBytes + candidate.bytes > maxBytes
      || selectedTokens + candidate.estimatedTokens > maxTokens) omitted.push(publicCandidate);
    else {
      selected.push(publicCandidate);
      selectedBytes += candidate.bytes;
      selectedTokens += candidate.estimatedTokens;
    }
  }

  const omittedAuthority = omitted.find((item) => item.role === "target-catalog");
  if (omittedAuthority) {
    return {
      ok: false,
      projectRoot,
      module: moduleId,
      reason: "context-budget-too-small",
      errors: [{
        path: "$.limits",
        message: `token/字节预算不足以容纳当前模块权威目录 ${omittedAuthority.rel}；至少需要 ${omittedAuthority.estimatedTokens} tokens / ${omittedAuthority.bytes} bytes`,
      }],
      minimumBudget: { maxTokens: omittedAuthority.estimatedTokens, maxBytes: omittedAuthority.bytes },
    };
  }

  const base = {
    schemaVersion: 1,
    kind: "wl-backend-context-plan",
    project: loaded.config.project,
    module: moduleId,
    task: String(options.task || "").trim(),
    keywords: tokens,
    scanPolicy: {
      mode: "current-module-plus-one-hop-snapshots",
      scannedModules: [moduleId],
      loadedSnapshotModules: linkedSnapshots.map((item) => item.catalog.module.id).sort(),
      maxHops,
      sourceDirectoriesRead: targetCatalog.scope.scannedRoots,
      linkedSourceDirectoriesScanned: false,
    },
    authority: {
      moduleCatalog: moduleCatalogRel(moduleId),
      moduleDocument: targetDocRel,
      sourceHash: targetCatalog.sourceHash,
      catalogHash: targetCatalog.catalogHash,
    },
    limits: { maxFiles, maxBytes, maxTokens },
    selection: {
      files: selected,
      selectedFiles: selected.length,
      selectedBytes,
      selectedTokens,
      omittedFiles: omitted.length,
      omittedTokens: omitted.reduce((total, item) => total + item.estimatedTokens, 0),
    },
    linked,
    diagnostics: {
      errors: [],
      warnings: [
        ...missingSnapshots.map((id) => ({
          code: "CTX_LINKED_SNAPSHOT_MISSING",
          module: id,
          message: `一跳关联模块 ${id} 尚无快照；未回退为全量源码扫描`,
        })),
        ...linkedSnapshots.filter((item) => item.relevantIds.size === 0).map((item) => ({
          code: "CTX_LINKED_RELATION_UNRESOLVED",
          module: item.catalog.module.id,
          message: `一跳模块 ${item.catalog.module.id} 无契约关系或任务关键词命中；只记录快照哈希，不加载其文档、契约或源码`,
        })),
        ...omitted.filter((item) => item.role === "target-doc").map((item) => ({
          code: "CTX_AUTHORITY_OMITTED_BY_BUDGET",
          file: item.rel,
          message: `权威入口 ${item.rel} 超出上下文预算，建议提高 maxTokens/maxBytes 或先压缩该文件`,
        })),
      ],
    },
  };
  if (options.task === "extract-business-doc" || detectTask(options.task || "")?.task.id === "extract-business-doc") {
    base.businessSources = require("./business-sources").businessSources(projectRoot, base.selection);
  }
  return { ok: true, ...base, contextHash: hashJson(base) };
}

// The pure planner above remains available for callers that only need a plan.
// Public execution records the existing boundary check, not model comprehension.
function recordContextPlan(projectRootInput, options = {}) {
  const runtime = require("./task-runtime");
  const projectRoot = path.resolve(projectRootInput || process.cwd());
  const checkedFiles = new Set();
  const runId = options.runId || process.env.WL_TASK_RUN_ID;
  const decision = runId && runtime.observation.latestTask(runtime.options(projectRoot, { runId }))?.decision;
  const boundModule = decision?.contextModule;
  const moduleId = boundModule || options.module;
  const mismatch = boundModule && options.module && options.module !== boundModule;
  const onRead = rel => {
    const file = resolveWithin(projectRoot, rel);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) checkedFiles.add(normalizeRel(rel));
  };
  const targets = [options.configRel || DEFAULT_CONFIG_REL];
  let preparationError;
  try {
    const loaded = loadCatalogConfig(projectRoot, options.configRel);
    if (loaded.file) onRead(normalizeRel(path.relative(projectRoot, loaded.file)));
    const module = loaded.config?.modules[moduleId];
    if (module) {
      targets.push(moduleCatalogRel(moduleId), ...module.sourceRoots, ...module.contractRoots);
      if (options.maxHops !== 0 && options.maxHops !== "0") {
        for (const id of new Set([...module.upstream, ...module.downstream])) targets.push(moduleCatalogRel(id));
      }
    }
  } catch (error) { preparationError = error; }
  const handle = runtime.observation.beginExecution({ ...runtime.executionOptions(projectRoot, { runId: options.runId, requestedCheck: "catalog-context-boundary", targets: [...new Set(targets)] }), tool: "backend-context-planner", readOnlyVerification: true });
  let result;
  let errorCode;
  try {
    if (preparationError) throw preparationError;
    if (mismatch) {
      result = { ok: false, projectRoot, module: moduleId, reason: "context-module-mismatch",
        errors: [{ path: "$.module", message: "本次任务指定模块为 " + moduleId + "，如需切换请先重新判定任务" }] };
    } else {
      const task = options.task || (boundModule ? "抽取业务文档" : "");
      result = buildContextPlanInternal(projectRoot, { ...options, task, module: moduleId }, onRead);
    }
  } catch (error) {
    errorCode = error.code || error.name;
    result = { ok: false, projectRoot, reason: "context-planner-error", errors: [{ path: "$.context", message: error.message }] };
  }
  const missingSnapshot = result.diagnostics?.warnings.some(item => item.code === "CTX_LINKED_SNAPSHOT_MISSING");
  const status = !result.ok ? "fail" : missingSnapshot ? "unverified" : "pass";
  const checks = [{ id: "catalog-context-boundary", status, reason: !result.ok ? result.reason : missingSnapshot ? "声明的一跳快照缺失；未退回关联源码扫描" : "当前模块目录新鲜，实际读取限定为当前模块及一跳快照/相关契约；不代表模型已读取或业务语义已验收" }];
  const sources = result.businessSources;
  if (sources) checks.push({
    id: "business-document-sources", status: sources.status === "located" ? "pass" : "unverified",
    reason: "定位 " + sources.anchors.length + " 处源码声明，未列出 " + sources.omitted + " 处，无法读取 " + sources.unusableFiles + " 文件，预算外 " + sources.omittedContextFiles + " 文件。业务含义待核验",
    evidencePaths: [...new Set(sources.anchors.map(item => item.file))],
  });
  const receipt = runtime.observation.finishExecution(handle, {
    exitCode: result.ok ? 0 : 1,
    validationStatus: !result.ok ? "failed" : missingSnapshot || sources ? "partial" : "passed",
    checks,
    checkedFiles: [...checkedFiles].sort(), errorCode,
    summary: { module: result.module || options.module || null, contextHash: result.contextHash || null, selection: result.selection ? { files: result.selection.selectedFiles, bytes: result.selection.selectedBytes, tokens: result.selection.selectedTokens } : null, boundary: status },
    artifacts: [],
  });
  return { ...result, runId: handle.metadata.runId, executionStatus: receipt.executionStatus, validationStatus: receipt.validationStatus,
    boundaryStatus: receipt.checks.find(item => item.id === "catalog-context-boundary")?.status, receipt };
}

module.exports = {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOKENS,
  buildContextPlan,
  recordContextPlan,
  estimateTokens,
  tokenize,
};
