// The text of a release: its part of CHANGELOG.md and how to install it.
//   node scripts/release-notes.mjs 0.6.2
import fs from "node:fs";

export function notesOf(changelog, version) {
  const parts = changelog.split(/^## /m).slice(1);
  const part = parts.find((text) => text.split(/\s/, 1)[0] === version);
  return part ? part.slice(part.indexOf("\n") + 1).trim() : "";
}

const INSTALL = `### 怎么装

- **手机**：下载 \`-android.apk\`，点开安装。装过旧版的直接覆盖，设置都在。
- **电脑**：下载 \`-windows.exe\`，双击就装好。Windows 可能提示“已保护你的电脑”，因为没有买签名证书：点“更多信息”，再点“仍要运行”。`;

if (import.meta.url === new URL(`file://${process.argv[1]?.replace(/\\/g, "/")}`).href || process.argv[1]?.endsWith("release-notes.mjs")) {
  const notes = notesOf(fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8"), process.argv[2] ?? "");
  if (!notes) throw new Error(`CHANGELOG.md 里没有 ${process.argv[2]} 这一版`);
  console.log(`${notes}\n\n${INSTALL}`);
}
