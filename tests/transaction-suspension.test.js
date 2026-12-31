"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { runBeRules } = require("../lib/be-rules");

function inspect(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bd-transaction-suspension-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [rel, source] of Object.entries(files)) {
    const target = path.join(root, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
  }
  return runBeRules(root, { rules: ["B20"], workspace: false });
}

const remote = {
  "RemoteApi.java": `package audit;
@FeignClient(name="pm") public interface RemoteApi { void copy(); }`,
};

test("跨 Bean NOT_SUPPORTED 不提交外层事务，包级 Resource 注入也必须追踪", t => {
  const result = inspect(t, {
    ...remote,
    "CutService.java": `package audit;
public class CutService {
  @Resource CopyService copies;
  @Transactional(rollbackFor=Exception.class) public void saveBatch() { copies.copy(); }
}`,
    "CopyService.java": `package audit;
public class CopyService {
  private final RemoteApi remote;
  @Transactional(propagation=Propagation.NOT_SUPPORTED) public void copy() { remote.copy(); }
}`,
  });
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].severity, "error");
  assert.equal(result.issues[0].file, "CutService.java");
  assert.match(result.issues[0].message, /saveBatch.*copy.*remote.copy.*NOT_SUPPORTED.*外层事务尚未结束/);
  assert.doesNotMatch(result.issues[0].message, /发送移至.*独立投递器/);
});

test("类级 NOT_SUPPORTED 与方法覆盖按实际入口区分，纯编排不伪造外层事务", t => {
  const result = inspect(t, {
    ...remote,
    "CopyService.java": `package audit;
@Transactional(propagation=Propagation.NOT_SUPPORTED) public class CopyService {
  private RemoteApi remote;
  public void copy() { remote.copy(); }
  @Transactional public void unsafeOverride() { remote.copy(); }
}`,
    "FacadeService.java": `package audit;
@Transactional public class FacadeService {
  private CopyService copies;
  public void unsafe() { copies.copy(); }
  @Transactional(propagation=Propagation.NOT_SUPPORTED) public void orchestration() { copies.copy(); }
}`,
    "PlainService.java": `package audit;
public class PlainService {
  private CopyService copies;
  public void orchestration() { copies.copy(); }
}`,
  });
  assert.equal(result.issues.length, 2);
  assert.ok(result.issues.some(item => /unsafe.*NOT_SUPPORTED/.test(item.message)));
  assert.ok(result.issues.some(item => /unsafeOverride/.test(item.message)));
  assert.ok(result.issues.every(item => !/orchestration\(\)/.test(item.message)));
});

test("同类自调用不激活 NOT_SUPPORTED 或 NEVER，远端仍处于原事务调用链", t => {
  const result = inspect(t, {
    ...remote,
    "SelfService.java": `package audit;
public class SelfService {
  private RemoteApi remote;
  @Transactional public void save() { this.suspended(); this.forbidden(); }
  @Transactional(propagation=Propagation.NOT_SUPPORTED) public void suspended() { remote.copy(); }
  @Transactional(propagation=Propagation.NEVER) private void forbidden() { remote.copy(); }
}`,
  });
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /save.*suspended/);
  assert.match(result.issues[0].message, /save.*forbidden/);
  assert.doesNotMatch(result.issues[0].message, /NOT_SUPPORTED 仅挂起/);
});

test("NEVER 在真实代理边界拒绝活动事务，挂起之后可继续但外层仍未结束", t => {
  const result = inspect(t, {
    ...remote,
    "NeverService.java": `package audit;
@Transactional(propagation=Propagation.NEVER) public class NeverService {
  private RemoteApi remote;
  public void copy() { remote.copy(); }
}`,
    "OutsideService.java": `package audit;
public class OutsideService {
  private NeverService client;
  @Transactional(propagation=Propagation.NOT_SUPPORTED) public void send() { client.copy(); }
}`,
    "FacadeService.java": `package audit;
public class FacadeService {
  private NeverService client;
  private OutsideService outside;
  @Transactional public void rejected() { client.copy(); }
  @Transactional public void suspended() { outside.send(); }
}`,
  });
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /suspended.*send.*copy.*外层事务尚未结束/);
});

test("真实 afterCommit 不作为同步发送，名为 afterCommit 的普通方法仍阻断", t => {
  const result = inspect(t, {
    ...remote,
    "CopyService.java": `package audit;
public class CopyService {
  private RemoteApi remote;
  @Transactional(propagation=Propagation.NOT_SUPPORTED) public void copy() { remote.copy(); }
}`,
    "OrderService.java": `package audit;
public class OrderService {
  private CopyService copies;
  @Transactional public void committed() {
    TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
      @Override public void afterCommit() { copies.copy(); }
    });
  }
  @Transactional public void misleading() { afterCommit(); }
  private void afterCommit() { copies.copy(); }
}`,
  });
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /misleading.*afterCommit.*NOT_SUPPORTED/);
  assert.doesNotMatch(result.issues[0].message, /committed/);
});

test("本地参数不能覆盖依赖字段类型，非调用方法不因存在远端方法而误报", t => {
  const result = inspect(t, {
    ...remote,
    "CopyService.java": `package audit;
public class CopyService {
  private RemoteApi remote;
  public void send() { remote.copy(); }
  public void local() { int count = 1; }
}`,
    "OrderService.java": `package audit;
public class OrderService {
  @Resource CopyService copies;
  @Transactional public void save() { copies.send(); }
  @Transactional public void safe() { copies.local(); }
  public void unrelated() { String copies = "not a field"; }
}`,
  });
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].message, /save.*send/);
});

test("反射与缺失实现只计为未解析，预算截断单独报告未知而不伪造远端命中", t => {
  const result = inspect(t, {
    "OrderService.java": `package audit;
public class OrderService {
  private java.lang.reflect.Method reflected;
  private UnknownService missing;
  @Transactional public void unresolved() { reflected.invoke(target); missing.send(); }
  @Transactional public void deep() { one(); }
  private void one() { two(); }
  private void two() { three(); }
  private void three() { four(); }
  private void four() { five(); }
  private void five() { rocketMQTemplate.convertAndSend(topic, payload); }
}`,
  });
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].severity, "warn");
  assert.match(result.issues[0].message, /deep.*尚未验证/);
  assert.ok(result.execution.transactionAnalysis.unresolvedEntries >= 1);
  assert.ok(result.execution.transactionAnalysis.limitedEntries >= 1);
  assert.equal(result.execution.transactionAnalysis.callChainCoverage, "partial");
  const { formatReport } = require("../lib/reporters");
  assert.match(formatReport(result, "text"), /B20 调用链部分未验证.*达到扫描预算.*含未解析调用/);
});
