#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const capabilities = require("../files/.wl-skills-bd/capabilities.json");
const { normalizeSkillStatus } = require("../lib/capabilities");
const { syncTaskDocs } = require("./sync-task-docs");

const ROOT = path.resolve(__dirname, "..");
const errors = [];

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function verifyStandardsIndex() {
  const index = read("files/.github/standards/index.md");
  if (!index.includes(`## ${capabilities.standards.count} 条后端规范清单`)) {
    errors.push(`standards/index.md 未声明 ${capabilities.standards.count} 条规范`);
  }
  for (const id of capabilities.standards.ids) {
    if (!new RegExp(`^\\| ${id}\\s+\\|`, "m").test(index)) errors.push(`standards/index.md 缺少规范 ${id}`);
  }
}

function verifySkillRegistry() {
  const registry = read("files/.github/skills/_registry.md");
  for (const skill of capabilities.skills.items) {
    const rel = skill.path.replace(/^files\/\.github\/skills\//, "");
    const line = registry.split(/\r?\n/).find((value) => value.includes(`](${rel}/SKILL.md)`));
    if (!line) {
      errors.push(`skills/_registry.md 缺少 ${skill.name}`);
      continue;
    }
    if (normalizeSkillStatus(line) !== skill.status) {
      errors.push(`skills/_registry.md 中 ${skill.name} 状态与 SKILL.md 不一致`);
    }
  }
}

function verifyActiveRuleRanges() {
  const currentFiles = [
    "README.md",
    "files/.github/standards/index.md",
    "files/.github/guides/architecture.md",
    "files/.github/guides/usage.md",
    "files/.github/guides/mcp-workflow.md",
    "files/.github/skills/_pipeline.md",
    "files/.github/standards/28-production-assurance.md",
    "mcp/registry.js",
    "mcp/tools/beRulesTools.js",
    "kit-internal/architecture.md",
    "kit-internal/rule-coverage.md",
    "files/.github/skills/core/convention-audit-be/SKILL.md",
    "files/.github/skills/core/convention-audit-be/USAGE.md",
    "files/.github/skills/ops/code-fix-be/SKILL.md",
    "files/.github/skills/test/unit-test-gen/SKILL.md",
  ];
  const expected = capabilities.backendRules.displayRange;
  for (const rel of currentFiles) {
    for (const [index, line] of read(rel).split(/\r?\n/).entries()) {
      if (/^\s*[-*].*(?:20\d{2}|v\d)/.test(line)) continue;
      const ranges = line.match(/B1(?:~|-)B\d+/g) || [];
      for (const range of ranges) {
        if (range.replace("-", "~") !== expected) errors.push(`${rel}:${index + 1} 使用过期规则范围 ${range}`);
      }
    }
  }
}

// 文档中的 "N 个 MCP" 数量必须与 registry 真实工具数一致，防止加工具后文档漂移
function verifyMcpToolCounts() {
  const { TOOLS } = require("../mcp/registry");
  const actual = TOOLS.length;
  const docFiles = [
    "README.md",
    "files/AGENTS.md",
    "files/.github/copilot-instructions.md",
    "files/.github/skills/_registry.md",
    "files/.github/guides/mcp-workflow.md",
    "files/.github/guides/architecture.md",
    "files/.github/guides/usage.md",
    "kit-internal/README.md",
    "kit-internal/architecture.md",
  ];
  for (const rel of docFiles) {
    const lines = read(rel).split(/\r?\n/);
    for (const [index, line] of lines.entries()) {
      const matches = [
        ...line.matchAll(/(\d+)\s*个(?:等价)?\s*MCP/g),
        ...line.matchAll(/MCP（(\d+)\s*个/g),
        ...line.matchAll(/暴露\s*(\d+)\s*个/g),
        ...((/MCP|mcp\//i.test(line)) ? line.matchAll(/(\d+)\s*个(?:等价)?\s*工具/g) : []),
      ];
      for (const match of matches) {
        if (Number(match[1]) !== actual) {
          errors.push(`${rel}:${index + 1} 声明 ${match[1]} 个 MCP 工具，registry 实际 ${actual} 个`);
        }
      }
    }
  }
}

function verifyMcpWriteCategories() {
  const { TOOLS } = require("../mcp/registry");
  const rows = new Map([...read("files/.github/guides/mcp-workflow.md").matchAll(/^\| `(wls_be_[a-z_]+)` \| ([^|]+)\|/gm)]
    .map(match => [match[1], match[2].trim()]));
  for (const tool of TOOLS) {
    const actual = rows.get(tool.name);
    const write = tool._meta["wl/sideEffects"].write;
    const valid = write === "readonly" ? actual === "只读" : write === "recorded" ? actual === "记录回执" : actual?.includes("受控写");
    if (!valid) errors.push(`guides/mcp-workflow.md 中 ${tool.name} 的类型 ${actual || "缺失"} 与实际 ${write} 不一致`);
  }
}

function verifyArchitectureCounts() {
  const architecture = read("files/.github/guides/architecture.md");
  const match = architecture.match(/(\d+) 条团队规范/);
  if (!match || Number(match[1]) !== capabilities.standards.count) {
    errors.push("guides/architecture.md 团队规范数量与 capabilities 不一致");
  }
}

// AGENTS.md 有序列表编号必须严格递增（曾出现三个 8 的漂移）
function verifyOrderedListNumbering() {
  for (const rel of ["files/AGENTS.md", "files/CLAUDE.md"]) {
    let previous = 0;
    for (const [index, line] of read(rel).split(/\r?\n/).entries()) {
      const match = line.match(/^(\d+)\.\s/);
      if (!match) {
        if (/^\S/.test(line)) previous = 0; // 列表结束
        continue;
      }
      const current = Number(match[1]);
      if (previous > 0 && current !== previous + 1) {
        errors.push(`${rel}:${index + 1} 有序列表编号从 ${previous} 跳到 ${current}`);
      }
      previous = current;
    }
  }
}

verifyStandardsIndex();
verifySkillRegistry();
verifyActiveRuleRanges();
verifyMcpToolCounts();
verifyMcpWriteCategories();
verifyArchitectureCounts();
verifyOrderedListNumbering();
errors.push(...syncTaskDocs());

if (errors.length > 0) {
  for (const error of errors) console.error(`doc-sync: ${error}`);
  process.exit(1);
}
console.log(`doc sync verified: standards=${capabilities.standards.count}, rules=${capabilities.backendRules.displayRange}, skills=${capabilities.skills.count}`);
