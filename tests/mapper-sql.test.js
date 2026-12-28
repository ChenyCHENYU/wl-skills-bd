"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { runBeRules } = require("../lib/be-rules");
const { duplicateMapperColumns, mapperColumnReferences, mapperStatements, parseMapperStatements } = require("../lib/mapper-sql");

const mapper = body => `<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "https://mybatis.org/dtd/mybatis-3-mapper.dtd">\n<mapper namespace="demo.MirrorMapper">${body}</mapper>`;

test("B26 reports the two historical SQL faults, then clears each exactly when its projection is fixed", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-mapper-sql-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rel = "src/main/resources/mapper/MirrorMapper.xml";
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  const broken = mapper(`
  <sql id="eafColumns">
    id, old_power AS actualKwh, DATE_FORMAT(start_time, '%Y-%m-%d, %H:%i') AS started,
    power AS actualKwh
  </sql>
  <select id="selectEafActualRows">SELECT <include refid="eafColumns"/> FROM mirror WHERE id &gt; #{id}</select>
  <select id="otherCut">SELECT <include refid="demo.MirrorMapper.eafColumns"/> FROM mirror</select>
  <insert id="insertEafRsltFromL2">
    INSERT INTO actual (id, ACTUAL_KWH, length, ACTUAL_KWH)
    VALUES (#{id}, #{power}, <if test="length != null">#{length}</if>, #{power})
  </insert>`);
  const findingsFor = value => {
    fs.writeFileSync(path.join(root, rel), value);
    return runBeRules(root, { rules: ["B26"], scanRel: rel, workspace: false }).issues
      .filter(finding => finding.reason?.startsWith("duplicate-")).map(finding => [finding.reason, finding.line]);
  };
  assert.deepEqual(findingsFor(broken), [["duplicate-select-alias", 5], ["duplicate-insert-column", 10]]);
  const insertFixed = broken.replace("length, ACTUAL_KWH", "length");
  assert.deepEqual(findingsFor(insertFixed), [["duplicate-select-alias", 5]]);
  assert.deepEqual(findingsFor(insertFixed.replace("old_power AS actualKwh, ", "")), []);
});

test("projection findings keep nested queries, strings, conditional SQL and quoted-case identifiers separate", () => {
  const source = mapper(`
  <sql id="dialectColumns" databaseId="mysql">a AS code, b AS code</sql>
  <sql id="dialectColumns" databaseId="postgres">a AS a, b AS b</sql>
  <select id="dialect">SELECT <include refid="dialectColumns"/> FROM meter</select>
  <select id="nested"><![CDATA[SELECT (SELECT a AS code FROM meter) AS amount, b AS code, 'x, from y AS code' AS text, a AS "Order", b AS "order" FROM meter]]></select>
  <select id="conditional">SELECT id, <choose><when test="flag">a AS code</when><otherwise>b AS code</otherwise></choose> FROM meter</select>
  <select id="comment">SELECT a AS code /* b as code */ FROM meter</select>
  <insert id="dynamic">INSERT INTO meter (<if test="flag">tag,</if>tag) VALUES (#{tag})</insert>`);
  assert.deepEqual(duplicateMapperColumns(mapperStatements(source)), []);
});

test("B26 distinguishes malformed bindings and a broken optional branch, clearing each only after repair", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-render-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rel = "MirrorMapper.xml";
  function scan(source) {
    fs.writeFileSync(path.join(root, rel), source);
    return runBeRules(root, { rules: ["B26"], scanRel: rel, workspace: false }).issues;
  }
  // A non-null timestamp hides a dangling parenthesis in the sparse update.
  const broken = mapper(`
  <update id="sync">
    UPDATE meter SET label = COALESCE(#{{row.label}}, label),
    <if test="row.start != null">started = COALESCE(#{{row.start}}, <if test="row.start != null">started),</if>
    rating = COALESCE(#{row.rating}, </if>
    rating)
    WHERE id = #{{id}}
  </update>`);
  const errors = scan(broken);
  assert.deepEqual(errors.map(item => [item.reason, item.line, item.count]), [
    ["invalid-parameter-braces", 4, 3], ["unbalanced-sparse-sql", 7, undefined],
  ]);
  assert.ok(errors.every(item => item.rule === "B26" && item.message.includes("sync")));
  const bound = broken.replaceAll("#{{", "#{").replaceAll("}}", "}");
  assert.deepEqual(scan(bound).map(item => item.reason), ["unbalanced-sparse-sql"]);
  assert.deepEqual(scan(bound.replace("rating = COALESCE(#{row.rating}, </if>", "</if>rating = COALESCE(#{row.rating},")), []);
});

test("B26 checks nested binds and local fragments without guessing unknown dynamic SQL paths", () => {
  const source = mapper(`
  <sql id="condition"><if test="flag"> WHERE id = #{{id,jdbcType=INTEGER}}</if></sql>
  <delete id="del">DELETE FROM meter <include refid="condition"/></delete>
  <select id="find">SELECT '(#{{example}})' AS sample, id FROM meter -- #{{ignored}}
  # MySQL comment #{{ignored}}
  /* #{{other}} */ <!-- #{{omitted}} --> WHERE code = #{code,jdbcType=VARCHAR}</select>
  <update id="macro">UPDATE meter SET label = <if test="_parameter != null">LOWER(</if>name)</update>
  <update id="skip">UPDATE meter SET name = <choose><when test="flag">LOWER(</when><otherwise>UPPER(</otherwise></choose>name)</update>
  <update id="pair">UPDATE meter SET label = <if test="flag != null">LOWER(</if><if test="flag == null">UPPER(</if>name)</update>
  <update id="safe">UPDATE meter SET <if test="flag != null">label = LOWER(#{label}),</if> name='(' WHERE id=#{id}</update>`);
  const { renderRisks } = parseMapperStatements(source);
  assert.deepEqual(renderRisks.map(item => [item.statementId, item.line, item.reason]), [["del", 3, "invalid-parameter-braces"]]);
  const missingEnd = mapper('<update id="save">UPDATE meter SET label = LOWER(name<if test="field != null">)</if></update>');
  assert.equal(parseMapperStatements(missingEnd).renderRisks[0].reason, "unbalanced-sparse-sql");
});

test("focused B26 pairs canonical Mapper interfaces within the resource module and leaves registration unverified", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-mapper-scope-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const resource = "service/src/main/resources/mapper/MirrorMapper.xml";
  const java = "service/src/main/java/demo/MirrorMapper.java";
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  write("service/pom.xml", "<project/>");
  write(resource, mapper('<select id="find">SELECT id AS existingCode FROM equipment</select>'));
  write(`another/${java}`, "package demo; public interface MirrorMapper {}");
  const scan = () => runBeRules(root, { rules: ["B26"], scanRel: resource, workspace: false });
  let result = scan();
  assert.equal(result.coverage.status, "partial");
  assert.deepEqual(result.execution.mapperDiscovery.namespaces, [{ resource, namespace: "demo.MirrorMapper", java: null }]);
  assert.deepEqual(result.issues, []);
  write(java, "package demo; class Other { interface MirrorMapper {} }");
  assert.equal(scan().execution.mapperDiscovery.namespaces[0].java, null);
  write(java, "package demo; @org.apache.ibatis.annotations.Mapper public interface MirrorMapper {}");
  result = scan();
  assert.equal(result.coverage.status, "partial");
  assert.deepEqual(result.execution.mapperDiscovery.namespaces, [{ resource, namespace: "demo.MirrorMapper", java }]);
  assert.ok(result.execution.checkedFiles.includes(java));
  assert.deepEqual(result.issues, []);
  assert.equal(runBeRules(root, { rules: ["B26"], scanRel: "service", workspace: false }).coverage.status, "complete");
});

test("DDL source references bind to known base tables and columns, rather than result aliases or joined projections", () => {
  const source = mapper(`
  <sql id="fields">t.id, t.equipment_code AS equipmentCode, CURRENT_TIMESTAMP AS time</sql>
  <select id="load">SELECT <include refid="fields"/> FROM plant.burden t<where>id = #{id}</where></select>
  <select id="joined">SELECT c.name AS customer FROM customer c JOIN orders o ON c.id = o.customer_id</select>
  <insert id="add">INSERT INTO plant.burden (id, equipment_code) VALUES (#{id}, #{equipmentCode})</insert>
  <update id="edit">UPDATE plant.burden SET equipment_code = #{equipmentCode}, report_id = #{reportId} WHERE id = #{id}</update>`);
  assert.deepEqual([...mapperColumnReferences(mapperStatements(source)).keys()], ["plant.burden.id", "plant.burden.equipment_code", "plant.burden.report_id"]);
});

test("single-table WHERE identifies plain comparisons, respects aliases, and ignores unsupported predicates and tail clauses", () => {
  const source = mapper(`
  <select id="load">SELECT t.id FROM plant.equipment t WHERE 1 = 1 AND t.equipment_code &lt;&gt; #{code} AND t.closed_at IS NOT NULL ORDER BY report_rank</select>
  <update id="save">UPDATE plant.equipment AS t SET t.label = #{label} WHERE t.station_code = #{station} AND t.phase &gt;= 2 RETURNING returned_column</update>
  <select id="joined">SELECT e.id FROM equipment e JOIN shifts s ON e.id = s.station_id WHERE e.joined_code = #{code}</select>
  <select id="foreign">SELECT t.id FROM plant.equipment AS t WHERE other.unknown_code = #{code}</select>
  <select id="nested">SELECT t.id FROM plant.equipment t WHERE t.subquery_code = (SELECT nested_code FROM other)</select>
  <select id="compound">SELECT t.id FROM plant.equipment t WHERE t.branch_code = #{code} UNION SELECT id FROM other</select>
  <select id="if">SELECT t.id FROM plant.equipment t WHERE t.dynamic_code = #{code}<if test="x"> AND t.optional_code = #{x}</if></select>
  <select id="values">SELECT t.id FROM plant.equipment t WHERE t.symbol_code = 'ignore AND fake_name = 1' LIMIT 1</select>`);
  assert.deepEqual([...mapperColumnReferences(mapperStatements(source)).keys()], [
    "plant.equipment.id", "plant.equipment.equipment_code", "plant.equipment.closed_at",
    "plant.equipment.label", "plant.equipment.station_code", "plant.equipment.phase", "plant.equipment.symbol_code",
  ]);
});

test("public changed-only review blocks an exact B26 issue while clean scoped evidence stays partial", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-mapper-cli-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rel = "src/main/resources/mapper/MirrorMapper.xml";
  const write = (file, content) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  };
  function git(...args) {
    const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  function commit() {
    git("add", ".");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "mapper fixture");
  }
  function review(...args) {
    const bin = path.resolve(__dirname, "../bin/wl-skills-bd.js");
    const result = spawnSync(process.execPath, [bin, "review", "run", "--rules", "B26", ...args, "--target", root, "--json"], { cwd: root, encoding: "utf8" });
    return { code: result.status, ...JSON.parse(result.stdout) };
  }
  git("init", "-q");
  write(".gitignore", ".wl-skills/state/\n");
  write(".wl-skills-bd/quality-gate.json", JSON.stringify({ schemaVersion: 1, requireCompleteRuleCoverage: false }));
  write("src/main/java/demo/MirrorMapper.java", "package demo; import org.apache.ibatis.annotations.Mapper; @Mapper public interface MirrorMapper {}");
  const valid = mapper('<select id="one">SELECT e.id AS code FROM equipment e</select>');
  write(rel, valid); commit();
  const base = git("rev-parse", "HEAD");
  write(rel, valid.replace("AS code FROM", "AS code, e.id AS code FROM")); commit();
  const duplicate = review("--base", base);
  assert.equal(duplicate.code, 1);
  assert.equal(duplicate.ruleCoverage.status, "partial");
  assert.ok(duplicate.blockers.some(item => item.rule === "B26" && item.reason === "duplicate-select-alias"));
  assert.ok(duplicate.evidence.execution.executedGroups.includes("mapperColumnMapping"));
  assert.ok(!duplicate.evidence.execution.executedGroups.includes("mapperDiscovery"));
  assert.ok(duplicate.receipt.checks.some(check => check.id === "B26" && check.status === "failed"));
  write(rel, valid.replace("AS code FROM", "AS equipmentCode FROM")); commit();
  const clean = review("--base", base);
  assert.equal(clean.code, 0);
  assert.equal(clean.ruleCoverage.status, "partial");
  assert.ok(clean.receipt.checks.some(check => check.id === "B26" && check.status === "unverified"));
  const full = review();
  assert.equal(full.code, 0);
  assert.ok(full.evidence.execution.executedGroups.includes("mapperDiscovery"));
  assert.ok(full.receipt.checks.some(check => check.id === "B26" && check.status === "passed"));
  write(rel, valid.replace("FROM equipment e", "FROM equipment e WHERE e.id & broken")); commit();
  const malformed = review("--base", base);
  assert.equal(malformed.code, 1);
  assert.ok(malformed.blockers.some(item => item.rule === "WLS_MAPPER_INPUT" && item.reason === "invalid-mapper-xml"));
  assert.equal(malformed.blockers.filter(item => item.file === rel).length, 1);
  assert.ok(malformed.evidence.changeReadiness.findings.some(item => item.rule === "CHANGE_MAPPER_INPUT"));
  assert.equal(malformed.ruleCoverage.scanComplete, false);
  assert.ok(malformed.receipt.checks.some(check => check.id === "B26" && check.status === "unverified"));
  const malformedFull = review();
  assert.equal(malformedFull.code, 1);
  assert.ok(malformedFull.blockers.some(item => item.rule === "WLS_MAPPER_INPUT"));
});

test("local `<include>` cycle and expansion budget produce explicit incomplete-input diagnostics", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-mapper-budget-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const include = '<include refid="cols"/>';
  const cyclic = mapper(`<sql id="cols">${include}</sql><select id="one">SELECT ${include} FROM equipment</select>`);
  const amp = mapper(`<sql id="cols">/*${"x".repeat(85000)}*/ id</sql><sql id="amplified">${include.repeat(26)}</sql><select id="one">SELECT <include refid="amplified"/> FROM equipment</select>`);
  for (const source of [cyclic, amp]) {
    const parsed = parseMapperStatements(source);
    assert.equal(parsed.diagnostic?.reason, "mapper-expansion-incomplete");
    assert.ok(parsed.diagnostic?.line > 0);
    fs.writeFileSync(path.join(root, "MirrorMapper.xml"), source);
    const scan = runBeRules(root, { rules: ["B26"], workspace: false });
    assert.equal(scan.coverage.status, "partial");
    assert.equal(scan.coverage.scanComplete, false);
    assert.ok(scan.issues.some(item => item.rule === "WLS_MAPPER_INPUT" && item.reason === "mapper-expansion-incomplete"));
  }
});
