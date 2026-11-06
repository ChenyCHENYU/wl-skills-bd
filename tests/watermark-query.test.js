"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { cursorQueryRisks } = require("../lib/watermark-query");
const {runBeRules} = require("../lib/be-rules");
const xml = sql => `<mapper><select id="scan">${sql}</select></mapper>`;
test("single time cursor and finite batch warns for inclusive repeated pages and strict skipped peers",()=>{
  for(const comparison of [">=",">","&gt;="]){const result=cursorQueryRisks(xml(`SELECT id, insert_time FROM event WHERE insert_time ${comparison} #{afterTime} ORDER BY insert_time,id LIMIT #{batchSize}`));assert.equal(result.length,1);assert.match(result[0].message,/不自动改比较符/);}
});
test("composite cursor, unique numeric key, offset and explicit unprocessed work sets are not this advisory",()=>{
  for(const sql of [
    "SELECT id FROM event WHERE insert_time > #{afterTime} OR (insert_time = #{afterTime} AND id > #{afterId}) ORDER BY insert_time,id LIMIT #{batchSize}",
    "SELECT e.id FROM event e WHERE e.insert_time > #{cursor.time} OR (e.insert_time = #{cursor.time} AND e.id > #{cursor.id}) ORDER BY e.insert_time,e.id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE id > #{afterId} ORDER BY id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT #{offset}, #{batchSize}",
    "SELECT id FROM event WHERE insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT #{batchSize} OFFSET #{offset}",
    "SELECT id FROM event WHERE consumed_at IS NULL AND insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE acked = 0 AND insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE status = 'PENDING' AND insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE NOT EXISTS (SELECT 1 FROM inbox WHERE inbox.id=event.id) AND insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE insert_time >= #{fromTime} ORDER BY insert_time,id LIMIT #{batchSize}",
    "SELECT id FROM event WHERE insert_time >= #{afterTime} ORDER BY insert_time,id",
  ]) assert.equal(cursorQueryRisks(xml(sql)).length,0,sql);
  assert.equal(cursorQueryRisks("<!-- "+xml("SELECT id FROM event WHERE insert_time >= #{afterTime} ORDER BY insert_time LIMIT 100")+" -->").length,0);
});
test("more equal-watermark rows than the batch reproduces starvation; lexicographic continuation makes progress",()=>{
  const rows=Array.from({length:205},(_,i)=>({id:i+1,time:100}));let time=100;const seen=new Set();
  for(let round=0;round<4;round++){const batch=rows.filter(r=>r.time>=time).slice(0,100);batch.forEach(r=>seen.add(r.id));time=Math.max(...batch.map(r=>r.time));}
  assert.equal(seen.size,100);let id=0;const complete=new Set();
  for(let round=0;round<4;round++){const batch=rows.filter(r=>r.time>time||r.time===time&&r.id>id).slice(0,100);if(!batch.length)break;batch.forEach(r=>complete.add(r.id));({time,id}=batch.at(-1));}assert.equal(complete.size,205);
});
test("B33 participates in the existing minimal XML scan and remains advisory/manual",t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bd-cursor-"));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));fs.mkdirSync(path.join(root,"mapper"));fs.writeFileSync(path.join(root,"mapper/EventMapper.xml"),xml("SELECT id FROM event WHERE insert_time >= #{afterTime} ORDER BY insert_time,id LIMIT 100"));fs.writeFileSync(path.join(root,"Unrelated.java"),"class Unrelated {}");
  const result=runBeRules(root,{rules:["B33"],workspace:false});assert.deepEqual(result.execution.executedGroups,["watermarkQuery"]);assert.equal(result.execution.scan.loadedFiles,1);assert.equal(result.issues.length,1);assert.equal(result.issues[0].rule,"B33");assert.equal(result.issues[0].severity,"warn");assert.equal(require("../files/.wl-skills-bd/rules/catalog.json").rules.find(r=>r.id==="B33").fix,"manual");
});
