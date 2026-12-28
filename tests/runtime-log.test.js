"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { inspectRuntimeLog } = require("../lib/runtime-log");
const { findDiagnostics } = require("../lib/troubleshoot");
function fixture(t, content) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bd-runtime-log-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "logs"));fs.writeFileSync(path.join(root, "logs/app.log"), content);
  return root;
}
test("入站、投递和续传故障同时覆盖日志与关键字入口，保留真实错误，不误报成功回执和零计数", t => {
  const normal = [
    "[MQ-CONFIRM] broker 已确认收到, sendLogId=secret",
    "[MQ-CONFIRM] 发送日志状态更新失败（不影响发送）",
    "[MQ-RECV] 已处理 10 条消息（第 2 次尝试）",
    "入站事件时间水位已建立，起点=2026-01-01",
    "未发生入站位点推进并发冲突，消息已丢弃数=0",
    "outbox failed=0; outbox dead-letter count=0; broker nack=0",
    "consumer=demo failed=0; listener_failures=0",
    "更新未命中，已由其他操作人删除",
  ];
  const errors = [
    ["[MQ-CONFIRM] broker nack（无关联日志行）", "MESSAGE_DELIVERY"],
    ["[MQ-CONFIRM] broker 拒收(nack), sendLogId=secret", "MESSAGE_DELIVERY"],
    ["[MQ-RETURN] 消息无法路由到任何队列", "MESSAGE_DELIVERY"],
    ["[MQ-RECV] demo 重试次数耗尽（5/5），消息已丢弃", "MESSAGE_DELIVERY"],
    ["[MQ-RECV] queue 第 1 次处理失败: secret", "MESSAGE_CONSUMPTION"],
    ["入站单轮执行失败，consumer=secret", "MESSAGE_CONSUMPTION"],
    ["实绩更新未命中，consumer=secret", "MESSAGE_CONSUMPTION"],
    ["入站位点推进并发冲突: secret", "SYNC_CURSOR"],
    ["入站事件时间水位初始化冲突", "SYNC_CURSOR"],
    ["入站确定性行失败，跳过并推进水位，consumer=secret", "SYNC_CURSOR"],
    ["outbox failed=0; consumer failed=2", "MESSAGE_CONSUMPTION"],
    ["consumer failed=0; outbox delivery failed", "MESSAGE_DELIVERY"],
  ];
  for (const line of normal) assert.deepEqual(findDiagnostics(line), [], line);
  for (const [line, id] of errors) assert.ok(findDiagnostics(line).some(d => d.id === id), line);
  const root = fixture(t, normal.concat(errors.map(([line]) => line)).join("\n"));
  const report = inspectRuntimeLog(root, "logs/app.log");
  assert.equal(report.ok, false);
  assert.deepEqual(report.findings.map(item => [item.line, item.id]), errors.map(([, id], i) => [normal.length + i + 1, id]));
  assert.ok(!JSON.stringify(report).includes("secret"));
});

test("消费失败、锁连续被占用和死信回放上限仅输出脱敏证据，成功回放未误报", t => {
  const root = fixture(t, [
    "入站Inbox处理失败（已隔离，不阻塞后续），consumer=demo，inboxId=secret",
    "入站Inbox处理遇到非预期异常（已隔离），consumer=demo",
    "入站锁连续4轮被占用，consumer=demo",
    "死信启动回放达到批次上限，剩余死信留待下次启动回放",
    "死信启动回放完成，共复位待重放消息revived=4条",
    "未发现消费者死锁，Inbox处理失败数=0",
    "入站锁连续0轮被占用",
  ].join("\n"));
  const result = inspectRuntimeLog(root, "logs/app.log");
  assert.deepEqual(result.findings.map(item => [item.line, item.id]), [
    [1, "MESSAGE_CONSUMPTION"], [2, "MESSAGE_CONSUMPTION"], [3, "CONSUMER_LOCK_WAIT"], [4, "MESSAGE_DELIVERY"],
  ]);
  assert.ok(!JSON.stringify(result).includes("secret"));
  assert.ok(result.findings.every(item => !item.autoFix));
});
test("explicit log inspection classifies serious signals with exact evidence while never returning secret-bearing log text", t => {
  const root = fixture(t, ["java.lang.OutOfMemoryError: Java heap space token=DO_NOT_RETURN_TOKEN", "java.lang.StackOverflowError", "Application run failed", "CrashLoopBackOff", "ORA-00001 constraint failed", "ListenerExecutionFailedException", "message discarded", "Thread starvation or clock leap detected"].join("\n"));
  const before = fs.readFileSync(path.join(root,"logs/app.log"));
  const result = inspectRuntimeLog(root, "logs/app.log");
  assert.equal(result.scanCompleted,true);assert.equal(result.ok,false);assert.equal(result.findings.length,8);assert.equal(result.findings[0].line,1);
  assert.equal(new Set(result.findings.map(item=>item.id)).size,8);assert.ok(result.findings.every(item=>item.autoFix===false&&/^[a-f0-9]{64}$/.test(item.evidenceSha256)));
  assert.ok(!JSON.stringify(result).includes("DO_NOT_RETURN_TOKEN"));assert.deepEqual(fs.readFileSync(path.join(root,"logs/app.log")),before);assert.deepEqual(fs.readdirSync(root),["logs"]);
});
test("normal startup, successful SQL status and expected shutdown are not severe errors; no-match is not a health claim", t => {
  const root=fixture(t,"INFO Started App in 3.1s\nINFO Stopping service for deployment\nORA-00000 normal completion\nINFO messages consumed=100 lost=0\n");
  const result=inspectRuntimeLog(root,"logs/app.log");assert.equal(result.summary.signals,0);assert.equal(result.conclusion,"no-matching-signals-in-read-window");assert.match(result.limits,/未命中不能证明系统健康/);
});
test("explicit zero counters and negated exception summaries do not hide real errors on the same line", t => {
  const root=fixture(t,["INFO 0 messages lost","INFO consumer failures=0","INFO No OutOfMemoryError observed","INFO listener.failures: 0","INFO without java.lang.StackOverflowError","INFO messages lost=0"].join("\n"));
  const clear=inspectRuntimeLog(root,"logs/app.log");assert.equal(clear.summary.signals,0);assert.equal(clear.conclusion,"no-matching-signals-in-read-window");
  fs.writeFileSync(path.join(root,"logs/app.log"),["0 messages lost; outbox delivery failed","consumer failures=0; ListenerExecutionFailedException","No OutOfMemoryError observed; java.lang.OutOfMemoryError: Java heap space","1 message lost","consumer failures=2"].join("\n"));
  const failed=inspectRuntimeLog(root,"logs/app.log");assert.equal(failed.ok,false);assert.deepEqual(failed.findings.map(item=>[item.line,item.id]),[[1,"MESSAGE_DELIVERY"],[2,"MESSAGE_CONSUMPTION"],[3,"JVM_MEMORY"],[4,"MESSAGE_DELIVERY"],[5,"MESSAGE_CONSUMPTION"]]);
});
test("large logs inspect a bounded tail, drop the partial leading line and label line numbers honestly", t => {
  const root=fixture(t,"old ".repeat(300000)+"\njava.lang.OutOfMemoryError\n");
  const result=inspectRuntimeLog(root,"logs/app.log");assert.ok(result.evidence.readBytes<=1024*1024);assert.equal(result.coverage.wholeFile,false);assert.equal(result.findings[0].line,null);assert.equal(result.findings[0].lineInWindow,1);assert.equal(result.coverage.lineNumbers,"window-relative");
});
test("invalid paths, escaped symlinks, missing files and binary input fail instead of returning an empty healthy result", t => {
  const root=fixture(t,"fine\n"), outside=fs.mkdtempSync(path.join(os.tmpdir(),"bd-log-outside-"));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));
  fs.writeFileSync(path.join(outside,"outside.log"),"OutOfMemoryError");fs.symlinkSync(path.join(outside,"outside.log"),path.join(root,"logs/escaped.log"));fs.writeFileSync(path.join(root,"logs/binary.log"),Buffer.from([0xff,0]));
  for(const input of ["../outside.log",path.join(root,"logs/app.log"),"logs/missing.log",".env","logs/escaped.log","logs/binary.log"])assert.throws(()=>inspectRuntimeLog(root,input),undefined,input);
});
test("oversized lines and an updating file are explicit partial observations, with a bounded returned finding list", t => {
  const root=fixture(t,"x".repeat(17000)+"\n"+"StackOverflowError\n".repeat(150));
  const result=inspectRuntimeLog(root,"logs/app.log");assert.equal(result.coverage.oversizedLines,1);assert.equal(result.coverage.truncatedFindings,true);assert.equal(result.findings.length,100);assert.equal(result.summary.signals,150);
  const original=fs.fstatSync;let calls=0;
  fs.fstatSync=(...args)=>{const stat=original(...args);if(++calls===2)return{...stat,size:stat.size+1};return stat;};
  try{assert.equal(inspectRuntimeLog(root,"logs/app.log").coverage.stable,false);}finally{fs.fstatSync=original;}
});
test("existing CLI and MCP troubleshoot share real bounded file scanning and reject mixed modes", async t => {
  const root=fixture(t,"java.lang.OutOfMemoryError secret=DO_NOT_RETURN_TOKEN\n"),bin=path.join(__dirname,"../bin/wl-skills-bd.js");
  const raw=spawnSync(process.execPath,[bin,"troubleshoot","--file","logs/app.log","--target",root,"--json"],{encoding:"utf8"});assert.equal(raw.status,1);assert.equal(JSON.parse(raw.stdout).findings[0].id,"JVM_MEMORY");assert.ok(!raw.stdout.includes("DO_NOT_RETURN_TOKEN"));
  const mixed=spawnSync(process.execPath,[bin,"troubleshoot","keyword","--file","logs/app.log","--target",root,"--json"],{encoding:"utf8"});assert.equal(mixed.status,1);assert.match(mixed.stderr,/不能/);
  const old=process.env.WL_PROJECT_ROOT;process.env.WL_PROJECT_ROOT=root;
  try {const tool=require("../mcp/registry").HANDLERS.wls_be_troubleshoot;const result=await tool.handle({logFile:"logs/app.log"});assert.equal(result.structuredContent.findings[0].id,"JVM_MEMORY");assert.ok(!JSON.stringify(result).includes("DO_NOT_RETURN_TOKEN"));assert.equal((await tool.handle({logFile:"logs/app.log",keyword:"OOM"})).isError,true);}finally{if(old===undefined)delete process.env.WL_PROJECT_ROOT;else process.env.WL_PROJECT_ROOT=old;}
});
test("runtime log requests route to bounded diagnosis while frontend work and audit-log data modeling remain distinct",()=>{
  const router=require("../lib/task-router");
  for(const input of ["巡检后端日志，重点关注OOM和消息消费失败","排查服务日志中的异常重启"]){const result=router.classifyTask(input,undefined,{backendProject:true});assert.equal(result.task.id,"fix-bug");assert.ok(result.reasons.includes("backend-runtime-log-investigation"));assert.ok(result.task.tools.includes("troubleshoot"));}
  assert.equal(router.classifyTask("创建Vue页面控制台日志",undefined,{backendProject:true}).status,"not-applicable");assert.ok(!router.classifyTask("设计审计日志表",undefined,{backendProject:true}).reasons.includes("backend-runtime-log-investigation"));
});

test("中文运行信号分组准确，显式否定与零计数不会掩盖同一行后续故障", t => {
  const normal = [
    "INFO 未发生消息丢失，最近没有慢查询", "INFO 无消息消费失败，服务异常重启次数=0",
    "INFO 本周期数据库报错数：0，未发现数据库死锁", "INFO 未检测到内存溢出，未出现堆栈溢出",
    "INFO 无服务崩溃，性能异常为 0 次", "INFO 消息消费失败数 0；预防内存溢出",
  ];
  const root = fixture(t, normal.join("\n"));
  assert.equal(inspectRuntimeLog(root, "logs/app.log").summary.signals, 0);
  const incidents = [
    "未发生消息丢失；连接池内存溢出", "堆栈溢出", "服务崩溃", "服务异常重启次数=2",
    "数据库报错数=0，数据库死锁", "无消息消费失败；消息消费失败数 10", "消息丢失", "性能异常",
  ];
  fs.writeFileSync(path.join(root, "logs/app.log"), incidents.join("\n"));
  const result = inspectRuntimeLog(root, "logs/app.log");
  assert.equal(result.summary.errors, 7);
  assert.equal(result.summary.warnings, 1);
  assert.deepEqual(result.findings.map(item => item.id), [
    "JVM_MEMORY", "JVM_STACK", "SERVICE_CRASH", "ABNORMAL_RESTART",
    "DATABASE_FAILURE", "MESSAGE_CONSUMPTION", "MESSAGE_DELIVERY", "PERFORMANCE_SIGNAL",
  ]);
});
