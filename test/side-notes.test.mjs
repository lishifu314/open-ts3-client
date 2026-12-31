import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChannelLog, ChatStore } from "../src/gui/chat-store.mjs";
import { SideNotes, markOf } from "../src/gui/side-notes.mjs";

/** A few people in one channel, whose plugin commands reach each other as the server relays them. */
function room(...people) {
  const all = people.map(([id, uid, nickname, ours = true]) => {
    const c = {
      ours, client: { clientID: id, uid, channelID: 7 }, chatChannel: 7, channelLog: new ChannelLog(), privateChats: new ChatStore(), alerts: {}, touched: 0,
      snapshot: { clients: people.map(([i, u, n]) => ({ id: i, uid: u, nickname: n, channelID: 7, type: 0 })) },
      _connected() { return this.client; }, _touch() { this.touched += 1; }, _scheduleBroadcast() {},
      _onlineClient(_id, u) { return this.snapshot.clients.find((x) => x.uid === u) ?? null; }, _clientUID() { return ""; },
    };
    c.notes = new SideNotes(c);
    return c;
  });
  for (const from of all) {
    from.client.send = async ({ command, params }) => {
      assert.equal(command, "plugincmd");
      const p = Object.fromEntries(params);
      const event = { name: p.name, data: p.data, invokerID: from.client.clientID, invokerUID: from.client.uid, invokerName: "" };
      for (const to of all) if (to.ours && (p.target === undefined || Number(p.target) === to.client.clientID)) setImmediate(() => to.notes.onCommand(event));
      return [];
    };
  }
  return all;
}
const say = (from, all, text) => { for (const c of all) c.channelLog.add(7, "大厅", { from: "x", uid: from.client.uid, text, self: c === from }); };
const texts = (c) => c.channelLog.messages(7).map((m) => (m.gone ? "-" : m.text));

test("a message is taken back from everybody who uses this app, and who still has it is said", async () => {
  const all = room([1, "aaaaaaaa=", "我"], [2, "bbbbbbbb=", "夜航"], [3, "cccccccc=", "官方客户端", false]);
  const [me, other, foreign] = all;
  say(me, all, "一样的话");
  say(other, all, "别人说的");
  say(me, all, "一样的话");
  const last = me.channelLog.messages(7).at(-1);
  const result = await me.notes.recall({ id: last.id });
  assert.deepEqual(texts(me), ["一样的话", "别人说的", "-"]);
  assert.deepEqual(texts(other), ["一样的话", "别人说的", "-"]);
  assert.deepEqual(texts(foreign), ["一样的话", "别人说的", "一样的话"]);
  assert.deepEqual(result, { text: "一样的话", still: ["官方客户端"], gone: 1 });
});

test("nobody takes back what somebody else wrote", async () => {
  const all = room([1, "aaaaaaaa=", "我"], [2, "bbbbbbbb=", "夜航"]);
  const [me, other] = all;
  say(other, all, "夜航说的");
  await assert.rejects(me.notes.recall({ id: me.channelLog.messages(7)[0].id }), /只能撤回自己发的/);
  other.notes.onCommand({ name: "tsnow", data: JSON.stringify({ v: 1, do: "recall", in: "c", h: markOf("夜航说的"), ago: 0 }), invokerID: 1, invokerUID: "aaaaaaaa=" });
  assert.deepEqual(texts(other), ["夜航说的"]);
  for (const data of ["", "{", "[]", "null", JSON.stringify({ v: 9, do: "recall" }), "x".repeat(5000)]) other.notes.onCommand({ name: "tsnow", data, invokerID: 1, invokerUID: "aaaaaaaa=" });
  assert.deepEqual(texts(other), ["夜航说的"]);
});

test("reactions reach the others, one of each person", async () => {
  const all = room([1, "aaaaaaaa=", "我"], [2, "bbbbbbbb=", "夜航"]);
  const [me, other] = all;
  say(other, all, "这首好听");
  const id = me.channelLog.messages(7)[0].id;
  await me.notes.react({ id, sign: "❤️" });
  await me.notes.react({ id, sign: "😂" });
  await new Promise((done) => { setTimeout(done, 20); });
  for (const c of all) assert.deepEqual(c.channelLog.messages(7)[0].likes, { "aaaaaaaa=": "😂" });
  await me.notes.react({ id, sign: "" });
  await new Promise((done) => { setTimeout(done, 20); });
  for (const c of all) assert.equal(c.channelLog.messages(7)[0].likes, undefined);
  await assert.rejects(me.notes.react({ id, sign: "<b>" }));
});

test("in a private chat both sides see the same", async () => {
  const [me, other] = room([1, "aaaaaaaa=", "我"], [2, "bbbbbbbb=", "夜航"]);
  const mine = me.privateChats.add("bbbbbbbb=", "夜航", { text: "发错了", self: true });
  other.privateChats.add("aaaaaaaa=", "我", { text: "发错了" });
  await other.notes.react({ id: other.privateChats.peers.get("aaaaaaaa=").messages[0].id, uid: "aaaaaaaa=", sign: "👀" });
  await new Promise((done) => { setTimeout(done, 20); });
  assert.deepEqual(mine.likes, { "bbbbbbbb=": "👀" });
  const result = await me.notes.recall({ id: mine.id, uid: "bbbbbbbb=" });
  assert.deepEqual(result, { text: "发错了", still: [], gone: 1 });
  assert.equal(other.privateChats.peers.get("aaaaaaaa=").messages[0].gone, true);
});

test("what was taken back stays so after a restart", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-"));
  const file = path.join(dir, "a.json");
  const log = new ChannelLog(file);
  const m = log.add(7, "大厅", { uid: "aaaaaaaa=", text: "x" });
  Object.assign(m, { gone: true, text: "" });
  log.add(7, "大厅", { uid: "aaaaaaaa=", text: "y" }).likes = { "bbbbbbbb=": "👍" };
  log.save();
  const again = new ChannelLog(file).messages(7);
  assert.equal(again[0].gone, true);
  assert.deepEqual(again[1].likes, { "bbbbbbbb=": "👍" });
  fs.rmSync(dir, { recursive: true });
});

test("typing is shown for a moment", () => {
  const [me] = room([1, "aaaaaaaa=", "我"], [2, "bbbbbbbb=", "夜航"]);
  me.notes.onTyping({ clientID: 2, uid: "bbbbbbbb=" });
  assert.deepEqual(me.notes.typists(), ["bbbbbbbb="]);
  assert.deepEqual(me.notes.typists(Date.now() + 8000), []);
  me.notes.arrived("bbbbbbbb=");
  assert.deepEqual(me.notes.typists(), []);
  me.notes.reset();
});
