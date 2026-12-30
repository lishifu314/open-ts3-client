// Keys for the sound board that also work while a game has the focus. Unlike
// the mute key a key of the number pad may stand alone: it writes nothing that
// the row above the letters does not.
import { toAccelerator } from "./global-mute.mjs";

const PAD = /^Numpad(\d|Add|Subtract|Multiply|Divide|Decimal)$/;

/** The accelerator for a recorded key, or "" when it cannot be a global one. */
export function soundAccelerator(name) {
  return PAD.test(name) ? toAccelerator(`Ctrl+${name}`).slice("Ctrl+".length) : toAccelerator(name);
}

export class SoundKeys {
  constructor({ globalShortcut, onPress }) {
    this.globalShortcut = globalShortcut;
    this.onPress = onPress;
    this.held = new Map(); // accelerator -> sound
  }

  /** From now on these, { sound: key }. Returns the sounds whose key cannot be used or is taken. */
  set(keys) {
    const wanted = new Map();
    const refused = [];
    for (const [sound, name] of Object.entries(keys ?? {}).slice(0, 100)) {
      const key = soundAccelerator(String(name).slice(0, 60));
      if (key && !wanted.has(key)) wanted.set(key, sound);
      else refused.push(sound);
    }
    for (const key of this.held.keys()) if (!wanted.has(key)) this._drop(key);
    for (const [key, sound] of wanted) {
      if (this.held.has(key) || this._take(key)) this.held.set(key, sound);
      else refused.push(sound);
    }
    return refused;
  }

  close() { this.set({}); }

  _take(key) {
    try { return !this.globalShortcut.isRegistered(key) && Boolean(this.globalShortcut.register(key, () => this.onPress(this.held.get(key)))); }
    catch { return false; }
  }

  _drop(key) {
    this.held.delete(key);
    try { this.globalShortcut.unregister(key); } catch { /* already gone */ }
  }
}
