// scripts/feature-check.mjs against the stand-in server.
import assert from "node:assert/strict";
import test from "node:test";
import { runFeatureCheck } from "../scripts/feature-check.mjs";
import { StandIn, connectTo } from "../scripts/stand-in.mjs";
import { GuiController } from "../src/gui/controller.mjs";

async function run(t, options) {
  const server = new StandIn(options);
  await server.listen();
  t.mock.method(GuiController.prototype, "connect", connectTo(server));
  if (options?.ts6) {
    const real = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (url, init) => (String(url).startsWith("http://127.0.0.1") ? real(url, init) : server.fetch(url, init)));
  }
  const lines = [];
  try {
    const result = await runFeatureCheck({ address: "stand.in", log: (line) => lines.push(line), pause: 0 });
    return { result, lines, server };
  } finally {
    await server.close();
  }
}

test("feature check: every step passes and nothing is left behind", async (t) => {
  const { result, lines, server } = await run(t);
  assert.equal(result.failed, 0, lines.join("\n"));
  assert.equal(result.denied, 0, lines.join("\n"));
  assert.equal(server.channels.size, 1);
  assert.equal(server.groups.size, 1);
  assert.equal(server.keys.length, 0);
  assert.deepEqual([...server.files.keys()].filter((name) => name.startsWith("0 ")), [], "avatar removed");
});

test("feature check: a guest sees 没权限, not failures", async (t) => {
  const { result, lines } = await run(t, { deny: ["channelcreate", "servergroupadd", "banlist", "complainlist", "clientkick", "permissionlist", "servergrouppermlist"] });
  assert.equal(result.failed, 0, lines.join("\n"));
  assert.ok(result.denied >= 4, lines.join("\n"));
});

test("feature check: the same steps on a TeamSpeak 6 server with S3 files", async (t) => {
  const { result, lines, server } = await run(t, { ts6: true });
  assert.equal(result.failed, 0, lines.join("\n"));
  assert.equal(result.denied, 0, lines.join("\n"));
  assert.ok(lines.some((line) => /屏幕共享/.test(line)), "the screen share was tried");
  assert.equal(server.objects.size, 0, [...server.objects.keys()].join());
  assert.equal(server.streams.size, 0);
});
