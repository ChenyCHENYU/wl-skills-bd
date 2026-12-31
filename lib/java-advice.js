"use strict";

// One developer view per source location, with the original rule identifiers.
// Neither the index nor source files are edited. Gate produces its own result
// for the merge candidate and does not consume this view as approval evidence.
const FORMAT = "mvn -Pwl-quality spotless:apply";
const RECHECK = "node .github/java-quality/check.cjs --staged";
const adviceByFamily = new Map([
  ["braces", ["补齐各分支的大括号，保持 else 归属和循环范围。", "分别验证条件成立和不成立时的执行路径。"]],
  ["null-safety", ["先确认空值的业务含义，再修正短路条件。仅当非空且有内容时才使用 value != null && !value.isEmpty()。", "分别验证 null、空串和正常输入。"]],
  ["string-equality", ["按空值约定选择常量.equals(value) 或 Objects.equals(a, b)。不要用 == 比较字符串内容。", "覆盖内容相同的不同实例、不同内容和空值。"]],
  ["resource-lifetime", ["确认资源由谁持有。由本方法创建并负责关闭时，优先使用 try-with-resources。", "复核正常返回、提前返回和异常退出时的关闭行为。"]],
  ["exception-handling", ["按业务约定处理或继续传播异常，保留必要的原因和上下文，避免捕获后返回成功。", "模拟失败路径，检查返回值、事务结果和脱敏日志。"]],
  ["object-equality", ["按同一组业务字段实现 equals 与 hashCode。", "验证相等对象的哈希值及集合去重行为。"]],
  ["cryptographic-key", ["移除硬编码的密钥，使用项目批准的密钥来源，勿将原值复制到工单或对话。", "核对凭据处置及轮换结果，确认日志不含密钥。"]],
  ["cryptographic-iv", ["使用项目批准的密码组件管理初始化向量。", "按组件的现有测试核对兼容性。"]],
  ["bd/B13", ["按业务有效期设置 Redis 过期时间。", "覆盖写入、更新及过期场景。"]],
  ["bd/B15", ["去掉危险缓存命令，按业务范围选择受限的分批操作。", "在隔离环境核对处理范围与批量上限。"]],
  ["bd/B19", ["按项目上限分批写入，明确事务和失败补偿边界。", "覆盖空批、临界批量和末批不足一批的情况。"]],
  ["bd/B25", ["从对象输出和日志中排除敏感字段，必要时按项目策略脱敏。", "核对正常和异常路径中的实际日志。"]],
  ["bd/B34", ["根据 Spring 注入约定明确可用构造器，确认必要依赖完整。", "执行对应 Bean 的上下文启动测试。"]],
  ["checkstyle/MethodLength", ["按职责和分支复核方法，结合项目 B10 阈值决定拆分方式。", "保持原分支行为，复跑对应的边界用例。"]],
  ["pmd/UseLocaleWithCaseConversions", ["按业务选择明确的语言环境，技术标识符可考虑 Locale.ROOT。", "在不同默认语言环境复验转换结果。"]],
]);

function adviceForGroup(group, original) {
  const { family } = group;
  if (family === "format" || family === "unused-imports") {
    const imports = family === "unused-imports";
    return {
      remediation: "review-format",
      suggestion: imports ? "核实静态成员、类型及文档引用，再移除多余导入。" : "核对 Spotless 给出的排版差异。",
      optionalCommand: FORMAT,
      verify: "该命令会写入工作区，可能涉及其他文件。先核对未暂存内容，执行后逐项审阅差异并编译。",
    };
  }
  const [suggestion, verify] = adviceByFamily.get(family) || [
    original.suggestion || original.message, "复核原始规则及业务影响，执行相关用例。",
  ];
  return { remediation: "manual-required", suggestion, verify };
}

function stagedAdvice(check) {
  if (check.scope !== "staged") throw new Error("只允许读取本次 Java 暂存检查的结果");
  const source = (check.groups || []).map(group => {
    const hit = check.findings.find(item => item.file === group.file && item.line === group.line && item.family === group.family);
    return { ...group, ...adviceForGroup(group, hit) };
  });
  return {
    kind: "java-repair-advice", version: check.version, scope: check.scope, status: check.status,
    ok: check.ok, policyVersion: check.policyVersion, fingerprint: check.fingerprint,
    reason: check.reason, files: check.files || [], source, mutated: false,
    summary: { groups: source.length, raw: check.findings?.length || 0,
      blockingGroups: source.filter(group => group.severity === "error").length },
    next: source.length ? "按建议修改工作区，审阅 git diff，按需用 git add -p 重新暂存，核对 git diff --cached 后复查。" : null,
    recheck: RECHECK,
  };
}

function printAdvice(result) {
  console.log(`Java staged · ${result.status} · ${result.files.length} 个文件 · ${result.policyVersion}`);
  if (result.reason) console.log(result.reason);
  for (const item of result.source) {
    console.log(`${item.severity} ${item.file}:${item.line} [${item.sources.join(", ")}] ${item.suggestion}`);
    console.log(`  复核  ${item.verify}`);
  }
  if (result.source.some(item => item.optionalCommand))
    console.log("  可选格式整理（影响工作区，须先审阅范围）  " + FORMAT);
  if (result.next) console.log(result.next + "\n  " + result.recheck);
}

module.exports = { adviceForGroup, stagedAdvice, printAdvice };
