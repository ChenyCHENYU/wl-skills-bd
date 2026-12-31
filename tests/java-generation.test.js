"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { buildPlan } = require("../lib/codegen");
const { extractManifest } = require("../lib/collaboration");
const { runBeRules } = require("../lib/be-rules");

const source = path.resolve(__dirname, "../files/.github/templates/examples/sale-order-master.contract.json");

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wl-bd-java-template-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function render(projectRoot, file = source) {
  const plan = buildPlan(file, { projectRoot });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  return (suffix) => {
    const selected = plan.outputs.filter(item => item.rel.endsWith(suffix));
    assert.equal(selected.length, 1, suffix);
    return selected[0];
  };
}

test("entity fields use plain-text Javadoc and the controller test checks the Spring mapping type", t => {
  const root = workspace(t);
  const raw = JSON.parse(fs.readFileSync(source));
  raw.fields[0].comment = "编号 <范围> & @标记";
  const file = path.join(root, "example.contract.json");
  fs.writeFileSync(file, JSON.stringify(raw));
  const generated = render(root, file);
  const entity = generated("SaleOrderMaster.java").content;
  assert.doesNotMatch(entity, /\/\/ *=+/);
  assert.ok(entity.includes("/** 编号 &lt;范围&gt; &amp; &#64;标记 */"));
  assert.ok(entity.includes('@Schema(description = "编号 <范围> & @标记")'));
  for (const field of raw.fields.slice(1)) assert.ok(entity.includes("/** " + field.comment + " */"));
  const testSource = generated("ControllerTest.java").content;
  assert.ok(testSource.includes("shouldDeclarePermissionAndRouteForDetail() throws NoSuchMethodException"));
  assert.ok(testSource.includes("method.getAnnotation(GetMapping.class)"));
  assert.ok(testSource.includes("shouldUsePlatformEnvelopeWhenDetailSucceeds() throws Exception"));
});

test("service unit tests isolate the jh4j identity provider and restore its previous value", t => {
  const generated = render(workspace(t));
  const serviceTest = generated("ServiceTest.java").content;
  assert.match(serviceTest, /@Isolated\(/);
  assert.ok(serviceTest.includes("@Execution(ExecutionMode.SAME_THREAD)"));
  assert.match(serviceTest, /previousAuthService = ReflectionTestUtils\.getField\(AuthUtil\.class, "authService"\);\s+ReflectionTestUtils\.setField\(AuthUtil\.class, "authService", testAuthService\);/);
  assert.match(serviceTest, /@AfterEach\s+void restoreAuthService\(\)[\s\S]*?setField\(AuthUtil\.class, "authService", previousAuthService\);/);
  assert.doesNotMatch(serviceTest, /lenient\(\).when\(mapper\./);
  assert.doesNotMatch(generated("SaleOrderMasterService.java").content, /testAuthService|ReflectionTestUtils/);
});

for (const [current, size, max] of [[1, 10, 200], [3, 25, 500]]) {
  test("PageDTO and exported contracts use profile " + [current, size, max].join("/"), t => {
    const root = workspace(t);
    if (current !== 1) {
      const rel = ".wl-skills-bd/contracts/wl-delivery-profile.v1.json";
      const profile = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../files", rel)));
      Object.assign(profile.transport.pagination, { defaultCurrent: current, defaultSize: size, maxSize: max });
      fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), JSON.stringify(profile));
    }
    const generated = render(root);
    const dto = generated("PageDTO.java");
    assert.ok(dto.content.includes("private Long current = " + current + "L;"));
    assert.ok(dto.content.includes("private static final long DEFAULT_PAGE_SIZE = " + size + "L;"));
    assert.ok(dto.content.includes("@Max(value = " + max + ","));
    assert.equal(dto.content.match(/@NotNull\(/g).length, 2);
    assert.equal(dto.content.match(/@Min\(value = 1,/g).length, 2);
    assert.equal(dto.content.match(/Schema.RequiredMode.NOT_REQUIRED/g).length, 2);
    assert.deepEqual([...dto.content.matchAll(/defaultValue = "(\d+)"/g)].map(m => Number(m[1])), [current, size]);
    const manifest = JSON.parse(generated(".backend-contract.json").content);
    const markdown = generated(".api.md").content;
    assert.deepEqual(extractManifest(markdown), manifest);
    assert.match(markdown, /省略可选的分页字段.*显式传入 `null`/);
    const paging = manifest.models.pageRequest.slice(0, 2);
    assert.deepEqual(paging.map(f => [f.name, f.required, f.default, f.constraints.minimum]),
      [["current", false, current, 1], ["size", false, size, 1]]);
    assert.equal(paging[1].constraints.maximum, max);
    fs.mkdirSync(path.dirname(path.join(root, dto.rel)), { recursive: true });
    fs.writeFileSync(path.join(root, dto.rel), dto.content);
    assert.deepEqual(runBeRules(root, { rules: ["B29"] }).issues, []);
  });
}
