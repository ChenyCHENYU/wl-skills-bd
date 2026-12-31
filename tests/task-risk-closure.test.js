"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { test } = require("node:test");
const router = require("../lib/task-router");
const runtime = require("../lib/task-runtime");
const { HANDLERS } = require("../mcp/registry");
const { withExecutionReceipt } = require("../mcp/tool-result");
const { validateSchema } = require("../mcp/schema-validator");
const { applyResultBudget, readCursor } = require("../mcp/result-budget");

const cli = path.resolve(__dirname, "../bin/wl-skills-bd.js");
function project(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bd-risk-")));
  const previous = process.env.WL_PROJECT_ROOT;
  const priorRun = process.env.WL_TASK_RUN_ID;
  process.env.WL_PROJECT_ROOT = root;
  delete process.env.WL_TASK_RUN_ID;
  t.after(() => {
    if (previous === undefined) delete process.env.WL_PROJECT_ROOT; else process.env.WL_PROJECT_ROOT = previous;
    if (priorRun === undefined) delete process.env.WL_TASK_RUN_ID; else process.env.WL_TASK_RUN_ID = priorRun;
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(root, "pom.xml"), "<project><modelVersion>4.0.0</modelVersion><groupId>audit</groupId><artifactId>demo</artifactId><version>1</version></project>");
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ private: true, devDependencies: { "@agile-team/wl-skills-bd": "*" } }));
  return root;
}
const route = (text, type) => router.classifyTask(text, type, { backendProject: true, targets: ["src/Demo.java"] });
const invoke = (root, ...args) => spawnSync(process.execPath, [cli, ...args, "--target", root], { cwd: root, encoding: "utf8" });

test("故障原话经 CLI 与 MCP 选择相同技能和规则，不写计划或改业务数据", async t => {
  const root = project(t);
  for (const [input, skill, rule] of [
    ["检查消费者消息处理幂等，重跑是否重复落库", "integration-adapter-be", "B18"],
    ["排查 Inbox 死信一直不重试", "integration-adapter-be", "B20"],
    ["Investigate stuck dead-letter messages", "integration-adapter-be", "B20"],
    ["消费成功但数据没更新", "integration-adapter-be", "write-readback"],
    ["Check why an update affected zero rows after a retry", "convention-audit-be", "B18"],
    ["检查排产失败后的事务回滚，看看有没有重复入库", "convention-audit-be", "B20"],
    ["Investigate duplicate consumption after message redelivery", "integration-adapter-be", "B18"],
    ["Review Spring bean startup failure with multiple constructors", "convention-audit-be", "B34"],
    ["排查增量同步水位一直不推进，出现漏数", "convention-audit-be", "B33"],
    ["帮我排查一下订单保存后仓储和品质没更新", "convention-audit-be", "write-readback"],
    ["检查后端零行假成功", "convention-audit-be", "write-readback"],
    ["看看这个字段为何没同步，仓库里还是旧值", "convention-audit-be", "write-readback"],
    ["只读排查消费成功但数据没更新，检查零行更新、重试和同步水位。用 BD 和 Test 共用任务号，显示命中的技能、实际工具、文件行号和待验证项，不重放消息。", "integration-adapter-be", "B33"],
    ["检查用户没填温度，接口回显成了0", "convention-audit-be", "B32"],
    ["检查配料重量吨转kg，回显差了1000倍", "convention-audit-be", "B26"],
    ["排查同一个请求发两次出现两条记录", "convention-audit-be", "write-readback"],
    ["排查 Mapper 插入列重复", "convention-audit-be", "B26"],
    ["仅审查 Mapper 更新行数，暂时不生成测试用例", "convention-audit-be", "B18"],
    ["排查后端幂等性，保存按钮点两次会重复扣库存，再验证测试覆盖", "convention-audit-be", "write-readback"],
    ["Review MyBatis SQL for duplicate columns", "convention-audit-be", "B26"],
    ["看看 MyBatis 双花括号导致的绑定失败", "convention-audit-be", "B26"],
    ["看下后端分页查询数据重复，排序不稳定", "convention-audit-be", "B29"],
    ["检查接口序列化，明明传了值，DTO 收到 null", "convention-audit-be", "B32"],
    ["帮我查下服务中出现 Unknown column equipment_code in field list", "db-migration", "B31"],
    ["Inspect Spring Boot logs for OOM", "code-fix-be", "runtime-log"],
  ]) {
    const cliResult = invoke(root, "route", "--input", input, "--json");
    assert.equal(cliResult.status, 0, cliResult.stderr || input);
    const a = JSON.parse(cliResult.stdout);
    const b = (await HANDLERS.wls_be_task.handle({ mode: "route", input })).structuredContent;
    for (const result of [a, b]) {
      const d = result.decision;
      assert.equal(d.status, "matched", input);
      assert.equal(result.mode, "readonly", input);
      assert.equal(d.action.mode, "inspect", input);
      assert.equal(d.action.businessWritesAuthorized, false, input);
      assert.ok(d.selectedSkills.includes(skill), input);
      assert.ok(d.requiredChecks.includes(rule), input);
      assert.deepEqual(result.pendingChecks, d.requiredChecks, input);
      if (input.includes("消费成功但数据没更新")) {
        assert.ok(["B18", "B26", "write-readback"].every(id => d.requiredChecks.includes(id)), input);
      }
      assert.equal(result.executionStatus, "not-executed", input);
    }
    assert.deepEqual(a.decision.requiredChecks, b.decision.requiredChecks);
  }
  assert.deepEqual(fs.readdirSync(root).sort(), ["package.json", "pom.xml"]);
});

test("历史、只问原因、禁止检查、回归用例和外部执行器不触发 Java 变更", t => {
  const root = project(t);
  const read = input => runtime.task(root, input, { persist: false });
  const why = read("为什么消费成功但是仓库里没有记录？").decision;
  assert.equal(why.action.mode, "explain");
  assert.equal(why.action.checksAllowed, false);
  assert.equal(read("检查接口有没有测到重复写入和超时重试").decision.status, "not-applicable");
  const nullable = read("用户没填温度，接口回显成了0，帮我分析下").decision;
  assert.ok(nullable.requiredChecks.includes("B32"));
  assert.equal(nullable.action.checksAllowed, false);
  assert.equal(route("检查配料重量吨转kg，回显差了1000倍").task.name, "重量单位与精度核对");
  for (const input of ["只解释消息积压如何排查，不执行检查", "检查增量同步水位，不要执行任何检查"]) {
    assert.equal(read(input).decision.action.checksAllowed, false, input);
  }
  for (const input of ["回顾昨日死锁，本次只检查前端表单", "Run Playwright tests", "排查接口回归失败原因", "只看一下历史上的失败，不执行接口测试"]) {
    assert.equal(read(input).decision.status, "not-applicable", input);
  }
  assert.equal(read("帮忙补个回归测试，保证消息重试不重复落库").taskId, "generate-tests");
  for (const input of ["写接口回归用例，覆盖重复提交和异常恢复", "请帮我补一下这个接口的回归用例", "为订单接口生成只读回归用例，先别执行"]) {
    const { decision } = read(input);
    assert.equal(decision.status, "not-applicable", input);
    assert.deepEqual(decision.requiredChecks, []);
    assert.equal(decision.action.checksAllowed, false);
  }
});

test("Mapper 更新行数、Spring 重启与幂等诊断均按所需证据路由，不替 Test 运行用例", t => {
  const root = project(t);
  const read = (input, targets = []) => runtime.task(root, input, { persist: false, targets });
  const mapper = read("仅审查 Mapper 更新行数，暂时不生成测试用例");
  assert.equal(mapper.decision.action.mode, "inspect");
  assert.deepEqual(mapper.decision.requiredChecks, ["B18", "change-readiness"]);
  assert.deepEqual(mapper.decision.suggestedTools, ["wls_be_validate"]);
  assert.match(mapper.notice.reason, /Mapper 写入行数检查/);
  assert.equal(mapper.mode, "readonly");
  const log = read("这次只查 Spring 服务为什么重启");
  assert.equal(log.mode, "readonly");
  assert.deepEqual(log.decision.requiredChecks, ["runtime-log"]);
  assert.match(log.notice.reason, /日志路径/);
  assert.equal(log.executionStatus, "not-executed");
  assert.ok(!read("排查 Spring 服务为何重启，不查日志").decision.requiredChecks.includes("runtime-log"));
  assert.ok(!read("如何重启 Spring 服务").decision.requiredChecks.includes("runtime-log"));
  assert.deepEqual(read("Why did my Spring Boot service restart?").decision.requiredChecks, ["runtime-log"]);
  const java = "OrderService.java";
  fs.writeFileSync(path.join(root, java), "class OrderService {}");
  for (const targets of [[], [java]]) {
    for (const input of [
      "排查后端幂等性，保存按钮点两次会重复扣库存，再验证测试覆盖",
      "先验证测试覆盖，然后排查后端幂等性，保存会重复扣库存",
      "Check backend idempotency and verify test coverage",
      "排查后端幂等性并生成接口回归用例",
    ]) {
      const { decision, steps, notice } = read(input, targets);
      assert.equal(decision.status, "matched", input);
      assert.deepEqual(decision.selectedSkills, ["convention-audit-be"]);
      assert.ok(decision.requiredChecks.includes("write-readback"));
      assert.ok(decision.requiredChecks.includes("B18"));
      assert.ok(!decision.requiredChecks.includes("J8"));
      assert.match(steps.at(-1), /同一 runId.*Test/);
      assert.match(notice.reason, /同一 runId.*Test/);
      assert.equal(decision.action.businessWritesAuthorized, false);
    }
    for (const input of ["验证测试覆盖，不排查后端幂等性", "检查后端幂等性测试覆盖", "编写接口回归用例，验证幂等性"]) {
      const external = read(input, targets);
      assert.equal(external.decision.status, "not-applicable", input);
      assert.match(external.notice.reason, /请交由 Test 包/);
    }
    assert.equal(read("为订单接口生成 JUnit 单元测试", targets).taskId, "generate-tests");
  }
});

test("同一请求中的排查或修复与回归测试不互相吞掉，不外借接口测试权限", t => {
  const root = project(t);
  const read = input => runtime.task(root, input, { persist: false });
  for (const [input, primary, skill] of [
    ["修复消息消费成功但库存没有更新，并补回归测试", "fix-bug", "code-fix-be"],
    ["排查消费成功后影响行数为0，补充回归用例", "integration-adapter", "integration-adapter-be"],
  ]) {
    const { taskId, decision } = read(input);
    assert.equal(taskId, primary);
    assert.ok([skill, "unit-test-gen"].every(id => decision.selectedSkills.includes(id)));
    assert.ok(["J8", "B18", "write-readback"].every(id => decision.requiredChecks.includes(id)));
    assert.equal(decision.action.businessWritesAuthorized, false);
  }
  assert.equal(read("新增接口并补充测试用例").decision.status, "ambiguous");
  assert.equal(read("只读分析接口失败，别跑压测").mode, "readonly");
  assert.equal(read("运行 API 测试，只查列表").decision.status, "not-applicable");
  assert.equal(read("请检查接口回归是否覆盖重试，别跑测试").decision.status, "not-applicable");
});

test("本地覆盖文档与直接引用优先显示并约束回执，不把文档视为机器豁免", t => {
  const root = project(t), runId = "project-policy";
  const plan = () => runtime.task(root, "检查后端代码", { runId });
  const check = () => runtime.status(root, { runId });
  const dir = path.join(root, ".github/standards");
  fs.mkdirSync(dir, { recursive: true });
  plan();
  assert.equal(check().planStale, false);
  fs.writeFileSync(path.join(root, router.PROJECT_POLICY), "仅 A 模块按 a-field-override.md，重量按 `a-unit-override.md`，第三方 ../x-override.md 不参与。");
  assert.equal(check().planStale, true);
  fs.writeFileSync(path.join(dir, "a-field-override.md"), "仅 A 模块使用本字段");
  assert.equal(runtime.task(root, "检查后端代码", { persist: false }).decision.status, "gap");
  fs.writeFileSync(path.join(dir, "a-unit-override.md"), "显式换算单位");
  const next = plan();
  assert.equal(next.ready, true);
  assert.deepEqual(next.decision.projectPolicies, [router.PROJECT_POLICY, ".github/standards/a-field-override.md", ".github/standards/a-unit-override.md"]);
  assert.ok(next.rules.includes("B7") && next.rules.includes("B18"));
  assert.equal(check().planStale, false);
  fs.appendFileSync(path.join(dir, "a-unit-override.md"), "，补充边界");
  assert.equal(check().planStale, true);
  assert.notEqual(plan().preflight.preflightHash, next.preflight.preflightHash);
  assert.equal(check().planStale, false);
});

test("新增覆盖规则或忽略清单会使此前的任务过期，重建同一步可消除过期提示", t => {
  const root = project(t), runId = "configuration-presence";
  fs.writeFileSync(path.join(root, "Demo.java"), "class Demo {}");
  const plan = () => runtime.task(root, "检查 Spring Bean 构造器", { runId, targets: ["Demo.java"] });
  const read = () => runtime.status(root, { runId });
  plan();
  assert.equal(read().planStale, false);
  fs.mkdirSync(path.join(root, ".wl-skills-bd"), { recursive: true });
  for (const file of [".wl-skills-bd/rules.local.json", ".be-rules-ignore"]) {
    fs.writeFileSync(path.join(root, file), file.endsWith(".json") ? "{}" : "# changed");
    const result = read();
    assert.equal(result.planStale, true, file);
    assert.equal(result.validationStatus, "stale");
    assert.ok(result.notice.summary.includes(file));
    plan();
    assert.equal(read().planStale, false, file);
  }
});

test("口语化排查以证据为准，明确禁止、前端和日志表不落到运行检查", t => {
  const root = project(t);
  const plan = text => runtime.task(root, text, { persist: false });
  for (const text of ["帮我看下后端日志有没有内存溢出", "看看服务为什么一直重启", "排查消费者丢消息", "查下服务启动失败"]) {
    const result = plan(text);
    assert.deepEqual(result.decision.requiredChecks, ["runtime-log"], text);
    assert.equal(result.mode, "readonly");
    assert.equal(result.decision.action.businessWritesAuthorized, false);
  }
  for (const text of ["查一下后台日志表的字段", "排查服务启动失败，不查日志", "写一份内存溢出的测试用例", "排查 Vue 页面一直重启"]) {
    assert.ok(!plan(text).decision.requiredChecks.includes("runtime-log"), text);
  }
  assert.deepEqual(plan("Jenkins 构建缺少公共 JAR 的字段").rules, ["B27", "B32"]);
  assert.deepEqual(plan("帮我检查查询 SQL 有重复投影").rules, ["B26"]);
  assert.deepEqual(plan("检查 Mapper 返回重复列").rules, ["B26"]);
  for (const [text, scope] of [["核对跨模块回读是否一致", "cross-module"], ["验证写后回读","record"]]) {
    const result = plan(text);
    assert.equal(result.decision.readbackScope, scope);
    assert.ok(result.decision.requiredChecks.includes("write-readback"));
    assert.ok(result.tools.includes("troubleshoot"));
    assert.match(result.steps.join(" "), /--readback/);
  }
  assert.equal(plan("检查 Git 提交后分支同步").decision.readbackScope, undefined);
});

test("a real Feign call in @Transactional fails the recommended repair rules while local-only code stays clean", t => {
  const root = project(t);
  const source = path.join(root, "src/main/java/example");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "OrderClient.java"), [
    "package example;", "import org.springframework.cloud.openfeign.FeignClient;", '@FeignClient(name="warehouse")',
    "public interface OrderClient {", "  void sync();", "}",
  ].join("\n"));
  const service = path.join(source, "OrderService.java");
  const body = [
    "package example;", "import org.springframework.transaction.annotation.Transactional;", "public class OrderService {",
    "  private OrderClient client;", "  @Transactional", "  public void update() {", "    client.sync();", "  }", "}",
  ].join("\n");
  fs.writeFileSync(service, body);
  const plan = runtime.task(root, "修复 Feign 在事务内调用超时", { persist: false });
  assert.equal(plan.taskId, "fix-bug");
  assert.ok(plan.decision.requiredChecks.includes("B20"));
  assert.ok(route("修复订单状态不同步", "fix-bug").task.rules.includes("B20"), "unspecified transport still needs source inspection");
  const scan = () => runtime.validate(root, { rules: plan.rules }).issues.filter(item => item.rule === "B20");
  assert.deepEqual(scan().map(item => [item.file, item.line]), [["src/main/java/example/OrderService.java", 6]]);
  fs.writeFileSync(service, body.replace("client.sync();", "int state = 1;"));
  assert.equal(scan().length, 0);
});

test("field + comments keeps migration and Javadoc, without inflating a comment-only request", () => {
  for (const input of ["新增字段并加注释", "给订单表加一列并补充 Java 注释", "新增字段并补上 Javadoc"]) {
    const result = route(input);
    assert.equal(result.task?.id, "add-field", input);
    assert.ok(result.task.skills.includes("db-migration"));
    assert.ok(["B12", "B26", "B31"].every(id => result.task.rules.includes(id)));
    assert.ok(result.task.javaGates.includes("J2"));
    assert.ok(result.task.steps.some(step => step.includes("B12")));
  }
  for (const input of ["不要新增字段，只补充后端注释", "仅补充已有字段注释", "给字段加注释"]) {
    assert.deepEqual(route(input).task?.rules, ["B12"], input);
  }
  assert.equal(route("新增字段并补单元测试").status, "ambiguous");
  assert.equal(route("修复订单页面样式").status, "not-applicable");
  assert.equal(route("为 Vue 新增后端接口").task.id, "add-api");
});

test("spoken operational questions select appropriate backend checks and avoid fabricating an action", () => {
  for (const input of ["排查内存溢出", "排查服务崩溃", "查看最近后台日志", "帮我查一下后台日志里有没有严重错误", "服务重启了，帮我看看日志", "检查消息消费失败", "巡检服务最近的 OOM 和堆栈溢出"]) {
    assert.ok(route(input).reasons.includes("backend-runtime-log-investigation"), input);
  }
  for (const input of ["检查审计日志表结构", "生成消息消费失败的单测", "给服务加日志字段", "修复订单页面样式"]) {
    assert.ok(!route(input).reasons.includes("backend-runtime-log-investigation"), input);
  }
  for (const [input, rule] of [["排查 Feign 超时与数据不一致", "B20"], ["校验 Spring Bean 多构造器", "B34"], ["SIT 漏跑 DDL 怎么处理", "B31"], ["帮我看看公共 JAR 版本不一致", "B27"]]) {
    assert.ok(route(input).task?.rules.includes(rule), input);
  }
});

test("SIT missing columns and Java service constructors are explanation-only for how-to questions", t => {
  const root = project(t);
  for (const [input, id] of [["SIT 缺列怎么排查", "B31"], ["UAT 数据表列不存在如何排查", "B31"],
    ["Java 服务多构造器怎么处理", "B34"], ["Java Service 双构造函数如何处理", "B34"]]) {
    const result = runtime.task(root, input, { persist: false });
    assert.ok(result.decision.requiredChecks.includes(id), input);
    assert.equal(result.decision.action.mode, "explain");
    assert.equal(result.decision.action.checksAllowed, false);
    assert.equal(result.decision.action.businessWritesAuthorized, false);
  }
  for (const input of ["SIT Excel 导出缺列怎么排查", "SIT 接口字段缺失怎么排查", "SIT 前端表格列不存在怎么排查", "Java DTO 多构造器怎么处理"]) {
    assert.ok(!route(input).reasons.includes("backend-change-readiness-investigation"), input);
  }
});

test("strict exits on incomplete evidence, including a completed scanner with an over-budget input", t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, "Demo.java"), "class Demo {}");
  const raw = invoke(root, "validate", ".", "--rules", "B34", "--strict", "--json");
  const result = JSON.parse(raw.stdout);
  assert.equal(result.status, "partial");
  assert.equal(raw.status, 1);
  assert.equal(result.receipt.exitCode, raw.status);
  assert.equal(result.ok, false);
  assert.equal(result.receipt.validationStatus, "partial");
  fs.writeFileSync(path.join(root, "large.txt"), "");
  fs.truncateSync(path.join(root, "large.txt"), 17 * 1024 * 1024);
  const scan = runtime.validate(root, { rules: ["B34"] });
  scan.changeReadiness = { state: "ready", ok: true };
  scan.status = "passed"; scan.ok = true;
  const receipt = runtime.validationFinish(runtime.validationStart(root, { targets: ["."] }), scan, 0);
  assert.equal(receipt.validationStatus, "partial");
  assert.equal(scan.status, "partial");
  assert.equal(scan.ok, false);
});

test("an unrelated validation cannot silently attach to the latest planned task", t => {
  const root = project(t);
  for (const runId of ["first", "second"]) runtime.task(root, "检查后端项目代码质量", { runId });
  const detached = HANDLERS.wls_be_validate.handle({ rules: ["B34"] }).structuredContent;
  assert.ok(!["first", "second"].includes(detached.runId));
  assert.equal(runtime.status(root, { runId: "second" }).tools.length, 0);
});

test("CLI and MCP display the selected plan, with usable structured guidance even at 4096 bytes", t => {
  const root = project(t);
  const input = "审查 Java 订单 API.md 接口契约";
  const raw = invoke(root, "route", "--input", input);
  assert.equal(raw.status, 0, raw.stderr);
  const result = HANDLERS.wls_be_task.handle({ input, runId: "specific-api" });
  for (const text of [raw.stdout, result.text]) {
    assert.match(text, /必跑规则子集（8 条）/);
    assert.doesNotMatch(text, /必跑规则子集（34 条）|Java 质量门：J1/);
  }
  const tool = "wls_be_task";
  for (const maxBytes of [4096, 20000]) {
    const page = applyResultBudget(tool, { maxBytes }, withExecutionReceipt(result, tool));
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= maxBytes);
    const body = page.structuredContent;
    assert.equal(validateSchema(HANDLERS[tool].outputSchema, body).valid, true);
    assert.equal(body.runId, "specific-api");
    assert.deepEqual(body.decision.selectedSkills, ["api-design-be"]);
    assert.equal(body.decision.requiredRules.length, 8);
    assert.ok(body.pendingChecks.includes(body.decision.requiredChecks[0]));
    assert.equal(body.pendingChecksTotal ?? body.pendingChecks.length, result.structuredContent.decision.requiredChecks.length);
    assert.ok(body.decision.requiredFiles.some(file => file.endsWith("/api-design-be/SKILL.md")));
    assert.ok((body.notice || body).nextActions.length);
    assert.ok(body.decision.reasons.length);
    if (body.response.truncated) {
      let cursor = body.response.nextCursor, content = "";
      while (cursor) {
        const chunk = readCursor(tool, cursor, 4096, "", "specific-api");
        content += chunk.text;
        cursor = chunk.structuredContent.response.nextCursor;
      }
      assert.deepEqual(JSON.parse(content).structuredContent.preflight, result.structuredContent.preflight);
    }
  }
});

test("explicit log runId records bounded evidence, not raw text, and separates tool completion from severe findings", t => {
  const root = project(t);
  const runId = "log-triage", tool = "wls_be_troubleshoot", args = { logFile: "server.log", runId };
  fs.writeFileSync(path.join(root, args.logFile), "x".repeat(1300000) + "\njava.lang.OutOfMemoryError token=PRIVATE_SECRET\n");
  const plan = runtime.task(root, "检查后端日志异常", { runId });
  assert.ok(plan.decision.requiredChecks.includes("runtime-log"));
  assert.equal(validateSchema(HANDLERS[tool].inputSchema, args).valid, true);
  const original = fs.readFileSync;
  fs.readFileSync = (file, ...rest) => {
    assert.notEqual(file, path.join(root, args.logFile), "must not hash the full log");
    return original(file, ...rest);
  };
  let result;
  try {
    result = runtime.observation.withMcpInvocation(tool, () => HANDLERS[tool].handle(args));
  } finally { fs.readFileSync = original; }
  const shown = withExecutionReceipt(result, tool);
  assert.ok(!shown.isError, shown.text);
  assert.equal(shown.structuredContent.ok, false);
  assert.equal(shown.structuredContent.executionStatus, "completed");
  assert.equal(shown.structuredContent.validationStatus, "failed");
  assert.doesNotMatch(shown.text, /调用=失败/);
  const status = runtime.status(root, { runId });
  assert.equal(status.tools.length, 1);
  assert.equal(status.tools[0].tool, "backend-runtime-log");
  assert.equal(status.tools[0].summary.evidence.sha256, shown.structuredContent.evidence.sha256);
  assert.ok(!status.pendingChecks.includes("runtime-log"));
  assert.ok(!JSON.stringify([shown, status]).includes("PRIVATE_SECRET"));
  const second = invoke(root, "troubleshoot", "--file", args.logFile, "--run-id", "cli-logs", "--json");
  assert.equal(second.status, 1);
  assert.equal(JSON.parse(second.stdout).receipt.executionStatus, "completed");
  assert.equal(HANDLERS[tool].handle({ runId, keyword: "OOM" }).isError, true);
  assert.equal(runtime.status(root, { runId }).tools.length, 1);
  fs.appendFileSync(path.join(root, args.logFile), "new log entry\n");
  assert.equal(runtime.status(root, { runId }).validationStatus, "stale");
});

test("every advertised trigger routes or gives a non-executable skill hint in an adopted backend", t => {
  const root = project(t);
  for (const skill of require("../files/.wl-skills-bd/capabilities.json").skills.items) {
    for (const text of skill.triggers) {
      const selected = runtime.task(root, text, { persist: false });
      assert.ok(selected.decision.selectedSkills.includes(skill.name), text);
      if (selected.decision.reasons.includes("catalog-skill-needs-scope")) {
        assert.equal(selected.ready, false);
        assert.equal(selected.decision.status, "needs-context");
        assert.equal(selected.decision.action.checksAllowed, false);
        assert.deepEqual(selected.decision.requiredChecks, []);
        assert.ok(selected.decision.missingInputs.length);
        assert.ok(selected.decision.requiredFiles.some(file => file.endsWith("/" + skill.name + "/SKILL.md")));
        assert.ok(!selected.tools?.length);
      }
    }
  }
  assert.equal(route("之前要建表，现在只补充 Java 注释").status, "baseline");
  assert.ok(!route("不要建表").task);
});

test("explicitly scoped tasks never absorb a different scan target or rule", t => {
  for (const [scope, rule] of [["src/Other.java", "B34"], ["src/Foo.java", "B13"]]) {
    const root = project(t);
    fs.mkdirSync(path.join(root, "src"));
    for (const name of ["Foo", "Other"]) fs.writeFileSync(path.join(root, "src", name + ".java"), "class " + name + " {}");
    runtime.task(root, "校验 Spring Bean 多构造器", { runId: "specific", targets: ["src/Foo.java"] });
    const result = HANDLERS.wls_be_validate.handle({ path: scope, rules: [rule] }).structuredContent;
    assert.notEqual(result.runId, "specific");
  }
});

test("no log scan from a rejected investigation, no schema mutation from an existing field comment", t => {
  const root = project(t);
  for (const text of ["只补新增字段注释", "给新增字段补个注释", "修改字段注释", "增加表字段的中文注释"]) {
    assert.deepEqual(route(text).task.rules, ["B12"], text);
  }
  for (const text of ["检查数据库报错", "排查数据库死锁", "检查最近几天后台服务的错误日志"]) {
    const task = runtime.task(root, text, { persist: false });
    assert.deepEqual(task.decision.requiredChecks, ["runtime-log"], text);
    assert.equal(task.mode, "readonly");
  }
  const declined = runtime.task(root, "排查服务异常重启，不要检查日志", { persist: false });
  assert.equal(declined.decision.status, "needs-context");
  assert.deepEqual(declined.decision.requiredChecks, []);
  assert.equal(declined.decision.action.checksAllowed, false);
  assert.match(declined.decision.missingInputs[0], /脱敏异常栈/);
});

test("config ownership is read-only, asks for an actual path and never treats a hint or evidence as an executed approval", t => {
  const root = project(t);
  const source = "Demo.java", config = "bootstrap.yml", ref = "ownership.md";
  const input = "先别改配置，确认下归属";
  fs.writeFileSync(path.join(root, source), "class Demo {}");
  fs.writeFileSync(path.join(root, config), "name: demo\n");
  fs.writeFileSync(path.join(root, ref), "Fixture authorization");
  const routeCli = invoke(root, "route", "--input", input, "--target-file", source);
  assert.equal(routeCli.status, 0);
  assert.match(routeCli.stdout, /仅凭 Java 文件无法确认归属/);
  assert.doesNotMatch(routeCli.stdout, /config fix|config migrate|--probe/);
  const missing = runtime.task(root, input, { targets: [source], persist: false });
  assert.equal(missing.decision.status, "needs-context");
  assert.equal(missing.ready, false);
  assert.deepEqual(missing.decision.requiredChecks, ["configuration-ownership"]);
  assert(!missing.pipeline.nodes.some(node => node.id === "apply"));
  const inspect = () => HANDLERS.wls_be_task.handle({ input, targetFile: config, mode: "route" }).structuredContent;
  assert.match(inspect().decision.reason, /证据缺失/);
  const hash = file => require("../lib/manifest").hashFile(path.join(root, file));
  const proof = { schemaVersion: 1, inputs: { [ref]: hash(ref), [config]: hash(config) },
    configuration: [{ file: config, owner: "运维组", authorizationRef: ref }] };
  fs.mkdirSync(path.join(root, ".wl-skills-bd"), { recursive: true });
  const save = () => fs.writeFileSync(path.join(root, ".wl-skills-bd/change-evidence.json"), JSON.stringify(proof));
  save();
  const matched = inspect();
  assert.equal(matched.mode, "readonly");
  assert.match(matched.decision.reason, /运维组/);
  assert.equal(matched.executionStatus, "not-executed");
  assert.equal(matched.decision.action.businessWritesAuthorized, false);
  assert.equal(matched.ready, false);
  assert.equal(matched.decision.action.checksAllowed, false);
  proof.configuration.push({ ...proof.configuration[0], owner: "other" }); save();
  assert.equal(inspect().decision.status, "needs-context");
  proof.configuration.pop(); save();
  fs.writeFileSync(path.join(root, ref), "updated");
  assert.equal(inspect().decision.status, "needs-context");
  assert.equal(hash(config), proof.inputs[config]);
  for (const negative of ["不要检查配置归属", "先别改配置，确认角色归属", "先别改 Java，确认下归属"]) {
    assert(!route(negative).reasons.includes("backend-config-ownership-review"));
  }
  assert.equal(router.classifyTask(input, undefined, { targets: ["Demo.vue"] }).status, "not-applicable");
});

test("DDL questions distinguish static inspection and advice from a deployment action", t => {
  const root = project(t);
  for (const [input, mode] of [["检查数据库表结构与 DDL 是否同步", "inspect"], ["漏跑 DDL 怎么处理", "explain"]]) {
    const result = runtime.task(root, input, { persist: false });
    assert.equal(result.mode, "readonly");
    assert.equal(result.decision.action.mode, mode);
    assert.equal(result.decision.action.businessWritesAuthorized, false);
    assert(result.rules.includes("B31"));
    assert(!result.pipeline.nodes.some(node => node.id === "apply"));
  }
});
