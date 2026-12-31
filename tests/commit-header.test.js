"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { loadPolicy, validateCommitMessage, validateMessage } = require("../lib/commit-policy");
const example = require("../files/.wl-skills-bd/catalog.config.example.json");
const schema = require("../files/.wl-skills-bd/schemas/catalog-config.schema.json");

test("普通提交标题整行含前缀最多 100 个字符", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-commit-header-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, ".wl-skills-bd");
  fs.mkdirSync(directory);
  function writeConfig(maxHeaderLength) {
    const commit = { ...example.commit, maxHeaderLength };
    fs.writeFileSync(path.join(directory, "catalog.config.json"), JSON.stringify({ ...example, commit }));
  }
  const header = (length) => "fix(order): 功能-".padEnd(length, "甲");
  const lengthRule = schema.properties.commit.properties.maxHeaderLength;
  assert.equal(example.commit.maxHeaderLength, 100);
  assert.equal(lengthRule.default, 100);
  assert.equal(lengthRule.maximum, 100);
  writeConfig(undefined);
  assert.equal(loadPolicy(root).config.commit.maxHeaderLength, 100);
  for (const size of [99, 100, 101]) {
    const result = validateMessage(root, `${header(size)}\r\n\r\n${"补".repeat(120)}`);
    assert.equal(result.ok, size <= 100);
    if (!result.ok) assert.equal(result.errors[0].code, "COMMIT_LENGTH");
  }
  assert.equal(validateMessage(root, header(100) + " ").errors[0].code, "COMMIT_LENGTH");
  writeConfig(80);
  assert.equal(validateMessage(root, header(81)).errors[0].code, "COMMIT_LENGTH");
  writeConfig(101);
  assert.equal(loadPolicy(root).ok, false);
  const direct = { ...example, commit: { ...example.commit, maxHeaderLength: 120 } };
  assert.equal(validateCommitMessage(header(101), direct).errors[0].code, "COMMIT_LENGTH");
});

test("新工程提交错误、CLI 和目录生成说明统一使用项目格式，未设置时保留两段式", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-commit-mode-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, ".wl-skills-bd");
  fs.mkdirSync(directory);
  const { buildCatalogPlan } = require("../lib/project-catalog");
  const cli = path.resolve(__dirname, "../bin/wl-skills-bd.js");
  function write(requireDetailSeparator, maxHeaderLength = 100) {
    const commit = { types: ["fix"], maxHeaderLength, requireDetailSeparator };
    fs.writeFileSync(path.join(directory, "catalog.config.json"), JSON.stringify({ ...example, commit }));
    return buildCatalogPlan(root, { full: true }).actions.find(item => item.rel.endsWith("/COMMIT_CONVENTION.md")).content;
  }
  const doc = write(false);
  assert.match(doc, /type\(scope\): message/);
  assert.match(doc, /100 个字符/);
  assert.doesNotMatch(doc, /功能点-具体内容|必须使用|feat\(/);
  const lines = doc.split("\n").filter(line => line.startsWith("fix("));
  assert.ok(lines.length > 0);
  for (const line of lines) assert.equal(validateMessage(root, line).ok, true, line);
  const valid = "fix(order): 修复空值处理";
  assert.ok(validateMessage(root, valid).ok);
  assert.ok(validateMessage(root, "fix(order): 查询-修复空值处理").ok);
  assert.ok(validateMessage(root, valid.padEnd(100, "甲")).ok);
  for (const message of ["fix（order）： 内容", "fix(order): 修改", "fix(other): 内容", "feat(order): 内容", valid.padEnd(101, "甲")]) {
    const result = validateMessage(root, message);
    assert.equal(result.ok, false);
    assert.match(result.errors[0].message, /type\(scope\): message.*100 个字符/);
    assert.doesNotMatch(result.errors[0].message, /功能点-具体内容/);
  }
  const failed = require("node:child_process").spawnSync(process.execPath, [cli, "commit", "validate", "--message", "bad"], { cwd: root, encoding: "utf8" });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /type\(scope\): message.*100 个字符/);
  assert.doesNotMatch(failed.stderr, /功能点-具体内容/);
  for (const legacy of [true, undefined]) {
    const legacyDoc = write(legacy, 80);
    assert.match(legacyDoc, /type\(scope\): 功能点-具体内容/);
    assert.match(legacyDoc, /80 个字符/);
    assert.match(validateMessage(root, "bad").errors[0].message, /功能点-具体内容.*80 个字符/);
    assert.equal(validateMessage(root, valid).ok, false);
    assert.ok(validateMessage(root, "fix(order): 查询-修复空值处理").ok);
  }
});
