"use strict";

// Advisory for a narrowly recognizable MyBatis continuation query. It cannot
// prove uniqueness or worker behavior, and must never rewrite >= into >.
function blanks(value) { return value.replace(/[^\r\n]/g, " "); }
function cursorQueryRisks(content) {
  const source = content.replace(/<!--[\s\S]*?-->/g, blanks);
  const findings = [];
  for (const select of source.matchAll(/<select\b[^>]*>([\s\S]*?)<\/select\s*>/gi)) {
    const bodyStart = select.index + select[0].indexOf(">") + 1;
    const rawSql = select[1].replace(/<!\[CDATA\[|\]\]>/g, blanks)
      .replace(/<\/?[a-z][^>]*>/gi, blanks)
      .replace(/&gt;/gi, ">").replace(/&lt;/gi, "<").replace(/&amp;/gi, "&")
      .replace(/--[^\r\n]*|\/\*[\s\S]*?\*\//g, blanks);
    const sql = rawSql.replace(/'(?:''|[^'])*'/g, blanks);
    if (!/\bselect\b/i.test(sql) || !/\blimit\s+(?:#\{|\d)|\bfetch\s+(?:first|next)\b/i.test(sql)) continue;
    if (/\boffset\b|\brow_number\s*\(|\blimit\s+(?:#\{[^}]+\}|\d+)\s*,/i.test(sql)) continue;
    // A shrinking eligible work set is not a time cursor over an immutable
    // stream. Its recovery semantics still need separate contract tests.
    if (/\bnot\s+exists\s*\(|\b(?:processed|consumed|acked|delivered|handled)_?(?:at|time)?\s+is\s+null\b|\b(?:processed|consumed|acked|delivered|handled)\s*=\s*(?:0|false)\b/i.test(sql)) continue;
    const stateFilters = [...sql.matchAll(/\b(?:status|state|ack_status|consume_status|delivery_status)\s*(?:=|in\s*\()/gi)];
    if (stateFilters.some(filter => /^\s*'(?:pending|new|unprocessed|unsent|not_acked|ready|failed)'/i.test(rawSql.slice(filter.index + filter[0].length)))) continue;
    for (const predicate of sql.matchAll(/\b((?:[a-z_]\w*\.)?[a-z_]\w*)\s*(>=|>)\s*#\{\s*([a-z_]\w*(?:\.[a-z_]\w*)?)(?:\s*,[^}]*)?\}/gi)) {
      const column = predicate[1].split(".").at(-1);
      const parameter = predicate[3];
      if (!/time|date|timestamp/i.test(column) || !/after|since|cursor|watermark|last/i.test(parameter)) continue;
      const escaped = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (!new RegExp(`\\border\\s+by\\s+(?:[a-z_]\\w*\\.)?${escaped}\\b`, "i").test(sql)) continue;
      const equality = new RegExp(`\\b(?:[a-z_]\\w*\\.)?${escaped}\\s*=\\s*#\\{`, "i");
      const secondary = [...sql.matchAll(/\b(?:[a-z_]\w*\.)?(?:id|[a-z_]\w*[_]id)\s*>\s*#\{\s*([a-z_]\w*(?:\.[a-z_]\w*)?)/gi)]
        .some(match => /after|cursor|last/i.test(match[1]));
      if (/\bor\b/i.test(sql) && equality.test(sql) && secondary) continue;
      findings.push({ index: bodyStart + predicate.index, column, parameter,
        message: `有限增量查询仅以 ${column}/${parameter} 续页，${predicate[2] === ">=" ? "同水位记录超过批量上限时可能重复首批并使后续记录饥饿" : "同水位记录超过批量上限时可能跳过尚未读取的同值记录"}；核验唯一复合游标或稳定续页，并测试同值跨批与重启。此项为风险提示，不自动改比较符、跳水位或新增框架。` });
      break;
    }
  }
  return findings;
}

module.exports = { cursorQueryRisks };
