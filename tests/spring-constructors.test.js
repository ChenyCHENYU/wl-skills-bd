"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { springConstructorRisks } = require("../lib/spring-constructors");
const { runBeRules } = require("../lib/be-rules");

const imports = "import org.springframework.stereotype.Component; import org.springframework.beans.factory.annotation.Autowired; ";
const bean = (members, header = "@Component", extra = "") => `${imports}${extra}${header} class Client { ${members} }`;
const multiple = "public Client(Dep dep) {} Client(Dep dep, int timeout) {}";

test("B34 finds public + package/private constructor ambiguity and preserves declaration location", () => {
  for (const body of [multiple, "Client(Dep d) {} private Client(int n) {}", "<T> Client(T d) throws Exception {} Client(Dep d,int n) {}"] ) {
    const source = bean(body);
    const risks = springConstructorRisks(source);
    assert.equal(risks.length, 1, body);
    assert.equal(risks[0].constructors, 2);
    assert.equal(source.slice(risks[0].index, risks[0].index + 5), "class");
  }
});

test("default, single and explicitly injected constructors are legal candidates", () => {
  for (const body of [
    "public Client(Dep d) {}",
    "private Client() {} Client(Dep d) {}",
    "Client(/* no args */) {} Client(Dep d) {}",
    "@Autowired Client(Dep d) {} Client(Dep d,int n) {}",
    "@org.springframework.beans.factory.annotation.Autowired Client(Dep d) {} Client(int n) {}",
    "@Autowired(required=false) Client(Dep d) {} @Autowired(required=false) Client(String value) {}",
    "@javax.inject.Inject Client(Dep d) {} Client(int n) {}",
  ]) assert.deepEqual(springConstructorRisks(bean(body)), [], body);
});

test("wildcard stereotypes, configuration classes and qualified annotations are recognised", () => {
  assert.equal(springConstructorRisks("import org.springframework.stereotype.*; @Service class Client { " + multiple + " }").length, 1);
  assert.equal(springConstructorRisks("@org.springframework.web.bind.annotation.RestController class Client { " + multiple + " }").length, 1);
  assert.equal(springConstructorRisks("import org.springframework.context.annotation.Configuration; @Configuration class Client { " + multiple + " }").length, 1);
});

test("ordinary/factory-created classes, abstract classes and Lombok generated sets are outside the proven ambiguity", () => {
  for (const source of [
    `class Client { ${multiple} }`,
    `import example.Component; @Component class Client { ${multiple} }`,
    bean(multiple, "@Component abstract"),
    bean(multiple, "@Component @lombok.NoArgsConstructor"),
    bean(multiple, "@Component @RequiredArgsConstructor", "import lombok.RequiredArgsConstructor; "),
    `class Client { ${multiple} } @org.springframework.context.annotation.Configuration class Config { @org.springframework.context.annotation.Bean Client client() { return new Client(new Dep()); } }`,
  ]) assert.deepEqual(springConstructorRisks(source), [], source);
});

test("comments, strings, fields, calls, methods and nested types cannot fake constructor choices", () => {
  const source = bean(`
    private Client helper = new Client(new Dep());
    String text = "@Autowired Client() {}";
    // @Autowired Client() {}
    /* Client() {} */
    @Deprecated public Client(Dep d) { consume(new Client(d, 1)); }
    Client(Dep d, int n) {}
    void Client() {}
    class Inner { Inner() {} Inner(Dep dep) {} }
    Object create() { return new Object() { void run() {} }; }
  `);
  assert.equal(springConstructorRisks(source).length, 1);
  assert.equal(springConstructorRisks(bean("Client(@Autowired Dep d) {} Client(Dep d,int n) {}" )).length, 1,
    "parameter annotation is not an injection selector");
  assert.equal(springConstructorRisks(bean(multiple, "@Component @lombok.Data")).length, 1,
    "Lombok Data does not add a constructor when explicit constructors exist");
  assert.equal(springConstructorRisks(bean(multiple) + " class Ordinary { Ordinary() {} }").length, 1);
  assert.equal(springConstructorRisks("class Outer { " + bean(multiple) + " }").length, 1);
});

test("B34 is a minimal Java scan, participates in task subsets and has no automatic fix", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-bean-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "Client.java"), imports + "\n@Component\nclass Client {\n" + multiple + "\n}");
  fs.writeFileSync(path.join(root, "unrelated.xml"), "<mapper/>");
  const result = runBeRules(root, { rules: ["B34"], workspace: false });
  assert.deepEqual(result.execution.executedGroups, ["springConstructors"]);
  assert.equal(result.execution.scan.loadedFiles, 1);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].rule, "B34");
  assert.equal(result.issues[0].severity, "error");
  assert.equal(result.issues[0].line, 3);
  const catalog = require("../files/.wl-skills-bd/rules/catalog.json");
  assert.equal(catalog.rules.find(rule => rule.id === "B34").fix, "manual");
  for (const intent of ["new-service", "fix-bug", "generate-tests", "audit", "integration-adapter"]) {
    assert.ok(catalog.taskRuleMapping[intent].rules.includes("B34"));
  }
});
