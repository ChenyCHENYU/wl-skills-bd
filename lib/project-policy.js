"use strict";

// One effective policy for templates, scanning and diagnostics.
// Existing rules.local.json values remain valid unless the profile pins a different pair.
const fs = require("node:fs");
const path = require("node:path");
const { resolveWithin } = require("./manifest");
const { validateGovernance, DEFAULT_GOVERNANCE } = require("./governance");
const DEFAULT_PROFILE = require("../files/.wl-skills-bd/config.json").defaultProfile;
const RULES_FILE = ".wl-skills-bd/rules.local.json";

function isAuditProfile(profile) {
  return profile?.status === "audit-only" && profile.codegenEnabled === false;
}

// 静态 SQL 匹配使用大写键。仅接受完整的小写标识符，继续按同一套规则核验保留列与冲突。
function auditColumn(policy, profile) {
  const column = policy.softDelete?.column;
  if (!isAuditProfile(profile) || typeof column !== "string" || !/^[a-z][a-z0-9_]{0,62}$/.test(column)) return policy;
  return { ...policy, softDelete: { ...policy.softDelete, column: column.toUpperCase() } };
}

function policyError(policyFile, message) {
  return Object.assign(new Error(`${policyFile}: ${message}`), { policyFile });
}

function readPolicyJson(file, rel) {
  let value;
  try { value = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { throw policyError(rel, "JSON 无法解析"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw policyError(rel, "配置根节点必须是对象");
  return value;
}

function readRules(root) {
  const file = resolveWithin(root, RULES_FILE);
  if (!fs.existsSync(file)) return null;
  const rules = readPolicyJson(file, RULES_FILE);
  if (rules.schemaVersion !== 1) throw new Error(`${RULES_FILE} 只支持 schemaVersion=1`);
  return rules;
}

function readProfile(projectRoot, profileId) {
  const configRel = ".wl-skills-bd/config.json";
  const config = resolveWithin(projectRoot, configRel);
  profileId ??= fs.existsSync(config) ? readPolicyJson(config, configRel).defaultProfile ?? DEFAULT_PROFILE : DEFAULT_PROFILE;
  if (typeof profileId !== "string" || !/^[a-z][a-z0-9-]+$/.test(profileId)) throw policyError(configRel, "profileId 不合法");
  const rel = `.wl-skills-bd/profiles/${profileId}.json`;
  const custom = resolveWithin(projectRoot, rel);
  const file = fs.existsSync(custom) ? custom : path.join(__dirname, "../files", rel);
  if (!fs.existsSync(file)) throw policyError(configRel, `未找到兼容性 profile：${profileId}`);
  const raw = readPolicyJson(file, rel);
  const base = auditColumn(raw, raw);
  if (base.id !== profileId || base.schemaVersion !== 1) throw policyError(rel, "profile id/schemaVersion 不匹配");
  let profile = base;
  let source = file === custom ? rel : "package";
  let explicitValues = ["activeValue", "deletedValue"].some(key =>
    profile.softDelete?.[key] !== undefined && profile.softDelete[key] !== DEFAULT_GOVERNANCE.softDelete[key]);
  let localDelete;
  const local = ".wl-skills-bd/profile.local.json";
  const localOverrideFile = resolveWithin(projectRoot, local);
  if (fs.existsSync(localOverrideFile)) {
    const localOverride = auditColumn(readPolicyJson(localOverrideFile, local), base);
    localDelete = localOverride.softDelete;
    explicitValues ||= localDelete?.activeValue !== undefined;
    if (localOverride.softDelete) source = local;
    const allowedKeys = new Set(["schemaVersion", "profileId", "softDelete", "auditTime", "idPolicy", "auditColumns"]);
    const unknownKeys = Object.keys(localOverride).filter((key) => !allowedKeys.has(key));
    if (localOverride.schemaVersion !== 1 || localOverride.profileId !== profileId || unknownKeys.length > 0) {
      throw policyError(local, "profile.local.json schemaVersion/profileId/属性不合法");
    }
    if (!localOverride.softDelete && !localOverride.auditTime && !localOverride.idPolicy && !localOverride.auditColumns) {
      throw policyError(local, "profile.local.json 至少覆盖 softDelete/auditTime/idPolicy/auditColumns 之一");
    }
    const localValidation = validateGovernance(localOverride);
    if (!localValidation.ok) {
      throw policyError(local, `本地治理覆盖非法：${localValidation.errors.join("；")}`);
    }
    profile = {
      ...profile,
      ...(localOverride.softDelete ? {
        softDelete: { ...(profile.softDelete || {}), ...localOverride.softDelete },
      } : {}),
      ...(localOverride.auditTime ? {
        auditTime: { ...(profile.auditTime || {}), ...localOverride.auditTime },
      } : {}),
      ...(localOverride.idPolicy ? {
        idPolicy: { ...(profile.idPolicy || {}), ...localOverride.idPolicy },
      } : {}),
      ...(localOverride.auditColumns ? {
        auditColumns: { ...(profile.auditColumns || {}), ...localOverride.auditColumns },
      } : {}),
    };
  }
  const validation = validateGovernance(profile);
  if (!validation.ok) {
    const fromOverride = profile !== base && validateGovernance(base).ok;
    throw policyError(fromOverride ? local : rel, `治理列 profile 非法：${validation.errors.join("；")}`);
  }
  return { file, profile: { ...profile, softDelete: validation.governance.softDelete }, explicitValues, localDelete, source };
}

function effectiveDeletePolicy(softDelete, rules, locked = true) {
  const legacy = rules?.softDelete;
  if (legacy === undefined) return softDelete;
  if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) throw new Error("softDelete 必须是对象");
  if (Object.keys(legacy).some(key => !["activeValue", "deletedValue"].includes(key))) {
    throw new Error("rules.local.json.softDelete 仅接受 activeValue/deletedValue。列名请放入 profile.local.json");
  }
  if (!Object.hasOwn(legacy, "activeValue") || !Object.hasOwn(legacy, "deletedValue")) {
    throw new Error("softDelete 必须同时提供 activeValue 和 deletedValue");
  }
  const validation = validateGovernance({ softDelete: { ...softDelete, ...legacy } });
  if (!validation.ok) throw new Error(validation.errors.join("；"));
  if (locked && (softDelete.activeValue !== legacy.activeValue || softDelete.deletedValue !== legacy.deletedValue)) {
    throw new Error(`rules.local.json 软删除值与上级或 profile 不一致，请移除重复配置。当前基线 ${softDelete.column} 有效 ${softDelete.activeValue}，删除 ${softDelete.deletedValue}`);
  }
  return validation.governance.softDelete;
}

module.exports = { RULES_FILE, readRules, readProfile, effectiveDeletePolicy, isAuditProfile };
