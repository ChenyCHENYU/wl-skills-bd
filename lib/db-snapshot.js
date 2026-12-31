"use strict";

function parseSnapshot(parsed) {
  const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tables) ? parsed.tables : null;
  if (!rows) return { ok: false, errors: ["快照格式：顶层数组或 {tables:[{name,columns:[...]}]}"], tables: new Map() };
  const tables = new Map();
  const errors = [];
  for (const [i, row] of rows.entries()) {
    const invalid = reason => errors.push("tables[" + i + "] " + reason);
    const name = row?.table || row?.name;
    if (typeof name !== "string" || !name.trim() || !Array.isArray(row.columns)) { invalid("缺少表名或列清单"); continue; }
    if (tables.has(name.toLowerCase())) { invalid("重复声明表 " + name); continue; }
    const fields = row.columns.map((column, index) => {
      const object = column && typeof column === "object" ? column : {};
      const label = object.name || object.column || column;
      if (typeof label !== "string" || !label.trim()) invalid("列名无效 " + (index + 1));
      const fieldName = String(label).trim();
      return {
        name: fieldName,
        key: fieldName.toLowerCase(),
        ordinal: Number.isInteger(object.ordinal) ? object.ordinal : index + 1,
        dbType: object.dbType || object.type,
        nullable: typeof object.nullable === "boolean" ? object.nullable : undefined,
        defaultValue: Object.prototype.hasOwnProperty.call(object, "defaultValue") ? object.defaultValue : object.default,
        comment: object.comment,
      };
    });
    if (new Set(fields.map(field => field.key)).size !== fields.length) invalid("重复声明列 " + name);
    tables.set(String(name).toLowerCase(), {
      name: String(name),
      comment: row.comment,
      columns: new Set(fields.map((field) => field.key)),
      fields,
    });
  }
  return { ok: !errors.length, errors, tables };
}

module.exports = { parseSnapshot };
