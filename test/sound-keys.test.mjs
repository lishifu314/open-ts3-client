import assert from "node:assert/strict";
import test from "node:test";
import { SoundKeys, soundAccelerator } from "../electron/sound-keys.mjs";

test("the number pad may stand alone, a letter may not", () => {
  assert.equal(soundAccelerator("Numpad1"), "num1");
  assert.equal(soundAccelerator("NumpadAdd"), "numadd");
  assert.equal(soundAccelerator("Ctrl+1"), "Ctrl+1");
  assert.equal(soundAccelerator("F6"), "F6");
  for (const name of ["1", "K", "", "Numpad", "NumpadEnter"]) assert.equal(soundAccelerator(name), "", name);
});

test("keys are taken, moved and given back", () => {
  const taken = new Map([["F8", null]]); // another program's, or the mute key
  const pressed = [];
  const globalShortcut = {
    isRegistered: (key) => taken.has(key),
    register(key, fn) { if (key === "F7") return false; taken.set(key, fn); return true; },
    unregister(key) { taken.delete(key); },
  };
  const keys = new SoundKeys({ globalShortcut, onPress: (sound) => pressed.push(sound) });
  assert.deepEqual(keys.set({ "mine/a": "Ctrl+1", "mine/b": "F8", "mine/c": "F7", "mine/d": "Q", "mine/e": "Ctrl+1" }).sort(), ["mine/b", "mine/c", "mine/d", "mine/e"]);
  taken.get("Ctrl+1")();
  assert.deepEqual(keys.set({ "built-in/x": "Ctrl+1", "mine/a": "Numpad4" }), []);
  taken.get("Ctrl+1")();
  taken.get("num4")();
  assert.deepEqual(pressed, ["mine/a", "built-in/x", "mine/a"]);
  keys.close();
  assert.deepEqual([...taken.keys()], ["F8"]);
});
