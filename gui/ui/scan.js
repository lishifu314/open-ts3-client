// 扫一扫: the camera or a picture from the album, and what a code leads to. And
// our own codes, for others to scan.
import { S, act, api, channelById, copyText, h, hereId, ic, isPhone, noteOf, online, render } from "./core.js";
import { ask, attempt, card, closeAll, fail, hint, line, openDialog, segmented, toast, toggle } from "./overlay.js";
import { enter } from "./channels.js";
import { inviteLink, readInvite, sameServer } from "./invite.js";
import { openPrivate, setPage } from "./shell.js";
import qrcode from "../vendor/qrcode.mjs";

/* ---------------- finding a code ---------------- */

let worker = null;
let answer = null;
/** The text of the code in this ImageData, or "". `hard` takes longer and finds more. */
function decode(image, hard = false) {
  if (!worker) {
    worker = new Worker("scan-worker.js");
    worker.onmessage = (e) => { const done = answer; answer = null; done?.(e.data); };
    worker.onerror = () => { const done = answer; answer = null; done?.(""); };
  }
  return new Promise((resolve) => {
    answer = resolve;
    worker.postMessage({ data: image.data.buffer, width: image.width, height: image.height, hard }, [image.data.buffer]);
  });
}

const sketch = document.createElement("canvas");
/** A part of a picture or of the camera, at most `max` px on its longer side. */
function part(source, sx, sy, sw, sh, max) {
  const k = Math.min(1, max / Math.max(sw, sh));
  sketch.width = Math.max(1, Math.round(sw * k));
  sketch.height = Math.max(1, Math.round(sh * k));
  const g = sketch.getContext("2d", { willReadFrequently: true });
  g.drawImage(source, sx, sy, sw, sh, 0, 0, sketch.width, sketch.height);
  return g.getImageData(0, 0, sketch.width, sketch.height);
}

/** A photo or a screenshot: the whole of it in several sizes, then each corner. */
async function decodeFile(file) {
  const image = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => { throw new Error("这张图打不开"); });
  const { width: w, height: hi } = image;
  try {
    for (const max of [900, 1600, 500]) {
      const text = await decode(part(image, 0, 0, w, hi, max), true);
      if (text) return text;
    }
    for (const [x, y] of [[0.2, 0.2], [0, 0], [0.4, 0], [0, 0.4], [0.4, 0.4]]) {
      const text = await decode(part(image, x * w, y * hi, 0.6 * w, 0.6 * hi, 1000), true);
      if (text) return text;
    }
    return "";
  } finally { image.close(); }
}

/* ---------------- the camera ---------------- */

/** One after the other: some phones lose the colours of the larger pictures in a web view, and everything is green. */
const SIZES = [[1280, 720], [640, 480], [1920, 1080]];
const KEPT = "scan-size"; // which of them was good the last time
const remembered = () => { try { return Math.min(SIZES.length - 1, Math.max(0, Number(localStorage.getItem(KEPT)) || 0)); } catch { return 0; } };

/**
 * Whether the two planes with the colours are missing. Then blue is nowhere,
 * red only where it is very bright, and green is everywhere.
 */
export function isGreen({ data }) {
  let [red, green, blue, n] = [0, 0, 0, 0];
  for (let i = 0; i < data.length; i += 4) { red += data[i]; green += data[i + 1]; blue = Math.max(blue, data[i + 2]); n += 1; }
  return n > 0 && blue < 14 && green / n > 70 && green > 2.5 * red;
}

const CAMERA_WORDS = {
  NotAllowedError: "没有相机权限。到手机设置里允许 TSnow 用相机，或者从相册选一张",
  NotFoundError: "这台设备没有相机，可以从相册选一张",
  NotReadableError: "相机正被别的软件用着，关掉它再试",
};

export function openScan() {
  const video = h("video", { playsinline: true, muted: true, autoplay: true });
  video.muted = true;
  // What is shown is painted from the camera, so that what we check is what is seen.
  const view = h("canvas", { class: "scan-view", width: 2, height: 2 });
  const brush = view.getContext("2d");
  const words = h("p", { class: "scan-words" }, "对准二维码");
  const file = h("input", { type: "file", accept: "image/*", hidden: true, onchange: async () => {
    const picked = file.files[0];
    file.value = "";
    if (!picked) return;
    words.textContent = "正在找二维码…";
    try {
      const text = await decodeFile(picked);
      if (text) return void found(text);
      words.textContent = "这张图里没有找到二维码";
    } catch (error) { words.textContent = error.message; }
  } });
  const light = h("button", { class: "scan-button", hidden: true, onclick: async () => {
    const on = !light.classList.contains("on");
    try { await track.applyConstraints({ advanced: [{ torch: on }] }); light.classList.toggle("on", on); } catch { light.hidden = true; }
  } }, h("i", {}, ic("flashlight:fill", 26)), "手电筒");
  let stream = null;
  let track = null;
  let over = false;

  const dialog = openDialog({
    title: "扫一扫", cls: "scanner", width: 480, height: 720,
    body: h("div", { class: "scan" }, video, view, h("div", { class: "scan-frame" }, h("i")), words,
      h("div", { class: "scan-buttons" }, h("button", { class: "scan-button", onclick: () => file.click() }, h("i", {}, ic("image:fill", 26)), "相册"), light,
        h("button", { class: "scan-button", onclick: () => { dialog.close(); openMyCode(); } }, h("i", {}, ic("qr-code", 26)), "我的二维码")), file),
    onClose: () => { over = true; for (const t of stream?.getTracks() ?? []) t.stop(); video.srcObject = null; },
  });

  function found(text) {
    if (over) return;
    navigator.vibrate?.(30);
    dialog.close();
    follow(text);
  }

  async function look() {
    for (let turn = 0; !over; turn += 1) {
      const { width: w, height: hi } = view;
      if (w > 2 && !document.hidden) {
        // Mostly the middle, where the frame is; now and then all of it.
        const side = Math.min(w, hi) * (turn % 3 === 2 ? 1 : 0.72);
        const text = turn % 3 === 2 ? await decode(part(view, 0, 0, w, hi, 960)) : await decode(part(view, (w - side) / 2, (hi - side) / 2, side, side, 560), turn % 2 === 1);
        if (text) return void found(text);
      }
      await new Promise((resolve) => { setTimeout(resolve, 90); });
    }
  }

  function paint() {
    const { videoWidth: w, videoHeight: hi } = video;
    if (!w) return;
    if (view.width !== w || view.height !== hi) Object.assign(view, { width: w, height: hi });
    brush.drawImage(video, 0, 0);
  }
  const nextFrame = () => new Promise((resolve) => {
    const late = setTimeout(resolve, 400);
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(() => { clearTimeout(late); resolve(); });
    else requestAnimationFrame(() => { clearTimeout(late); resolve(); });
  });
  async function show() { while (!over) { paint(); await nextFrame(); } }

  /** Opens the camera at this size. False when the picture has no colours. */
  async function open([width, height]) {
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: width }, height: { ideal: height } } });
    if (over) { for (const t of stream.getTracks()) t.stop(); return true; }
    [track] = stream.getVideoTracks();
    video.srcObject = stream;
    await video.play().catch(() => {});
    let green = 0;
    for (let i = 0; i < 6 && !over; i += 1) { // the first ones may be black
      await nextFrame();
      paint();
      if (view.width > 2 && isGreen(part(view, 0, 0, view.width, view.height, 48))) green += 1;
    }
    return green < 2;
  }

  (async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: "NotFoundError" });
      const first = remembered();
      const order = [first, ...SIZES.keys()].filter((x, i, all) => all.indexOf(x) === i);
      let good = false;
      for (const i of order) {
        good = await open(SIZES[i]);
        if (over) return;
        if (good) { try { localStorage.setItem(KEPT, String(i)); } catch { /* not kept */ } break; }
      }
      view.classList.toggle("grey", !good); // none has colours: at least not green
      view.classList.add("on");
      light.hidden = !track.getCapabilities?.().torch;
      show();
      look();
    } catch (error) {
      words.textContent = CAMERA_WORDS[error.name] ?? `相机打不开：${error.message || error.name}`;
      dialog.node.classList.add("no-camera");
    }
  })();
}

/* ---------------- where a code leads ---------------- */

const ours = () => ({ address: S.state.address, uid: S.state.server?.uid ?? "" });

/** The text of a code, or a ts3server link that was opened on the phone. */
export async function follow(text) {
  const invite = readInvite(text);
  if (!invite) return void other(text);
  const here = online() && sameServer(invite.server, ours());
  if (invite.friend) return void befriend(invite, here);
  if (here) return void goTo(invite);
  await connectTo(invite);
}

function other(text) {
  const url = /^https?:\/\//i.test(text) ? text : "";
  const dialog = openDialog({
    title: "二维码的内容", cls: "ask", width: 420,
    body: [h("p", { class: "code selectable" }, text.slice(0, 1000)), hint("这不是频道或者好友的二维码。")],
    foot: [h("button", { class: "pill", onclick: async () => { toast(await copyText(text) ? "复制了" : "复制不了", { icon: "copy" }); dialog.close(); } }, "复制"),
      url ? h("a", { class: "pill primary", href: url, target: "_blank", rel: "noopener noreferrer", onclick: () => dialog.close() }, "打开网址") : null].filter(Boolean),
  });
}

async function befriend({ server, friend }, here) {
  if (friend.uid === S.state.self?.uid) return void toast("这是你自己的二维码", { icon: "qr-code" });
  const known = S.state.contacts[friend.uid]?.friend;
  const called = noteOf(friend.uid) || friend.name || "这个人";
  if (!known) {
    if (!await ask({ title: `加 ${called} 为好友？`, text: here ? "" : `他在 ${server.name || server.address}。加了以后，连到那里才能聊天。`, ok: "加好友" })) return;
    try { await act("contact", { uid: friend.uid, name: friend.name, friend: true }); } catch (error) { return void fail(error); }
  }
  if (here) {
    openPrivate(friend.uid, friend.name);
    toast(known ? `${called} 已经是好友了` : `加了 ${called}，打个招呼吧`, { icon: "star:fill" });
  } else {
    toast(known ? `${called} 已经是好友了` : `加了 ${called}`, { icon: "star:fill", stay: 9000, action: { text: "去他的服务器", run: () => connectTo({ server, channel: null }) } });
  }
}

/** A channel of the server we are on. */
async function goTo({ channel }) {
  closeAll();
  if (!channel) return void toast("你已经在这个服务器上了", { icon: "check:bold" });
  const ch = channelById(channel.id) ?? S.state.channels.find((c) => c.name === channel.name);
  if (!ch) return void toast(`没有找到频道 ${channel.name}，可能已经删了`, { tone: "bad" });
  if (channel.password) S.local.passwords.set(ch.id, channel.password);
  if (S.local.page !== "channels") setPage("channels");
  if (ch.id === hereId()) toast(`你已经在 ${ch.name} 里了`, { icon: "check:bold" });
  else await enter(ch);
}

async function connectTo(invite) {
  const { server, channel } = invite;
  const old = S.state.profiles.find((p) => sameServer({ address: server.address }, p));
  const last = S.state.profile ?? S.state.profiles.find((p) => p.id === S.state.lastProfileId) ?? S.state.profiles[0];
  const where = [server.name, server.address, channel?.name ? `进 ${channel.name}` : ""].filter(Boolean).join("，");
  const leave = online() ? "会离开现在的服务器。" : "";
  const named = old?.nickname || last?.nickname;
  const nickname = await ask({
    title: "连到这个服务器？", text: `${where}。${leave}`, ok: "连接",
    input: { value: named ?? "", placeholder: "你在那里的昵称", label: "昵称", max: 30 },
  });
  if (nickname === false) return;
  if (!nickname.trim()) return void toast("要填一个昵称", { tone: "bad" });
  closeAll();
  toast(`正在连接 ${server.name || server.address}`, { icon: "globe", stay: 3000 });
  try {
    await api("/api/connect", { profile: {
      ...(old ?? { name: server.name, identityFile: last?.identityFile ?? "" }), address: old?.address ?? server.address, nickname: nickname.trim(),
      serverPassword: server.password || old?.serverPassword || "",
    }, settings: {} });
    if (channel) await landIn(channel);
  } catch (error) { fail(error); }
}

/** The list of channels comes a moment after the connection. */
async function landIn(channel) {
  for (let i = 0; i < 40 && !(online() && S.state.channels.length); i += 1) await new Promise((resolve) => { setTimeout(resolve, 100); });
  if (online()) await goTo({ channel });
}

/* ---------------- our own codes ---------------- */

const FONT = 'Inter, "PingFang SC", "MiSans", "HarmonyOS Sans SC", "Noto Sans SC", system-ui, sans-serif';

/** The card as a picture, so that what is seen is what is saved and sent. */
async function drawCard({ link, title, sub, face, foot }) {
  const [W, H] = [840, 1080];
  const canvas = h("canvas", { width: W, height: H });
  const g = canvas.getContext("2d");
  const back = g.createLinearGradient(0, 0, W, H);
  back.addColorStop(0, "#3f8cff");
  back.addColorStop(1, "#12306e");
  g.fillStyle = back;
  g.fillRect(0, 0, W, H);
  g.fillStyle = "#fff";
  g.beginPath();
  g.roundRect(60, 236, W - 120, 736, 56);
  g.fill();

  const shorten = (text, width) => { let t = text; while (t.length > 1 && g.measureText(t).width > width) t = t.slice(0, -1); return t === text ? t : `${t.trimEnd()}…`; };
  const picture = (src) => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => resolve(null); i.src = src; });
  // The face, or the snowflake of the app.
  const image = face ? await picture(face) : null;
  g.save();
  g.beginPath();
  g.arc(140, 130, 62, 0, 6.2832);
  g.fillStyle = "rgba(255,255,255,.22)";
  g.fill();
  g.clip();
  if (image) g.drawImage(image, 78, 68, 124, 124);
  g.restore();
  if (!image) await flake(g, 140, 130, 74, "#fff");
  g.fillStyle = "#fff";
  g.font = `700 46px ${FONT}`;
  g.fillText(shorten(title, W - 310), 232, 122);
  g.font = `400 30px ${FONT}`;
  g.fillStyle = "rgba(255,255,255,.82)";
  g.fillText(shorten(sub, W - 310), 232, 172);

  const code = qrcode(0, "M");
  code.addData(unescape(encodeURIComponent(link)), "Byte"); // UTF-8, one character a byte
  code.make();
  const n = code.getModuleCount();
  const size = 580;
  const [x0, y0, step] = [(W - size) / 2, 290, size / n];
  g.fillStyle = "#0d2148";
  for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) if (code.isDark(r, c)) g.fillRect(x0 + c * step - 0.3, y0 + r * step - 0.3, step + 0.6, step + 0.6);
  g.fillStyle = "#5b6d8f";
  g.font = `400 29px ${FONT}`;
  g.textAlign = "center";
  g.fillText(shorten(foot, W - 180), W / 2, 930);
  g.fillStyle = "rgba(255,255,255,.75)";
  g.font = `500 26px ${FONT}`;
  g.fillText("TSnow", W / 2, 1030);
  return canvas;
}

async function flake(g, x, y, size, color) {
  g.save();
  g.translate(x, y);
  g.strokeStyle = color;
  g.lineWidth = size / 13;
  g.lineCap = "round";
  for (let i = 0; i < 6; i += 1) {
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(0, -size / 2);
    for (const side of [-1, 1]) { g.moveTo(0, -size * 0.3); g.lineTo(side * size * 0.13, -size * 0.43); }
    g.stroke();
    g.rotate(Math.PI / 3);
  }
  g.restore();
}

/** `about`: "me" for friends, or a channel. */
export function openMyCode(about = "me") {
  if (!online()) return void toast("先连上服务器，才有二维码", { tone: "bad" });
  const self = S.state.self;
  const profile = S.state.profile ?? {};
  const start = about === "me" ? hereId() : about.id;
  let mode = about === "me" ? "me" : "channel";
  let secrets = true;
  let canvas = null;
  let serial = 0;
  const show = h("div", { class: "code-card" });
  const note = hint("");
  const lock = toggle(true, "带上密码", (on) => { secrets = on; draw(); });
  const lockRow = card(line({ text: "带上密码", sub: "扫了就能进，不用再输", right: lock }));

  async function draw() {
    const mine = ++serial;
    const ch = channelById(start);
    const known = { server: profile.serverPassword ?? "", channel: ch?.hasPassword ? S.local.passwords.get(ch.id) ?? "" : "" };
    lockRow.hidden = !(known.server || (mode === "channel" && known.channel));
    const server = { address: S.state.address, uid: S.state.server.uid, name: S.state.server.name, password: secrets ? known.server : "" };
    const who = S.state.clients.find((c) => c.id === self.id);
    const next = await drawCard(mode === "me" ? {
      link: inviteLink({ server, friend: { uid: self.uid, name: self.nickname } }), title: self.nickname, sub: S.state.server.name || S.state.address,
      face: who?.avatar ? `/api/avatar?uid=${encodeURIComponent(self.uid)}&hash=${who.avatar}` : "", foot: "用 TSnow 扫一扫，加我好友",
    } : {
      link: inviteLink({ server, channel: { id: ch.id, name: ch.name, password: secrets ? known.channel : "" } }), title: ch.name, sub: S.state.server.name || S.state.address,
      foot: "用 TSnow 扫一扫，进这个频道",
    });
    if (mine !== serial) return;
    canvas = next;
    show.replaceChildren(canvas);
    note.textContent = lockRow.hidden ? "" : secrets ? "图里有密码，只发给信得过的人。" : "别人扫了要自己输密码。";
  }

  const name = () => `${mode === "me" ? "加好友" : "频道"}-${(mode === "me" ? self.nickname : channelById(start)?.name ?? "").replace(/[\\/:*?"<>|\s]+/g, "_")}.png`;
  const keep = (share) => {
    const data = canvas?.toDataURL("image/png");
    if (!data) return;
    if (window.OTS3Shell?.picture) return void window.OTS3Shell.picture(name(), data.slice(data.indexOf(",") + 1), share);
    const a = h("a", { href: data, download: name(), hidden: true });
    dialog.node.append(a);
    a.click();
    a.remove();
  };
  const dialog = openDialog({
    title: "二维码", width: 440, sheet: isPhone(), cls: "my-code",
    body: [
      start ? segmented([{ value: "me", text: "加我好友" }, { value: "channel", text: "进这个频道" }], mode, (v) => { mode = v; draw(); }, "哪一种二维码") : null,
      show, lockRow, note,
      h("div", { class: "pair" }, h("button", { class: "soft-btn", onclick: () => keep(false) }, ic("download-simple", 20), "存到相册"),
        window.OTS3Shell?.picture ? h("button", { class: "soft-btn", onclick: () => keep(true) }, ic("share-network", 20), "发给别人") : null),
    ],
  });
  draw().catch(fail);
}

/** A link on the phone that this app was asked to open: MainActivity.java. */
let waiting = "";
export function renderLinks() {
  if (!waiting || !S.state || S.state.phase === "connecting") return;
  const text = waiting;
  waiting = "";
  follow(text);
}
window.__ots3Link = (text) => { waiting = text; if (S.state) render(); };
