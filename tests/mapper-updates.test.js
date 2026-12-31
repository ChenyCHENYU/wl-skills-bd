"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { runBeRules } = require("../lib/be-rules");

const mapper = `package storage;
import org.apache.ibatis.annotations.Mapper;
@Mapper public interface RecordMapper {
    int updateOne(@Param("data") Map<String, Object> row, String author);
}`;
const base = `package sync;
import storage.RecordMapper;
public abstract class Receiver {
    private final RecordMapper records;
    protected final RecordMapper records() { return records; }
    protected abstract void updateExisting(Map<String, Object> data);
}`;

function inspect(t, files, rules = ["B18"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-mapper-updates-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, code] of Object.entries({ "RecordMapper.java": mapper, "Receiver.java": base, ...files })) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, code);
  }
  return runBeRules(root, { rules, workspace: false });
}

function handler(statement) {
  return `package sync;
public class Handler extends Receiver {
    @Override
    protected void updateExisting(Map<String, Object> row) {
        // A comment mentioning requireUpdated(...) is not a check.
        ${statement}
    }
}`;
}

test("实际 B18 回执保留零行风险，修复后复验才清除本条待核对项", t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bd-rows-receipt-")));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const runtime = require("../lib/task-runtime");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({devDependencies: {"@agile-team/wl-skills-bd":"*"}}));
  const target = "src/main/java/sync/Handler.java";
  fs.mkdirSync(path.join(root, "src/main/java/storage"), { recursive: true });
  fs.mkdirSync(path.join(root, "src/main/java/sync"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/main/java/storage/RecordMapper.java"), mapper);
  fs.writeFileSync(path.join(root, "src/main/java/sync/Receiver.java"), base);
  const runId = "zero-update";
  function verify(statement) {
    fs.writeFileSync(path.join(root, target), handler(statement));
    runtime.task(root, "检查后端零行假成功", {runId, targets:[target]});
    const start = runtime.validationStart(root, {runId, targets:[target], requestedRules:["B18"]});
    const result = runtime.validate(root, {rules:["B18"], workspace:false}, {changedFiles:[target]});
    return runtime.validationFinish(start, result, 0).checks.find(check => check.id === "B18");
  }
  const risk = verify("records().updateOne(row, actor());");
  assert.equal(risk.status, "unverified");
  assert.match(risk.reason, /Handler.java:6/);
  const single = runBeRules(root, {rules:["B18"], scanRel: target});
  assert.equal(single.issues[0].evidence, "discarded-mapper-update");
  assert.ok(single.execution.checkedFiles.includes("src/main/java/storage/RecordMapper.java"));
  assert.ok(single.execution.checkedFiles.includes("src/main/java/sync/Receiver.java"));
  assert.equal(verify("requireUpdated(row, records().updateOne(row, actor()));").status, "passed");
});

test("B18 检出继承访问器丢弃 MyBatis 更新行数，核对后复扫消项", t => {
  const call = "records().updateOne(row, actor())";
  const unsafe = { "Handler.java": handler(call + ";") };
  for (const rules of [["B18"], ["B18", "B20"], ["B18", "B5"]]) {
    const { issues, execution } = inspect(t, unsafe, rules);
    assert.equal(issues.length, 1);
    const [risk] = issues;
    assert.deepEqual([risk.rule, risk.file, risk.line, risk.col, risk.severity, risk.evidence],
      ["B18", "Handler.java", 6, 9, "warn", "discarded-mapper-update"]);
    assert.match(risk.message, /updateExisting.*RecordMapper.updateOne.*零行.*幂等/);
    assert.ok(execution.checkedFiles.includes("RecordMapper.java"));
    if (rules.length === 1) assert.equal(execution.transactionAnalysis, null);
  }
  assert.equal(inspect(t, unsafe, ["B20"]).issues.length, 0);
  for (const statement of [
    "requireUpdated(row, " + call + ");",
    "if (" + call + " == 0) throw new Conflict();",
    "int rows = " + call + "; verifyReadback(rows);",
    call + "; verifyIdempotentState(row);",
    "logger.info(\"records().updateOne(row, actor());\");",
    "/* " + call + "; */",
  ]) assert.equal(inspect(t, { "Handler.java": handler(statement) }).issues.length, 0, statement);
});

test("B18 能区分无条件报成功、已使用返回值、可选更新和批量操作", t => {
  const result = inspect(t, {
    "RecordMapper.java": mapper.replace("int updateOne", `int updateItems(List<Long> ids);
      int updateOptional(Long id);
      int updateOne`),
    "Sync.java": `package sync;
      class Sync {
        private final storage.RecordMapper writer;
        public boolean updateRecord(Map data) { this.writer.updateOne(data, "x"); return true; }
        public boolean updateChecked(Map data) { return writer.updateOne(data, "x") > 0; }
        public void updateIfPresent(Map data) { writer.updateOne(data, "x"); }
        public void updateEmpty(Long id) { writer.updateOptional(id); }
        public void updateItems(List<Long> ids) { writer.updateItems(ids); }
        public void updateShadow(Other writer) { writer.updateOne(data, "x"); }
      }`,
    "src/test/java/Handler.java": handler("records().updateOne(row, actor());"),
  });
  assert.deepEqual(result.issues.map(item => [item.file, item.line]), [["Sync.java", 4]]);
});

test("B18 不借用同名类、非 MyBatis 注解、重载、无返回值或不明确的接口", t => {
  const unsafe = handler("records().updateOne(row, actor());");
  for (const replacement of [
    mapper.replace("org.apache.ibatis.annotations", "org.mapstruct"),
    mapper.replace("@Mapper", "/* @Mapper */"),
    mapper.replace("package storage", "package elsewhere"),
    mapper.replace("int updateOne", "void updateOne"),
    mapper.replace("int updateOne", "int updateOne(long id); int updateOne"),
    mapper.replace("int updateOne", "@Select(\"SELECT 1\") int updateOne"),
    mapper.replace("int updateOne", "int updateOther"),
  ]) assert.equal(inspect(t, { "RecordMapper.java": replacement, "Handler.java": unsafe }).issues.length, 0, replacement);
  assert.equal(inspect(t, { "another/RecordMapper.java": mapper, "Handler.java": unsafe }).issues.length, 0);
  assert.equal(inspect(t, { "Receiver.java": "", "Handler.java": unsafe }).issues.length, 0);
});
