"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runBeRules } = require("../lib/be-rules");

function scanner(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-method-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "src/main/java/demo");
  fs.mkdirSync(dir, { recursive: true });
  return source => {
    fs.writeFileSync(path.join(dir, "Probe.java"), source);
    const result = runBeRules(root, { rules: ["B10"] });
    assert.ok(result.coverage.evaluatedRules.includes("B10"));
    return result.issues;
  };
}

for (const visibility of ["public ", "protected ", "private ", ""]) {
  test("B10 counts declaration to closing brace for " + (visibility.trim() || "package-private"), t => {
    const scan = scanner(t);
    for (const length of [79, 80, 81]) {
      const result = scan(["class Probe {", "  @Deprecated", "  " + visibility + "int sum(int n) {",
        "", "    // } ignored", ...Array(length - 5).fill("    n++;"), "    return n;", "  }", "}"].join("\r\n"));
      assert.deepEqual(result.map(f => [f.rule, f.line, f.severity]), length > 80 ? [["B10", 3, "error"]] : []);
      if (length > 80) assert.match(result[0].message, /sum\(\) 共 81 行/);
    }
  });
}

test("B10 accepts generic, wrapped, annotated signatures without counting nested blocks or initializers", t => {
  const scan = scanner(t);
  const body = [
    "class Probe {",
    "  static final Runnable TASK = () -> {", ...Array(81).fill("    // work"), "  };",
    "  @SuppressWarnings({\"deprecation\", \"rawtypes\"})",
    "  static <T extends Number> T sum(",
    "      @Named(\"value\") T n) throws Exception {",
    "    if (n != null) {", ...Array(81).fill("      // work"), "      return n;", "    }",
    "    throw new Exception(\"}\");", "  }", "}",
  ];
  const issues = scan(body.join("\n"));
  assert.equal(issues.length, 1);
  assert.equal(issues[0].line, body.findIndex(s => s.includes("static <T")) + 1);
  assert.match(issues[0].message, /sum\(\) 共 88 行/);
});
