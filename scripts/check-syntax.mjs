#!/usr/bin/env node
// `node --check` over every source file of this project.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = ["src", "gui", "electron", "scripts", "test", path.join("android", "node")]
  .flatMap((dir) => fs.readdirSync(path.join(ROOT, dir), { recursive: true }).map((name) => path.join(dir, name)))
  .filter((name) => /\.(?:mjs|cjs|js)$/.test(name));

let bad = 0;
for (const file of files) {
  // gui/*.js are modules for the browser: package.json says "module", so .js is checked as one.
  const result = spawnSync(process.execPath, ["--check", path.join(ROOT, file)], { encoding: "utf8" });
  if (result.status === 0) continue;
  bad += 1;
  console.error(result.stderr.trim());
}
console.log(`检查了 ${files.length} 个文件，${bad ? `${bad} 个有语法错误` : "没有语法错误"}`);
process.exit(bad ? 1 : 0);
