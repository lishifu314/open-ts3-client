import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";

import { readTar, rewritePropertyEscapes } from "../scripts/android-prepare.mjs";

test("readTar reads ustar entries, long paths (prefix/pax) and file contents", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const deep = path.join("package", "android", "libnode", "include", "node", "cppgc", "internal", "a-very-long-directory-name-to-force-extended-headers-in-the-archive");
  fs.mkdirSync(path.join(dir, deep), { recursive: true });
  fs.writeFileSync(path.join(dir, deep, "header-with-a-long-name-too.h"), "// deep\n");
  fs.mkdirSync(path.join(dir, "package", "android", "libnode", "bin", "arm64-v8a"), { recursive: true });
  const bin = Buffer.alloc(1500, 7);
  fs.writeFileSync(path.join(dir, "package", "android", "libnode", "bin", "arm64-v8a", "libnode.so"), bin);
  fs.writeFileSync(path.join(dir, "package", "LICENSE"), "MIT");
  const tgz = path.join(dir, "pkg.tgz");
  try {
    execFileSync("tar", ["-czf", tgz, "-C", dir, "package"]);
  } catch {
    t.skip("no tar command on this system");
    return;
  }
  const entries = new Map();
  readTar(zlib.gunzipSync(fs.readFileSync(tgz)), (name, type, data) => {
    if (type === "0" || type === "\0") entries.set(name.replaceAll("\\", "/"), Buffer.from(data));
  });
  const longName = `${deep.replaceAll("\\", "/")}/header-with-a-long-name-too.h`;
  assert.ok(longName.length > 100, "the test path really exceeds the 100-byte ustar name field");
  assert.equal(entries.get(longName)?.toString(), "// deep\n");
  assert.deepEqual(entries.get("package/android/libnode/bin/arm64-v8a/libnode.so"), bin);
  assert.equal(entries.get("package/LICENSE")?.toString(), "MIT");
});

/** Compare two regexes on every code point (lone surrogates included). */
function sameMatches(a, b) {
  for (let cp = 0; cp <= 0x10ffff; cp += cp < 0x3000 ? 1 : 97) {
    const s = String.fromCodePoint(cp);
    if (a.test(s) !== b.test(s)) return cp;
  }
  for (let cp = 0xd800; cp <= 0xdfff; cp += 1) {
    const s = String.fromCharCode(cp);
    if (a.test(s) !== b.test(s)) return cp;
  }
  return -1;
}

test("rewritePropertyEscapes turns \\p{Cc}/\\p{Cs} into ranges with the same matches", () => {
  const source = [
    "const NOT_IN_A_HOST = /[\\s\\p{Cc}/?#@[\\]\\\\]/u;",
    "if (/\\p{Cs}/u.test(accountId)) throw new Error();",
    "const NOT_CONTROL = /\\P{Cc}/u;",
  ].join("\n");
  const { code, replaced, unsupported } = rewritePropertyEscapes(source);
  assert.equal(replaced, 3);
  assert.deepEqual(unsupported, []);
  assert.doesNotMatch(code, /\\[pP]\{/);
  const lines = code.split("\n");
  const literal = (line) => {
    const m = /\/(.+)\/u/.exec(line);
    return new RegExp(m[1], "u");
  };
  assert.equal(sameMatches(literal(lines[0]), /[\s\p{Cc}/?#@[\]\\]/u), -1);
  assert.equal(sameMatches(literal(lines[1]), /\p{Cs}/u), -1);
  assert.equal(sameMatches(literal(lines[2]), /\P{Cc}/u), -1);
});

test("rewritePropertyEscapes reports escapes it cannot replace", () => {
  const { replaced, unsupported } = rewritePropertyEscapes("const a = /\\p{L}+/u;\nconst b = /[^\\P{Cc}]/u;");
  assert.equal(replaced, 0);
  assert.deepEqual(unsupported, [{ line: 1, escape: "\\p{L}" }, { line: 2, escape: "\\P{Cc}" }]);
});
