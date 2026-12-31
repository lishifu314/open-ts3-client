// The TS3 features behind the UI, against a fake client that records the
// commands the SDK would put on the wire.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PermissionName, ServerError } from "@honeybbq/teamspeak";
import { GuiController } from "../src/gui/controller.mjs";
import { imageType } from "../src/gui/file-store.mjs";
import { createGuiServer } from "../src/gui/gui-server.mjs";
import { AppStore, normalizeContact } from "../src/gui/store.mjs";
import { ACTIONS, OWN_PERMISSIONS, channelSettings, filePath } from "../src/gui/ts3-actions.mjs";
import { ChatStore } from "../src/gui/chat-store.mjs";

const XUEHUA = "aaaaaaaaaaaaaaaaaaaaaaaaaaa=";
const ME = "mmmmmmmmmmmmmmmmmmmmmmmmmmm=";

function setup(answers = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-actions-"));
  const controller = new GuiController({ store: new AppStore(path.join(dir, "config.json")), loadAudio: false });
  const sent = [];
  const people = [
    { id: 1, nickname: "me", uid: ME, channelID: 4n, databaseID: 10n, type: 0, serverGroups: [6n] },
    { id: 2, nickname: "xuehua", uid: XUEHUA, channelID: 4n, databaseID: 21n, type: 0, serverGroups: [7n] },
  ];
  const channels = [{ id: 4n, parentID: 0n, name: "听歌", order: 0n }, { id: 9n, parentID: 0n, name: "挂机", order: 4n }];
  const client = {
    clientID: 1, channelID: 4n, session: 1, uid: ME, status: "connected", roundTrip: null,
    view: {
      server: { name: "测试" },
      channels: new Map(channels.map((c) => [c.id, c])), clients: new Map(people.map((c) => [c.id, c])),
      channel: (id) => channels.find((c) => c.id === id), client: (id) => people.find((c) => c.id === id),
      serverGroups: new Map([[7n, { id: 7n, name: "常客", type: 1 }], [2n, { id: 2n, name: "模板", type: 0 }]]),
      channelGroups: new Map(),
    },
    async send(request) {
      sent.push(request);
      const answer = answers[request.command];
      if (answer instanceof Error) throw answer;
      return answer ?? [];
    },
    async disconnect() {},
  };
  controller.client = client;
  controller.phase = "connected";
  controller.activeProfile = { id: "p", address: "ts.example:9987", nickname: "me" };
  controller.snapshot = { channels, clients: people, source: "query", limitations: [] };
  /** Parameters of the last command with this name, as a plain object. */
  const last = (command) => {
    const request = sent.findLast((r) => r.command === command);
    return request && Object.fromEntries((request.params ?? []).map(([k, v]) => [k, typeof v === "boolean" ? Number(v) : v]));
  };
  return { controller, client, sent, last, dir, close: () => controller.close() };
}

test("every permission name the UI relies on exists in TeamSpeak", () => {
  const known = new Set(Object.values(PermissionName));
  for (const name of OWN_PERMISSIONS) assert.ok(known.has(name), name);
});

test("private chat: sent by client id, kept by unique id, unread until opened", async () => {
  const t = setup();
  await t.controller.action("private-message", { clientID: 2, uid: XUEHUA, text: " 来听歌\n快 " });
  assert.equal(String(t.last("sendtextmessage").targetmode), "1");
  assert.equal(String(t.last("sendtextmessage").target), "2");
  assert.equal(t.last("sendtextmessage").msg, "来听歌\n快");

  t.controller._handleTextMessage(t.client, { targetMode: 1, invokerID: 2, invokerUID: XUEHUA, invokerName: "xuehua", targetID: 1, message: "马上" });
  // The server also sends our own message back; it must not appear twice.
  t.controller._handleTextMessage(t.client, { targetMode: 1, invokerID: 1, invokerUID: ME, invokerName: "me", targetID: 2, message: "来听歌" });
  const [chat] = t.controller.getState().conversations;
  assert.equal(chat.uid, XUEHUA);
  assert.equal(chat.clientID, 2);
  assert.equal(chat.unread, 1);
  assert.deepEqual(chat.messages.map((m) => [m.self, m.text]), [[true, "来听歌\n快"], [false, "马上"]]);
  assert.equal(t.controller.getState().chat.length, 0, "private messages stay out of the channel chat");

  await t.controller.action("chat-read", { uid: XUEHUA });
  assert.equal(t.controller.getState().conversations[0].unread, 0);
  await t.close();
});

test("private chat to someone offline becomes a server message", async () => {
  const t = setup();
  const result = await t.controller.action("private-message", { uid: "zzzzzzzzzzzzzzzzzzzzzzzzzzz=", text: "明晚八点" });
  assert.equal(result.delivered, "offline");
  assert.equal(t.last("messageadd").message, "明晚八点");
  await t.close();
});

test("kick, ban, poke and move use the right reason, time and target", async () => {
  const t = setup();
  await t.controller.action("kick", { clientID: 2, from: "channel", reason: "吵" });
  assert.equal(String(t.last("clientkick").reasonid), "4");
  await t.controller.action("kick", { clientID: 2, from: "server" });
  assert.equal(String(t.last("clientkick").reasonid), "5");
  await t.controller.action("ban", { clientID: 2, seconds: 3600, reason: "刷屏" });
  assert.equal(String(t.last("banclient").time), "3600");
  await t.controller.action("poke", { clientID: 2, text: "来" });
  assert.equal(t.last("clientpoke").msg, "来");
  assert.equal(t.controller.getState().conversations[0].messages.at(-1).kind, "poke");
  await t.controller.action("move-client", { clientID: 2, channelID: 9 });
  assert.equal(String(t.last("clientmove").cid), "9");
  await t.controller.action("move-everyone", { channelID: 9 });
  const row = t.sent.findLast((r) => r.command === "clientmove");
  assert.match(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? Number(v) : v)), /clid/);
  await t.close();
});

test("channel form: kinds, limits and password map to TeamSpeak's flags", () => {
  const s = channelSettings({ name: "周五恐怖游戏", type: "semi", music: true, quality: 7, maxClients: 6, password: "", parentID: 4, order: 9, talkPower: 0 }, { create: true });
  assert.equal(s.isSemiPermanent, true);
  assert.equal(s.isPermanent, false);
  assert.equal(s.codec, 5);
  assert.equal(s.maxClients, 6);
  assert.equal(s.isMaxClientsUnlimited, false);
  assert.equal(s.parentID, 4n);
  assert.equal(s.order, 9n);
  assert.equal("password" in s, false, "an empty password on a new channel is no password");
  assert.equal(channelSettings({ password: "" }).password, "", "but it removes one from an existing channel");
  assert.equal(channelSettings({ maxClients: null }).isMaxClientsUnlimited, true);
  assert.throws(() => channelSettings({ name: "  " }, { create: true }), /不能为空/);
  assert.throws(() => channelSettings({ quality: 11 }), /0 到 10/);
  assert.throws(() => channelSettings({ type: "forever" }), /留存方式/);
});

test("create channel returns its id and enters it when asked", async () => {
  const t = setup({ channelcreate: [{ cid: "31" }] });
  const { channelID } = await t.controller.action("channel-create", { name: "新房间", type: "permanent", enter: true, icon: "campfire:teal" });
  assert.equal(channelID, 31);
  assert.equal(t.last("channelcreate").channel_name, "新房间");
  assert.equal(String(t.last("clientmove").cid), "31");
  assert.equal(t.controller.getState().channelIcons[31], "campfire:teal");
  await t.close();
});

test("edit channel: a new parent is a move, the rest an edit", async () => {
  const t = setup();
  await t.controller.action("channel-edit", { channelID: 9, name: "睡觉", parentID: 4, order: 0 });
  assert.equal(String(t.last("channelmove").cpid), "4");
  assert.equal(t.last("channeledit").channel_name, "睡觉");
  assert.equal("channel_order" in t.last("channeledit"), false);
  t.sent.length = 0;
  await t.controller.action("channel-edit", { channelID: 9, topic: "安静", parentID: 0 });
  assert.equal(t.last("channelmove"), undefined, "the parent did not change");
  await t.close();
});

test("groups: member on/off, channel group, templates are not shown", async () => {
  const t = setup();
  assert.deepEqual(t.controller.getState().groups.server.map((g) => g.name), ["常客"]);
  await t.controller.action("server-group", { databaseID: 21, groupID: 7, member: true });
  assert.equal(String(t.last("servergroupaddclient").sgid), "7");
  assert.equal(String(t.last("servergroupaddclient").cldbid), "21");
  await t.controller.action("server-group", { databaseID: 21, groupID: 7, member: false });
  assert.ok(t.last("servergroupdelclient"));
  await t.controller.action("channel-group", { databaseID: 21, groupID: 5, channelID: 4 });
  assert.equal(String(t.last("setclientchannelgroup").cid), "4");
  await t.close();
});

test("permissions: rows get their names, saving sends only the changes", async () => {
  const t = setup({
    permissionlist: [{ permid: "100", permname: "i_client_move_power", permdesc: "Move power" }],
    servergrouppermlist: [{ permid: "100", permvalue: "50", permnegated: "0", permskip: "1" }],
  });
  const result = await t.controller.action("permissions", { target: "server-group", id: 7 });
  assert.deepEqual(result.set, [{ name: "i_client_move_power", value: 50, negated: false, skip: true }]);
  await t.controller.action("permissions-save", {
    target: "server-group", id: 7,
    set: [{ name: "i_client_move_power", value: 75, skip: true }], remove: ["b_client_ban_create"],
  });
  assert.ok(t.sent.some((r) => r.command === "servergroupdelperm"));
  assert.match(JSON.stringify(t.sent.findLast((r) => r.command === "servergroupaddperm"), (_k, v) => (typeof v === "bigint" ? Number(v) : v)), /i_client_move_power/);
  await assert.rejects(t.controller.action("permissions-save", { target: "server-group", id: 7, set: [{ name: "x y|", value: 1 }] }), /代号/);
  await assert.rejects(t.controller.action("permissions", { target: "everything", id: 7 }), /对象/);
  await t.close();
});

test("server refusals are explained in Chinese, with the missing permission", async () => {
  const refused = new ServerError(2568, "insufficient client permissions", { failedPermission: "b_channel_create_permanent" });
  const t = setup({ channelcreate: refused, clientpoke: new ServerError(512, "invalid clientID") });
  await assert.rejects(t.controller.action("channel-create", { name: "x", type: "permanent" }), /没有权限（缺少 b_channel_create_permanent）/);
  await assert.rejects(t.controller.action("poke", { clientID: 2, text: "" }), /不在线/);
  await assert.rejects(t.controller.action("constructor", {}), /没有这个操作/);
  t.controller.phase = "disconnected";
  await assert.rejects(t.controller.action("ban-list"), /尚未连接/);
  t.controller.phase = "connected";
  await t.close();
});

test("empty lists arrive as errors 1281/2563 and are shown as empty", async () => {
  const t = setup({ banlist: new ServerError(1281, "database empty result set"), permissionlist: [], servergrouppermlist: new ServerError(2563, "empty result set") });
  assert.deepEqual((await t.controller.action("ban-list")).bans, []);
  assert.deepEqual((await t.controller.action("permissions", { target: "server-group", id: 7 })).set, []);
  await t.close();
});

test("contacts: volume and mute are kept by unique id and reach the voice session", async () => {
  const t = setup();
  let gains;
  t.controller.voice = { setClientVolumes: (g) => { gains = g; }, stop: async () => {}, getStats: () => ({}) };
  await t.controller.action("contact", { uid: XUEHUA, name: "xuehua", volume: 150 });
  assert.equal(gains.get(2), 1.5);
  await t.controller.action("mute-client", { clientID: 2, muted: true });
  assert.ok(t.last("clientmute"));
  assert.equal(t.controller.getState().clients[1].isMuted, true);
  const saved = new AppStore(t.controller.store.file).load();
  assert.equal(saved.contacts[XUEHUA].muted, true);
  assert.equal(saved.contacts[XUEHUA].volume, 150);
  assert.equal(normalizeContact({ name: "x", volume: 100 }), null, "defaults are not stored");
  t.controller.voice = null;
  await t.close();
});

test("chat history survives a restart and can be deleted", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ots3-chats-")), "a.json");
  const store = new ChatStore(file);
  store.add(XUEHUA, "xuehua", { text: "第一行\n第二行" });
  store.add(XUEHUA, "xuehua", { text: "好", self: true });
  store.save();
  const again = new ChatStore(file).list();
  assert.equal(again[0].messages[0].text, "第一行\n第二行");
  assert.equal(again[0].unread, 1);
  store.remove();
  assert.equal(fs.existsSync(file), false);
});

test("file paths cannot leave the channel's file area", () => {
  assert.equal(filePath("/a//b/"), "/a/b");
  assert.equal(filePath(""), "/");
  assert.throws(() => filePath("/a/../../etc"), /不正确/);
});

test("avatars: only real images, by content", () => {
  assert.equal(imageType(Buffer.from("\x89PNG\r\n\x1a\n0000", "latin1")), "image/png");
  assert.equal(imageType(Buffer.from("\xff\xd8\xff\xe000000000", "latin1")), "image/jpeg");
  assert.equal(imageType(Buffer.from("<svg onload=alert(1)>")), null);
});

test("HTTP: actions work, other web pages are refused, state events are deltas", async (run) => {
  const t = setup();
  const server = await createGuiServer({ controller: t.controller, port: 0 });
  const abort = new AbortController();
  run.after(async () => { abort.abort(); await server.close(); await t.close(); });
  const post = (headers) => fetch(`${server.url}/api/action/kick`, { method: "POST", headers, body: JSON.stringify({ clientID: 2 }) });
  assert.equal((await post({})).status, 200);
  assert.equal((await post({ Origin: server.url })).status, 200);
  t.sent.length = 0;
  assert.equal((await post({ Origin: "https://evil.example" })).status, 403);
  assert.equal(t.sent.length, 0);

  const events = await fetch(`${server.url}/api/events`, { signal: abort.signal });
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  /** The next state that has what we look for: what happened before may come first. */
  const next = async (wanted) => {
    for (;;) {
      const m = /event: state\ndata: (.*)\n\n/.exec(buffer);
      if (!m) {
        const { done, value } = await reader.read();
        assert.ok(!done, "the feed ended");
        buffer += value;
        continue;
      }
      buffer = buffer.slice(m.index + m[0].length);
      const state = JSON.parse(m[1]);
      if (wanted(state)) return state;
    }
  };
  const first = await next((s) => s.chat);
  assert.ok(first.chat && first.groups && first.conversations && first.logs);
  t.controller._handleVoiceActivity({ clientID: 2 });
  const second = await next((s) => s.speaking?.length);
  assert.deepEqual(second.speaking, [2]);
  assert.equal("chat" in second, false, "unchanged sections are left out");
  t.controller._addMessage({ kind: "channel", from: "xuehua", fromID: 2, text: "嗨" });
  const third = await next((s) => s.chat);
  assert.equal(third.chat.length, 1);
});

test("every action refuses to run without a connection instead of crashing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-offline-"));
  const c = new GuiController({ store: new AppStore(path.join(dir, "config.json")), loadAudio: false });
  const local = new Set(["chat-read", "chat-clear", "ptt", "identity-export", "contact", "channel-icon", "whisper", "stickers", "sticker-front", "sticker-remove", "update-check", "alert-test", "songs-watch", "songs-login", "songs-borrow", "songs-logout", "songs-bot", "song-order", "song-search", "song-history", "song-lyrics", "song-words", "song-lists", "song-list", "song-list-add", "song-list-take", "song-list-rename", "song-list-remove", "song-peek", "song-ai", "song-ai-about", "song-find", "song-shared", "songs-add-all", "songs-save-all", "songs-stop", "songs-sign-in", "songs-sign-out", "songs-rules", "songs-rule", "update-download", "update-cancel", "sounds", "sound-stop", "sound-rename", "sound-remove", "sound-share"]);
  for (const name of Object.keys(ACTIONS)) {
    if (local.has(name)) continue;
    await assert.rejects(c.action(name, { clientID: 1, channelID: 1, databaseID: 1, groupID: 1, id: 1, uid: "x", text: "x", key: "x", name: "xxx", nickname: "xxx", target: "client", targetDatabaseID: 1, fromDatabaseID: 1, path: "/", to: "/b" }), /尚未连接/, name);
  }
  await c.close();
});
