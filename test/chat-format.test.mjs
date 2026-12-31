// How quotes, calls and stickers are written and read back.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { MAX_BYTES, SNOW, callsIn, excerptOf, findQuoted, isAnimated, isForMe, isSticker, parseFileLink, previewText, snowOf, snowText, splitQuote, withQuote } from "../gui/ui/format.js";

const link = (name, folder = "/", label = name) => `[URL=ts3file://1.2.3.4?port=9987&serverUID=srv&channel=4&path=${encodeURIComponent(folder)}&filename=${encodeURIComponent(name)}&isDir=0&size=2230&fileDateTime=1790000000]${label}[/URL]`;
const HASH = "0123456789abcdef0123456789abcdef";

test("a quote is written so that every client can read it, and is read back", () => {
  const text = withQuote({ name: "小明", text: "今晚几点" }, "九点\n别迟到");
  assert.equal(text, "> 小明：今晚几点\n\n九点\n别迟到");
  assert.deepEqual(splitQuote(text), { quote: { name: "小明", text: "今晚几点" }, body: "九点\n别迟到" });
  assert.equal(withQuote(null, "九点"), "九点");
});

test("quotes by hand and from other clients are read too, a lone one stays text", () => {
  assert.deepEqual(splitQuote("> 第一行\n> 第二行\n好的"), { quote: { name: "", text: "第一行\n第二行" }, body: "好的" });
  for (const text of ["> 只有引用", "> ", ">_<", ">//<\n哈哈", "a > b\nc", "> 小明：\n"]) assert.deepEqual(splitQuote(text), { quote: null, body: text }, text);
});

test("a long answer leaves less room for its quote", () => {
  const long = "字".repeat(300);
  const text = withQuote({ name: "小明", text: "很".repeat(60) }, long);
  assert.ok(Buffer.byteLength(text) <= MAX_BYTES, `${Buffer.byteLength(text)}`);
  assert.equal(splitQuote(text).body, long);
  assert.match(splitQuote(text).quote.text, /^很+…$/);
});

test("the quoted message is found again, also when it was cut or its name holds our mark", () => {
  const list = [
    { id: 1, from: "小明", text: "今晚几点" }, { id: 2, from: "小红", text: "今晚几点" }, { id: 3, from: "小明", text: "长".repeat(90) },
    { id: 4, from: "群：主", text: link("a.png") }, { id: 5, from: "小明", text: withQuote({ name: "小红", text: "今晚几点" }, "九点") },
  ];
  const nameOf = (m) => m.from;
  for (const m of list) {
    const { quote } = splitQuote(withQuote({ name: m.from, text: excerptOf(m.text) }, "好"));
    assert.equal(findQuoted(quote, list, nameOf).message?.id, m.id, m.text.slice(0, 20));
  }
  assert.equal(findQuoted({ name: "小明", text: "没说过" }, list, nameOf).message, null);
  assert.equal(findQuoted({ name: "改名以前", text: "九点" }, list, nameOf).message.id, 5, "by the words when the name is gone");
  assert.equal(excerptOf(link("a.png")), "[图片] a.png");
  // Two stickers read the same; which one was meant is not known.
  const sticker = (n, date) => ({ id: n, from: "小明", text: `${link(`sticker-${String(n % 10).repeat(32)}.png`, "/stickers")}`.replace("1790000000", date) });
  const quote = { name: "小明", text: "[表情]" };
  assert.deepEqual([findQuoted(quote, [sticker(1, "1"), sticker(2, "2")], nameOf)].map((f) => [f.message.id, f.sure]), [[2, false]]);
  assert.equal(findQuoted(quote, [sticker(1, "1"), sticker(11, "2")], nameOf).sure, true, "the same one sent twice");
});

test("calls: known names with spaces, unknown names, no e-mail addresses", () => {
  const names = ["小明", "小明明", "Big Boss", "kk"];
  const who = (text) => callsIn(text, names).map((c) => c.name);
  assert.deepEqual(who("@小明明 来 @小明今晚呢"), ["小明明", "小明"]);
  assert.deepEqual(who("叫一下@big boss，还有@kk"), ["Big Boss", "kk"]);
  assert.deepEqual(who("@kkk 不是 kk"), ["kkk"]);
  assert.deepEqual(who("写到 a@b.com 或 x.y@z.cn"), []);
  assert.deepEqual(who("@ 空的 @@ 也是"), []);
  assert.deepEqual(who("@所有人 上号"), ["所有人"]);
  const [call] = callsIn("你好@小明 吗", names);
  assert.equal("你好@小明 吗".slice(call.start, call.end), "@小明");
});

test("a message is for me when I am called or answered", () => {
  const names = ["小明", "小明明"];
  assert.ok(isForMe("@小明 来", "小明", names));
  assert.ok(isForMe("@所有人 上号", "小明", names));
  assert.ok(isForMe(withQuote({ name: "小明", text: "在吗" }, "在"), "小明", names));
  assert.ok(!isForMe("@小明明 来", "小明", names));
  assert.ok(!isForMe(withQuote({ name: "小红", text: "@小明 来" }, "他不在"), "小明", names), "what is only quoted is not a call");
  assert.ok(!isForMe("小明来", "小明", names));
  assert.ok(!isForMe("@所有人", "", names));
});

test("stickers: drawn ones are text, others are links to channel files", () => {
  assert.deepEqual(snowOf(snowText("哈哈")), ["haha", "哈哈"]);
  assert.deepEqual(snowOf(" [雪花 晚安] "), ["night", "晚安"]);
  for (const text of ["[雪花 没有这个]", "说[雪花 哈哈]", "[雪花]", "雪花 哈哈"]) assert.equal(snowOf(text), null, text);
  assert.equal(new Set(SNOW.map((s) => s[0])).size, SNOW.length);
  assert.equal(new Set(SNOW.map((s) => s[1])).size, SNOW.length);
  const file = (name, folder) => parseFileLink(/=(ts3file:[^\]]*)/.exec(link(name, folder))[1]);
  assert.ok(isSticker(file(`sticker-${HASH}.webp`, "/")));
  assert.ok(isSticker(file(`sticker-${HASH}.gif`, "/stickers/sent")));
  assert.ok(isSticker(file("狗头.png", "/stickers")));
  assert.ok(!isSticker(file("狗头.png", "/")));
  assert.ok(!isSticker(file("说明.txt", "/stickers")));
  assert.equal(parseFileLink("ts3file://1.2.3.4?channel=0&filename=a"), null);
  assert.equal(parseFileLink("https://example.com"), null);
});

test("every drawn sticker has its file", () => {
  for (const [file] of SNOW) assert.ok(fs.existsSync(new URL(`../gui/stickers/${file}.svg`, import.meta.url)), file);
});

test("one line for lists and notifications", () => {
  assert.equal(previewText("[b]粗[/b] [color=red]红[/color]\n第二行"), "粗 红 第二行");
  assert.equal(previewText(link("周五.png")), "[图片]");
  assert.equal(previewText(link("周五.png"), true), "[图片] 周五.png");
  assert.equal(previewText(link("准星.zip")), "文件：准星.zip");
  assert.equal(previewText(link("VID_2026.mp4")), "[视频]");
  assert.equal(previewText(link("录屏.MOV"), true), "[视频] 录屏.MOV");
  assert.equal(previewText(link(`sticker-${HASH}.webp`, "/stickers", "表情")), "[表情]");
  assert.equal(previewText(snowText("哈哈")), "[哈哈]");
  const answer = withQuote({ name: "小明", text: "今晚几点" }, "九点");
  assert.equal(previewText(answer), "九点");
  assert.equal(previewText(answer, true), "九点", "a search finds who said it, not every answer to it");
});

test("moving pictures are not redrawn", () => {
  const bytes = (text) => Uint8Array.from(Buffer.from(text, "latin1"));
  assert.ok(isAnimated(bytes("GIF89a....")));
  assert.ok(isAnimated(bytes("RIFF....WEBPVP8X....ANIM")));
  assert.ok(!isAnimated(bytes("RIFF....WEBPVP8 ....")));
  assert.ok(isAnimated(bytes("\x89PNG\r\n\x1a\n....acTL....IDAT")));
  assert.ok(!isAnimated(bytes("\x89PNG\r\n\x1a\n....IDAT....acTL")));
  assert.ok(!isAnimated(bytes("\xff\xd8\xff")));
});
