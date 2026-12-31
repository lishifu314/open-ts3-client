// Screen share on TeamSpeak 6 servers: the video, over WebRTC, from the sharer
// to each viewer directly. The backend (src/gui/screen-share.mjs) only carries
// the messages that set the connections up; they arrive in onSignal().
import { phoneState } from "./phone.js";
import { S, act, avatar, changed, clientById, h, hereId, ic, iconButton, isPhone, nameOf as calledOf, people, render, setVoice } from "./core.js";
import { addressKinds, connection, describeWith, gathered, useful, whyNot } from "./ice.js";
import { card, fail, hint, line, openDialog, segmented, slider, toast, toggle } from "./overlay.js";
import { PhonePeer, phoneCanShare, startPhone, stopPhone } from "./phone-share.js";

const $ = (id) => document.getElementById(id);

export const QUALITY = {
  smooth: { text: "流畅", note: "720p，30 帧，每人约 2.5 Mbps", width: 1280, height: 720, frameRate: 30, bitrate: 2_500_000, hint: "detail" },
  clear: { text: "清晰", note: "1080p，30 帧，每人约 5 Mbps", width: 1920, height: 1080, frameRate: 30, bitrate: 5_000_000, hint: "detail" },
  game: { text: "游戏", note: "1080p，60 帧，每人约 8 Mbps", width: 1920, height: 1080, frameRate: 60, bitrate: 8_000_000, hint: "motion" },
};

const onPhone = () => document.body.dataset.platform === "android";
export const canShare = () => Boolean(S.state?.streams.supported && window.RTCPeerConnection && (onPhone() ? phoneCanShare() : navigator.mediaDevices?.getDisplayMedia));
export const sharingNow = () => Boolean(streams().mine);
const streams = () => S.state?.streams ?? { list: [], mine: null, watching: [] };
export const streamOf = (clientID) => streams().list.find((s) => s.clientID === clientID) ?? null;
const nameOf = (clientID) => calledOf(clientById(clientID)) || `客户端 ${clientID}`;

/**
 * The server drops long command lines, and a browser's full list of codecs is
 * too long: offer the ones that every client knows.
 */
function preferCodecs(transceiver, kind) {
  const all = RTCRtpSender.getCapabilities(kind)?.codecs ?? [];
  const wanted = kind === "audio" ? all.filter((c) => /opus/i.test(c.mimeType)) : [
    ...all.filter((c) => /h264/i.test(c.mimeType) && /packetization-mode=1/.test(c.sdpFmtpLine ?? "") && /profile-level-id=(42e0|640c|4d00)/i.test(c.sdpFmtpLine ?? "")).slice(0, 2),
    ...all.filter((c) => /vp8$/i.test(c.mimeType)),
    ...all.filter((c) => /vp9$/i.test(c.mimeType)).slice(0, 1),
    ...all.filter((c) => /rtx$/i.test(c.mimeType)).slice(0, 1),
  ];
  if (wanted.length) transceiver.setCodecPreferences?.(wanted);
}

/* ---------------- sharing ---------------- */

const CONNECT_MS = 20_000; // after both descriptions are there; WebRTC itself gives up later

let sharing = null; // { media, quality, peers: Map(viewer -> peer) }; without media on a phone: phone-share.js

/** One end of a connection: `phase` is asking, connecting, live or failed, with `why` for the last. */
const newPeer = (name, send, pc = connection()) => {
  const peer = { name, pc, phase: "connecting", why: "", early: [], sent: false, mine: [], theirs: [], timer: 0 };
  peer.pc.addEventListener("icecandidate", ({ candidate }) => {
    if (!useful(candidate)) return;
    peer.mine.push(candidate.toJSON());
    if (peer.sent) send(candidate.toJSON()); // found late
  });
  return peer;
};

/** Asks for the sound as it is: without this Opus sends one channel, as for a voice. */
export const inStereo = ({ type, sdp }) => ({ type, sdp: sdp.replace(/^a=fmtp:(\d+) (.*useinbandfec=1.*)$/gm, (all, id, rest) => (/stereo=1/.test(rest) || !new RegExp(`^a=rtpmap:${id} opus/`, "mi").test(sdp) ? all : `a=fmtp:${id} ${rest};stereo=1;maxaveragebitrate=128000`)) });

/** This side's description with its addresses in it. What does not fit is returned to follow. */
async function describeSelf(peer, description) {
  await peer.pc.setLocalDescription(description);
  await gathered(peer.pc);
  const full = describeWith(peer.pc.localDescription.sdp, peer.mine);
  peer.sent = true; // from here on each new address goes by itself
  return full;
}

const reasonOf = (peer) => whyNot(addressKinds(peer.pc.localDescription?.sdp, peer.mine), addressKinds(peer.pc.remoteDescription?.sdp, peer.theirs), peer.name);

/** Calls `over(peer)` once when it is certain that this connection will not come about, or has broken. */
function follow(peer, over) {
  const giveUp = () => {
    if (peer.phase === "failed" || peer.pc.signalingState === "closed") return;
    clearTimeout(peer.timer);
    peer.why = peer.phase === "live" ? "网络断了" : reasonOf(peer);
    peer.phase = "failed";
    over(peer);
    render();
  };
  peer.pc.addEventListener("connectionstatechange", () => {
    if (peer.pc.connectionState === "connected") { clearTimeout(peer.timer); peer.phase = "live"; render(); }
    if (peer.pc.connectionState === "failed") giveUp();
  });
  peer.startClock = () => { clearTimeout(peer.timer); peer.timer = setTimeout(() => { if (peer.phase !== "live") giveUp(); }, CONNECT_MS); };
}

function closePeer(peer) {
  clearTimeout(peer.timer);
  peer.pc.close();
}

const stopTracks = (media) => { for (const track of media?.getTracks() ?? []) track.stop(); };

async function startOnPhone(quality, askFirst, sound) {
  const q = QUALITY[quality];
  const stopped = () => { if (sharing) { stopSharing(); toast("共享停了", { icon: "monitor:fill" }); } };
  const started = await startPhone({ ...q, sound }, stopped);
  if (!started) return false; // Android asked, and the answer was no
  sharing = { media: null, quality: q, peers: new Map() };
  try {
    await act("share-start", { name: "手机屏幕", audio: started.sound, source: "screen", ask: askFirst });
  } catch (error) {
    endSharing();
    throw error;
  }
  toast(sound && !started.sound ? "已经在共享了，但手机没让录声音，只有画面" : "已经在共享了，可以切到别的软件", { icon: "monitor:fill" });
  return true;
}

async function start({ quality, audio, ask: askFirst, picked }) {
  const q = QUALITY[quality];
  if (picked) await window.desktop.share.pick(picked.id, audio);
  let media;
  try {
    media = await navigator.mediaDevices.getDisplayMedia({
      video: { width: { max: q.width }, height: { max: q.height }, frameRate: { ideal: q.frameRate, max: q.frameRate } },
      audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true } : false,
    });
  } catch (error) {
    if (error.name === "NotAllowedError") return false; // cancelled in the browser's own window
    throw new Error("这个画面抓不到，换一个试试", { cause: error });
  }
  const [video] = media.getVideoTracks();
  video.contentHint = q.hint;
  const kind = picked?.kind ?? (video.getSettings().displaySurface === "window" ? "window" : "screen");
  sharing = { media, quality: q, peers: new Map() };
  video.addEventListener("ended", () => stopSharing()); // the window was closed
  try {
    await act("share-start", { name: (picked?.name || "屏幕").slice(0, 60), audio: media.getAudioTracks().length > 0, source: kind, ask: askFirst });
  } catch (error) {
    endSharing();
    throw error;
  }
  return true;
}

function endSharing() {
  const old = sharing;
  sharing = null;
  if (!old) return;
  for (const peer of old.peers.values()) closePeer(peer);
  if (old.media) stopTracks(old.media);
  else stopPhone();
  render();
}

export async function stopSharing() {
  endSharing();
  await act("share-stop").catch(() => {});
}

/** One more viewer: his own connection, with an offer for him. */
async function admit(viewer) {
  if (!sharing) return;
  dropViewer(viewer);
  const own = sharing;
  const send = (candidate) => act("share-candidate", { viewer, candidate }).catch(() => {});
  const { media, quality } = own;
  const peer = newPeer(nameOf(viewer), send, media ? connection() : new PhonePeer(quality));
  const { pc } = peer;
  own.peers.set(viewer, peer);
  // As long as he counts as let in, his next try would not be heard.
  follow(peer, () => act("share-drop", { viewer }).catch(() => {}));
  if (media) {
    const [video] = media.getVideoTracks();
    const [audio] = media.getAudioTracks();
    preferCodecs(pc.addTransceiver(video, { direction: "sendonly", streams: [media], sendEncodings: [{ maxBitrate: quality.bitrate, maxFramerate: quality.frameRate }] }), "video");
    // The TeamSpeak client does not answer an offer without sound.
    preferCodecs(audio ? pc.addTransceiver(audio, { direction: "sendonly", streams: [media] }) : pc.addTransceiver("audio", { direction: "sendonly" }), "audio");
  }
  try {
    const { sdp, rest } = await describeSelf(peer, await pc.createOffer());
    if (own.peers.get(viewer) !== peer) return;
    await act("share-accept", { viewer, offer: sdp });
    for (const candidate of rest) send(candidate);
    peer.startClock();
  } catch (error) {
    if (own.peers.get(viewer) === peer) own.peers.delete(viewer);
    closePeer(peer);
    if (sharing === own) fail(new Error(`${peer.name} 没连上：${error.message}`));
  }
}

function dropViewer(viewer) {
  const peer = sharing?.peers.get(viewer);
  if (!peer) return;
  closePeer(peer);
  sharing.peers.delete(viewer);
}

/** Candidates may overtake the description they belong to. */
async function addCandidate(peer, candidate) {
  if (!peer) return;
  peer.theirs.push(candidate);
  if (!peer.pc.remoteDescription) peer.early.push(candidate);
  else await peer.pc.addIceCandidate(candidate).catch(() => {});
}

async function describe(peer, description) {
  await peer.pc.setRemoteDescription(description);
  for (const candidate of peer.early.splice(0)) await peer.pc.addIceCandidate(candidate).catch(() => {});
}

export function openShare() {
  if (streams().mine) return;
  const phone = onPhone();
  let quality = S.state.settings.shareQuality;
  let picked = null;
  const bridge = window.desktop?.share;
  const audio = toggle(phone, phone ? "带上手机的声音" : "带上电脑的声音", null);
  const canHear = phone && (phoneState()?.sdk ?? 0) >= 29;
  const askFirst = toggle(false, "每个人都先问我", null);
  const note = hint(QUALITY[quality].note);
  const grid = h("div", { class: "share-grid", role: "radiogroup", "aria-label": "共享哪个画面" });
  let sources = [];
  let kind = "screen";
  const draw = () => {
    const shown = sources.filter((s) => s.kind === kind);
    grid.replaceChildren(...(shown.length ? shown.map((s) => h("button", { class: "share-source", role: "radio", "aria-checked": String(picked?.id === s.id), onclick: () => { picked = s; draw(); dialog.refreshOk(); } },
      h("span", { class: "share-thumb" }, s.thumbnail ? h("img", { src: s.thumbnail, alt: "" }) : ic("monitor", 40)), h("span", {}, s.icon ? h("img", { src: s.icon, alt: "", class: "share-icon" }) : null, s.name))) : [h("p", { class: "empty" }, "没有找到")]));
  };
  const dialog = openDialog({
    title: "共享屏幕", width: 720, sheet: phone,
    body: phone ? [
      h("div", { class: "group" }, h("h3", { class: "label" }, "清晰度"), segmented(Object.entries(QUALITY).map(([value, q]) => ({ value, text: q.text })), quality, (v) => { quality = v; note.textContent = QUALITY[v].note; setVoice({ shareQuality: v }).catch(() => {}); }, "清晰度"), note),
      card(canHear ? line({ text: "带上手机的声音", sub: "游戏、视频和音乐的声音，不会录进频道里的人说话", right: audio }) : null, line({ text: "每个人都先问我", sub: "不开的话，同频道的人点一下就能看", right: askFirst })),
      hint(`屏幕上的一切别人都看得到，包括弹出来的消息和输入的密码。你说话他们照常能听到。${canHear ? "有的软件不让录声音，那就只有画面。" : "这台手机的安卓版本太老，传不了手机里的声音。"}`),
      hint("画面直接从手机传给每个人，看的人能知道你的 IP 地址。用流量时留意一下，看的人越多用得越多。"),
    ] : [
      bridge ? segmented([{ value: "screen", text: "整个屏幕" }, { value: "window", text: "一个窗口" }], kind, (v) => { kind = v; if (picked?.kind !== v) picked = sources.find((s) => s.kind === v) ?? null; draw(); dialog.refreshOk(); }, "共享什么") : null,
      bridge ? grid : hint("点“开始共享”以后，浏览器会问你共享哪个画面。"),
      h("div", { class: "group" }, h("h3", { class: "label" }, "清晰度"), segmented(Object.entries(QUALITY).map(([value, q]) => ({ value, text: q.text })), quality, (v) => { quality = v; note.textContent = QUALITY[v].note; setVoice({ shareQuality: v }).catch(() => {}); }, "清晰度"), note),
      card(line({ text: "带上电脑的声音", sub: "频道里的说话声也可能录进去", right: audio }), line({ text: "每个人都先问我", sub: "不开的话，同频道的人点一下就能看", right: askFirst })),
      hint("画面直接从你的电脑传给每个人，看的人能知道你的 IP 地址。最多 8 个人看。"),
    ],
    ok: { text: "开始共享", disabled: () => Boolean(bridge) && !picked, run: () => (phone ? startOnPhone(quality, askFirst.checked, canHear && audio.checked) : start({ quality, audio: audio.checked, ask: askFirst.checked, picked })) },
  });
  if (bridge) {
    grid.append(h("p", { class: "empty" }, "正在找画面…"));
    bridge.sources().then((list) => { sources = list; picked = list.find((s) => s.kind === kind) ?? null; if (!dialog.closed) { draw(); dialog.refreshOk(); } }, () => dialog.setError("看不到屏幕上的画面"));
  }
}

/* ---------------- watching ---------------- */

const ASKED_MS = 4_000; // let in later than this: somebody had to click, so do not ask him again by ourselves

let watching = null; // a peer, with the stream's `id`, `clientID`, `tries` and `relayed`
let mini = false;
let volume = 100;

export async function watch(stream, tries = 0) {
  if (watching?.id === stream.id && watching.phase !== "failed") { mini = false; return render(); }
  const small = mini && tries > 0;
  await stopWatching();
  const send = (candidate) => act("share-candidate", { stream: stream.id, candidate }).catch(() => {});
  const peer = Object.assign(newPeer(nameOf(stream.clientID), send), { id: stream.id, clientID: stream.clientID, phase: "asking", tries });
  watching = peer;
  mini = small;
  const { pc } = peer;
  const video = $("stageVideo");
  const media = new MediaStream(); // one for picture and sound, however the sender groups them
  video.srcObject = media;
  video.volume = volume / 100;
  pc.addEventListener("track", (e) => { media.addTrack(e.track); video.play().catch(() => {}); });
  const started = Date.now();
  let quick = false;
  follow(peer, () => {
    // The first try often only opens the way; a second one costs nobody anything.
    if (watching === peer && tries < 1 && quick && streams().list.some((x) => x.id === stream.id)) watch(stream, tries + 1);
  });
  render();
  try {
    const { offer } = await act("share-watch", { stream: stream.id });
    if (watching !== peer) return;
    quick = Date.now() - started < ASKED_MS;
    peer.phase = "connecting";
    render();
    await describe(peer, { type: "offer", sdp: offer });
    const { sdp, rest } = await describeSelf(peer, inStereo(await pc.createAnswer()));
    if (watching !== peer) return;
    await act("share-answer", { stream: stream.id, answer: sdp });
    for (const candidate of rest) send(candidate);
    if (peer.phase !== "live") peer.startClock();
  } catch (error) {
    if (watching !== peer) return;
    await stopWatching();
    fail(error);
  }
}

export async function stopWatching() {
  const old = watching;
  watching = null;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
  $("stageVideo").srcObject = null;
  if (!old) return;
  closePeer(old);
  render();
  await act("share-leave", { stream: old.id }).catch(() => {});
}

export const watchingFull = () => Boolean(watching) && !mini;
export const shrinkStage = () => { mini = true; render(); };

/* ---------------- messages from the backend ---------------- */

export async function onSignal(m) {
  try {
    if (m.type === "request" && m.auto) await admit(m.viewer);
    else if (m.type === "request" && document.hidden && window.OTS3Shell?.showNotice) window.OTS3Shell.showNotice(`${m.name} 想看你的屏幕`, "点开，在频道聊天的上边同意", "");
    else if (m.type === "request" && S.local.page === "channels" && (!isPhone() || S.local.chatOpen)) $("shareBar").scrollIntoView({ block: "nearest" }); // the bar asks
    else if (m.type === "request") toast(`${m.name} 想看你的屏幕`, { icon: "monitor:fill", stay: 30_000, action: { text: "同意", run: () => admit(m.viewer) } });
    else if (m.type === "viewer-left" || m.type === "request-closed") dropViewer(m.viewer);
    else if (m.type === "answer") { const peer = sharing?.peers.get(m.viewer); if (peer) { peer.startClock(); await describe(peer, { type: "answer", sdp: m.sdp }); } }
    else if (m.type === "candidate") await addCandidate(m.viewer ? sharing?.peers.get(m.viewer) : watching?.id === m.stream ? watching : null, m.candidate);
    else if (m.type === "offer" && watching?.id === m.stream) {
      await describe(watching, { type: "offer", sdp: m.sdp });
      await watching.pc.setLocalDescription(inStereo(await watching.pc.createAnswer()));
      await act("share-answer", { stream: m.stream, answer: watching.pc.localDescription.sdp });
    } else if (m.type === "share-ended") { if (sharing) { endSharing(); if (m.cause !== "stopped") toast("共享停了，和服务器断开了", { tone: "bad" }); } } else if (m.type === "watch-ended" && watching?.id === m.stream) {
      const { name } = watching;
      await stopWatching();
      toast(`${name} 停止了共享`, { icon: "monitor:fill" });
    }
  } catch (error) {
    console.warn("screen share:", error);
  }
}

/** Connections do not survive a reload of the page: tell the server. */
export function resetShares() {
  const s = streams();
  if (onPhone()) stopPhone();
  if (s.mine || s.watching.length) act("share-reset").catch(() => {});
}

/* ---------------- on the page ---------------- */

/** Who watches my screen, who is on the way, and who did not get through and why. */
function audience(phases) {
  const names = (phase) => phases.filter((p) => p[1] === phase).map(([viewer]) => nameOf(viewer)).join("、");
  const live = names("live");
  const coming = names("connecting");
  const parts = [live && `${live} 在看`, coming && `${coming} 正在连`].filter(Boolean);
  return [
    h("small", {}, parts.join("，") || (phases.length ? "" : "还没有人看")),
    ...phases.filter((p) => p[1] === "failed").map(([viewer, , why]) => h("small", { class: "bad-text" }, `${nameOf(viewer)} 没连上：${why}`)),
  ].filter((node) => node.textContent);
}

/** Above the messages: who shares, and what about my own share. */
export function renderShareBar() {
  const s = streams();
  const here = S.local.page === "channels" ? s.list.filter((x) => clientById(x.clientID)?.channelID === hereId() && x.id !== watching?.id) : [];
  const bar = $("shareBar");
  const { mine } = s;
  bar.hidden = !here.length && !mine;
  const phases = [...(sharing?.peers ?? [])].map(([viewer, peer]) => [viewer, peer.phase, peer.why]);
  if (bar.hidden || !changed("shareBar", [here, mine, phases, people().map(calledOf), isPhone()])) return;
  bar.replaceChildren(...[
    mine ? h("div", { class: "share-row mine" }, ic("monitor:fill", 22), h("span", { class: "line-text" }, h("b", {}, "你在共享屏幕"), ...audience(phases)),
      h("button", { class: "pill hang-pill", onclick: stopSharing }, "停止")) : null,
    ...(mine?.waiting ?? []).map((viewer) => h("div", { class: "share-row" }, avatar(clientById(viewer) ?? { nickname: nameOf(viewer) }, 30), h("span", { class: "line-text" }, h("b", {}, nameOf(viewer)), h("small", {}, "想看你的屏幕")),
      h("button", { class: "pill", onclick: () => act("share-deny", { viewer }).catch(fail) }, "拒绝"), h("button", { class: "pill primary", onclick: () => admit(viewer) }, "同意"))),
    ...here.map((x) => h("div", { class: "share-row" }, avatar(clientById(x.clientID) ?? { nickname: nameOf(x.clientID) }, 30), h("span", { class: "line-text" }, h("b", {}, `${nameOf(x.clientID)} 在共享屏幕`), h("small", {}, x.name)),
      h("button", { class: "pill primary", onclick: () => watch(x) }, ic("monitor-play:fill", 20), "观看"))),
  ].filter(Boolean));
}

const PHASES = { asking: "等对方同意…", connecting: "正在连接…" };

export function renderStage() {
  const stage = $("stage");
  const shown = Boolean(watching) && ["channels", "private"].includes(S.local.page);
  stage.hidden = !shown;
  document.body.toggleAttribute("data-stage", shown && !mini);
  if (!watching) return;
  stage.dataset.size = mini ? "mini" : "full";
  $("stageNote").hidden = watching.phase === "live";
  if (!changed("stage", [watching.id, watching.phase, watching.why, watching.tries, watching.name, mini, isPhone(), streams().list.find((x) => x.id === watching.id)?.audio])) return;
  const again = () => { const x = streams().list.find((y) => y.id === watching.id); if (x) watch(x); else stopWatching(); };
  $("stageNote").replaceChildren(...(watching.phase === "failed"
    ? [h("p", {}, `连不上：${watching.why}`), h("div", { class: "stage-actions" }, h("button", { class: "pill primary", onclick: again }, "再试一次"), mini ? null : h("button", { class: "pill", onclick: () => openShareHelp() }, "检测我的网络"))]
    : [h("p", {}, watching.tries && watching.phase !== "asking" ? "再连一次…" : PHASES[watching.phase] ?? "")]));
  const video = $("stageVideo");
  const sound = slider({ min: 0, max: 100, value: volume, label: "画面的声音", oninput: (v) => { volume = v; video.volume = v / 100; }, onchange: () => {} });
  const info = streams().list.find((x) => x.id === watching.id);
  $("stageBar").replaceChildren(...[
    h("b", {}, `${watching.name} 的屏幕`),
    info?.audio && !mini ? h("span", { class: "stage-sound" }, ic("speaker-high:fill", 19), sound) : null,
    iconButton(mini ? "corners-out" : "corners-in", mini ? "放大" : "缩小", () => { mini = !mini; render(); }, { class: "flat", size: 20 }),
    document.pictureInPictureEnabled && !mini && !isPhone() ? iconButton("picture-in-picture", "画中画", () => video.requestPictureInPicture().catch(() => toast("现在不能用画中画", { tone: "bad" })), { class: "flat", size: 20 }) : null,
    document.fullscreenEnabled && !mini ? iconButton("frame-corners", "全屏", () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen()).catch(() => {}), { class: "flat", size: 20 }) : null,
    iconButton("x:bold", "不看了", stopWatching, { class: "flat", size: 18 }),
  ].filter(Boolean));
}

export function wireStage() {
  const stage = $("stage");
  $("stageVideo").addEventListener("resize", (e) => { const { videoWidth: w, videoHeight: height } = e.target; if (w && height) stage.style.setProperty("--ratio", `${w} / ${height}`); });
  let timer = 0;
  $("stageVideo").addEventListener("playing", () => wake()); // show the buttons once
  const wake = () => { stage.classList.add("awake"); clearTimeout(timer); timer = setTimeout(() => stage.classList.remove("awake"), 2600); };
  for (const type of ["pointermove", "pointerdown", "focusin"]) stage.addEventListener(type, wake);
  $("stageVideo").addEventListener("dblclick", () => { if (document.fullscreenEnabled) (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen()).catch(() => {}); });
  window.addEventListener("pagehide", () => { if (sharing || watching) navigator.sendBeacon?.("/api/action/share-reset", new Blob(["{}"], { type: "application/json" })); });
}

/** Leaving the server ends both. */
export function forgetShares() {
  endSharing();
  if (watching) { closePeer(watching); watching = null; $("stageVideo").srcObject = null; }
}

let openShareHelp = () => {};
/** gui/ui/settings.js brings the dialog with the network check. */
export const onShareHelp = (fn) => { openShareHelp = fn; };
