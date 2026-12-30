import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NativePlaybackServer } from "../src/gui/native-playback.mjs";

const until = async (f) => { for (let i = 0; i < 1000; i += 1) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error("timed out"); };

/** Parses the protocol the way NativePlayback.java does. */
function fakeApp(file) {
  const socket = net.connect(file);
  const messages = [];
  let buf = Buffer.alloc(0);
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32BE(1)) {
      const n = buf.readUInt32BE(1);
      messages.push({ type: buf[0], data: Buffer.from(buf.subarray(5, 5 + n)) });
      buf = buf.subarray(5 + n);
    }
  });
  return { socket, messages };
}

test("native playback: protocol, stats, live settings and disconnect", { skip: process.platform === "win32" }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ots3-np-"));
  const file = path.join(dir, "p.sock");
  fs.writeFileSync(file, "stale");
  const server = await new NativePlaybackServer({ file }).listen();
  t.after(() => server.close());
  await assert.rejects(server.createPlayback({}).start(), /没有连接/);
  const app = fakeApp(file);
  await until(() => server.connected);
  const errors = [];
  const p = server.createPlayback({ volume: 70, onError: (e) => errors.push(e) });
  await p.start();
  const pcm = Buffer.alloc(3840, 9);
  p.enqueue(pcm);
  p.clear();
  server.configure({ volume: 30, callAudio: false });
  server.configure({ callAudio: true });
  await until(() => app.messages.length >= 7);
  assert.deepEqual(app.messages.map((m) => m.type), [5, 3, 1, 2, 5, 5, 3]);
  assert.equal(app.messages[0].data[0], 70);
  assert.deepEqual(app.messages[2].data, pcm);
  assert.equal(app.messages[6].data[0], 1);
  app.socket.write('{"bufferedMs":60,"underruns":2,"overflowDrops":1,"deviceUnderruns":0,"latencyMs":80}\n');
  await until(() => server.stats.underruns === 2);
  assert.equal(p.queuedBytes, 3840 * 3);
  app.socket.destroy();
  await until(() => errors.length === 1);
  assert.equal(server.getStatus().playing, false);
});
