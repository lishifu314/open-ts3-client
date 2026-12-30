// The system-wide mute key: works while a game has the focus.
//
// The page records a key in its own spelling ("Ctrl+Shift+M", "Ctrl+空格");
// Electron's globalShortcut wants accelerators ("Ctrl+Shift+M", "Ctrl+Space").

const MODIFIERS = new Map([["Ctrl", "Ctrl"], ["Alt", "Alt"], ["Shift", "Shift"], ["Win", "Super"]]);
const NAMES = new Map(Object.entries({
  "空格": "Space", "`": "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Return",
  Tab: "Tab", Backspace: "Backspace", Insert: "Insert", Delete: "Delete", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown",
  NumpadAdd: "numadd", NumpadSubtract: "numsub", NumpadMultiply: "nummult", NumpadDivide: "numdiv", NumpadDecimal: "numdec",
}));

/** The accelerator for a recorded key, or "" when it cannot be a global one. */
export function toAccelerator(name) {
  const parts = String(name ?? "").split("+");
  const main = parts.pop();
  const modifiers = parts.map((part) => MODIFIERS.get(part));
  if (!main || modifiers.includes(undefined)) return "";
  const functionKey = /^F([1-9]|1\d|2[0-4])$/.test(main);
  // A bare letter would be taken away from every other program.
  if (!modifiers.length && !functionKey) return "";
  const numpad = /^Numpad(\d)$/.exec(main);
  const key = functionKey || /^[A-Z0-9]$/.test(main) ? main : numpad ? `num${numpad[1]}` : NAMES.get(main);
  return key ? [...modifiers, key].join("+") : "";
}

export class GlobalMute {
  constructor({ globalShortcut, onPress }) {
    this.globalShortcut = globalShortcut;
    this.onPress = onPress;
    this.accelerator = "";
  }

  /**
   * Use this key from now on; "" turns it off. False when the key cannot be
   * used or another program has it: the previous key then stays in place.
   */
  set(name) {
    const next = name ? toAccelerator(name) : "";
    if (name && !next) return false;
    if (next === this.accelerator) return true;
    if (next && !this._register(next)) return false;
    if (this.accelerator) this._unregister(this.accelerator);
    this.accelerator = next;
    return true;
  }

  close() { this.set(""); }

  _register(accelerator) {
    try { return Boolean(this.globalShortcut.register(accelerator, this.onPress)); }
    catch { return false; }
  }

  _unregister(accelerator) {
    try { this.globalShortcut.unregister(accelerator); } catch { /* already gone */ }
  }
}
