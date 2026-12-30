// The text of a release: its part of CHANGELOG.md and how to install it.
//   node scripts/release-notes.mjs 0.6.2
import fs from "node:fs";

export function notesOf(changelog, version) {
  const parts = changelog.split(/^## /m).slice(1);
  const part = parts.find((text) => text.split(/\s/, 1)[0] === version);
  return part ? part.slice(part.indexOf("\n") + 1).trim() : "";
}

const INSTALL = `### 怎么装

下载 \`-android.apk\`，点开安装。装过旧版的直接覆盖，设置都在。

电脑版停在 [0.8.0](https://github.com/lishifu314/open-ts3-client/releases/tag/v0.8.0)，不再更新。`;

if (import.meta.url === new URL(`file://${process.argv[1]?.replace(/\\/g, "/")}`).href || process.argv[1]?.endsWith("release-notes.mjs")) {
  const notes = notesOf(fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8"), process.argv[2] ?? "");
  if (!notes) throw new Error(`CHANGELOG.md 里没有 ${process.argv[2]} 这一版`);
  console.log(`${notes}\n\n${INSTALL}`);
}
