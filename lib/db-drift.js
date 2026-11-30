"use strict";

/**
 * db-drift：线上库结构 ↔ 契约/Flyway 的漂移检测 + DDL 执行账本
 *
 * 背景：2026-08-20 事故——pl_slab_main 被现场直接 ALTER 加 4 列、pl_fin_plan
 * 无主出现在库里，均绕过 codegen/Flyway/审批，仅靠人工 CHANGELOG 事后发现。
 *
 * 闭环设计：
 * - `db drift --snapshot <file>`：对账“DBA 导出的结构快照” vs 契约 + 迁移推导结构
 *   · 库有、契约+迁移+账本都没有 → error（无源变更，直接改库）
 *   · 库缺、契约有 → error（迁移未执行/漏建）
 * - `db executed`：把已审批执行的 DDL 记入 ddl-ledger（带 planHash/审批单），
 *   drift 检测时对账本内变更放行并标“已审批”。
 *
 * 本模块不连接数据库：快照由 DBA/只读账号导出（安全边界与包一致：DDL 只生成不执行）。
 */

const fs = require("fs");
const path = require("path");
const fileTransaction = require("./file-transaction");
const crypto = require("crypto");
const sourceIndex = require("./source-index");
const { resolveWithin, hashFile } = require("./manifest");

const LEDGER_FILE = ".wl-skills/state/bd/ddl-ledger.json";
const LEGACY_LEDGER_FILE = ".wl-skills-bd/.state/ddl-ledger.json";
const MAX_LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function readJsonIfExists(file) {
  try {
    let text = fs.readFileSync(file, "utf8");
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function normalizeRel(rel) {
  return rel.split(path.sep).join("/");
}

/**
 * 解析结构快照。兼容 columns:["id"]；推荐 columns:[{name,ordinal,dbType,nullable,defaultValue,comment}]。
 */
function loadSnapshot(file) {
  const parsed = readJsonIfExists(file);
  if (!parsed) return { ok: false, errors: [`快照文件不存在或不是合法 JSON：${file}`], tables: new Map() };
  return parseSnapshot(parsed);
}

function snapshotNullable(value) {
  if (typeof value === "boolean") return value;
  if (value === 0 || value === "0") return false;
  if (value === 1 || value === "1") return true;
  return undefined;
}

function parseSnapshot(parsed) {
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tables) ? parsed.tables : null;
  if (!rows) return { ok: false, errors: ["快照格式：顶层数组或 {tables:[{name,columns:[...]}]}"], tables: new Map() };
  const tables = new Map();
  for (const row of rows) {
    const name = row.table || row.name;
    if (!name || !Array.isArray(row.columns)) continue;
    const fields = row.columns.map((column, index) => {
      const object = column && typeof column === "object" ? column : {};
      const fieldName = String(object.name || object.column || column).trim();
      return {
        name: fieldName,
        key: fieldName.toLowerCase(),
        ordinal: Number.isInteger(object.ordinal) ? object.ordinal : index + 1,
        dbType: object.dbType || object.type,
        nullable: typeof object.nullable === "boolean" ? object.nullable : undefined,
        defaultValue: Object.prototype.hasOwnProperty.call(object, "defaultValue") ? object.defaultValue : object.default,
        comment: object.comment,
      };
    });
    tables.set(String(name).toLowerCase(), {
      name: String(name),
      comment: row.comment,
      columns: new Set(fields.map((field) => field.key)),
      fields,
    });
  }
  return { ok: true, errors: [], tables };
}

function releaseSnapshot(exported, facts = {}) {
  const envelope = Array.isArray(exported) ? null : exported;
  const environment = facts.environment ?? envelope?.environment;
  const targetId = facts.targetId ?? envelope?.targetId;
  const exportedAt = facts.exportedAt ?? envelope?.exportedAt;
  const metadata = { environment, targetId, exportedAt };
  if (typeof environment !== "string" || !/^[\w-]+$/.test(environment) || typeof targetId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(targetId)
    || typeof exportedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(exportedAt) || !Number.isFinite(Date.parse(exportedAt))) {
    throw new Error("须提供实际导出的 environment、targetId 和带时区的 ISO exportedAt；工具不会推测或刷新它们");
  }
  if (Object.entries(metadata).some(([key, value]) => envelope?.[key] !== undefined && envelope[key] !== value)) {
    throw new Error("导出文件已有的环境、目标或采集时刻与指定值不一致");
  }
  const rows = envelope ? envelope.tables : exported;
  if (!Array.isArray(rows) || !rows.length) throw new Error("快照输入须为非空的结构导出行数组或 {tables:[...]}");
  const grouped = Array.isArray(rows[0]?.columns);
  const groups = new Map();
  for (const row of rows) {
    const table = row?.table ?? (grouped ? row?.name : null);
    const key = typeof table === "string" && table.trim().toLowerCase();
    if (!key || Array.isArray(row.columns) !== grouped || grouped && (!row.columns.length || groups.has(key))) {
      throw new Error("快照含缺失表名、重复表、空列或混用平展和分组导出");
    }
    if (!groups.has(key)) groups.set(key, { name: table.trim(), columns: [], names: new Set() });
    const target = groups.get(key);
    for (const column of grouped ? row.columns : [row]) {
      const name = column?.name;
      const dbType = column?.dbType ?? column?.type;
      const nullable = snapshotNullable(column?.nullable);
      if (typeof name !== "string" || !name.trim() || typeof dbType !== "string" || !dbType.trim() || nullable === undefined) {
        throw new Error(`表 ${table} 存在缺少 name、dbType 或明确 nullable 的列`);
      }
      const normalized = name.trim().toLowerCase();
      if (target.names.has(normalized)) throw new Error(`表 ${table} 重复导出列 ${name}`);
      target.names.add(normalized);
      const { ordinal, defaultValue, comment } = column;
      target.columns.push({ name: name.trim(), dbType: dbType.trim(), nullable, ordinal, defaultValue, comment });
    }
  }
  return { ...metadata, tables: [...groups.values()].map(({ name, columns }) => ({ name, columns })) };
}

function loadReleaseSnapshot(root, rel, facts) {
  if (!rel) throw new Error("db snapshot-format 需要 --snapshot <实际导出JSON>");
  const file = resolveWithin(root, rel);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2 * 1024 * 1024) throw new Error("快照须是项目内、不超过 2MiB 的普通 JSON 文件");
  const exported = readJsonIfExists(file);
  if (!exported) throw new Error("无法读取快照 JSON");
  return releaseSnapshot(exported, facts);
}

// 从统一 Source Index 汇聚表->字段集，避免模块配置存在时全仓猜事实源。
function collectFromContracts(projectRoot, contractsRel, diagnostics = []) {
  const result = sourceIndex.collectContractTables(projectRoot, { contractsRel, persistCache: false });
  diagnostics.push(...result.index.diagnostics);
  return result.tables;
}

/** 粗粒度迁移推导：从 db/migration/**.sql 提取 CREATE TABLE 表名与 ADD COLUMN 列 */
function collectFromMigrations(projectRoot, migrationRel, diagnostics = []) {
  const index = sourceIndex.buildSourceIndex(projectRoot, { migrationRel, persistCache: false });
  diagnostics.push(...index.diagnostics);
  const roots = migrationRel ? [migrationRel] : index.migrationRoots;
  const tables = new Map();
  const walk = (dir) => {
    let stat;
    try { stat = fs.lstatSync(dir); } catch (error) {
      if (error.code !== "ENOENT" || migrationRel) diagnostics.push({ code: "MIGRATION_SCAN_INCOMPLETE",
        file: normalizeRel(path.relative(projectRoot, dir)), message: error.message });
      return;
    }
    if (stat.isSymbolicLink()) {
      diagnostics.push({ code: "MIGRATION_SCAN_INCOMPLETE", file: normalizeRel(path.relative(projectRoot, dir)), message: "迁移路径是符号链接" });
      return;
    }
    if (!stat.isDirectory()) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) {
      diagnostics.push({ code: "MIGRATION_SCAN_INCOMPLETE", file: normalizeRel(path.relative(projectRoot, dir)), message: error.message });
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        diagnostics.push({ code: "MIGRATION_SCAN_INCOMPLETE", file: normalizeRel(path.relative(projectRoot, full)), message: "迁移路径是符号链接" });
        continue;
      }
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.name.toLowerCase().endsWith(".sql")) continue;
      let sql;
      try { sql = fs.readFileSync(full, "utf8"); } catch (error) {
        diagnostics.push({ code: "MIGRATION_SCAN_INCOMPLETE", file: normalizeRel(path.relative(projectRoot, full)), message: error.message });
        continue;
      }
      for (const m of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?[`\[]?([\w$]+)[`\]]?/gi)) {
        const t = m[1].toLowerCase();
        if (!tables.has(t)) tables.set(t, new Set());
      }
      for (const m of sql.matchAll(/alter\s+table\s+[`\[]?([\w$]+)[`\]]?\s+add\s+(?:column\s+)?[`\[]?([\w$]+)[`\]]?/gi)) {
        const t = m[1].toLowerCase();
        if (!tables.has(t)) tables.set(t, new Set());
        tables.get(t).add(m[2].toLowerCase());
      }
    }
  };
  for (const rel of roots) {
    try { walk(resolveWithin(projectRoot, rel)); } catch (error) {
      diagnostics.push({ code: "MIGRATION_SCAN_INCOMPLETE", file: rel, message: error.message });
    }
  }
  return tables;
}

/** DDL 执行账本 */
function loadLedger(projectRoot) {
  const current = resolveWithin(projectRoot, LEDGER_FILE);
  const file = fs.existsSync(current) ? current : resolveWithin(projectRoot, LEGACY_LEDGER_FILE);
  if (!fs.existsSync(file)) return { ok: true, state: "missing", executed: [], file };
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    return { ok: false, reason: "ledger-invalid-json", errors: [error.message], executed: [], file };
  }
  if (!parsed || !Array.isArray(parsed.executed)) {
    return { ok: false, reason: "ledger-invalid-shape", errors: ["DDL 台账必须是 {executed: [...]}"], executed: [], file };
  }
  return { ok: true, state: "loaded", executed: parsed.executed, file };
}

function receiptId(entry) {
  return crypto.createHash("sha256").update(JSON.stringify({
    table: String(entry.table || "").toLowerCase(),
    column: String(entry.column || "").toLowerCase(),
    ddlPlanHash: entry.ddlPlanHash,
    migrationHash: entry.migrationHash,
    approvalRef: entry.approvalRef,
    sourceRef: entry.sourceRef,
    executedAt: entry.executedAt,
  })).digest("hex");
}

function validateLedgerEntry(entry, now = Date.now()) {
  const errors = [];
  const identifier = /^[A-Za-z][A-Za-z0-9_$#]{0,127}$/;
  if (!identifier.test(String(entry.table || ""))) errors.push("table 必须是 1~128 位数据库标识符");
  if (!identifier.test(String(entry.column || ""))) errors.push("column 必须是精确的 1~128 位列标识符；不允许整表通配");
  if (!/^[a-f0-9]{64}$/.test(String(entry.ddlPlanHash || ""))) errors.push("ddlPlanHash 必须是已审批 DDL 计划的 64 位 sha256");
  if (!/^[a-f0-9]{64}$/.test(String(entry.migrationHash || ""))) errors.push("migrationHash 必须是迁移文件内容的 64 位 sha256");
  for (const field of ["approvalRef", "sourceRef", "executedBy"]) {
    const value = String(entry[field] || "").trim();
    if (!value || value.length > 256) errors.push(`${field} 必须是 1~256 位非空文本`);
  }
  if (String(entry.note || "").length > 1000) errors.push("note 最多 1000 字符");
  const executedAt = Date.parse(entry.executedAt);
  const expiresAt = Date.parse(entry.expiresAt);
  if (!Number.isFinite(executedAt)) errors.push("executedAt 必须是合法 ISO 时间");
  if (!Number.isFinite(expiresAt)) errors.push("expiresAt 必须是合法 ISO 时间");
  if (Number.isFinite(executedAt) && executedAt > now + 5 * 60 * 1000) errors.push("executedAt 不得晚于当前时间 5 分钟以上");
  if (Number.isFinite(executedAt) && Number.isFinite(expiresAt)) {
    if (expiresAt <= now) errors.push("expiresAt 必须晚于当前时间");
    if (expiresAt <= executedAt) errors.push("expiresAt 必须晚于 executedAt");
    if (expiresAt - executedAt > MAX_LEDGER_TTL_MS) errors.push("DDL 台账宽限期不得超过 7 天");
  }
  return errors;
}

function buildLedgerPlan(projectRoot, entry) {
  const ledger = loadLedger(projectRoot);
  if (!ledger.ok) return { ok: false, reason: ledger.reason, errors: ledger.errors, applied: [] };
  const normalized = {
    table: String(entry.table || "").trim(),
    column: String(entry.column || "").trim(),
    ddlPlanHash: String(entry.ddlPlanHash || entry.planHash || "").trim(),
    migrationHash: String(entry.migrationHash || "").trim(),
    approvalRef: String(entry.approvalRef || "").trim(),
    sourceRef: String(entry.sourceRef || "").trim(),
    executedBy: String(entry.executedBy || "").trim(),
    executedAt: String(entry.executedAt || "").trim(),
    expiresAt: String(entry.expiresAt || "").trim(),
    note: String(entry.note || "").trim(),
  };
  const errors = validateLedgerEntry(normalized);
  if (errors.length > 0) return { ok: false, reason: "ledger-entry-invalid", errors, applied: [] };
  const identity = receiptId(normalized);
  const existing = ledger.executed.find((item) => item && item.receiptId === identity);
  const record = existing || { ...normalized, receiptId: identity, recordedAt: normalized.executedAt };
  const idempotent = Boolean(existing);
  const next = { executed: idempotent ? ledger.executed : [...ledger.executed, record] };
  const plan = fileTransaction.buildFilePlan(projectRoot, LEDGER_FILE, `${JSON.stringify(next, null, 2)}\n`, {
    kind: "ddl-ledger-append",
    metadata: { entry: record, total: next.executed.length, idempotent, sourceLedger: { rel: path.relative(projectRoot, ledger.file), sha256: fs.existsSync(ledger.file) ? hashFile(ledger.file) : null } },
  });
  return { ...plan, entry: record, total: next.executed.length, idempotent, receiptId: identity };
}

function publicLedgerPlan(plan) {
  if (!plan.ok) return plan;
  return {
    ...fileTransaction.publicFilePlan(plan),
    entry: plan.entry,
    total: plan.total,
    idempotent: plan.idempotent,
    receiptId: plan.receiptId,
  };
}

function applyLedgerPlan(plan, options = {}) {
  if (plan.ok && plan.metadata?.sourceLedger) {
    const source = resolveWithin(plan.projectRoot, plan.metadata.sourceLedger.rel);
    if ((fs.existsSync(source) ? hashFile(source) : null) !== plan.metadata.sourceLedger.sha256) return { ok: false, reason: "plan-changed", applied: [] };
  }
  const result = fileTransaction.applyFilePlan(plan, options);
  return {
    ...result,
    total: plan.total,
    idempotent: plan.idempotent,
    receiptId: plan.receiptId,
    file: normalizeRel(LEDGER_FILE),
  };
}

function appendLedger(projectRoot, entry, options = {}) {
  const plan = buildLedgerPlan(projectRoot, entry);
  if (!plan.ok) return plan;
  return applyLedgerPlan(plan, options);
}

/** 账本内已审批的 表/列 → 放行集合 */
function approvedFromLedger(ledger) {
  const approved = new Map(); // table -> Set<column|"*">
  for (const e of ledger.executed) {
    if (!e || !e.table || !e.expiresAt || Date.parse(e.expiresAt) <= Date.now()) continue;
    if (validateLedgerEntry(e).length > 0) continue;
    const t = String(e.table).toLowerCase();
    if (!approved.has(t)) approved.set(t, new Set());
    if (!e.column) continue;
    approved.get(t).add(String(e.column).toLowerCase());
  }
  return approved;
}

/**
 * 漂移检测主入口
 * @param projectRoot 项目根
 * @param snapshotFile DBA 导出的结构快照 JSON
 */
function detectDrift(projectRoot, snapshotFile, options = {}) {
  const prefix = String(options.tablePrefix ?? "").trim().toLowerCase();
  const snap = loadSnapshot(snapshotFile);
  if (!snap.ok) return { ok: false, errors: snap.errors, issues: [] };

  const sourceDiagnostics = [];
  const contracts = collectFromContracts(projectRoot, options.contractsRel, sourceDiagnostics);
  const migrations = collectFromMigrations(projectRoot, options.migrationRel, sourceDiagnostics);
  if (sourceDiagnostics.length > 0) {
    const diagnostics = [...new Map(sourceDiagnostics.map((item) => [`${item.code}:${item.file}:${item.message}`, item])).values()];
    return { ok: false, status: "partial", reason: "source-incomplete", errors: diagnostics,
      issues: [], diagnostics, summary: { tables: snap.tables.size, expectedTables: 0, errors: diagnostics.length, warns: 0 } };
  }
  const dbSpec = require("./db-spec");
  const spec = dbSpec.loadDbSpec(projectRoot);
  const ledger = loadLedger(projectRoot);
  if (!ledger.ok) return { ok: false, reason: ledger.reason, errors: ledger.errors, issues: [], summary: { tables: snap.tables.size, errors: 1, warns: 0, ledgerEntries: 0 } };
  const approved = approvedFromLedger(ledger);

  // 期望结构 = 契约字段 ∪ 迁移推导（契约未建但有迁移建表的，字段以迁移为准）
  const expected = new Map();
  if (spec.ok) {
    for (const [table, definition] of spec.tables) {
      expected.set(table, new Set(definition.fields.map((field) => field.key)));
    }
  }
  for (const [t, cols] of contracts) {
    if (!expected.has(t)) expected.set(t, new Set());
    for (const column of cols) expected.get(t).add(column);
  }
  for (const [t, cols] of migrations) {
    if (!expected.has(t)) expected.set(t, new Set());
    for (const c of cols) expected.get(t).add(c);
  }

  if (prefix && ![...snap.tables.keys(), ...expected.keys()].some(table => table.startsWith(prefix))) {
    const message = `快照与项目事实源均未找到前缀为 ${prefix} 的表，无法验证该范围`;
    return { ok: false, status: "partial", reason: "no-tables-in-scope", errors: [message], issues: [], diagnostics: [],
      summary: { tables: 0, expectedTables: 0, errors: 1, warns: 0, ledgerEntries: ledger.executed.length } };
  }

  const issues = [];
  if (ledger.corrupt) {
    issues.push({ kind: "ledger-corrupt", severity: "error", table: "*", column: "*", message: `DDL 账本无法解析：${normalizeRel(LEDGER_FILE)}；为避免误放行，必须修复或恢复账本后重试` });
  }
  for (const [table, live] of snap.tables) {
    if (prefix && !table.startsWith(prefix)) continue;
    const liveCols = live.columns;
    const expectCols = expected.get(table);
    if (!expectCols) {
      issues.push({
        kind: "unclaimed-table", severity: "error", table, column: "*",
        message: `线上表 ${table} 不存在于任何契约/Flyway 迁移（无主表；若合法请经审批记入 ${normalizeRel(LEDGER_FILE)}）`,
      });
      continue;
    }
    for (const col of liveCols) {
      if (expectCols.has(col)) continue;
      const ledgerCols = approved.get(table);
      if (ledgerCols && ledgerCols.has(col)) {
        issues.push({
          kind: "approved-drift", severity: "warn", table, column: col,
          message: `列 ${table}.${col} 处于有时限的现场变更宽限期（${normalizeRel(LEDGER_FILE)}）；到期前必须回写文档、契约和 Flyway`,
        });
        continue;
      }
      issues.push({
        kind: "unclaimed-column", severity: "error", table, column: col,
        message: `线上列 ${table}.${col} 无任何来源（契约/Flyway/账本均无）：疑似绕过审批直接改库；补登记迁移或经审批记入账本`,
      });
    }
    for (const col of expectCols) {
      if (!liveCols.has(col)) {
        issues.push({
          kind: "missing-in-db", severity: "error", table, column: col,
          message: `契约/迁移声明了 ${table}.${col}，但线上快照缺失：迁移未执行或快照过期`,
        });
      }
    }
    const specTable = spec.tables.get(table);
    if (specTable && live.fields.some((field) => field.dbType !== undefined || field.comment !== undefined)) {
      const byKey = new Map(live.fields.map((field) => [field.key, field]));
      for (const expectedField of specTable.fields) {
        const actual = byKey.get(expectedField.key);
        if (!actual) continue;
        if (actual.name !== expectedField.name) {
          issues.push({ kind: "column-case", severity: "error", table, column: actual.name, message: `${table}.${actual.name} 大小写与文档 ${expectedField.name} 不一致` });
        }
        if (actual.ordinal !== expectedField.ordinal) {
          issues.push({ kind: "column-order", severity: "error", table, column: actual.name, message: `${table}.${actual.name} 序号 ${actual.ordinal}，文档要求 ${expectedField.ordinal}` });
        }
        if (expectedField.dbType !== undefined && dbSpec.normalizeType(actual.dbType) !== dbSpec.normalizeType(expectedField.dbType)) {
          issues.push({ kind: "column-type", severity: "error", table, column: actual.name, message: `${table}.${actual.name} 类型 ${actual.dbType}，文档要求 ${expectedField.dbType}` });
        }
        if (expectedField.nullable !== undefined && actual.nullable !== expectedField.nullable) {
          issues.push({ kind: "column-nullable", severity: "error", table, column: actual.name, message: `${table}.${actual.name} nullable=${actual.nullable}，文档要求 ${expectedField.nullable}` });
        }
        if (expectedField.defaultValue !== undefined
          && dbSpec.normalizeDefault(actual.defaultValue) !== dbSpec.normalizeDefault(expectedField.defaultValue)) {
          issues.push({ kind: "column-default", severity: "error", table, column: actual.name, message: `${table}.${actual.name} 默认值与文档不一致` });
        }
        if (expectedField.comment && String(actual.comment || "") !== expectedField.comment) {
          issues.push({ kind: "column-comment", severity: "error", table, column: actual.name, message: `${table}.${actual.name} 注释与文档不一致` });
        }
      }
    }
  }
  for (const [table] of expected) {
    if (prefix && !table.startsWith(prefix)) continue;
    if (!snap.tables.has(table)) {
      issues.push({ kind: "missing-table", severity: "error", table, column: "*", message: `契约/Flyway 声明了表 ${table}，但线上快照完全缺失：迁移未执行或快照过期` });
    }
  }
  const errors = issues.filter((i) => i.severity === "error").length;
  const warns = issues.filter((i) => i.severity === "warn").length;
  return {
    ok: errors === 0,
    status: errors > 0 ? "failed" : warns > 0 ? "warning" : "passed",
    errors: issues.filter((item) => item.severity === "error"),
    issues,
    diagnostics: ledger.corrupt ? [{ code: "LEDGER_CORRUPT", message: `DDL 账本无法解析：${normalizeRel(LEDGER_FILE)}` }] : [],
    summary: { tables: snap.tables.size, expectedTables: expected.size, errors, warns, ledgerEntries: ledger.executed.length },
  };
}

/** 快照导出辅助（v0.26）：给 DBA/只读账号的导出 SQL 与 JSON 格式模板，降低 drift 对账摩擦。 */
function snapshotTemplate(database) {
  const db = database === "mysql" ? "mysql" : "oracle";
  const sql = db === "mysql"
    ? [
      "-- MySQL：导出指定库的全表结构快照（只读，替代手工 DESC）",
      "SELECT t.TABLE_NAME AS `table`,",
      "       c.COLUMN_NAME AS name, c.ORDINAL_POSITION AS ordinal, c.COLUMN_TYPE AS dbType,",
      "       (c.IS_NULLABLE = 'YES') AS nullable, c.COLUMN_DEFAULT AS defaultValue, c.COLUMN_COMMENT AS comment",
      "FROM information_schema.TABLES t",
      "JOIN information_schema.COLUMNS c ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME",
      "WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_TYPE = 'BASE TABLE'",
      "ORDER BY t.TABLE_NAME, c.ORDINAL_POSITION;",
    ].join("\n")
    : [
      "-- Oracle：导出当前用户的全表结构快照（只读）",
      "SELECT t.TABLE_NAME AS \"table\",",
      '       c.COLUMN_NAME AS "name", c.COLUMN_ID AS "ordinal",',
      '       c.DATA_TYPE || CASE WHEN c.DATA_PRECISION IS NOT NULL THEN \'(\' || c.DATA_PRECISION || CASE WHEN c.DATA_SCALE > 0 THEN \',\' || c.DATA_SCALE ELSE \'\' END || \')\' ELSE \'\' END AS "dbType",',
      '       CASE WHEN c.NULLABLE = \'Y\' THEN 1 ELSE 0 END AS "nullable", c.DATA_DEFAULT AS "defaultValue",',
      '       (SELECT cc.COMMENTS FROM USER_COL_COMMENTS cc WHERE cc.TABLE_NAME = c.TABLE_NAME AND cc.COLUMN_NAME = c.COLUMN_NAME) AS "comment"',
      "FROM USER_TABLES t",
      "JOIN USER_TAB_COLUMNS c ON c.TABLE_NAME = t.TABLE_NAME",
      "ORDER BY t.TABLE_NAME, c.COLUMN_ID;",
    ].join("\n");
  return [
    "# 数据库结构快照导出指南",
    "",
    "目的：将 DBA 或只读采集任务的实际结构导出用于漂移对账和逐环境验收。",
    "",
    "## 第 1 步：执行导出 SQL（" + db + "，只读）",
    "",
    "```sql",
    sql,
    "```",
    "",
    "## 第 2 步：按查询结果导出 JSON 行（旧的分组 columns 格式仍可使用）",
    "",
    "```json",
    "[",
    '  { "table": "equipment", "name": "equipment_code", "ordinal": 1, "dbType": "VARCHAR(32)", "nullable": 1, "comment": "设备编码" }',
    "]",
    "```",
    "",
    "## 第 3 步：用实际采集标识与时间生成验收快照，然后对账",
    "",
    "```bash",
    'wl-skills-bd db snapshot-format --snapshot export.json --environment "$DB_ENVIRONMENT" --target-id "$DB_TARGET_ID" --exported-at "$DB_EXPORTED_AT" --output snapshot.json',
    "wl-skills-bd db drift --snapshot snapshot.json",
    "```",
    "",
    "environment、targetId 和 exportedAt 由实际采集任务提供。targetId 使用项目声明的非敏感标识；保留采集时刻，不使用格式化时钟替代。没有这些元数据的历史数组仍可用于漂移对账。",
  ].join("\n");
}

module.exports = {
  LEDGER_FILE,
  MAX_LEDGER_TTL_MS,
  loadSnapshot,
  loadReleaseSnapshot,
  parseSnapshot,
  collectFromContracts,
  collectFromMigrations,
  loadLedger,
  receiptId,
  applyLedgerPlan,
  appendLedger,
  buildLedgerPlan,
  publicLedgerPlan,
  snapshotTemplate,
  validateLedgerEntry,
  detectDrift,
};
