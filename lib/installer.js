"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const crypto = require("crypto");
const pkg = require("../package.json");
const { hashJson } = require("./deterministic");
const { assertExpectedHash, rememberFile, rememberMissingParents, removeEmptyDirectories, restoreJournal } = require("./file-transaction");
const { guardResult } = require("./write-guard");
const shared = require("./shared-assets");
const { getJsoncNodeText } = require("./shared-jsonc.cjs");
const { gatewayForEntry, gatewayInstallPaths } = require("./host-profiles.cjs");
const { resolveIntegration, readProjectConfig, nextProjectConfig, saveProjectConfig, ensureStateIgnore, selectedMcpHosts } = require("./project-integration.cjs");
const mcpConfig = require("./mcp-config.cjs");
const {
  MANIFEST_NAME,
  LEGACY_MANIFEST_NAME,
  manifestPath,
  hashFile,
  hashManagedFile,
  normalizeRel,
  readManifest,
  resolveWithin,
  writeManifest,
  writeTextAtomic,
} = require("./manifest");

const PACKAGE_ROOT = path.resolve(__dirname, "..");
const SOURCE_ROOT = path.join(PACKAGE_ROOT, "files");
const BACKUP_ROOT_REL = path.join(".wl-skills", "state", "bd", "backups");
const CLEAN_BACKUP_ROOT_REL = path.join(".wl-skills", "state", "bd", "backups", "clean");
const OWNER = "wl-skills-bd";
const MCP_FILES = new Set([".cursor/mcp.json", ".kiro/settings/mcp.json", ".vscode/mcp.json", ".mcp.json"]);
function projectConfiguration(rel) {
  return rel.startsWith(".wl-skills-bd/") && !/(?:^|\/)(?:schemas|rules|templates)\//.test(rel) && !/\.example\.json$/.test(rel) && ![".wl-skills-bd/capabilities.json", ".wl-skills-bd/compatibility.json"].includes(rel);
}

function managedMarkdown(rel) {
  return shared.SHARED_MARKDOWN.has(rel) || /^(?:\.kiro\/steering|\.qoder\/rules|\.trae\/rules)\/wl-skills(?:-bd)?\.md$/.test(rel);
}

function planContribution(entry, current, owned) {
  const source = fs.readFileSync(entry.source, "utf8");
  const text = entry.gateway ? source.replace(".agents/skills/wl-skills-bd/SKILL.md", entry.gateway) : source;
  return shared.planMarkdown(current, text, owned, OWNER, true);
}

function removalContent(destination, owned) {
  const current = fs.readFileSync(destination, "utf8");
  try {
    if (owned.kind === "block") return shared.removeMarkdown(current, owned, OWNER);
    if (owned.kind === "mcp") return shared.removeMcp(current, owned, OWNER);
  } catch { return { content: current, preserved: true }; }
  return { content: current, preserved: owned.kind === "reference" };
}

function walkFiles(root, current = root, output = []) {
  if (!fs.existsSync(current)) return output;
  const entries = fs.readdirSync(current, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const absolute = path.join(current, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walkFiles(root, absolute, output);
    else if (entry.isFile()) output.push(normalizeRel(path.relative(root, absolute)));
  }
  return output;
}

function selectedQualityFiles(projectRoot) {
  const referenced = new Set();
  if (!projectRoot || !fs.existsSync(projectRoot)) return referenced;
  const qualityFiles = walkFiles(SOURCE_ROOT).filter((file) => file.startsWith(".github/java-quality/"));
  const pending = [path.resolve(projectRoot)];
  const visited = new Set();
  while (pending.length) {
    const directory = pending.pop();
    if (visited.has(directory)) continue;
    visited.add(directory);
    const file = path.join(directory, "pom.xml");
    if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) continue;
    const pom = fs.readFileSync(file, "utf8");
    const direct = qualityFiles.filter((rel) => pom.includes(rel));
    for (const rel of direct) referenced.add(rel);
    // A configured shared base directory may be interpolated by Maven. Keep
    // existing tooling in that case until the project explicitly migrates it.
    if (!direct.length && pom.includes(".github/java-quality")) for (const rel of qualityFiles) referenced.add(rel);
    for (const match of pom.matchAll(/<module>\s*([^<]+?)\s*<\/module>/g)) {
      try { pending.push(resolveWithin(projectRoot, normalizeRel(path.relative(projectRoot, path.resolve(directory, match[1]))))); }
      catch { /* External Maven modules are outside this installation boundary. */ }
    }
  }
  return referenced;
}

function sourceEntries(sourceRoot = SOURCE_ROOT, options = {}) {
  const entries = new Map();
  const integration = options.resolved || resolveIntegration({ ...options, packageKey: "bd" });
  const qualityFiles = selectedQualityFiles(options.projectRoot);
  const configuredHooks = options.projectRoot ? spawnSync("git", ["config", "--get", "core.hooksPath"], { cwd: options.projectRoot, encoding: "utf8", windowsHide: true }).stdout?.trim().replace(/\\/g, "/").replace(/\/$/, "") : null;
  const gitHooks = configuredHooks ? normalizeRel(path.relative(options.projectRoot, path.resolve(options.projectRoot, configuredHooks))) : null;
  const gateways = gatewayInstallPaths(pkg.name, integration);
  const entryFiles = new Set((integration.entryFiles || []).map((rel) => rel.replaceAll("<skill>", pkg.name.replace("@agile-team/", ""))));
  for (const rel of walkFiles(sourceRoot)) {
    const hostAsset = MCP_FILES.has(rel) || shared.SHARED_MARKDOWN.has(rel) && ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"].includes(rel);
    const enabled = MCP_FILES.has(rel) ? false
      : hostAsset ? entryFiles.has(rel)
        : rel.startsWith(".agents/skills/") ? gateways.includes(rel)
          : integration.integration === "expanded" || qualityFiles.has(rel) || Boolean(gitHooks && rel === `${gitHooks}/commit-msg`);
    if (!enabled) continue;
    const source = resolveWithin(sourceRoot, rel);
    entries.set(rel, { rel, source, sourceHash: hashManagedFile(source) });
  }
  const source = resolveWithin(sourceRoot, ".agents/skills/wl-skills-bd/SKILL.md");
  if (fs.existsSync(source)) for (const rel of gateways) entries.set(rel, { rel, source, sourceHash: hashManagedFile(source) });
  const agentSource = resolveWithin(sourceRoot, "AGENTS.md");
  if (fs.existsSync(agentSource)) for (const rel of entryFiles) {
    if (integration.integration === "expanded" && entries.has(rel)) continue;
    entries.set(rel, { rel, source: agentSource, sourceHash: hashManagedFile(agentSource),
      gateway: gatewayForEntry(pkg.name, integration, rel) });
  }
  return entries;
}

function managedMcpPlan(projectRoot, manifest, options = {}, remove = false) {
  const legacyEntries = [];
  for (const [rel, owned] of Object.entries(manifest?.files || {})) {
    if (owned.kind === "mcp") legacyEntries.push({ path: rel, container: owned.container || "mcpServers", serverKey: OWNER,
      valueHash: owned.installedHash, textHash: owned.installedTextHash, algorithm: "sha256", valueSerialization: "stable", createdFile: owned.createdFile === true });
    else if (owned.kind !== "reference" && MCP_FILES.has(rel)) {
      // Early releases tracked whole-file hashes. Only an exact recorded file
      // can transfer its own server; unrelated settings never become ours.
      const file = resolveWithin(projectRoot, rel);
      if (!fs.existsSync(file) || hashManagedFile(file) !== owned.installedHash) continue;
      try {
        const content = fs.readFileSync(file, "utf8"), parsed = shared.parseJsonc(content);
        const container = ["mcpServers", "servers"].find(key => parsed[key]?.[OWNER]);
        if (container) legacyEntries.push({ path: rel, container, serverKey: OWNER, valueHash: hashJson(parsed[container][OWNER]),
          textHash: shared.hash(getJsoncNodeText(content, [container, OWNER])), algorithm: "sha256", valueSerialization: "stable", createdFile: false });
      } catch { /* Invalid legacy content remains on the conservative old path. */ }
    }
  }
  const imported = mcpConfig.importLegacyMcpRecords({ projectRoot, packageName: pkg.name, entries: legacyEntries });
  const previous = { ...imported, ...(manifest?.managedMcp?.records || {}) };
  const planned = mcpConfig.planMcpConfiguration({ projectRoot, packageName: pkg.name,
    hosts: selectedMcpHosts(options), enabled: options.mcp === true, previous, remove });
  return { ...planned, transferred: new Set(Object.keys(imported)) };
}

function mcpActions(projectRoot, planned, clean = false) {
  const actions = planned.files.map(file => {
    shared.preflight(projectRoot, file.path);
    const destination = resolveWithin(projectRoot, file.path);
    const currentHash = file.before === null ? null : hashManagedFile(destination);
    return { rel: file.path, destination, currentHash, content: file.content, managedMcp: true,
      action: file.action === "preserve" ? clean ? "preserve" : "preserve-stale"
        : file.action === "none" ? clean ? "missing" : "unchanged"
          : clean ? "remove" : file.action === "remove" ? "remove-stale" : file.before === null ? "add" : "update",
      reason: file.reason };
  });
  for (const conflict of planned.conflicts || []) {
    const rel = conflict.path;
    shared.preflight(projectRoot, rel);
    const existing = actions.find(action => action.rel === rel);
    const item = { rel, destination: resolveWithin(projectRoot, rel), action: clean ? "preserve" : "conflict", forceable: false, managedMcp: true, reason: conflict.reason || conflict.message };
    if (existing) Object.assign(existing, item); else actions.push(item);
  }
  return actions;
}

function buildPlan(projectRootInput, options = {}) {
  const projectRoot = path.resolve(projectRootInput);
  const sourceRoot = path.resolve(options.sourceRoot || SOURCE_ROOT);
  const manifest = readManifest(projectRoot);
  const integration = resolveIntegration({ packageKey: "bd", projectRoot, hosts: options.hosts, editor: options.editor, integration: options.integration,
    recorded: manifest, mcp: options.mcp, mcpHosts: options.mcpHosts });
  const installOptions = { packageKey: "bd", integration: integration.integration, hosts: integration.hosts, mcp: integration.mcp };
  if (integration.explicitOff) installOptions.explicitOff = true;
  if (integration.mcpHosts) installOptions.mcpHosts = integration.mcpHosts;
  const sources = sourceEntries(sourceRoot, { projectRoot, resolved: integration, mcp: installOptions.mcp });
  const mcp = managedMcpPlan(projectRoot, manifest, installOptions);
  const configFile = resolveWithin(projectRoot, normalizeRel(path.relative(projectRoot, integration.configPath)));
  const plannedConfig = nextProjectConfig(readProjectConfig(projectRoot).value, installOptions);
  const configHash = fs.existsSync(configFile) ? hashFile(configFile) : null;
  const stateIgnoreFile = resolveWithin(projectRoot, ".wl-skills/state/.gitignore");
  const stateIgnoreHash = fs.existsSync(stateIgnoreFile) ? hashFile(stateIgnoreFile) : null;
  const actions = [];
  shared.preflight(projectRoot, normalizeRel(path.relative(projectRoot, configFile)));
  shared.preflight(projectRoot, ".wl-skills/state/.gitignore");
  shared.preflight(projectRoot, MANIFEST_NAME);
  shared.preflight(projectRoot, `${normalizeRel(BACKUP_ROOT_REL)}/preflight/file`);
  shared.preflight(projectRoot, `${normalizeRel(CLEAN_BACKUP_ROOT_REL)}/preflight/file`);

  for (const entry of sources.values()) {
    shared.preflight(projectRoot, entry.rel);
    const destination = resolveWithin(projectRoot, entry.rel);
    const owned = manifest && manifest.files[entry.rel];
    if (managedMarkdown(entry.rel)) {
      const current = fs.existsSync(destination) ? fs.readFileSync(destination, "utf8") : null;
      const currentHash = current === null ? null : hashManagedFile(destination);
      try {
        const planned = planContribution(entry, current, owned);
        const changed = current !== planned.content;
        const modified = owned && ["block", "mcp"].includes(owned.kind)
          && current !== null && shared.contributionModified(current, owned, OWNER);
        actions.push({ ...entry, destination, currentHash, content: planned.content, record: planned.record,
          action: modified ? "conflict" : changed ? (current === null ? "add" : "update") : "unchanged",
          forceable: Boolean(owned && ["block", "mcp"].includes(owned.kind)) });
      } catch (error) {
        actions.push({ ...entry, destination, currentHash, action: "conflict", forceable: false, reason: error.message });
      }
      continue;
    }
    if (!fs.existsSync(destination)) {
      actions.push({ ...entry, destination, action: "add", record: { kind: "file", sourceHash: entry.sourceHash, installedHash: entry.sourceHash } });
      continue;
    }
    const currentHash = hashManagedFile(destination);
    if (projectConfiguration(entry.rel) && currentHash !== entry.sourceHash && (!owned || owned.kind === "reference" || currentHash !== owned.installedHash)) {
      actions.push({ ...entry, destination, currentHash, action: "unchanged", record: {
        kind: "reference", projectOwned: true, installedHash: currentHash, sourceHash: entry.sourceHash,
      } });
      continue;
    }
    if (currentHash === entry.sourceHash) {
      actions.push({ ...entry, destination, currentHash, action: "unchanged", record: {
        kind: owned && owned.kind !== "reference" ? "file" : "reference", sourceHash: entry.sourceHash, installedHash: entry.sourceHash,
      } });
      continue;
    }
    if (owned && owned.kind !== "reference" && currentHash === owned.installedHash) {
      actions.push({ ...entry, destination, currentHash, action: "update", record: { kind: "file", sourceHash: entry.sourceHash, installedHash: entry.sourceHash } });
      continue;
    }
    actions.push({ ...entry, destination, currentHash, action: "conflict", forceable: Boolean(owned && owned.kind !== "reference"),
      record: { kind: "file", sourceHash: entry.sourceHash, installedHash: entry.sourceHash } });
  }

  if (manifest) {
    for (const [rel, owned] of Object.entries(manifest.files)) {
      if (mcp.transferred.has(rel)) continue;
      if (sources.has(rel)) continue;
      if (projectConfiguration(rel)) {
        const destination = resolveWithin(projectRoot, rel);
        if (fs.existsSync(destination)) actions.push({ rel, destination, currentHash: hashManagedFile(destination), action: "unchanged", record: { ...owned, kind: "reference", projectOwned: true, installedHash: hashManagedFile(destination) } });
        continue;
      }
      shared.preflight(projectRoot, rel);
      const destination = resolveWithin(projectRoot, rel);
      if (!fs.existsSync(destination)) {
        actions.push({ rel, destination, action: "stale-missing" });
        continue;
      }
      const currentHash = hashManagedFile(destination);
      if (["block", "mcp", "reference"].includes(owned.kind)) {
        const removed = removalContent(destination, owned);
        actions.push({ rel, destination, currentHash, content: removed.content, keepFile: removed.keepFile === true,
          action: removed.preserved ? "preserve-stale" : removed.content || removed.keepFile ? "update-stale" : "remove-stale" });
        continue;
      }
      actions.push({
        rel,
        destination,
        currentHash,
        action: currentHash === owned.installedHash ? "remove-stale" : "preserve-stale",
      });
    }
  }

  actions.push(...mcpActions(projectRoot, mcp));

  const summary = actions.reduce((acc, item) => {
    acc[item.action] = (acc[item.action] || 0) + 1;
    return acc;
  }, {});
  const manifestFile = manifestPath(projectRoot);
  const manifestHash = fs.existsSync(manifestFile) ? hashFile(manifestFile) : null;
  const planHash = hashJson({
    kind: "asset-install",
    packageVersion: pkg.version,
    projectRoot,
    sourceRoot,
    installOptions,
    configHash,
    stateIgnoreHash,
    manifestHash,
    managedMcp: { layoutVersion: mcp.layoutVersion, records: mcp.records },
    actions: actions.map((item) => ({ rel: item.rel, action: item.action,
      sourceHash: item.sourceHash || null, currentHash: item.currentHash || null,
      contentHash: item.content === undefined ? null : shared.hash(item.content), record: item.record || null, forceable: item.forceable || false })),
  });
  return { projectRoot, sourceRoot, manifest, manifestHash, manifestFile, configFile, configHash, stateIgnoreFile, stateIgnoreHash, installOptions, plannedConfig, sources, actions, summary, planHash,
    managedMcp: { layoutVersion: mcp.layoutVersion, records: mcp.records }, mcpDiagnostics: mcp.diagnostics };
}

function timestamp() {
  return `${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 17)}-${crypto.randomBytes(4).toString("hex")}`;
}

function backupFile(projectRoot, rel, sourceFile, backupId) {
  const backup = resolveWithin(projectRoot, `${normalizeRel(BACKUP_ROOT_REL)}/${backupId}/${rel}`);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.copyFileSync(sourceFile, backup);
  return backup;
}

function removeFailedTransactionBackups(projectRoot, backupId) {
  const transactionBackupDir = resolveWithin(projectRoot, `${normalizeRel(BACKUP_ROOT_REL)}/${backupId}`);
  fs.rmSync(transactionBackupDir, { recursive: true, force: true });
}

// A shared MCP file can contain unrelated credentials and custom commands.
// Return action metadata only, including on conflicts and rolled-back attempts.
function actionReceipt({ rel, action, reason, managedMcp, currentHash, sourceHash, forceable }, result) {
  return { rel, action, result, reason, managedMcp, currentHash, sourceHash, forceable };
}

function applyInstallAction(item, context) {
  const { dryRun, plan, backupId, applied, manifestFiles, journal, createdDirs } = context;
  if (!dryRun) {
    assertExpectedHash(item.destination, item.currentHash, hashManagedFile);
    if (item.source) assertExpectedHash(item.source, item.sourceHash, hashManagedFile);
  }
  if (item.managedMcp) {
    if (!["unchanged", "preserve-stale", "stale-missing"].includes(item.action) && !dryRun) {
      rememberFile(journal, item.destination);
      rememberMissingParents(createdDirs, item.destination, plan.projectRoot);
      if (fs.existsSync(item.destination)) backupFile(plan.projectRoot, item.rel, item.destination, backupId);
      if (item.content === null) fs.unlinkSync(item.destination);
      else writeTextAtomic(item.destination, item.content, { projectRoot: plan.projectRoot });
    }
    applied.push(actionReceipt(item, dryRun ? `would-${item.action}` : item.action));
    return;
  }
  if (["preserve-stale", "stale-missing"].includes(item.action)) {
    if (item.action === "preserve-stale") manifestFiles[item.rel] = { ...plan.manifest.files[item.rel], kind: "reference", retained: true, installedHash: item.currentHash };
    applied.push(actionReceipt(item, "preserved"));
    return;
  }
  if (["remove-stale", "update-stale"].includes(item.action)) {
    if (!dryRun) {
      rememberFile(journal, item.destination);
      if (item.action === "update-stale") writeTextAtomic(item.destination, item.content, { projectRoot: plan.projectRoot });
      else fs.unlinkSync(item.destination);
    }
    applied.push(actionReceipt(item, dryRun ? "would-remove" : "removed"));
    return;
  }
  if (item.action === "unchanged") {
    manifestFiles[item.rel] = item.record;
    applied.push(actionReceipt(item, "unchanged"));
    return;
  }
  if (!dryRun) {
    rememberFile(journal, item.destination);
    rememberMissingParents(createdDirs, item.destination, plan.projectRoot);
    if (fs.existsSync(item.destination) && ["update", "conflict"].includes(item.action)) {
      backupFile(plan.projectRoot, item.rel, item.destination, backupId);
    }
    writeTextAtomic(item.destination, item.content === undefined ? fs.readFileSync(item.source) : item.content, { projectRoot: plan.projectRoot });
    assertExpectedHash(item.destination, item.content === undefined ? item.sourceHash : shared.hash(item.content), hashManagedFile);
    if (process.platform !== "win32" && /(?:^|\/)\.?(?:git-hooks|githooks)\/commit-msg$/.test(item.rel)) {
      fs.chmodSync(item.destination, 0o755);
    }
  }
  manifestFiles[item.rel] = item.record;
  applied.push(actionReceipt(item, dryRun ? `would-${item.action}` : item.action));
}

function pruneRemovedDirectories(actions, projectRoot) {
  const directories = new Set();
  for (const action of actions.filter((item) => item.action === "remove-stale")) {
    let directory = path.dirname(action.destination);
    while (directory !== projectRoot && directory.startsWith(projectRoot + path.sep)) { directories.add(directory); directory = path.dirname(directory); }
  }
  removeEmptyDirectories(directories);
}

function applyPlan(plan, options = {}) {
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  if (!plan || !plan.planHash) return { ok: false, reason: "invalid-plan", applied: [], blocked: [] };
  if (!dryRun && options.confirm !== true) return { ok: false, reason: "confirm-required", applied: [], blocked: [] };
  if (!dryRun && options.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-hash-mismatch", expectedPlanHash: plan.planHash, applied: [], blocked: [] };
  }
  let fresh;
  try { fresh = buildPlan(plan.projectRoot, { sourceRoot: plan.sourceRoot, ...plan.installOptions, mcp: plan.installOptions.mcp || plan.installOptions.explicitOff ? plan.installOptions.mcp : undefined }); } catch (error) {
    return { ok: false, reason: "plan-recheck-failed", message: error.message, applied: [], blocked: [] };
  }
  if (fresh.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-changed", expectedPlanHash: fresh.planHash, applied: [], blocked: [] };
  }
  if (!dryRun) {
    const guarded = guardResult(fresh.projectRoot, options);
    if (guarded) return { ...guarded, blocked: [] };
  }
  const backupId = timestamp();
  const applied = [];
  const blocked = fresh.actions.filter((item) => item.action === "conflict" && (!force || !item.forceable));
  const manifestFiles = {};
  const journal = new Map();
  const createdDirs = new Set();
  const manifestFile = fresh.manifestFile;

  if (blocked.length > 0) {
    return { ok: false, dryRun, applied, blocked: blocked.map(item => actionReceipt(item, "blocked")), backupId };
  }

  try {
    for (const item of fresh.actions) {
      applyInstallAction(item, {
        dryRun, plan: fresh, backupId, applied, manifestFiles, journal, createdDirs,
      });
    }
    if (!dryRun) {
      assertExpectedHash(fresh.configFile, fresh.configHash);
      rememberFile(journal, fresh.configFile);
      rememberMissingParents(createdDirs, fresh.configFile, fresh.projectRoot);
      saveProjectConfig(fresh.projectRoot, fresh.installOptions);
      assertExpectedHash(fresh.stateIgnoreFile, fresh.stateIgnoreHash);
      rememberFile(journal, fresh.stateIgnoreFile);
      rememberMissingParents(createdDirs, fresh.stateIgnoreFile, fresh.projectRoot);
      ensureStateIgnore(fresh.projectRoot);
      assertExpectedHash(manifestFile, fresh.manifestHash);
      rememberFile(journal, manifestFile);
      const nextManifestFile = resolveWithin(fresh.projectRoot, MANIFEST_NAME);
      assertExpectedHash(nextManifestFile, manifestFile === nextManifestFile ? fresh.manifestHash : null);
      rememberFile(journal, nextManifestFile);
      rememberMissingParents(createdDirs, nextManifestFile, fresh.projectRoot);
      writeManifest(fresh.projectRoot, {
        schemaVersion: 1,
        package: pkg.name,
        version: pkg.version,
        installedAt: new Date().toISOString(),
        integration: { integration: fresh.installOptions.integration, hosts: fresh.installOptions.hosts, mcpHosts: fresh.installOptions.mcpHosts },
        mcp: fresh.installOptions.mcp,
        managedMcp: fresh.managedMcp,
        files: manifestFiles,
      });
      if (manifestFile !== nextManifestFile && fs.existsSync(manifestFile)) fs.unlinkSync(manifestFile);
      pruneRemovedDirectories(fresh.actions, fresh.projectRoot);
    }
    return { ok: true, dryRun, planHash: fresh.planHash, applied, blocked, backupId: dryRun ? null : backupId };
  } catch (error) {
    try {
      restoreJournal(journal, createdDirs, fresh.projectRoot);
      removeFailedTransactionBackups(fresh.projectRoot, backupId);
    } catch (rollbackError) {
      return {
        ok: false,
        reason: "write-failed-rollback-failed",
        message: `${error.message}; rollback: ${rollbackError.message}`,
        dryRun,
        applied: [],
        attempted: applied,
        blocked,
        backupId,
      };
    }
    return {
      ok: false,
      reason: "write-failed-rolled-back",
      message: error.message,
      rolledBack: true,
      dryRun,
      applied: [],
      attempted: applied,
      blocked,
      backupId,
    };
  }
}

function buildCleanPlan(projectRootInput) {
  const projectRoot = path.resolve(projectRootInput);
  const manifest = readManifest(projectRoot);
  if (!manifest) return { ok: false, reason: "manifest-missing", actions: [] };
  const actions = [];
  const mcp = managedMcpPlan(projectRoot, manifest, manifest.integration || {}, true);
  shared.preflight(projectRoot, MANIFEST_NAME);
  shared.preflight(projectRoot, `${normalizeRel(CLEAN_BACKUP_ROOT_REL)}/preflight/file`);
  for (const [rel, owned] of Object.entries(manifest.files)) {
    if (mcp.transferred.has(rel)) continue;
    shared.preflight(projectRoot, rel);
    const destination = resolveWithin(projectRoot, rel);
    if (!fs.existsSync(destination)) actions.push({ rel, destination, action: "missing", currentHash: null });
    else {
      const currentHash = hashManagedFile(destination);
      if (["block", "mcp", "reference"].includes(owned.kind)) {
        const removed = removalContent(destination, owned);
        actions.push({ rel, destination, currentHash, content: removed.content, keepFile: removed.keepFile === true,
          action: removed.preserved ? "preserve" : "remove" });
        continue;
      }
      actions.push({ rel, destination, currentHash,
        action: currentHash === owned.installedHash ? "remove" : "preserve" });
    }
  }
  actions.push(...mcpActions(projectRoot, mcp, true));
  const manifestFile = manifestPath(projectRoot);
  const manifestHash = hashFile(manifestFile);
  const planHash = hashJson({ kind: "asset-clean", projectRoot, manifestHash, managedMcp: { layoutVersion: mcp.layoutVersion, records: mcp.records },
    actions: actions.map(({ rel, action, currentHash, content, keepFile }) => ({ rel, action, currentHash, keepFile: keepFile === true,
      contentHash: content === undefined ? null : shared.hash(content) })) });
  return { ok: true, projectRoot, manifest, manifestHash, manifestFile, actions, planHash,
    managedMcp: { layoutVersion: mcp.layoutVersion, records: mcp.records }, mcpDiagnostics: mcp.diagnostics };
}

function applyCleanPlan(plan, options = {}) {
  if (!plan || !plan.ok) return { ok: false, reason: plan && plan.reason || "invalid-plan", removed: [], preserved: [] };
  if (options.confirm !== true) return { ok: false, reason: "confirm-required", removed: [], preserved: [] };
  if (options.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-hash-mismatch", expectedPlanHash: plan.planHash, removed: [], preserved: [] };
  }
  let fresh;
  try { fresh = buildCleanPlan(plan.projectRoot); } catch (error) {
    return { ok: false, reason: "plan-recheck-failed", message: error.message, removed: [], preserved: [] };
  }
  if (!fresh.ok || fresh.planHash !== plan.planHash) {
    return { ok: false, reason: "plan-changed", expectedPlanHash: fresh.planHash, removed: [], preserved: [] };
  }
  const guarded = guardResult(fresh.projectRoot, options);
  if (guarded) return { ...guarded, removed: [], preserved: [] };
  const backupId = timestamp();
  const backupRoot = resolveWithin(fresh.projectRoot, `${normalizeRel(CLEAN_BACKUP_ROOT_REL)}/${backupId}`);
  const journal = new Map();
  const removed = [];
  const preserved = fresh.actions.filter((item) => item.action === "preserve").map((item) => item.rel);
  const manifestFile = fresh.manifestFile;
  try {
    for (const item of fresh.actions.filter((action) => action.action === "remove")) {
      assertExpectedHash(item.destination, item.currentHash, hashManagedFile);
      rememberFile(journal, item.destination);
      const backup = resolveWithin(fresh.projectRoot, `${normalizeRel(CLEAN_BACKUP_ROOT_REL)}/${backupId}/${item.rel}`);
      fs.mkdirSync(path.dirname(backup), { recursive: true });
      fs.copyFileSync(item.destination, backup);
      if (item.managedMcp ? item.content !== null : item.content || item.keepFile) writeTextAtomic(item.destination, item.content, { projectRoot: fresh.projectRoot });
      else fs.unlinkSync(item.destination);
      removed.push(item.rel);
    }
    assertExpectedHash(manifestFile, fresh.manifestHash);
    rememberFile(journal, manifestFile);
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.copyFileSync(manifestFile, path.join(backupRoot, "manifest.json"));
    const retained = {};
    for (const item of fresh.actions.filter((action) => action.action === "preserve")) {
      if (item.managedMcp) continue;
      const old = fresh.manifest.files[item.rel];
      let scope = old.kind === "block" || old.scope === "block" ? "block" : old.kind === "mcp" || old.scope === "mcp" ? "mcp" : "file";
      let installedHash;
      try { installedHash = shared.contributionHash(fs.readFileSync(item.destination, "utf8"), { ...old, kind: "reference", scope }, OWNER); }
      catch { scope = "file"; installedHash = item.currentHash; }
      retained[item.rel] = { ...old, kind: "reference", scope, installedHash, retained: true, previousInstalledHash: old.installedHash };
      if (scope === "mcp") {
        const nodeText = getJsoncNodeText(fs.readFileSync(item.destination, "utf8"), [old.container, OWNER]);
        retained[item.rel].installedTextHash = nodeText === undefined ? undefined : shared.hash(nodeText);
      }
    }
    if (Object.keys(retained).length || Object.keys(fresh.managedMcp.records).length) {
      const nextManifest = resolveWithin(fresh.projectRoot, MANIFEST_NAME);
      assertExpectedHash(nextManifest, manifestFile === nextManifest ? fresh.manifestHash : null);
      rememberFile(journal, nextManifest);
      writeManifest(fresh.projectRoot, { ...fresh.manifest, files: retained, managedMcp: fresh.managedMcp, retained: true });
      if (nextManifest !== manifestFile) fs.unlinkSync(manifestFile);
    } else fs.unlinkSync(manifestFile);
    return { ok: true, planHash: fresh.planHash, backupId, removed, preserved };
  } catch (error) {
    try {
      restoreJournal(journal, new Set(), fresh.projectRoot);
      fs.rmSync(backupRoot, { recursive: true, force: true });
      return { ok: false, reason: "write-failed-rolled-back", message: error.message, removed: [], preserved: [], rolledBack: true };
    } catch (rollbackError) {
      return { ok: false, reason: "write-failed-rollback-failed", message: `${error.message}; rollback: ${rollbackError.message}`,
        removed: [], preserved: [], backupId };
    }
  }
}

function clean(projectRootInput, options = {}) {
  const plan = buildCleanPlan(projectRootInput);
  if (options.dryRun === true) return { ...publicCleanPlan(plan), dryRun: true };
  return applyCleanPlan(plan, options);
}

function publicInstallPlan(plan) {
  return { ok: true, kind: "asset-install", projectRoot: plan.projectRoot,
    integration: plan.installOptions, runtimeIgnore: { rel: ".wl-skills/state/.gitignore", action: plan.stateIgnoreHash ? "merge" : "add", currentHash: plan.stateIgnoreHash, entries: ["*/runs/", "*/cache/", "*/backups/"] }, configuration: { rel: normalizeRel(path.relative(plan.projectRoot, plan.configFile)), action: plan.configHash ? "update" : "add", currentHash: plan.configHash, wlSkills: plan.plannedConfig }, planHash: plan.planHash, summary: plan.summary,
    mcp: { layoutVersion: plan.managedMcp.layoutVersion, hosts: selectedMcpHosts(plan.installOptions), diagnostics: plan.mcpDiagnostics },
    actions: plan.actions.map(({ rel, action, sourceHash, currentHash }) => ({ rel, action, sourceHash, currentHash })) };
}

function publicCleanPlan(plan) {
  if (!plan.ok) return plan;
  return { ok: true, kind: "asset-clean", projectRoot: plan.projectRoot, planHash: plan.planHash,
    mcp: { layoutVersion: plan.managedMcp.layoutVersion, diagnostics: plan.mcpDiagnostics },
    actions: plan.actions.map(({ rel, action, currentHash }) => ({ rel, action, currentHash })),
    summary: plan.actions.reduce((total, item) => { total[item.action] = (total[item.action] || 0) + 1; return total; }, {}) };
}

function check(projectRootInput) {
  const projectRoot = path.resolve(projectRootInput);
  let manifest;
  try {
    manifest = readManifest(projectRoot);
  } catch (error) {
    return { ok: false, projectRoot, errors: [error.message], drift: [] };
  }
  if (!manifest) {
    return { ok: false, projectRoot, errors: [`缺少 ${MANIFEST_NAME}`], drift: [] };
  }
  const drift = [];
  const mcp = managedMcpPlan(projectRoot, manifest, { ...(manifest.integration || {}), mcp: manifest.mcp === true });
  for (const [rel, owned] of Object.entries(manifest.files)) {
    if (mcp.transferred.has(rel)) continue;
    const destination = resolveWithin(projectRoot, rel);
    if (!fs.existsSync(destination)) drift.push({ rel, status: "missing" });
    else {
      try {
        if (["block", "mcp"].includes(owned.kind) || ["block", "mcp"].includes(owned.scope)
          ? shared.contributionModified(fs.readFileSync(destination, "utf8"), owned, OWNER)
          : hashManagedFile(destination) !== owned.installedHash) drift.push({ rel, status: "modified" });
      } catch { drift.push({ rel, status: "modified" }); }
    }
  }
  for (const file of mcp.files) if (!["none"].includes(file.action)) drift.push({ rel: file.path, status: file.before === null ? "missing" : "modified", reason: file.reason });
  return { ok: drift.length === 0, projectRoot, version: manifest.version, retained: manifest.retained === true, errors: [], drift };
}

module.exports = {
  MANIFEST_NAME,
  SOURCE_ROOT,
  LEGACY_MANIFEST_NAME,
  applyPlan,
  applyCleanPlan,
  buildPlan,
  buildCleanPlan,
  check,
  clean,
  publicInstallPlan,
  publicCleanPlan,
  sourceEntries,
  walkFiles,
};
