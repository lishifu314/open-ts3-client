import assert from "node:assert/strict";
import test from "node:test";
import { formatVoiceStats, safeDisplay, wait } from "../src/ts3-client.mjs";

test("safeDisplay strips terminal escapes and control characters", () => {
  const dirty = "\u001b[31mred\u001b[0m\u001b]0;title\u0007\nnext\u202e";
  assert.equal(safeDisplay(dirty), "red next");
});

test("safeDisplay bounds untrusted names", () => {
  assert.equal(safeDisplay("abcdefghij", 5), "abcd…");
});

test("wait resolves after the requested delay", async () => {
  const start = Date.now();
  await wait(30);
  assert.ok(Date.now() - start >= 20);
});

test("wait resolves on abort and when already aborted", async () => {
  const controller = new AbortController();
  const pending = wait(60_000, controller.signal);
  controller.abort();
  await pending;

  await wait(60_000, controller.signal);
});

test("formatVoiceStats renders all counters", () => {
  assert.equal(
    formatVoiceStats({ received: 4, echoed: 3, skipped: 1, failed: 0, bytes: 96 }),
    "收到 4，回显 3，跳过 1，失败 0，回显字节 96",
  );
});
