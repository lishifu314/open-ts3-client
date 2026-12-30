// Everything that lies on top of the page: dialogs, menus, toasts.
import { h, ic, isPhone, render } from "./core.js";

/** The second half of a double click must not close what the first one opened. */
const DOUBLE_CLICK_MS = 350;

/* ---------------- dialogs ---------------- */

const stack = []; // open dialogs, topmost last

export const overlayOpen = () => stack.length > 0 || Boolean(menuState);

/** Close the topmost menu or dialog. False when nothing is open. */
export function closeTop() {
  if (menuState) { closeMenu(); return true; }
  const top = stack.at(-1);
  if (!top) return false;
  top.close();
  return true;
}

export function closeAll() {
  closeMenu();
  while (stack.length) stack.at(-1).close();
}

/**
 * A dialog: in the middle on wide windows, a full page on phones; with
 * `sheet`, it rises from the bottom edge there.
 *
 * ok: { text, run } — run may be async; a thrown error is shown and the dialog
 * stays open. Returns { node, body, close, setError, refreshOk }.
 */
export function openDialog({ title, sub = "", body = [], ok = null, cancel = "取消", foot = null, action = null, width = 520, height = null, sheet = false, cls = "", onClose = null }) {
  const error = h("p", { class: "dlg-error", role: "alert", hidden: true });
  const setError = (message) => {
    error.textContent = message || "";
    error.hidden = !message;
  };
  const okButtons = [];
  const okButton = (extra) => {
    const button = h("button", { class: `pill primary ${extra}`, onclick: submit }, ok.text);
    okButtons.push(button);
    return button;
  };
  let busy = false;
  async function submit() {
    if (busy) return;
    busy = true;
    for (const b of okButtons) b.disabled = true;
    setError("");
    try {
      const keep = await ok.run(api);
      if (keep !== false) api.close(true);
    } catch (err) {
      setError(err.message);
    } finally {
      busy = false;
      api.refreshOk();
    }
  }

  const back = h("button", { class: ok ? "pill head-cancel" : "round head-back", "aria-label": ok ? cancel : "返回", onclick: () => api.close() }, ok ? cancel : ic("caret-left:bold", 22));
  const head = h("header", { class: "dlg-head" },
    back,
    h("div", { class: "dlg-title" }, h("h2", {}, title), sub ? h("p", {}, sub) : null),
    action ? h("div", { class: "head-action" }, action) : null,
    ok ? okButton("head-ok") : action ? null : h("span", { class: "head-gap" }),
    h("button", { class: "round head-close", "aria-label": "关闭", onclick: () => api.close() }, ic("x:bold", 20)));
  const main = h("div", { class: "dlg-body" }, body);
  const footer = ok || foot
    ? h("footer", { class: `dlg-foot${foot ? " keep" : ""}` }, foot ?? null, ok ? [h("button", { class: "pill foot-cancel", onclick: () => api.close() }, cancel), okButton("foot-ok")] : null)
    : null;
  const node = h("dialog", { class: `dlg ${sheet ? "sheet" : ""} ${cls}`, "aria-label": title, vars: { "--w": `${width}px`, ...(height ? { "--h": `${height}px` } : {}) } },
    h("div", { class: "dlg-box" }, sheet ? h("button", { class: "grip", "aria-label": "收起", onclick: () => api.close() }) : null, head, main, error, footer));

  const api = {
    node,
    body: main,
    setError,
    setTitle: (text) => { head.querySelector("h2").textContent = text; },
    refreshOk: () => { for (const b of okButtons) b.disabled = busy || Boolean(ok?.disabled?.()); },
    submit: ok ? submit : () => {},
    closed: false,
    close(done = false) {
      if (api.closed) return;
      api.closed = true;
      const at = stack.indexOf(api);
      if (at >= 0) stack.splice(at, 1);
      if (node.querySelector("#toasts")) raiseToasts(); // they outlive the dialog
      node.close();
      node.remove();
      onClose?.(done);
      render();
    },
  };
  node.addEventListener("cancel", (e) => { e.preventDefault(); if (menuState) closeMenu(); else api.close(); });
  const opened = Date.now();
  node.addEventListener("pointerdown", (e) => { if (e.target === node && Date.now() - opened > DOUBLE_CLICK_MS) node.dataset.outside = "1"; });
  node.addEventListener("mousedown", (e) => { if (e.target === node) e.preventDefault(); }); // keep the focus in the input
  node.addEventListener("click", (e) => {
    if (e.target === node && node.dataset.outside) api.close();
    delete node.dataset.outside;
  });
  if (ok) {
    node.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing && e.target.matches?.("input:not([type=search])")) { e.preventDefault(); submit(); }
    });
  }
  document.body.append(node);
  node.showModal();
  if (isPhone()) node.focus(); // no keyboard before it is asked for
  stack.push(api);
  if (document.querySelector("#toasts > *")) raiseToasts();
  api.refreshOk();
  render();
  return api;
}

/** A question with one consequence. Resolves to true, or to the text when `input` is given; false when cancelled. */
export function ask({ title, text = "", ok = "好", danger = false, input = null, choices = null }) {
  return new Promise((resolve) => {
    let picked = choices?.[0]?.value;
    const field = input
      ? h("input", { class: "text-input", type: input.type ?? "text", value: input.value ?? "", placeholder: input.placeholder ?? "", maxLength: input.max ?? 500, "aria-label": input.label ?? input.placeholder ?? title, autocomplete: "off" })
      : null;
    const list = choices
      ? h("div", { class: "choice-row", role: "radiogroup", "aria-label": title }, choices.map((c) => h("button", {
        class: "chip-btn", role: "radio", "aria-checked": String(c.value === picked),
        onclick: (e) => {
          picked = c.value;
          for (const b of list.children) b.setAttribute("aria-checked", String(b === e.currentTarget));
        },
      }, c.text)))
      : null;
    const dialog = openDialog({
      title,
      cls: `ask ${danger ? "danger" : ""}`,
      width: 400,
      body: [text ? h("p", { class: "ask-text" }, text) : null, list, field],
      ok: { text: ok, run: () => { result = choices ? { choice: picked, text: field?.value ?? "" } : input ? field.value : true; } },
      onClose: (done) => resolve(done ? result : false),
    });
    let result = false;
    field?.focus();
    field?.select();
    return dialog;
  });
}

/** A picture from the chat, as large as the window; a double tap shows it in its own size. */
export function openPicture({ src, href, name }) {
  const img = h("img", { src, alt: name });
  const pane = h("div", { class: "picture-pane" }, img);
  img.addEventListener("dblclick", () => pane.classList.toggle("real"));
  const dialog = openDialog({
    title: name, cls: "picture-view", width: 1400,
    action: h("a", { class: "round", href, download: name, title: "保存", "aria-label": "保存图片" }, ic("download-simple", 21)),
    body: pane,
  });
  pane.addEventListener("click", (e) => { if (e.target === pane) dialog.close(); });
}

/* ---------------- menus ---------------- */

let menuState = null; // { nodes, scrim, host, raised, release }

export function closeMenu() {
  if (!menuState) return;
  const { nodes, scrim, raised, release } = menuState;
  menuState = null;
  release?.();
  for (const node of nodes) node.remove();
  raised?.remove();
  scrim?.remove();
  render();
}

function place(node, { x, y, beside = null }) {
  const box = { width: node.offsetWidth, height: node.offsetHeight }; // not the rect: it is animated
  const margin = 8;
  let left = x;
  let top = y;
  if (beside) {
    const r = beside.getBoundingClientRect();
    left = r.right + 6 + box.width <= innerWidth - margin ? r.right + 6 : r.left - 6 - box.width;
    top = r.top - 8;
  }
  node.style.left = `${Math.max(margin, Math.min(left, innerWidth - margin - box.width))}px`;
  node.style.top = `${Math.max(margin, Math.min(top, innerHeight - margin - box.height))}px`;
}

function menuItem(item, level) {
  if (!item) return null;
  if (item === "-") return h("hr");
  if (item instanceof Node) return item;
  const button = h("button", {
    class: `menu-item${item.danger ? " danger" : ""}`, role: item.checked === undefined ? "menuitem" : "menuitemcheckbox",
    "aria-checked": item.checked === undefined ? null : String(item.checked), disabled: item.disabled,
    onclick: async () => {
      if (item.sub) return openSub(button, item.sub, level);
      if (!item.keep) closeMenu();
      await item.run?.(button);
    },
  }, item.tile ?? (item.icon ? ic(item.icon, 20) : null), h("span", {}, item.text),
  item.hint ? h("small", {}, item.hint) : null,
  item.checked ? ic("check:bold", 18) : null,
  item.sub ? ic("caret-right:bold", 14) : null);
  if (item.sub) button.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") openSub(button, item.sub, level); });
  else button.addEventListener("pointerenter", () => trimMenus(level + 1));
  return button;
}

function trimMenus(level) {
  if (!menuState) return;
  for (const node of menuState.nodes.splice(level)) node.remove();
  for (const open of menuState.nodes.at(-1)?.querySelectorAll(".open") ?? []) open.classList.remove("open");
}

function openSub(button, sub, level) {
  if (button.classList.contains("open")) return;
  trimMenus(level + 1);
  button.classList.add("open");
  const items = typeof sub === "function" ? sub() : sub;
  addMenu(items, { beside: button }, level + 1);
}

function addMenu(items, where, level) {
  const node = h("div", { class: `menu glass ${where.cls ?? ""}`, role: "menu" });
  node.append(...items.map((item) => menuItem(item, level)).filter(Boolean));
  menuState.host.append(node);
  menuState.nodes.push(node);
  place(node, where);
  return node;
}

/** items: { icon, text, run, sub, danger, checked, hint, keep } | "-" | Node | null */
export function openMenu(items, { x, y, cls = "" }) {
  closeMenu();
  const host = stack.at(-1)?.node ?? document.body;
  const opened = Date.now();
  const scrim = h("div", { class: "menu-scrim", onpointerdown: () => { if (Date.now() - opened > DOUBLE_CLICK_MS) closeMenu(); }, oncontextmenu: (e) => { e.preventDefault(); closeMenu(); } });
  host.append(scrim);
  menuState = { nodes: [], scrim, host };
  const node = addMenu(items, { x, y, cls }, 0);
  node.querySelector("button")?.focus({ preventScroll: true });
  render();
  return node;
}

/** The finger that opened a menu is still down: lifting it must neither choose nor close anything. Returns how to end this early. */
function untilPressed() {
  const stop = (e) => { if (e.detail) { e.preventDefault(); e.stopPropagation(); } }; // 0: from the keyboard
  const end = () => {
    document.removeEventListener("click", stop, true);
    document.removeEventListener("pointerdown", end, true);
  };
  document.addEventListener("click", stop, true);
  document.addEventListener("pointerdown", end, true);
  return end;
}

/** Phones: the pressed row stays, everything behind it blurs, the menu hangs below it, on its right side with `end`. */
export function openRowMenu(row, items, { end = false } = {}) {
  closeMenu();
  const r = row.getBoundingClientRect();
  const scrim = h("div", { class: "menu-scrim blur", onclick: closeMenu });
  const copy = row.cloneNode(true);
  copy.classList.add("raised");
  const wrap = h("div", { class: "raised-row", inert: true }, copy);
  document.body.append(scrim, wrap);
  menuState = { nodes: [], scrim, raised: wrap, host: document.body, release: untilPressed() };
  const node = addMenu(items, { x: r.left, y: 0 }, 0);
  const shown = Math.min(r.height, innerHeight - node.offsetHeight - 34); // a very long row: only its beginning
  const top = Math.max(12, Math.min(r.top, innerHeight - node.offsetHeight - shown - 22));
  wrap.style.cssText = `left:${r.left}px;top:${top}px;width:${r.width}px;height:${shown}px`;
  node.style.top = `${top + shown + 10}px`;
  node.style.left = `${Math.max(8, Math.min(end ? r.right - node.offsetWidth : r.left, innerWidth - 8 - node.offsetWidth))}px`;
  navigator.vibrate?.(12);
  render();
}

document.addEventListener("keydown", (e) => {
  if (!menuState || !["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"].includes(e.key)) return;
  const menu = menuState.nodes.at(-1);
  const buttons = [...menu.querySelectorAll(".menu-item:not(:disabled)")];
  const at = buttons.indexOf(document.activeElement);
  e.preventDefault();
  if (e.key === "ArrowRight") return void (document.activeElement?.querySelector?.('[data-icon="caret-right:bold"]') && document.activeElement.click());
  if (e.key === "ArrowLeft") return void (menuState.nodes.length > 1 && trimMenus(menuState.nodes.length - 1));
  buttons[(at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
});

/** Right click with a mouse, long press with a finger. Text that can be marked is left alone, unless `text`. */
export function onHold(node, fn, { text = false } = {}) {
  let timer = null;
  let last = 0;
  const fire = (e, touch) => {
    clearTimeout(timer);
    if (Date.now() - last < 700) return;
    last = Date.now();
    fn(e, touch);
  };
  node.addEventListener("contextmenu", (e) => {
    if (e.target.closest(text ? "input, textarea" : "input, textarea, .selectable")) return;
    e.preventDefault();
    fire(e, e.pointerType === "touch");
  });
  node.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    const { clientX, clientY } = e;
    timer = setTimeout(() => fire(e, true), 480);
    const stop = (m) => {
      if (m.type === "pointermove" && Math.hypot(m.clientX - clientX, m.clientY - clientY) < 9) return;
      clearTimeout(timer);
      for (const t of ["pointermove", "pointerup", "pointercancel"]) window.removeEventListener(t, stop);
    };
    for (const t of ["pointermove", "pointerup", "pointercancel"]) window.addEventListener(t, stop);
  });
  // The finger lifting after a long press must not also open the row.
  node.addEventListener("click", (e) => { if (Date.now() - last < 700) { e.preventDefault(); e.stopPropagation(); } }, true);
}

/* ---------------- toasts ---------------- */

/** A short message at the top. `action`: { text, run }. */
/** Above everything, and inside the open dialog: what lies outside of one cannot be tapped. */
export function raiseToasts() {
  const host = document.getElementById("toasts");
  const home = stack.at(-1)?.node ?? document.body;
  if (host.parentNode !== home) home.append(host);
  try { host.hidePopover?.(); host.showPopover?.(); } catch { /* old WebView: below dialogs */ }
  return host;
}

export function toast(message, { icon = "", tone = "", action = null, stay = 4000 } = {}) {
  if (!message) return;
  const host = raiseToasts();
  for (const old of host.querySelectorAll(".toast")) if (old.dataset.text === message) old.remove();
  const node = h("div", { class: `toast glass ${tone}`, role: "status", dataset: { text: message } },
    icon ? ic(icon, 20) : null, h("span", {}, message),
    action ? h("button", { class: "toast-action", onclick: () => { node.remove(); action.run(); } }, action.text) : null,
    h("button", { class: "toast-close", "aria-label": "关掉", onclick: () => node.remove() }, ic("x:bold", 14)));
  host.append(node);
  while (host.children.length > 4) host.firstChild.remove();
  if (stay) setTimeout(() => node.remove(), stay);
  return node;
}

/** A message that has just come, at the top: a tap opens it, a push upwards sends it away. */
export function showBanner({ face, title, place = "", text, run }) {
  const host = raiseToasts();
  for (const old of host.querySelectorAll(".banner")) old.remove();
  const node = h("button", { class: "banner glass" }, face, h("span", { class: "line-text" }, h("b", {}, title, place ? h("small", {}, place) : null), h("small", {}, text)));
  const leave = () => { clearTimeout(timer); node.classList.add("gone"); setTimeout(() => node.remove(), 220); };
  let timer = setTimeout(leave, 5000);
  let from = null;
  node.addEventListener("pointerdown", (e) => { from = { x: e.clientX, y: e.clientY }; clearTimeout(timer); node.setPointerCapture(e.pointerId); });
  node.addEventListener("pointermove", (e) => { if (from) node.style.translate = `0 ${Math.min(0, e.clientY - from.y)}px`; });
  node.addEventListener("pointerup", (e) => {
    const far = from ? Math.hypot(e.clientX - from.x, e.clientY - from.y) : 0;
    const up = from && from.y - e.clientY > 14;
    from = null;
    node.style.translate = "";
    if (up) return leave();
    timer = setTimeout(leave, 3000);
    if (far < 10) { leave(); run(); }
    return undefined;
  });
  node.addEventListener("pointercancel", () => { from = null; node.style.translate = ""; timer = setTimeout(leave, 2000); });
  node.addEventListener("keydown", (e) => { if (e.key === "Enter") { leave(); run(); } });
  host.prepend(node);
}

export const fail = (error) => toast(error.message, { icon: "warning-circle:fill", tone: "bad", stay: 6000 });

/** For buttons: run, and show what went wrong. */
export const attempt = (fn, done = "") => async (...args) => {
  try {
    const result = await fn(...args);
    if (done) toast(done, { icon: "check:bold" });
    return result;
  } catch (error) {
    fail(error);
    return undefined;
  }
};

/* ---------------- form parts ---------------- */

export function toggle(checked, label, onchange, props = {}) {
  return h("input", { type: "checkbox", class: "switch", checked, "aria-label": label, onchange: (e) => onchange?.(e.target.checked, e.target), ...props });
}

export function segmented(options, value, onchange, label) {
  const node = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
  node.append(...options.map((o) => h("button", {
    role: "radio", "aria-checked": String(o.value === value), disabled: o.disabled, title: o.title,
    onclick: (e) => {
      for (const b of node.children) b.setAttribute("aria-checked", String(b === e.currentTarget));
      onchange(o.value);
    },
  }, o.text)));
  node.set = (v) => { options.forEach((o, i) => node.children[i].setAttribute("aria-checked", String(o.value === v))); };
  return node;
}

export function slider({ min = 0, max = 100, step = 1, value, label, oninput, onchange, mark = null }) {
  const input = h("input", { type: "range", min, max, step, "aria-label": label });
  input.value = value;
  const paint = () => input.style.setProperty("--fill", `${((input.value - min) / (max - min)) * 100}%`);
  paint();
  input.addEventListener("input", () => { paint(); oninput?.(Number(input.value)); });
  input.addEventListener("change", () => onchange?.(Number(input.value)));
  const node = h("span", { class: "slider" }, mark !== null ? h("i", { vars: { "--at": `${((mark - min) / (max - min)) * 100}%` } }) : null, input);
  node.set = (v) => { if (document.activeElement !== input) { input.value = v; paint(); } };
  node.input = input;
  return node;
}

/** A line in a card. `right` goes at the end; with `onclick` the line is a button. */
export function line({ left = null, text, sub = "", right = null, onclick = null, danger = false, more = false, value = "" }) {
  return h(onclick ? "button" : "div", { class: `line${danger ? " danger" : ""}${left ? "" : " bare"}`, onclick },
    left, h("span", { class: "line-text" }, h("b", {}, text), sub ? h("small", {}, sub) : null),
    value ? h("span", { class: "line-value" }, value) : null, right, more ? ic("caret-right:bold", 16) : null);
}

export const card = (...children) => h("section", { class: "card" }, ...children);
export const label = (text) => h("h3", { class: "label" }, text);
export const hint = (text, cls = "") => h("p", { class: `hint ${cls}` }, text);
export function group(title, ...children) {
  return h("div", { class: "group" }, title ? label(title) : null, ...children);
}
