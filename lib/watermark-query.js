"use strict";

// Advisory for a narrowly recognizable MyBatis continuation query. It cannot
// prove uniqueness or worker behavior, and must never rewrite >= into >.
function blanks(value) { return value.replace(/[^\r\n]/g, " "); }

// Mask the formatting syntax only for conversions of a single physical column.
// Keep source locations intact even for multiline expressions.
function cursorSql(raw) {
  return raw.replace(/'(?:''|[^'])*'/g, blanks)
    .replace(/\b(?:str_to_date|to_timestamp|to_date|date_format)\s*\(\s*([a-z_]\w*(?:\.[a-z_]\w*)?)\s*,\s*\)/gi,
      (value, column) => {
        const start = value.indexOf(column, value.indexOf("(") + 1);
        return blanks(value.slice(0, start)) + column + blanks(value.slice(start + column.length));
      });
}

const ORDER = /\border\s+by\s+([\w.]+)(?:\s+asc)?(?:\s*,\s*([\w.]+)(?:\s+(asc|desc))?)?/i;
const TIE = /^\s*\)*\s*or\s*\(*\s*([\w.]+)\s*=\s*#\{\s*([\w.]+)\s*(?:,[^}]*)?\}\s+and\s+([\w.]+)\s*(>|<)\s*#\{\s*([\w.]+)\s*(?:,[^}]*)?\}/i;
function sameColumn(left, right) {
  if (!left || !right) return false;
  const qualified = left.includes(".") && right.includes(".");
  return (qualified ? left : left.split(".").at(-1)).toLowerCase() ===
    (qualified ? right : right.split(".").at(-1)).toLowerCase();
}

function cursorQueryRisks(content) {
  const source = content.replace(/<!--[\s\S]*?-->/g, blanks);
  const findings = [];
  for (const select of source.matchAll(/<select\b[^>]*>([\s\S]*?)<\/select\s*>/gi)) {
    const bodyStart = select.index + select[0].indexOf(">") + 1;
    const rawSql = select[1].replace(/<!\[CDATA\[|\]\]>/g, blanks)
      .replace(/<\/?[a-z][^>]*>/gi, blanks)
      .replace(/&gt;/gi, "   >").replace(/&lt;/gi, "   <").replace(/&amp;/gi, "    &")
      .replace(/--[^\r\n]*|\/\*[\s\S]*?\*\//g, blanks);
    const sql = cursorSql(rawSql);
    if (!/\bselect\b/i.test(sql) || !/\blimit\s+(?:#\{|\d)|\bfetch\s+(?:first|next)\b/i.test(sql)) continue;
    if (/\boffset\b|\brow_number\s*\(|\blimit\s+(?:#\{[^}]+\}|\d+)\s*,/i.test(sql)) continue;
    // A shrinking eligible work set is not a time cursor over an immutable
    // stream. Its recovery semantics still need separate contract tests.
    if (/\bnot\s+exists\s*\(|\b(?:processed|consumed|acked|delivered|handled)_?(?:at|time)?\s+is\s+null\b|\b(?:processed|consumed|acked|delivered|handled)\s*=\s*(?:0|false)\b/i.test(sql)) continue;
    const stateFilters = [...sql.matchAll(/\b(?:status|state|ack_status|consume_status|delivery_status)\s*(?:=|in\s*\()/gi)];
    if (stateFilters.some(filter => /^\s*'(?:pending|new|unprocessed|unsent|not_acked|ready|failed)'/i.test(rawSql.slice(filter.index + filter[0].length)))) continue;
    const order = ORDER.exec(sql);
    if (!order) continue;
    for (const predicate of sql.matchAll(/\b((?:[a-z_]\w*\.)?[a-z_]\w*)\s*(>=|>)\s*#\{\s*([a-z_]\w*(?:\.[a-z_]\w*)?)\s*(?:,[^}]*)?\}/gi)) {
      const column = predicate[1].split(".").at(-1);
      const parameter = predicate[3];
      if (!/time|date|timestamp/i.test(column) || !/after|since|cursor|watermark|last/i.test(parameter)) continue;
      if (!sameColumn(order[1], predicate[1])) continue;
      // Adding ORDER BY id cannot rescue an inclusive time boundary. A strict
      // cursor also needs a matching equality branch *and* secondary ordering.
      const tie = TIE.exec(sql.slice(predicate.index + predicate[0].length));
      if (predicate[2] === ">" && tie && sameColumn(tie[1], predicate[1]) && tie[2] === parameter
          && tie[5] !== parameter && !sameColumn(tie[3], predicate[1])
          && sameColumn(tie[3], order[2]) && tie[4] === (order[3]?.toLowerCase() === "desc" ? "<" : ">")) continue;
      findings.push({ index: bodyStart + predicate.index, column, parameter,
        message: `增量查询 ${column}/${parameter} 未确认稳定复合续页，${predicate[2] === ">=" ? "同水位记录达到批量上限时可能重复首批并使后续记录饥饿" : "同水位记录超过批量上限时可能跳过尚未读取的同值记录"}。核对比较、排序和持久化使用同一组键，验证同值跨批、迟到记录与重启。此项为风险提示，不自动改比较符、跳水位或新增框架。` });
      break;
    }
  }
  return findings;
}

module.exports = { cursorQueryRisks };
