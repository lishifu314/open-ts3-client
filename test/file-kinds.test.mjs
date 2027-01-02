import test from "node:test";
import assert from "node:assert/strict";

import { isCode, kindOf, readWords } from "../gui/ui/file-kinds.js";

test("what can be done with a file", () => {
  assert.equal(kindOf("说明.TXT"), "words");
  assert.equal(kindOf("歌.lrc"), "words");
  assert.equal(kindOf("合同.pdf"), "other");
  assert.equal(kindOf("整合包.zip"), "other");
  assert.equal(kindOf("没有后缀"), "other");
  assert.equal(kindOf("别的软件.apk"), "installer");
  assert.ok(isCode("server.log"));
  assert.ok(!isCode("说明.txt"));
});

test("words in the encodings that Windows uses", () => {
  const utf8 = new TextEncoder().encode("中文 abc");
  assert.equal(readWords(utf8), "中文 abc");
  assert.equal(readWords(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8])), "中文 abc");
  assert.equal(readWords(Uint8Array.from([0xff, 0xfe, 0x2d, 0x4e, 0x87, 0x65])), "中文");
  assert.equal(readWords(Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4])), "中文", "GBK");
  assert.equal(readWords(Uint8Array.from([0x50, 0x4b, 3, 4, 0, 0])), null, "no text");
  assert.equal(readWords(new Uint8Array(0)), "");
});
