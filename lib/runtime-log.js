"use strict";

// Explicit local file inspection only. A bounded observation never proves that
// a running service is healthy, and raw log text is deliberately not returned.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { normalizeRel, resolveWithin } = require("./manifest");
const MAX_BYTES = 1024 * 1024;
const MAX_LINE_CHARS = 16384;
const MAX_FINDINGS = 100;
// Use the same phrases to recognize an event and to remove only explicit
// negative / zero-valued fragments. Other errors on the line remain visible.
const ZH = {
  CONSUMER_LOCK_WAIT: "(?:入站|消费)锁连续[1-9]\\d*轮被占用",
  SYNC_CURSOR: "(?:入站)?(?:事件)?(?:时间水位|水位|位点)(?:推进|初始化)(?:并发)?(?:冲突|失败)|(?:入站)?(?:确定性)?行失败[，,]\\s*跳过并推进(?:水位|位点)",
  JVM_MEMORY: "内存溢出|内存耗尽",
  JVM_STACK: "堆栈溢出|栈溢出",
  SERVICE_CRASH: "服务崩溃|服务异常退出|服务启动失败",
  ABNORMAL_RESTART: "(?:服务)?(?:异常|反复|频繁|一直)重启",
  DATABASE_FAILURE: "数据库(?:报错|异常|死锁|连接失败|执行失败)|SQL执行失败",
  MESSAGE_CONSUMPTION: "(?:消息)?消费(?:失败|异常)|(?:Inbox|消费者|消息)\\s*处理(?:失败|遇到非预期异常)|消费者死锁|入站单轮执行失败|更新未命中(?=[，,]\\s*consumer\\s*=)|\\[MQ-RECV\\][^\\n]{0,120}第\\s*[1-9]\\d*\\s*次处理失败",
  MESSAGE_DELIVERY: "消息丢失|(?:消费者|生产者|服务)丢消息|丢弃消息|消息已丢弃|消息无法路由到(?:任何)?队列|broker\\s+(?:拒收|nack\\b)|消息投递失败|死信(?:启动)?(?:回放|重放)(?:失败|达到批次上限)|消息重试(?:次数)?(?:已)?耗尽",
  PERFORMANCE_SIGNAL: "性能异常|慢查询",
};
const EVENT = "(?:" + Object.values(ZH).join("|") + ")";
const NEGATED_EVENT = new RegExp("(?:未发生|未出现|未发现|未检测到|未观察到|没有|未见|无|预防|防止|避免)\\s*" + EVENT, "giu");
const ZERO_EVENT = new RegExp(EVENT + "(?:次数|条数|数量|数)?(?:\\s{0,8}[=:：为共]\\s{0,8}|\\s{1,8})0(?![0-9.])", "giu");
const SIGNALS = Object.freeze([
  { id: "CONSUMER_LOCK_WAIT", severity: "warn", title: "消费锁连续被占用", pattern: /consumer lock contention detected/i, next: "先排除多实例正常竞争，对照持锁进程、锁的有效期及消费进度。不自动释放锁或重放消息。" },
  { id: "SYNC_CURSOR", severity: "error", title: "同步位点冲突或跳过失败记录", pattern: /\b(?:watermark|checkpoint) (?:advance|initialization) (?:failed|conflict)\b/i, next: "按来源键对照扫描位点、实际接收和落库记录，区分并发回滚与整行跳过。核实重试是否恢复，不自动推进、回退或重放。" },
  { id: "JVM_MEMORY", severity: "error", title: "内存耗尽或容器 OOM", pattern: /OutOfMemoryError|Java heap space|GC overhead limit exceeded|unable to create new native thread|\bOOMKilled\b/i, next: "核对同实例的内存限制、GC/堆或线程证据和复现路径；先定位泄漏或负载，不仅扩大堆或自动重启。" },
  { id: "JVM_STACK", severity: "error", title: "栈溢出", pattern: /\bStackOverflowError\b/, next: "核对重复栈帧、递归或对象循环，最小修复并补终止条件回归；不先调大线程栈。" },
  { id: "SERVICE_CRASH", severity: "error", title: "服务崩溃或启动失败", pattern: /APPLICATION FAILED TO START|Application run failed|A fatal error has been detected by the Java Runtime Environment|\bSIGSEGV\b/i, next: "关联部署版本、实例和退出时间，读取异常根因与对应源码；不要把启动日志或重启成功当作故障已修复。" },
  { id: "ABNORMAL_RESTART", severity: "error", title: "异常重启循环", pattern: /\bCrashLoopBackOff\b|Back-off restarting failed container|unexpected(?:ly)? restart/i, next: "核对上一实例日志、退出码、OOM/探针和发布事件，区分正常滚动发布与异常退出。" },
  { id: "DATABASE_FAILURE", severity: "error", title: "数据库执行或连接异常", pattern: /\bSQLException\b|BadSqlGrammarException|SQLGrammarException|DataIntegrityViolationException|SQLTimeoutException|SQLSyntaxErrorException|SQLIntegrityConstraintViolationException|SQLTransientConnectionException|CannotGetJdbcConnectionException|DeadlockLoserDataAccessException|Lock wait timeout exceeded|Deadlock found when trying to get lock|ORA-(?!00000\b)\d{5}/i, next: "关联真实 SQL、约束、事务与绑定参数的脱敏证据；先核对根因，不自动改表、跳过校验或重放写入。" },
  { id: "MESSAGE_CONSUMPTION", severity: "error", title: "消息消费失败", pattern: /ListenerExecutionFailedException|(?:consume|consumer|listener)[^\n;；]{0,120}(?:failed|failure)/i, next: "按消息/业务 ID 核对消费尝试、ACK、幂等和实际目标状态；未知写结果先核验，不能吞异常后确认成功。" },
  { id: "MESSAGE_DELIVERY", severity: "error", title: "消息投递失败或丢弃信号", pattern: /MQBrokerException|\bmessages?\b[^\n;；]{0,100}\b(?:lost|discarded)\b(?!\s*[=:]\s*0\b)|(?:routed|moved|sent)[^\n;；]{0,60}(?:dead[- ]letter|\bDLQ\b)|outbox[^\n;；]{0,100}(?:failed|dead[- ]letter)/i, next: "对账业务提交、投递意图、实际发送与远端落库；核对无新业务时积压仍可驱动、退出恢复和死信处理，不把入队当完成。" },
  { id: "PERFORMANCE_SIGNAL", severity: "warn", title: "性能、连接池或线程池异常信号", pattern: /Thread starvation or clock leap detected|HikariPool[^\n]{0,100}Connection is not available|RejectedExecutionException|TaskRejectedException|slow query/i, next: "结合项目实际延迟目标、调用耗时、池等待和线程/数据库证据判断影响；不凭一条日志推断瓶颈或盲加缓存、线程与重试。" },
].map(signal => ({ ...signal, pattern: new RegExp(signal.pattern.source + "|" + ZH[signal.id], signal.pattern.flags) })));
const hash = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

// Ignore only explicit zero/negative summary fragments. Do not discard the
// whole line: a healthy counter can be followed by a genuine delivery error.
// The separator prevents "outbox failed=0 consumer failed=1" from assigning
// the second counter to both producers and consumers.
function signalText(line) {
  return line
    .replace(NEGATED_EVENT, " ")
    .replace(ZERO_EVENT, " ")
    .replace(/\b0\s+messages?\s+(?:lost|discarded)\b/gi, " ")
    .replace(/\b(?:messages?\s+)?(?:lost|discarded)\s*[=:]\s*0\b/gi, " ")
    .replace(/(?:\b|_)(?:failed|failures?|dead[- ]letters?|nacks?)(?:[. _-]+count)?\s*[=:]\s*0(?![\d.])/gi, ";")
    .replace(/\b(?:no|without)\s+(?:java\.lang\.)?(?:OutOfMemoryError|StackOverflowError)\b/gi, " ");
}

function inspectRuntimeLog(rootInput, reference) {
  const root = fs.realpathSync(path.resolve(rootInput));
  if (typeof reference !== "string" || !reference.trim() || path.isAbsolute(reference)) throw new Error("日志路径必须是项目内相对文件");
  const rel = normalizeRel(reference);
  if (!/\.(?:log|txt|out|jsonl)$/i.test(rel)) throw new Error("只读取明确指定的 .log/.txt/.out/.jsonl 日志文件");
  const file = fs.realpathSync(resolveWithin(root, rel));
  if (!file.startsWith(root + path.sep)) throw new Error("日志文件越出项目边界");
  const fd = fs.openSync(file, "r");
  let bytes, before, after, start;
  try {
    before = fs.fstatSync(fd);
    if (!before.isFile()) throw new Error("日志目标不是普通文件");
    start = Math.max(0, before.size - MAX_BYTES);
    bytes = Buffer.alloc(Math.min(before.size, MAX_BYTES));
    const count = fs.readSync(fd, bytes, 0, bytes.length, start);
    bytes = bytes.subarray(0, count);
    after = fs.fstatSync(fd);
  } finally { fs.closeSync(fd); }
  const readBytes = bytes.length;
  if (start > 0) {
    const boundary = bytes.indexOf(10);
    if (boundary < 0) throw new Error("日志末尾预算内没有完整行，请先按事件范围导出较小日志");
    start += boundary + 1; bytes = bytes.subarray(boundary + 1);
  }
  let content;
  try { content = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("日志必须是有效 UTF-8 文本"); }
  if (content.includes("\u0000")) throw new Error("日志包含二进制数据");
  const findings = [], counts = {};
  let oversizedLines = 0, matches = 0, errors = 0;
  const lines = content.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    if (line.length > MAX_LINE_CHARS) { oversizedLines += 1; continue; }
    const matchingText = signalText(line);
    for (const signal of SIGNALS) {
      if (!signal.pattern.test(matchingText)) continue;
      counts[signal.id] = (counts[signal.id] || 0) + 1; matches += 1;
      if (signal.severity === "error") errors += 1;
      findings.push({ id: signal.id, severity: signal.severity, title: signal.title,
        line: start === 0 ? index + 1 : null, lineInWindow: index + 1,
        evidenceSha256: hash(Buffer.from(line, "utf8")), next: signal.next, autoFix: false });
      if (findings.length > MAX_FINDINGS) findings.shift();
    }
  }
  const stable = readBytes === Math.min(before.size, MAX_BYTES) && before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
  return { schemaVersion: 1, kind: "runtime-log-observation", ok: errors === 0 && stable && oversizedLines === 0,
    scanCompleted: true, file: rel, observedAt: new Date().toISOString(),
    evidence: { sha256: hash(bytes), fileBytes: before.size, startByte: start, endByte: start + bytes.length, readBytes, mtime: before.mtime.toISOString(), ctimeMs: before.ctimeMs },
    coverage: { wholeFile: start === 0, stable, oversizedLines, truncatedFindings: matches > MAX_FINDINGS, lineNumbers: start === 0 ? "absolute" : "window-relative" },
    summary: { signals: matches, errors, warnings: matches - errors, bySignal: counts }, findings,
    conclusion: !stable || oversizedLines ? "incomplete-log-observation" : matches ? "observed-signals-require-triage" : "no-matching-signals-in-read-window",
    limits: "只读取明确文件的最近至多1MiB，不轮询、不访问服务、不返回日志正文。信号不能证明当前仍故障；未命中不能证明系统健康或无消息丢失。修复需关联版本、请求与源码，按已有修复和验证链执行。" };
}

function isObservationCurrent(root, { file, evidence }) {
  try {
    const stat = fs.statSync(resolveWithin(root, file));
    return stat.isFile() && stat.size === evidence.fileBytes && stat.mtime.toISOString() === evidence.mtime && stat.ctimeMs === evidence.ctimeMs;
  } catch { return false; }
}

module.exports = { inspectRuntimeLog, isObservationCurrent, SIGNALS, signalText };
