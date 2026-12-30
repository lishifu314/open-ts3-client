/** "Ctrl+Shift+M", "`", "F4" for a key event; "" for a bare modifier. */
export function keyName(e) {
  const alone = ["Control", "Shift", "Alt", "Meta"].includes(e.key);
  const code = e.code || e.key;
  const main = alone ? "" : code.replace(/^(Key|Digit)/, "").replace("Backquote", "`").replace("Space", "空格");
  if (!main) return "";
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win", main].filter(Boolean).join("+");
}
