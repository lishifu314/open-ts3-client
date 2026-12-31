// The links in QR codes, and which client someone uses.
import assert from "node:assert/strict";
import test from "node:test";
import { inviteLink, readInvite, sameServer } from "../gui/ui/invite.js";
import { clientWords } from "../src/gui/client-words.mjs";

const UID = "9f6hR1tq0XZ4hJ0mVQpQy7b3a1c=";

test("what is written into a code is read from it", () => {
  const server = { address: "ts.lishifu.win:9988", uid: "abc+/=", name: "雪花 & 朋友", password: "p&w=1" };
  const channel = readInvite(inviteLink({ server, channel: { id: 12, name: "听歌 #1", password: "进来" } }));
  assert.deepEqual(channel, { server, channel: { id: 12, name: "听歌 #1", password: "进来" }, friend: null });
  const friend = readInvite(inviteLink({ server: { ...server, password: "" }, friend: { uid: UID, name: "李十敷" } }));
  assert.deepEqual(friend, { server: { ...server, password: "" }, channel: null, friend: { uid: UID, name: "李十敷" } });
  assert.equal(inviteLink({ server: { address: "a.b" } }), "ts3server://a.b?port=9987");
  assert.equal(readInvite(inviteLink({ server: { address: "[::1]:9000" } })).server.address, "[::1]:9000");
});

test("links from elsewhere", () => {
  assert.deepEqual(readInvite("ts3server://voice.example.com"), { server: { address: "voice.example.com", uid: "", name: "", password: "" }, channel: null, friend: null });
  assert.equal(readInvite("https://www.teamspeak.com/invite/ts.example.com/?port=9988&channel=Lobby").channel.name, "Lobby");
  assert.equal(readInvite("https://invite.teamspeak.com/ts.example.com/?port=9988").server.address, "ts.example.com:9988");
  assert.equal(readInvite("ts3server://中文.中国?port=9987").server.address, "中文.中国");
  for (const bad of ["", "hello", "https://example.com/?port=1", "ts3server://", "ts3server://a b", "ts3server://a?port=99999", "ts3server://%E0%A4%A", "ts3server://-x/", "ts3server://a/<b>?port=x&port=70000"]) {
    const got = readInvite(bad);
    assert.ok(got === null || /^[\w.-]+$/.test(got.server.address), bad);
  }
  assert.equal(readInvite("ts3server://a.b?friend=<script>").friend, null);
  assert.equal(readInvite("ts3server://a.b?cid=-4").channel, null);
  assert.equal(readInvite(`ts3server://a.b?cid=3&channel=${"x".repeat(500)}`).channel.name.length, 100);
});

test("the same server under another address", () => {
  assert.ok(sameServer({ address: "a.b", uid: "x=" }, { address: "10.0.0.2:9987", uid: "x=" }));
  assert.ok(!sameServer({ address: "a.b", uid: "x=" }, { address: "a.b", uid: "y=" }));
  assert.ok(sameServer({ address: "A.b:9987" }, { address: "a.B" }));
  assert.ok(!sameServer({ address: "a.b:9988" }, { address: "a.b", uid: "x=" }));
});

test("clients in words", () => {
  assert.equal(clientWords({ version: "3.?.? [Build: 5680278000]", platform: "Windows" }), "第三方客户端");
  assert.equal(clientWords({ version: "3.?.? [Build: 5680278000]", platform: "Windows", metaData: "open-ts3-client/0.9.0" }), "TS3 语音 0.9.0");
  assert.equal(clientWords({ version: "3.6.2 [Build: 1690976575]", platform: "Android" }), "3.6.2，Android");
  assert.equal(clientWords({ version: "6.0.0-beta3 [Build: 1]", platform: "Windows", metaData: "open-ts3-client/<b>" }), "6.0.0-beta3，Windows");
  assert.equal(clientWords({}), "");
});
