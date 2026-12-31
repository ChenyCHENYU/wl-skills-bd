#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "../..");
const cli = ["quality-tools", "."]
  .map(dir => path.join(root, dir, "node_modules/@agile-team/wl-skills-bd/bin/wl-skills-bd.js"))
  .find(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile());
if (!cli) {
  console.error("缺少本地 @agile-team/wl-skills-bd，请按项目锁文件在 quality-tools 或项目根执行 npm ci。");
  process.exit(2);
}
const result = spawnSync(process.execPath, [cli, "java", "check", "--target", ".", ...process.argv.slice(2)], {
  cwd: root, stdio: "inherit", windowsHide: true,
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 2;
