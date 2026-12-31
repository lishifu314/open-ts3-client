// The song outside of the app, what other programs share, and the AI that picks.
import assert from "node:assert/strict";
import test from "node:test";
import { NowPlaying } from "../src/gui/now-playing.mjs";
import { messagesFor, readAnswer, readPicks } from "../src/gui/song-ai.mjs";
import { readLink, readShared } from "../src/gui/song-links.mjs";

/** What NowPlaying needs of the controller. */
function stand() {
  const listeners = [];
  const asked = { follow: [], nudge: 0, lyrics: [] };
  const c = {
    settings: { songControls: true }, phase: "connected", snapshot: { clients: [{ nickname: "点歌机器人" }, { nickname: "小雪" }] },
    subscribe: (fn) => { listeners.push(fn); return () => {}; },
    songSite: {
      phase: "on", player: null, follow: (on) => asked.follow.push(on), nudge: () => { asked.nudge += 1; },
      lyrics: async (key) => { asked.lyrics.push(key); return [{ time: 0, text: "作词 : 某人" }, { time: 1.234, text: "雪落下来" }, { time: 5, text: "" }]; },
    },
  };
  return { c, asked, change: () => { for (const fn of listeners) fn(); } };
}
const player = (key, more = {}) => ({ playing: true, song: { key, name: `歌 ${key}`, artist: "北窗", cover: "abc" }, duration: 200, elapsed: 10, at: Date.now(), queue: [], index: 0, ...more });
const soon = () => new Promise((r) => { setTimeout(r, 5); });

test("the phone hears of the song only when there is something new", async () => {
  const { c, asked, change } = stand();
  const now = new NowPlaying(c);
  const heard = [];
  change();
  assert.deepEqual(asked.follow, [], "nobody listens: nobody asks the site");
  const off = now.on((line) => heard.push(line));
  assert.deepEqual(heard, [{ kind: "song", key: "" }]);
  assert.deepEqual(asked.follow, [true]);

  c.songSite.player = player("a");
  change();
  await soon();
  assert.deepEqual([heard[1].key, heard[1].name, heard[1].cover, heard[1].playing, heard[1].duration, Math.round(heard[1].place)], ["a", "歌 a", "abc", true, 200, 10]);
  assert.deepEqual(heard[2], { kind: "lyrics", key: "a", lines: [[1.23, "雪落下来"]] }, "without the names of those who made it");
  change();
  c.songSite.player = player("a", { elapsed: 10.4 });
  change();
  assert.equal(heard.length, 3, "it simply goes on");
  c.songSite.player = player("a", { elapsed: 90 });
  change();
  assert.equal(Math.round(heard[3].place), 90, "somebody jumped");
  c.songSite.player = player("a", { elapsed: 90, playing: false });
  change();
  assert.equal(heard[4].playing, false);

  const late = [];
  now.on((line) => late.push(line))();
  assert.deepEqual(late.map((x) => x.kind), ["song", "lyrics"], "who comes later gets both");

  const before = asked.nudge;
  c.snapshot = { clients: [{ nickname: "♪ 遇见 - 点歌机器人" }, { nickname: "小雪" }] };
  change();
  assert.equal(asked.nudge, before + 1, "the bot has another name: look");
  c.snapshot = { clients: [...c.snapshot.clients, { nickname: "阿泽" }] };
  change();
  assert.equal(asked.nudge, before + 1, "somebody else does not matter");

  c.settings = { songControls: false };
  change();
  assert.deepEqual([heard.at(-1), asked.follow.at(-1)], [{ kind: "song", key: "" }, false], "turned off");
  c.settings = { songControls: true };
  c.phase = "disconnected";
  change();
  assert.equal(asked.follow.at(-1), false, "not in a channel: no controls");
  off();
});

test("what other programs say when they share a song", () => {
  assert.deepEqual(readShared("分享北窗的单曲《雪 1》: https://163cn.tv/abc (来自@网易云音乐)"), { name: "雪 1", artist: "北窗" });
  assert.deepEqual(readShared("北窗、远山《候鸟》https://c6.y.qq.com/base/fcgi-bin/u?__=x @QQ音乐"), { name: "候鸟", artist: "北窗、远山" });
  assert.deepEqual(readShared("《候鸟》 http://t3.kugou.com/abc （来自酷狗）"), { name: "候鸟", artist: "" });
  for (const words of ["分享歌单《冬日循环》https://163cn.tv/x", "分享北窗的专辑《候鸟》", "今晚打雪仗", "", null]) assert.equal(readShared(words), null, String(words));
  assert.deepEqual(readLink("https://music.163.com/song?id=123456&userid=1"), { platform: "netease", kind: "song", id: "123456" });
  assert.deepEqual(readLink("https://y.qq.com/n/ryqq/songDetail/001abcDEF"), { platform: "qq", kind: "song", id: "001abcDEF" });
  assert.equal(readLink("https://music.163.com/#/playlist?id=123456").kind, "playlist");
});

test("the AI: what it is told, and every way in which it may answer", () => {
  const told = messagesFor({ turns: [{ role: "user", content: "安静的" }, { role: "system", content: "不许" }], now: { name: "候鸟", artist: "北窗" }, next: [{ name: "雪", artist: "远山" }] });
  assert.deepEqual(told.map((x) => x.role), ["system", "user"], "nobody but us writes the rules");
  assert.match(told[0].content, /《候鸟》，北窗[\s\S]*《雪》远山/);

  const answer = '{"say":"来了","songs":[{"name":"雪","artist":"远山"}]}';
  const good = { say: "来了", picks: [{ name: "雪", artist: "远山" }] };
  for (const raw of [
    answer, JSON.stringify(answer), JSON.stringify({ choices: [{ message: { content: `\`\`\`json\n${answer}\n\`\`\`` } }] }), JSON.stringify({ reply: answer }), JSON.stringify({ ok: true, text: answer }), JSON.stringify({ message: { content: [{ text: answer }] } }),
    `data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(0, 20) } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(20) } }] })}\n\ndata: [DONE]\n`,
    `<think>嗯…{"a":1}</think>好的：${answer}`,
  ]) assert.deepEqual(readPicks(readAnswer(raw)), good, raw);
  assert.deepEqual(readPicks("给你两首：\n1. 《雪》 - 远山，很安静\n2. **候鸟** - 北窗"), { say: "给你两首：", picks: [{ name: "雪", artist: "远山" }, { name: "候鸟", artist: "北窗" }] });
  assert.deepEqual(readPicks('{"say":"来了","songs":[{"name":"雪","artist":"远山"},{"name":"候').picks, [{ name: "雪", artist: "远山" }], "cut off");
  assert.deepEqual(readPicks('{"say":"晚上好","songs":[]}'), { say: "晚上好", picks: [] });
  assert.equal(readPicks("").picks.length, 0);
});
