"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { runBeRules } = require("../lib/be-rules");
const { buildFixPlan } = require("../lib/safe-fix");

function inspect(t, files, rules) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-backend-regression-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, source] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  return runBeRules(root, { rules, workspace: false });
}

test("事务内的直接/封装 MQ 发送均阻断，本地 Outbox 写入不误报", t => {
  const result = inspect(t, {
    "OrderService.java": `package demo;
public class OrderService {
  @Transactional public void create() { publishNow(); }
  private void publishNow() { rocketMQTemplate.convertAndSend("orders", event); }
  @Transactional public void save() { outbox.append(event); }
}`,
  }, ["B20"]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /create.*publishNow.*convertAndSend/);
});

test("Feign 按声明类型解析，一层 Service 委托不能掩盖外部调用", t => {
  const result = inspect(t, {
    "WarehouseClient.java": `package demo; @FeignClient(name="warehouse") public interface WarehouseClient { void pickOut(Object value); }`,
    "DispatchService.java": `package demo;
public class DispatchService {
  private final WarehouseClient client;
  public void dispatch() { client.pickOut(request); }
}`,
    "OrderService.java": `package demo;
public class OrderService {
  private final DispatchService dispatcher;
  @Transactional public void create() { dispatcher.dispatch(); }
}`,
  }, ["B20"]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /dispatch.*client.pickOut/);
});

test("类级事务与显式 HTTP 类型生效，不凭 Client 后缀猜远程边界", t => {
  const result = inspect(t, {
    "OrderService.java": `package demo;
@Transactional public class OrderService {
  private final RestTemplate transport;
  private final LocalClient localClient;
  public void send() { transport.postForObject(url, body, String.class); }
  public void save() { localClient.save(); }
}`,
  }, ["B20"]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /transport.postForObject/);
});

test("真正注册的 afterCommit 发送不作为事务内同步发送，beforeCommit 仍阻断", t => {
  for (const [callback, expected] of [["afterCommit", 0], ["beforeCommit", 1]]) {
    const result = inspect(t, {
      "OrderService.java": `public class OrderService {
  @Transactional public void create() {
    TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
      @Override public void ${callback}() { rocketMQTemplate.convertAndSend("orders", event); }
    });
  }
}`,
    }, ["B20"]);
    assert.equal(result.issues.length, expected, callback);
  }
});

test("事务调用环有界，过深链路明确显示尚未验证", t => {
  const result = inspect(t, {
    "OrderService.java": `public class OrderService {
  @Transactional public void create() { first(); }
  private void first() { second(); }
  private void second() { third(); }
  private void third() { fourth(); }
  private void fourth() { fifth(); }
  private void fifth() { first(); rocketMQTemplate.convertAndSend("orders", event); }
}`,
  }, ["B20"]);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].severity, "warn");
  assert.match(result.issues[0].message, /尚未验证/);
});

test("纯事务委托不要求外层重新包事务，委托前本地写入仍须检查", t => {
  const result = inspect(t, {
    "CommandService.java": `package demo;
public class CommandService {
  @Transactional public String cancel() { mapper.update(row); return "done"; }
}`,
    "FacadeService.java": `package demo;
public class FacadeService {
  private final CommandService commands;
  public String cancel() { return commands.cancel(); }
  public String save() { mapper.update(row); return commands.cancel(); }
}`,
  }, ["B5"]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /save/);
});

test("禁止删表的断言、注释和未执行说明不属于 SQL 执行", t => {
  const result = inspect(t, {
    "MigrationTest.java": `class MigrationTest {
  // DROP TABLE forbidden
  private String explanation = "TRUNCATE TABLE is forbidden";
  public void verify() { assertThat(sql).doesNotContain("DROP TABLE").doesNotContain("DELETE FROM"); }
}`,
  }, ["B17"]);
  assert.equal(result.issues.length, 0);
});

test("JDBC 直接执行、常量别名及 MyBatis SQL 注解仍阻断", t => {
  const result = inspect(t, {
    "DangerousService.java": `public class DangerousService {
  private static final String DDL = "DROP " + "TABLE orders";
  public void purge() { String statementSql = DDL; jdbcTemplate.execute(statementSql); }
  public void clear() { jdbcTemplate.execute("TRUNCATE TABLE orders"); }
  @Delete("DELETE FROM orders WHERE id=#{id}")
  public void erase();
}`,
  }, ["B17"]);
  assert.equal(result.issues.length, 3);
});

test("项目自封装SQL参数流和JDBC变量别名仍识别，不把普通update当SQL", t => {
  const result = inspect(t, {
    "Repair.java": `public class Repair {
  private Connection db;
  private int update(String sql, Object... args) { return db.prepareStatement(sql).executeUpdate(); }
  private int forward(String statementSql) { return update(statementSql); }
  public void purge() { forward("DROP TABLE " + table); }
  public void harmless() { normal.update("DROP TABLE is forbidden"); }
  public void quoted() { Statement execution = db.createStatement(); execution.execute("SELECT 'DROP TABLE' /* DROP TABLE */"); }
}`,
  }, ["B17"]);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /DROP TABLE/);
});

test("JDBC绑定值不能当作SQL执行内容，注解按value参数而非databaseId判定", t => {
  const result = inspect(t, {
    "SafeService.java": `public class SafeService {
  public void save() { jdbcTemplate.update("INSERT INTO notes(content) VALUES (?)", "DROP TABLE explanation"); }
  @Update(databaseId="DROP TABLE unused", value="UPDATE notes SET content=#{content} WHERE id=#{id}")
  public void edit();
}`,
  }, ["B17"]);
  assert.equal(result.issues.length, 0);
});

test("事务内局部或参数HTTP客户端和直接构造调用可识别，配置客户端不误报", t => {
  const result = inspect(t, {
    "HttpService.java": `public class HttpService {
  @Transactional public void parameter(RestTemplate client) { client.postForObject(url, body, String.class); }
  @Transactional public void local() { RestTemplate client = new RestTemplate(); client.getForObject(url, String.class); }
  @Transactional public void inline() { new RestTemplate().getForObject(url, String.class); }
  @Transactional public void configuration() { RestTemplate client = new RestTemplate(); client.setRequestFactory(factory); }
}`,
  }, ["B20"]);
  assert.equal(result.issues.length, 3);
  assert.ok(result.issues.every(item => item.severity === "error"));
});

test("自调用挂起注解不生效，跨Bean挂起也不能使外层事务提前结束", t => {
  const result = inspect(t, {
    "DispatchService.java": `package demo;
public class DispatchService {
  @Transactional(propagation=Propagation.NOT_SUPPORTED) public void outside() { rocketMQTemplate.convertAndSend("orders", event); }
}`,
    "OrderService.java": `package demo;
public class OrderService {
  private final DispatchService dispatcher;
  @Transactional(rollbackFor={Exception.class}) public void unsafe() { this.local(); }
  @Transactional(propagation=Propagation.NOT_SUPPORTED) private void local() { rocketMQTemplate.convertAndSend("orders", event); }
  @Transactional public void safe() { dispatcher.outside(); }
}`,
  }, ["B20"]);
  assert.equal(result.issues.length, 2);
  assert.ok(result.issues.some(item => /unsafe.*local/.test(item.message)));
  assert.ok(result.issues.some(item => /safe.*outside.*NOT_SUPPORTED.*外层事务尚未结束/.test(item.message)));
});

test("事务修复计划把外部编排保留为人工项，不给发送链机械补大事务", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-transaction-fix-boundary-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, "OrderService.java"), `package demo;
public class OrderService {
  public void save() { rocketMQTemplate.convertAndSend("orders", event); }
}`);
  const plan = buildFixPlan(root, { rules: ["B5"] });
  assert.equal(plan.actions.length, 0);
  assert.equal(plan.manual.length, 1);
  assert.match(plan.manual[0].reason, /不能机械补事务/);
  assert.doesNotMatch(fs.readFileSync(path.join(root, "OrderService.java"), "utf8"), /@Transactional/);
});

test("测试中的清理SQL保留隔离性提示，生产源码仍阻断", t => {
  const body = 'class Cleanup { public void clear() { jdbcTemplate.execute("DELETE FROM orders"); } }';
  const result = inspect(t, { "src/test/java/Cleanup.java": body, "src/main/java/Cleanup.java": body }, ["B17"]);
  assert.equal(result.stats.error, 1);
  assert.equal(result.stats.warn, 1);
  assert.match(result.issues.find(item => item.severity === "warn").message, /隔离/);
});

test("同一Catalog的模块继承项目软删口径，模块覆盖不丢失其他项目设置", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-project-module-policy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(rel, value) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), value); }
  const modules = {};
  for (const name of ["first", "second"]) {
    modules[name] = { displayName: name, sourceRoots: [`${name}/src/main/java`], contractRoots: [`${name}/contracts`], owners: ["project"], upstream: [], downstream: [] };
    write(`${name}/src/main/java/OrderService.java`, 'class OrderService { public void purge() { mapper.deleteById(id); } }');
    fs.mkdirSync(path.join(root, name, "contracts"));
  }
  write(".wl-skills-bd/catalog.config.json", JSON.stringify({ schemaVersion: 1, project: { id: "project", name: "Project" }, docsRoot: "docs", modules }));
  write(".wl-skills-bd/rules.local.json", JSON.stringify({ schemaVersion: 1, softDelete: { activeValue: 0, deletedValue: 4 } }));
  write("first/.wl-skills-bd/rules.local.json", JSON.stringify({ schemaVersion: 1, thresholds: { methodLines: 70 } }));
  write("second/.wl-skills-bd/rules.local.json", JSON.stringify({ schemaVersion: 1, softDelete: { activeValue: 0, deletedValue: 9 } }));
  const result = runBeRules(root, { rules: ["B17"] });
  assert.match(result.issues.find(item => item.file.startsWith("first/")).message, /DELETE_FLAG=4/);
  assert.match(result.issues.find(item => item.file.startsWith("second/")).message, /DELETE_FLAG=9/);
  const scoped = runBeRules(root, { rules: ["B17"], scanRel: "second/src/main/java/OrderService.java" });
  assert.deepEqual(scoped.issues.filter(item => item.rule === "B17"), result.issues.filter(item => item.file.startsWith("second/")));
  assert.deepEqual(runBeRules(root, { rules: ["B17"], scanRel: "." }).issues, result.issues);
});
