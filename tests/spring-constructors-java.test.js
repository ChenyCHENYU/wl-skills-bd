"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const test = require("node:test");
const { springConstructorRisks } = require("../lib/spring-constructors");

test("B34 agrees with real isolated Spring contexts; direct new succeeds while ambiguous bean registration fails", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-spring-constructors-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, "src/test/java/example");
  fs.mkdirSync(sourceRoot, { recursive: true });
  fs.writeFileSync(path.join(root, "pom.xml"), `<project><modelVersion>4.0.0</modelVersion><groupId>example</groupId><artifactId>bean-assembly-fixture</artifactId><version>1</version>
<properties><maven.compiler.source>8</maven.compiler.source><maven.compiler.target>8</maven.compiler.target><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
<dependencies><dependency><groupId>org.springframework</groupId><artifactId>spring-context</artifactId><version>5.3.8</version><scope>test</scope></dependency><dependency><groupId>org.junit.jupiter</groupId><artifactId>junit-jupiter</artifactId><version>5.10.5</version><scope>test</scope></dependency></dependencies>
<build><plugins><plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><version>3.5.4</version></plugin></plugins></build></project>`);
  const source = `package example;
import org.springframework.stereotype.Component;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.beans.factory.BeanCreationException;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

public class BeanAssemblyTest {
  static class Dep { }
  @Component static class Broken {
    final Dep dep;
    public Broken(Dep dep) { this.dep = dep; }
    Broken(Dep dep, int testTimeout) { this.dep = dep; }
  }
  @Component static class Fixed {
    final Dep dep;
    @Autowired public Fixed(Dep dep) { this.dep = dep; }
    Fixed(Dep dep, int testTimeout) { this.dep = dep; }
  }
  @Component static class DefaultFallback {
    final Dep dep;
    DefaultFallback() { dep = null; }
    DefaultFallback(Dep dep) { this.dep = dep; }
  }
  @Component static class Single {
    final Dep dep;
    Single(Dep dep) { this.dep = dep; }
  }
  @Test void directConstructionDoesNotExerciseContainerSelection() {
    Dep mockDependency = new Dep();
    assertSame(mockDependency, new Broken(mockDependency).dep);
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext()) {
      context.register(Dep.class, Broken.class);
      assertThrows(BeanCreationException.class, context::refresh);
    }
  }
  @Test void explicitProductionConstructorResolvesRegisteredDependency() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Dep.class, Fixed.class)) {
      assertSame(context.getBean(Dep.class), context.getBean(Fixed.class).dep);
    }
  }
  @Test void defaultConstructorIsALegalFallback() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Dep.class, DefaultFallback.class)) {
      assertNull(context.getBean(DefaultFallback.class).dep);
    }
  }
  @Test void singleConstructorNeedsNoAnnotation() {
    try (AnnotationConfigApplicationContext context = new AnnotationConfigApplicationContext(Dep.class, Single.class)) {
      assertSame(context.getBean(Dep.class), context.getBean(Single.class).dep);
    }
  }
}`;
  fs.writeFileSync(path.join(sourceRoot, "BeanAssemblyTest.java"), source);
  assert.deepEqual(springConstructorRisks(source).map(risk => risk.className), ["Broken"]);
  const args = [...(process.env.WL_MAVEN_OFFLINE === "1" ? ["-o"] : []), "-B", "-Dstyle.color=never",
    "-Dmaven.compiler.source=1.8", "-Dmaven.compiler.target=1.8", "-Dmaven.compiler.compilerVersion=1.8", "test"];
  const result = spawnSync(process.platform === "win32" ? "mvn.cmd" : "mvn", args, {
    cwd: root, encoding: "utf8", timeout: 90000, maxBuffer: 2 * 1024 * 1024,
    ...(process.platform === "win32" ? { shell: true } : {}),
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = fs.readFileSync(path.join(root, "target/surefire-reports/TEST-example.BeanAssemblyTest.xml"), "utf8");
  assert.match(report, /tests="4"/);
  assert.match(report, /failures="0"/);
  assert.match(report, /errors="0"/);
});
