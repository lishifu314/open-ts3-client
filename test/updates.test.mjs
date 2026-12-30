import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { notesOf } from "../scripts/release-notes.mjs";
import { Updates, isNewer, readPackage, repositoryOf } from "../src/gui/updates.mjs";

test("versions are compared number by number", () => {
  assert.ok(isNewer("0.10.0", "0.9.9"));
  assert.ok(isNewer("v0.7.0", "0.6.2"));
  assert.ok(isNewer("1.0", "0.9.9"));
  for (const [a, b] of [["0.6.2", "0.6.2"], ["0.6.1", "0.6.2"], ["v0.6.2", "0.6.2"], ["", "0.6.2"], ["junk", "0.0.1"]]) assert.equal(isNewer(a, b), false, `${a} ${b}`);
});

test("the repository comes from package.json", () => {
  assert.equal(repositoryOf({ repository: { url: "git+https://github.com/some-one/a.b.git" } }), "some-one/a.b");
  assert.equal(repositoryOf({ repository: "https://github.com/x/y" }), "x/y");
  assert.equal(repositoryOf({ repository: "https://gitlab.com/x/y" }), "");
  assert.equal(repositoryOf({}), "");
  assert.match(repositoryOf(readPackage()), /^[\w.-]+\/[\w.-]+$/);
});

const release = (tag) => ({ tag_name: tag, body: "## 新的\r\n- 一\r\n\r\n### 怎么装\r\n- 下载", assets: [
  { name: "open-ts3-client-9.0.0-android.apk", browser_download_url: "https://github.com/a/b/releases/download/v9.0.0/x-android.apk" },
  { name: "open-ts3-client-9.0.0-windows.exe", browser_download_url: "https://github.com/a/b/releases/download/v9.0.0/x-windows.exe" },
] });

test("finds the file for this device, says it once, and forgets it when it is gone", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let answer = () => Response.json(release("v9.0.0"));
  globalThis.fetch = async (url) => { assert.equal(url, "https://api.github.com/repos/a/b/releases/latest"); return answer(); };
  let changes = 0;
  const pkg = { version: "0.6.2", repository: "https://github.com/a/b" };
  const phone = new Updates({ pkg, platform: "android", onChange: () => { changes += 1; } });
  const found = await phone.check();
  assert.equal(found.version, "9.0.0");
  assert.ok(found.url.endsWith("-android.apk"));
  assert.equal(found.notes, "## 新的\n- 一");
  await phone.check();
  assert.equal(changes, 1);
  assert.ok((await new Updates({ pkg, platform: "win32" }).check()).url.endsWith("-windows.exe"));
  assert.equal((await new Updates({ pkg, platform: "linux" }).check()).url, "https://github.com/a/b/releases/latest");
  answer = () => Response.json({ ...release("v9.0.0"), assets: [{ name: "x-android.apk", browser_download_url: "https://elsewhere.example/x.apk" }] });
  assert.equal((await phone.check()).url, "https://github.com/a/b/releases/latest", "only files of the repository");
  answer = () => Response.json(release("v0.6.2"));
  assert.equal(await phone.check(), null);
  assert.equal(phone.found, null);
  answer = () => new Response("{}", { status: 404 });
  assert.equal(await phone.check(), null);
  answer = () => new Response("{}", { status: 403 });
  await assert.rejects(phone.check(), /403/);
  answer = () => { throw new TypeError("fetch failed"); };
  await assert.rejects(phone.check(), /连不上 GitHub/);
});

test("the version that would be published has its notes, everywhere the same number", () => {
  const { version } = readPackage();
  const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  assert.ok(notesOf(read("CHANGELOG.md"), version).length > 20);
  assert.equal(JSON.parse(read("package-lock.json")).version, version);
  assert.ok(read("android/app/build.gradle").includes(`versionName = "${version}"`));
});
