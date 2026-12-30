// The page's side of sharing a phone's screen, against a stand-in for the app,
// and the library that `npm run android:prepare` unpacks for it.
import assert from "node:assert/strict";
import test from "node:test";
import zlib from "node:zlib";
import { S } from "../gui/ui/core.js";
import { PhonePeer, fewerCodecs, phoneCanShare, startPhone, stopPhone } from "../gui/ui/phone-share.js";
import { readZip } from "../scripts/android-prepare.mjs";

const SDP = [
  "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0 1",
  "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98 99 100 101 127 124 125 35", "c=IN IP4 0.0.0.0", "a=mid:0", "a=sendonly",
  "a=rtpmap:96 H264/90000", "a=rtcp-fb:96 nack pli", "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
  "a=rtpmap:97 rtx/90000", "a=fmtp:97 apt=96",
  "a=rtpmap:98 VP8/90000", "a=rtcp-fb:98 nack", "a=rtpmap:99 rtx/90000", "a=fmtp:99 apt=98",
  "a=rtpmap:100 VP9/90000", "a=fmtp:100 profile-id=0", "a=rtpmap:101 rtx/90000", "a=fmtp:101 apt=100",
  "a=rtpmap:127 red/90000", "a=rtpmap:124 rtx/90000", "a=fmtp:124 apt=127", "a=rtpmap:125 ulpfec/90000", "a=rtpmap:35 flexfec-03/90000", "a=ssrc:1 cname:x",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111 103 9", "a=mid:1", "a=rtpmap:111 opus/48000/2", "a=fmtp:111 minptime=10;useinbandfec=1", "a=rtpmap:103 ISAC/16000", "a=rtpmap:9 G722/8000", "",
].join("\r\n");

test("the phone's offer keeps the codecs that every client knows", () => {
  const out = fewerCodecs(SDP);
  assert.match(out, /^m=video 9 UDP\/TLS\/RTP\/SAVPF 96 97 98 99\r$/m);
  assert.match(out, /^m=audio 9 UDP\/TLS\/RTP\/SAVPF 111\r$/m);
  for (const gone of ["VP9", "red/", "ulpfec", "flexfec", "ISAC", "G722", "apt=100", "apt=127"]) assert.ok(!out.includes(gone), gone);
  for (const kept of ["a=rtcp-fb:96 nack pli", "a=fmtp:97 apt=96", "a=rtcp-fb:98 nack", "a=ssrc:1 cname:x", "a=group:BUNDLE 0 1", "a=mid:1"]) assert.ok(out.includes(kept), kept);
  assert.ok(out.endsWith("\r\n") && !out.includes("\n\n"));
  assert.equal(fewerCodecs(out), out);
});

/** Answers each call as the app would; `calls` is what the page asked for. */
function fakeShell(t, answers = {}) {
  const calls = [];
  globalThis.OTS3Shell = { share(json) {
    const m = JSON.parse(json);
    calls.push(m);
    if (!m.call) return;
    const reply = answers[m.do] ?? { result: "ok" };
    setTimeout(() => globalThis.OTS3Share({ type: "answer", call: m.call, ...reply }), 1);
  } };
  globalThis.RTCIceCandidate ??= class { constructor(init) { Object.assign(this, init); } };
  S.state = { settings: { stunServers: ["stun.example:3478"], turnServer: "", turnUser: "", turnPassword: "" } };
  t.after(() => { delete globalThis.OTS3Shell; });
  return calls;
}

test("starting: yes, no, and an error; the end that Android decides on", async (t) => {
  assert.equal(phoneCanShare(), false);
  const answers = { start: { result: "started" } };
  const calls = fakeShell(t, answers);
  assert.equal(phoneCanShare(), true);
  const quality = { width: 1280, height: 720, frameRate: 30, bitrate: 2_500_000, hint: "detail" };
  let ended = null;
  assert.deepEqual(await startPhone(quality, (cause) => { ended = cause; }), { sound: false });
  assert.deepEqual([calls[0].width, calls[0].fps, calls[0].still], [1280, 30, true]);
  globalThis.OTS3Share({ type: "ended", cause: "system" });
  assert.equal(ended, "system");
  answers.start = { result: "with-sound" };
  assert.deepEqual(await startPhone({ ...quality, sound: true }, () => {}), { sound: true });
  assert.equal(calls.at(-1).sound, true);
  answers.start = { result: "cancelled" };
  assert.equal(await startPhone({ ...quality, hint: "motion" }, () => {}), false);
  assert.equal(calls.at(-1).still, false);
  answers.start = { error: "画面没抓到" };
  await assert.rejects(startPhone(quality, () => {}), /画面没抓到/);
  stopPhone();
  assert.equal(calls.at(-1).do, "stop");
});

test("a connection of the app looks like one of the browser", async (t) => {
  const calls = fakeShell(t, { offer: { sdp: SDP } });
  const pc = new PhonePeer({ bitrate: 5_000_000, frameRate: 30, hint: "detail" });
  const seen = [];
  for (const name of ["icecandidate", "icegatheringstatechange", "connectionstatechange"]) pc.addEventListener(name, (e) => seen.push([name, e.candidate?.candidate ?? ""]));
  const offer = await pc.createOffer();
  assert.ok(!offer.sdp.includes("VP9"));
  assert.deepEqual(calls[0].iceServers, [{ urls: ["stun:stun.example:3478"] }]);
  assert.equal(calls[0].bitrate, 5_000_000);
  await pc.setLocalDescription(offer);
  assert.equal(calls[1].sdp, offer.sdp);
  assert.equal(pc.signalingState, "have-local-offer");
  const line = "candidate:1 1 udp 2 192.168.1.5 5000 typ host";
  globalThis.OTS3Share({ type: "candidate", id: pc.id, candidate: { candidate: line, sdpMid: "0", sdpMLineIndex: 0 }, sdp: `${offer.sdp}a=${line}\r\n` });
  globalThis.OTS3Share({ type: "gathering", id: pc.id, state: "complete" });
  assert.deepEqual(seen, [["icecandidate", line], ["icegatheringstatechange", ""]]);
  assert.equal(pc.iceGatheringState, "complete");
  assert.ok(pc.localDescription.sdp.includes(line), "with the addresses found so far");
  await pc.setRemoteDescription({ type: "answer", sdp: "v=0" });
  await pc.addIceCandidate({ candidate: line, sdpMid: "0", sdpMLineIndex: 0 });
  globalThis.OTS3Share({ type: "connection", id: pc.id, state: "connected" });
  assert.equal(pc.connectionState, "connected");
  pc.close();
  pc.close();
  assert.deepEqual(calls.map((c) => c.do), ["offer", "local", "remote", "candidate", "close"]);
  globalThis.OTS3Share({ type: "connection", id: pc.id, state: "failed" });
  assert.equal(pc.connectionState, "closed", "a late report about a closed one is ignored");
});

/** A zip with one stored and one deflated file, as the jars have them. */
function zip(files) {
  const parts = [];
  const directory = [];
  let at = 0;
  for (const [name, data, deflate] of files) {
    const packed = deflate ? zlib.deflateRawSync(data) : data;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8); local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(4, 28);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(deflate ? 8 : 0, 10); entry.writeUInt32LE(packed.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), Buffer.alloc(4), packed);
    directory.push(entry, Buffer.from(name));
    at += 30 + name.length + 4 + packed.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}

test("readZip gives the files of a jar and skips its folders", () => {
  const big = Buffer.alloc(50_000, "library ");
  const found = new Map();
  readZip(zip([["lib/", Buffer.alloc(0), false], ["lib/a.so", big, true], ["b.txt", Buffer.from("plain"), false]]), (name, data) => found.set(name, data));
  assert.deepEqual([...found.keys()], ["lib/a.so", "b.txt"]);
  assert.ok(found.get("lib/a.so").equals(big));
  assert.equal(String(found.get("b.txt")), "plain");
  assert.throws(() => readZip(Buffer.from("not a zip"), () => {}), /zip/);
});
