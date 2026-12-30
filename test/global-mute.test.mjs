import assert from "node:assert/strict";
import test from "node:test";
import { GlobalMute, toAccelerator } from "../electron/global-mute.mjs";

test("recorded keys become Electron accelerators", () => {
  assert.equal(toAccelerator("Ctrl+Shift+M"), "Ctrl+Shift+M");
  assert.equal(toAccelerator("Ctrl+空格"), "Ctrl+Space");
  assert.equal(toAccelerator("F9"), "F9");
  assert.equal(toAccelerator("Alt+Numpad3"), "Alt+num3");
  assert.equal(toAccelerator("Win+ArrowUp"), "Super+Up");
});

test("a bare letter or an unknown key is refused", () => {
  for (const name of ["M", "空格", "", "Ctrl+", "Ctrl+Whatever", "Foo+M", "F25", null]) assert.equal(toAccelerator(name), "", String(name));
});

test("a key that is taken leaves the old one working", () => {
  const held = new Map();
  const globalShortcut = {
    register(key, fn) { if (key === "F8") return false; if (key === "F7") throw new Error("bad"); held.set(key, fn); return true; },
    unregister(key) { held.delete(key); },
  };
  let presses = 0;
  const mute = new GlobalMute({ globalShortcut, onPress: () => { presses += 1; } });
  assert.equal(mute.set("F9"), true);
  held.get("F9")();
  assert.equal(presses, 1);
  assert.equal(mute.set("F8"), false);
  assert.equal(mute.set("F7"), false);
  assert.equal(mute.set("M"), false);
  assert.deepEqual([...held.keys()], ["F9"]);
  assert.equal(mute.set("Ctrl+M"), true);
  assert.deepEqual([...held.keys()], ["Ctrl+M"]);
  mute.close();
  assert.equal(held.size, 0);
});
