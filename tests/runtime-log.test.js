"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { inspectRuntimeLog } = require("../lib/runtime-log");
function fixture(t, content) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bd-runtime-log-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "logs"));fs.writeFileSync(path.join(root, "logs/app.log"), content);
  return root;
}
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
