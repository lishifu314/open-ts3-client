// The "我" page and the settings behind it.
import { S, act, api, avatar, can, changed, clientById, clockSeconds, copyText, h, ic, iconButton, isPhone, online, selfId, setVoice, tile } from "./core.js";
import { ask, attempt, card, closeAll, fail, group, hint, line, openDialog, segmented, slider, toast, toggle } from "./overlay.js";
import { openAvatar } from "./avatar.js";
import { fileTile } from "./bbcode.js";
import { onPhone, openKept } from "./file-view.js";
import { openBans, openKeyList, openKeyUse, openPermissions } from "./perms.js";
import { MODES, fromDb, toDb } from "./voice.js";
import { keyName } from "./keys.js";
import { play } from "./alerts.js";
import { openMyCode } from "./scan.js";
import { phoneRows, phoneState, remindPhone } from "./phone.js";
import { colorPicker } from "./color.js";
import { checkNetwork } from "./ice.js";
import { QUALITY, canShare, onShareHelp } from "./share.js";
import { ACCENT_COLORS, BACK_COLORS, SNOW_COLORS, applyTheme } from "./theme.js";
import { openAbout, updateCard } from "./update.js";

const $ = (id) => document.getElementById(id);
export const devices = { inputs: [], outputs: [], sinkSupported: true };
const android = () => document.body.dataset.platform === "android";
const ffmpeg = () => S.state.settings.audioBackend === "ffmpeg";
const save = (patch) => setVoice(patch).catch(fail);

/* ---------------- the page ---------------- */

const entry = (icon, color, text, onclick, value = "") => line({ left: tile([icon, color], 34), text, value, more: true, onclick });

export function renderMe() {
  const me = clientById(selfId());
  const v = S.state.voice;
  const s = S.state.settings;
  const groups = (S.state.groups?.server ?? []).filter((g) => me?.serverGroups.includes(g.id));
  const last = S.state.profiles.find((p) => p.id === S.state.lastProfileId);
  if (!changed("me", [me, S.state.self?.away, S.state.self?.nickname, v.inputMuted, v.outputMuted, v.active, s.musicUrl, s.uiScale, s.sounds, s.shareQuality, s.overlay, s.autoConnect, S.state.update?.version ?? "", groups, online(), S.state.permissions, last?.nickname, S.state.server?.name])) return;
  const name = me?.nickname ?? S.state.self?.nickname ?? last?.nickname ?? "还没连接";
  const away = S.state.self?.away;
  const status = (icon, text, on, onclick) => h("button", { class: "status glass", "aria-pressed": String(on), onclick }, ic(`${icon}${on ? ":fill" : ""}`, 24), text);
  const picture = h("button", { class: "me-avatar", "aria-label": "换头像", disabled: !online(), onclick: openAvatar }, avatar({ ...(me ?? {}), nickname: name }, 112, { ring: false }), online() ? h("i", {}, ic("camera:fill", 19)) : null);
  $("mePage").replaceChildren(h("div", { class: "me" },
    h("header", { class: "me-head" }, picture,
      h("h1", {}, name, online() ? iconButton("pencil-simple", "改昵称", rename, { class: "plain", size: 18 }) : null, online() ? iconButton("qr-code", "我的二维码", () => openMyCode(), { class: "plain", size: 20 }) : null),
      h("p", {}, !online() ? "没有连接服务器" : groups.length ? groups.map((g) => g.name).join("、") : S.state.server.name)),
    online() ? h("div", { class: "statuses" },
      status("circle", "在线", !away, () => away && setAway(false)), status("moon", "离开", Boolean(away), () => setAway(!away)),
      status("microphone-slash", "闭麦", v.active && v.inputMuted, () => (v.active ? api("/api/mute", { input: !v.inputMuted }).catch(fail) : toast("语音没开"))),
      status("speaker-slash", "闭听", v.outputMuted, () => api("/api/mute", { output: !v.outputMuted }).catch(fail))) : null,
    online() ? card(
      entry("shield-check", "blue", "服务器组和权限", () => openPermissions({ target: "server-group" })),
      entry("key", "amber", "使用权限密钥", openKeyUse),
      can("b_virtualserver_token_list") ? entry("clock-counter-clockwise", "teal", "没用过的密钥", openKeyList) : null,
      can("b_client_ban_list", "b_client_complain_list") ? entry("prohibit", "rose", "封禁和投诉", openBans) : null) : null,
    updateCard(tile(["download-simple", "green"], 34)),
    card(
      entry("waveform", "teal", "麦克风和扬声器", openAudio),
      android() ? null : entry("keyboard", "slate", "快捷键", openKeys),
      entry("palette", "ice", "外观", openLook, s.uiScale === 100 ? "" : `${s.uiScale}%`),
      entry("bell", "rose", "提示音和通知", openAlerts, s.sounds ? "" : "声音关"),
      entry("monitor", "blue", "屏幕共享", openShareSettings),
      window.desktop?.setLook ? entry("app-window", "slate", "窗口和悬浮窗", openWindows, s.overlay === "off" ? "" : "悬浮窗开") : null,
      entry("music-notes", "violet", "点歌站", openMusicSite, s.musicUrl ? new URL(s.musicUrl).host : "不显示"),
      entry("chats", "green", "聊天记录", openHistory),
      onPhone() ? entry("folder-open", "amber", "存下来的文件", () => openKept((name) => fileTile(name, 40))) : null,
      entry("identification-card", "indigo", "身份备份", openIdentity),
      entry("wrench", "slate", "诊断和日志", openDiagnostics),
      entry("info", "ice", "关于和更新", openAbout, S.state.update ? "有新版本" : S.state.app.version)),
    card(line({ text: "打开就进上次的频道", sub: "不用再选服务器和频道", right: toggle(s.autoConnect, "打开就进上次的频道", (autoConnect) => save({ autoConnect })) })),
    online() ? card(h("button", { class: "line danger center", onclick: disconnect }, h("b", {}, `断开 ${S.state.server.name}`))) : null));
}

async function rename() {
  const name = await ask({ title: "改昵称", ok: "改名", input: { value: S.state.self.nickname, max: 30 } });
  if (name && name.trim() !== S.state.self.nickname) await attempt(() => act("nickname", { nickname: name }))();
}

async function setAway(on) {
  if (!on) return void attempt(() => act("away", { away: false }))();
  const message = await ask({ title: "离开一会儿", text: "离开的时候，别人听不到你说话。", ok: "离开", input: { placeholder: "留句话，比如 吃饭去了", max: 80 } });
  if (message !== false) await attempt(() => act("away", { away: true, message }))();
}

export async function disconnect() {
  if (!await ask({ title: `断开 ${S.state.server.name}？`, text: "语音会停，聊天记录留着。", ok: "断开", danger: true })) return;
  closeAll();
  api("/api/disconnect", {}).catch(fail);
}

/* ---------------- dialogs that follow the state ---------------- */

const live = new Set();
/** Run now and with every new state until the dialog closes. */
function follow(fn) { live.add(fn); fn(); return () => live.delete(fn); }
export const renderLive = () => { for (const fn of live) fn(); };

function select(label, options, value, onchange) {
  const node = h("select", { class: "select", "aria-label": label, onchange: (e) => onchange(e.target.value) });
  node.fill = (items, current) => {
    const list = current && !items.some(([v]) => v === current) ? [...items, [current, "以前选的，现在没接上"]] : items;
    const key = JSON.stringify(list);
    if (node.dataset.key !== key) { node.dataset.key = key; node.replaceChildren(...list.map(([v, text]) => h("option", { value: v }, text))); }
    if (document.activeElement !== node) node.value = current;
  };
  node.fill(options, value);
  return node;
}

let refreshDevices = () => {};
export const onRefreshDevices = (fn) => { refreshDevices = fn; };

export function openAudio() {
  const input = select("麦克风", [], "", (v) => save(ffmpeg() ? { inputDevice: v } : { browserInputDeviceId: v }));
  const output = select("扬声器", [], "", (v) => save({ browserOutputDeviceId: v }));
  const outputLine = line({ text: "扬声器", right: output });
  const quality = select("音质", [], "", (v) => save({ voiceQuality: v }));
  const kbps = h("span", { class: "accent" });
  const bitrate = slider({ min: 6, max: 96, value: S.state.settings.bitrateKbps, label: "码率", oninput: (v) => { kbps.textContent = `${v} kbps`; }, onchange: (v) => save({ voiceQuality: "custom", bitrateKbps: v }) });
  const bitrateLine = h("div", { class: "line tall-line" }, h("div", { class: "spread" }, h("b", {}, "自定义码率"), kbps), bitrate);
  const sending = hint("");
  const mode = segmented(MODES, S.state.settings.transmitMode, (transmitMode) => save({ transmitMode }), "说话方式");
  const db = h("span", { class: "accent" });
  const vad = slider({ min: -60, max: -20, value: toDb(S.state.settings.vadThreshold), label: "触发音量", oninput: (v) => { db.textContent = `${v} dB`; }, onchange: (v) => save({ vadThreshold: fromDb(v) }) });
  const vadLine = h("div", { class: "line tall-line" }, h("div", { class: "spread" }, h("b", {}, "触发音量"), db), vad);
  const percent = h("span", { class: "accent" });
  const volume = slider({ value: S.state.settings.volume, label: "收听音量", oninput: (v) => { percent.textContent = `${v}%`; }, onchange: (v) => save({ volume: v }) });
  const bp = (key, text, sub = "") => { const box = toggle(false, text, (on) => save({ browserProcessing: { [key]: on } })); return [box, () => { box.checked = Boolean(S.state.settings.browserProcessing?.[key]); }, line({ text, sub, right: box })]; };
  const cp = (key, text, sub) => { const box = toggle(false, text, (on) => save({ captureProcessing: { [key]: on } })); return [box, () => { box.checked = Boolean(S.state.settings.captureProcessing?.[key]); }, line({ text, sub, right: box })]; };
  const browser = [bp("echoCancellation", "回声消除", android() ? "外放时别人听到自己的声音再打开" : ""), bp("noiseSuppression", "降噪"), bp("autoGainControl", "自动调大小")];
  const filters = [cp("highpass", "去掉低频轰鸣", "高通 80 Hz"), cp("denoise", "降噪", "约多 20 毫秒延迟"), cp("agc", "自动调大小", "约多 20 毫秒延迟")];
  const format = h("input", { class: "text-input short", value: S.state.settings.inputFormat, placeholder: "dshow / pulse", "aria-label": "输入格式", onchange: (e) => save({ inputFormat: e.target.value.trim() }) });
  const applied = hint("");
  const browserGroup = group("麦克风处理", card(browser.map((b) => b[2])), applied);
  const ffmpegGroup = group("麦克风处理，ffmpeg", card(filters.map((b) => b[2]), line({ text: "输入格式", right: format })));
  const backend = segmented([{ value: "browser", text: "浏览器" }, { value: "ffmpeg", text: "ffmpeg" }], S.state.settings.audioBackend, (audioBackend) => save({ audioBackend }), "音频方式");
  const mic = toggle(true, "启用麦克风", (on) => save({ mic: on }));
  const speaker = toggle(true, "启用扬声器", (on) => save({ playback: on }));
  const duck = toggle(false, "说话时歌变小", (on) => save({ duckSongs: on }));
  const headset = toggle(true, "耳机断开就停止收听", (on) => save({ headsetMute: on }));

  openDialog({
    title: "麦克风和扬声器", width: 560,
    action: android() ? null : iconButton("arrow-clockwise", "重新找设备", () => { refreshDevices(); api("/api/audio/refresh", {}).catch(() => {}); }),
    body: [
      android() ? null : card(line({ text: "麦克风", right: input }), outputLine),
      group("什么时候发送声音", mode, card(vadLine)),
      group("收听", card(h("div", { class: "line tall-line" }, h("div", { class: "spread" }, h("b", {}, "音量"), percent), volume),
        line({ text: "说话时歌变小", sub: "有人说话就放轻，说完恢复", right: duck }),
        android() ? line({ text: "耳机断开就停止收听", sub: "不会突然外放，接回来自动继续", right: headset }) : null)),
      group("音质", card(line({ text: "码率", right: quality }), bitrateLine), sending),
      browserGroup, ffmpegGroup,
      group("开关", card(line({ text: "启用麦克风", right: mic }), line({ text: "启用扬声器", right: speaker }))),
      android() ? null : group("音频方式", backend, hint("浏览器方式能选扬声器，也有回声消除。声音不正常时可以换 ffmpeg 试试，要先装好 ffmpeg。")),
    ],
    onClose: follow(() => {
      const s = S.state.settings;
      const ff = ffmpeg();
      input.fill([["", "默认麦克风"], ...(ff ? S.state.audio.devices.map((d) => [d, d]) : devices.inputs.map((d) => [d.deviceId, d.label]))], (ff ? s.inputDevice : s.browserInputDeviceId) || "");
      output.fill([["", "默认扬声器"], ...devices.outputs.map((d) => [d.deviceId, d.label])], s.browserOutputDeviceId || "");
      outputLine.hidden = ff || !devices.sinkSupported;
      quality.fill([["channel", "跟随频道"], ...S.state.qualityPresets.map((p) => [p.id, `${p.label}，${p.bitrateKbps} kbps`]), ["custom", "自定义"]], s.voiceQuality);
      bitrateLine.hidden = s.voiceQuality !== "custom";
      const now = S.state.voice.stats;
      sending.textContent = now?.codec ? `现在用 ${now.codec} 发送，${now.bitrateKbps} kbps` : "编解码器总是和所在的频道一样";
      bitrate.set(s.bitrateKbps); kbps.textContent = `${bitrate.input.value} kbps`;
      mode.set(s.transmitMode); vadLine.parentElement.hidden = s.transmitMode !== "voice";
      vad.set(toDb(s.vadThreshold)); db.textContent = `${vad.input.value} dB`;
      volume.set(s.volume); percent.textContent = `${volume.input.value}%`;
      for (const b of [...browser, ...filters]) b[1]();
      browserGroup.hidden = ff; ffmpegGroup.hidden = !ff;
      backend.set(s.audioBackend);
      mic.checked = s.mic; speaker.checked = s.playback;
      duck.checked = s.duckSongs; headset.checked = s.headsetMute;
      const real = S.state.browserAudio?.appliedProcessing;
      const off = real ? [["echoCancellation", "回声消除"], ["noiseSuppression", "降噪"], ["autoGainControl", "自动调大小"]].filter(([k]) => s.browserProcessing?.[k] && real[k] === false).map(([, t]) => t) : [];
      const cuts = S.state.voice.stats?.codec === "Opus Music" && (s.browserProcessing?.noiseSuppression || s.browserProcessing?.autoGainControl);
      applied.textContent = [off.length ? `这个麦克风不支持：${off.join("、")}。` : "", cuts ? "对着麦克风放音乐的话，把这几项都关掉，声音才完整。" : ""].join("");
    }),
  });
}

function openKeys() {
  const recorder = (setting) => {
    const button = h("button", { class: "key-record", onclick: () => record() });
    const reset = h("button", { class: "text-btn", onclick: () => set("") }, "清除");
    const draw = () => { button.textContent = S.state.settings[setting] || "点这里设置"; button.classList.toggle("unset", !S.state.settings[setting]); reset.hidden = !S.state.settings[setting]; };
    const set = async (name) => {
      if (setting === "globalMuteKey" && name && !(await window.desktop.setGlobalMute(name))) return void toast("这个组合不能用，或者被别的软件占了", { tone: "bad" });
      if (setting === "globalMuteKey" && !name) await window.desktop.setGlobalMute("");
      await save({ [setting]: name });
      draw();
    };
    const record = () => {
      button.textContent = "按下想用的键";
      document.body.dataset.recording = "1";
      const stop = () => { delete document.body.dataset.recording; window.removeEventListener("keydown", onKey, true); window.removeEventListener("pointerdown", stop, true); draw(); };
      const onKey = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") return stop();
        const name = keyName(e);
        if (!name) return undefined; // only a modifier so far
        if (setting === "globalMuteKey" && !name.includes("+") && !/^F\d+$/.test(name)) return void toast("全局快捷键要带 Ctrl、Alt 或 Shift");
        stop();
        return set(name);
      };
      window.addEventListener("keydown", onKey, true);
      setTimeout(() => window.addEventListener("pointerdown", stop, true));
    };
    draw();
    return h("span", { class: "key-row" }, reset, button);
  };
  openDialog({
    title: "快捷键", width: 520,
    body: [
      card(line({ text: "按住说话", sub: "说话方式选“按住才开”时用", right: recorder("pttKey") }), line({ text: "闭麦和开麦", right: recorder("muteKey") })),
      hint("上面两个只在这个窗口里有效。单个字母在打字时不会触发。"),
      window.desktop?.setGlobalMute ? card(line({ text: "全局闭麦", sub: "在游戏里也有效", right: recorder("globalMuteKey") })) : null,
    ],
  });
}

const percent = (v) => `${v}%`;
/** A slider under its name, with the value on the right. */
function tuned({ text, min, max, step = 1, value, show = percent, oninput = () => {}, onchange }) {
  const out = h("span", { class: "accent" });
  const input = slider({ min, max, step, value, label: text, oninput: (v) => { out.textContent = show(v); oninput(v); }, onchange });
  out.textContent = show(value);
  const row = h("div", { class: "line tall-line" }, h("div", { class: "spread" }, h("b", {}, text), out), input);
  row.set = (v) => { input.set(v); out.textContent = show(v); };
  return row;
}

function openLook() {
  const look = { ...S.state.settings }; // what is on screen while a slider or the palette moves
  const preview = (patch) => applyTheme(Object.assign(look, patch));
  const keep = (patch) => { preview(patch); save(patch); };
  const amount = tuned({ text: "深浅", min: 10, max: 100, step: 2, value: look.snow || 46, oninput: (v) => preview({ snow: v }), onchange: (v) => keep({ snow: v }) });
  const on = toggle(look.snow > 0, "显示雪花", (v) => { keep({ snow: v ? 46 : 0 }); amount.set(46); amount.hidden = !v; });
  amount.hidden = !look.snow;
  const falling = toggle(look.snowfall, "飘雪", (v) => keep({ snowfall: v }));
  const pick = (key, label, presets) => colorPicker({ value: look[key], presets, label, oninput: (v) => preview({ [key]: v }), onchange: (v) => keep({ [key]: v }) });
  const colors = { snowColor: pick("snowColor", "雪花颜色", SNOW_COLORS), backColor: pick("backColor", "背景颜色", BACK_COLORS), accentColor: pick("accentColor", "按钮颜色", ACCENT_COLORS) };
  // Applied when let go: the slider itself changes size with everything else.
  const size = window.desktop?.setLook || android() ? tuned({ text: "界面大小", min: 80, max: 140, step: 5, value: look.uiScale, onchange: (v) => keep({ uiScale: v }) }) : null;
  openDialog({
    title: "外观", width: 460, sheet: true, cls: "see-through",
    body: [
      size ? card(size) : null,
      group("面板", segmented([{ value: "ice", text: "冰片" }, { value: "plain", text: "简洁，更省电" }], look.look, (v) => keep({ look: v }), "面板是什么做的")),
      group("雪花", card(line({ text: "背景的冰晶", right: on }), amount, line({ text: "飘雪", sub: android() ? "会多费一点电" : "", right: falling }))),
      group("雪花表情", segmented([{ value: "loop", text: "一直动" }, { value: "once", text: "动几下" }, { value: "off", text: "不动" }], S.state.settings.stickerMotion, (stickerMotion) => save({ stickerMotion }), "雪花表情"), hint("只有看得见的才动。点一下会再动一次。")),
      group("雪花颜色", colors.snowColor),
      group("背景颜色", colors.backColor, hint("再亮的颜色也会压暗，字才看得清。")),
      group("按钮和气泡颜色", colors.accentColor),
      h("button", { class: "soft-btn", onclick: () => {
        const plain = { snow: 46, snowColor: "", backColor: "", accentColor: "", snowfall: false, uiScale: 100, look: "ice" };
        keep(plain);
        for (const node of Object.values(colors)) node.set("");
        on.checked = true; falling.checked = false; amount.hidden = false; amount.set(46); size?.set(100);
      } }, "恢复原来的样子"),
    ],
  });
}

export function openAlerts() {
  const s = S.state.settings;
  const volume = tuned({ text: "提示音大小", min: 5, max: 100, step: 5, value: s.soundVolume || 40, onchange: (v) => { save({ soundVolume: v }); play("message", v); } });
  volume.hidden = !s.sounds;
  const samples = h("div", { class: "samples" }, [["join", "有人进来"], ["leave", "有人离开"], ["message", "私聊"], ["call", "有人叫你"], ["poke", "戳一下"], ["mute", "闭麦"], ["unmute", "开麦"], ["lost", "断线"]].map(([name, text]) => h("button", { class: "chip-btn", onclick: () => play(name) }, text)));
  samples.hidden = !s.sounds;
  const all = s.channelNotices ? s.channelNotices === "all" : android();
  const room = group("频道里的消息", segmented([{ value: "all", text: "都提醒" }, { value: "mine", text: "只提醒叫我的" }], all ? "all" : "mine", (channelNotices) => save({ channelNotices }), "频道里的消息"), hint("名字里带“机器人”或“bot”的不提醒。别的人可以点他的名字，关掉“他的消息提醒我”。"));
  room.hidden = !s.notify;
  const dialog = { closed: false };
  openDialog({
    title: "提示音和通知", width: 460, sheet: true,
    body: [
      card(line({ text: "提示音", sub: "有人进出频道、私聊、叫你、戳一下、闭麦、断线", right: toggle(s.sounds, "提示音", (on) => { save({ sounds: on }); volume.hidden = !on; samples.hidden = !on; }) }), volume),
      samples,
      card(line({ text: "消息横幅", sub: android() ? "消息从上面弹出来，在后台时也弹" : "消息从上面弹出来，窗口不在前面时弹通知", right: toggle(s.notify, "消息横幅", (on) => { save({ notify: on }); room.hidden = !on; }) })),
      room,
      phoneRows(() => dialog.closed),
      card(line({ text: "聊天里直接显示图片", sub: "关掉就只显示文件名", right: toggle(s.showPictures, "聊天里直接显示图片", (on) => save({ showPictures: on })) })),
    ],
    onClose: () => { dialog.closed = true; },
  });
}

/** What the check of the own network found, in words: [good, text]. */
function networkWords(r) {
  const out = [];
  if (!r.publicAddress) out.push([false, "拿不到公网地址。路由器、防火墙或学校、公司的网络可能拦了 UDP。"]);
  else if (r.strict) out.push([false, "这个网络比较严格（对称型 NAT），经常要靠中转服务器才能连上。手机流量和校园网多是这样。"]);
  else out.push([true, r.strict === null ? "能拿到公网地址。" : "能拿到公网地址，网络也不严格，多数情况能直连。"]);
  out.push(r.ipv6 ? [true, "有公网 IPv6，对方也有的话更容易直连。"] : [null, "没有公网 IPv6。"]);
  if (r.relay !== null) out.push(r.relay ? [true, "中转服务器能用。"] : [false, "中转服务器连不上，检查地址、用户名、密码和端口。"]);
  const silent = r.stun.filter((x) => !x.ok).map((x) => x.server);
  if (silent.length && r.answered) out.push([null, `没有回应的 STUN：${silent.join("、")}`]);
  return out;
}

function openShareSettings() {
  const s = S.state.settings;
  const note = hint(QUALITY[s.shareQuality].note);
  const servers = h("textarea", { class: "text-input", rows: 4, value: s.stunServers.join("\n"), spellcheck: "false", "aria-label": "STUN 服务器" });
  const field = (value, placeholder, type = "text") => h("input", { class: "text-input", type, value, placeholder, "aria-label": placeholder, spellcheck: "false", autocapitalize: "off", autocomplete: "off" });
  const turn = { server: field(s.turnServer, "地址，例如 1.2.3.4:3478"), user: field(s.turnUser, "用户名"), password: field(s.turnPassword, "密码", "password") };
  const patch = () => ({ stunServers: servers.value.split(/[\s,，]+/).filter(Boolean), turnServer: turn.server.value.trim(), turnUser: turn.user.value.trim(), turnPassword: turn.password.value });
  const found = h("div", { class: "found", "aria-live": "polite", hidden: true });
  const check = h("button", { class: "soft-btn", onclick: async () => {
    check.disabled = true;
    found.hidden = false;
    found.replaceChildren(h("p", {}, "正在检测，要几秒钟…"));
    try {
      await setVoice(patch());
      found.replaceChildren(...networkWords(await checkNetwork()).map(([good, text]) => h("p", { class: good === false ? "no" : good ? "yes" : "" }, ic(good === false ? "warning-circle:fill" : good ? "check-circle:fill" : "info:fill", 19), h("span", {}, text))));
    } catch (error) { found.replaceChildren(h("p", { class: "no" }, error.message)); }
    check.disabled = false;
  } }, ic("gauge", 20), "检测我的网络");
  const supported = S.state.streams.supported;
  openDialog({
    title: "屏幕共享", width: 480, sheet: true,
    body: [
      hint(!online() ? "连上 TeamSpeak 6 服务器以后能用。" : supported ? (android() ? "有人共享屏幕时，他名字右边会有“观看”。共享自己的：点开下面的语音条，按钮在右上角，频道聊天的上边也有。" : "这个服务器可以共享屏幕。按钮在频道聊天的上边。") : "你现在连的服务器不支持，要 TeamSpeak 6 服务器才行。"),
      android() && !canShare() ? null : group("默认清晰度", segmented(Object.entries(QUALITY).map(([value, q]) => ({ value, text: q.text })), s.shareQuality, (v) => { note.textContent = QUALITY[v].note; save({ shareQuality: v }); }, "默认清晰度"), note),
      check, found,
      group("中转服务器（TURN），没有就空着", turn.server, h("div", { class: "pair" }, turn.user, turn.password), hint("两边的网络不能直连时，画面从这里走。共享的人和看的人，有一边填了就行。")),
      group("STUN 服务器，一行一个", servers, hint("两边靠它知道自己的公网地址，画面不经过它。")),
    ],
    ok: { text: "保存", run: async () => {
      const next = patch();
      if (next.turnServer && !(next.turnUser && next.turnPassword)) throw new Error("中转服务器要填用户名和密码");
      await setVoice(next);
      if (next.turnServer && !S.state.settings.turnServer) throw new Error("中转服务器的地址不对，写成 地址:端口");
    } },
  });
}
onShareHelp(openShareSettings);

const CORNERS = [{ value: "tl", text: "左上" }, { value: "tr", text: "右上" }, { value: "bl", text: "左下" }, { value: "br", text: "右下" }];

function openWindows() {
  const s = S.state.settings;
  const corner = group("放在屏幕的", segmented(CORNERS, s.overlayCorner, (overlayCorner) => save({ overlayCorner }), "悬浮窗的位置"));
  corner.hidden = s.overlay === "off";
  openDialog({
    title: "窗口和悬浮窗", width: 480, sheet: true,
    body: [
      group("游戏悬浮窗", segmented([{ value: "off", text: "关" }, { value: "talking", text: "谁在说话" }, { value: "all", text: "频道里所有人" }], s.overlay, (overlay) => { corner.hidden = overlay === "off"; save({ overlay }); }, "游戏悬浮窗"),
        hint("一直在最上面，鼠标点得过去。游戏要用无边框或窗口模式，独占全屏时看不到。")),
      corner,
      card(line({ text: "关掉窗口后继续运行", sub: "收到右下角的托盘里，语音不断", right: toggle(s.closeToTray, "关掉窗口后继续运行", (closeToTray) => save({ closeToTray })) })),
    ],
  });
}

const WIDGETS = [["wide", "桌面小组件，大", "频道里有谁、在放什么、切歌、开关麦"], ["strip", "桌面小组件，一条", "歌名、暂停、下一首、开关麦"], ["small", "桌面小组件，小方块", "封面和暂停"]];
/** Android asks where it should go; some home screens cannot be asked. */
function pin(kind) {
  if (window.OTS3Shell?.pinWidget?.(kind)) return;
  toast("这个桌面不能从软件里加。长按桌面空白的地方，点“小组件”，找到 TSnow", { stay: 7000 });
}

function openMusicSite() {
  const url = h("input", { class: "text-input", type: "url", value: S.state.settings.musicUrl, placeholder: "https://", "aria-label": "点歌站网址" });
  const { musicPage } = S.state.settings;
  openDialog({ title: "点歌站", width: 460, sheet: true, body: [url, hint("留空就不显示“点歌”。"),
    group("点歌页", segmented([{ value: "own", text: "原生" }, { value: "site", text: "网站" }], musicPage, (page) => save({ musicPage: page }), "用哪一种点歌页面"), hint("两种用的是同一个队列。点歌页右上角的 ⋮ 里也能换。")),
    android() ? group("不打开软件也能看", card(
      line({ text: "锁屏和通知栏", sub: "封面、歌词、切歌，包括小组件", right: toggle(S.state.settings.songControls, "在锁屏和通知栏显示正在放的歌", (songControls) => save({ songControls })) }),
      ...WIDGETS.map(([kind, text, sub]) => line({ text, sub, right: h("button", { class: "allowed no", type: "button", onclick: () => pin(kind) }, "放到桌面") })))) : null], ok: { text: "保存", run: () => api("/api/music-url", { url: url.value.trim() }) } });
}

function openHistory() {
  const clear = (text, what, run) => line({ text, danger: true, onclick: async () => {
    if (await ask({ title: `${text}？`, text: `这台设备上存的${what}都会删掉，不能恢复。`, ok: "清空", danger: true })) attempt(run, "清空了")();
  } });
  openDialog({
    title: "聊天记录", width: 460, sheet: true,
    body: [card(line({ text: "保存聊天记录", sub: "频道和私聊都只存在这台设备上，每处留最近 500 条", right: toggle(S.state.settings.saveChats, "保存聊天记录", (on) => save({ saveChats: on })) })),
      online() ? card(clear("清空这个服务器的频道聊天", "频道聊天", () => api("/api/chat/clear", {})), clear("清空这个服务器的私聊", "私聊", () => act("chat-clear"))) : hint("要清空，先连上那个服务器。")],
  });
}

function openIdentity() {
  const uid = S.state.self?.uid;
  const importer = async () => {
    const box = h("textarea", { class: "text-input", rows: 3, placeholder: "粘贴以前备份的身份", "aria-label": "身份" });
    const file = h("input", { type: "file", accept: ".txt,text/plain", hidden: true, onchange: async () => { if (file.files[0]) box.value = (await file.files[0].text()).trim(); } });
    const profile = select("用在哪个服务器", S.state.profiles.map((p) => [p.id, p.name || p.address]), S.state.lastProfileId ?? S.state.profiles[0]?.id ?? "", () => {});
    openDialog({
      title: "导入身份", width: 460, sheet: true,
      body: [box, file, h("button", { class: "soft-btn", onclick: () => file.click() }, "从文件读取"), S.state.profiles.length ? card(line({ text: "用在", right: profile })) : null, hint("现在的身份不会删，还留在原来的文件里。下次连接这个服务器时换成新的。")],
      ok: { text: "导入", run: async () => { await api("/api/identity", { identity: box.value, profileID: profile.value }); toast("导入好了，重新连接后生效", { icon: "check:bold" }); } },
    });
  };
  const get = () => act("identity-export");
  openDialog({
    title: "身份备份", width: 480, sheet: true,
    body: [
      hint("服务器靠身份认出你，权限组也跟着它走。换电脑、换手机前先备份。谁拿到它，谁就能冒充你。"),
      uid ? group("你的唯一标识", card(h("p", { class: "code selectable" }, uid))) : null,
      card(
        line({ left: ic("copy", 24), text: "复制身份", onclick: attempt(async () => toast(await copyText((await get()).identity) ? "复制好了，存到安全的地方" : "复制不了")) }),
        android() ? null : line({ left: ic("download-simple", 24), text: "存成文件", onclick: attempt(async () => {
          const { identity } = await get();
          const a = h("a", { href: URL.createObjectURL(new Blob([`${identity}\n`], { type: "text/plain" })), download: "ts3-identity.txt" });
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
        }) }),
        line({ left: ic("upload-simple", 24), text: "导入身份", more: true, onclick: importer })),
    ],
  });
}

const took = (t) => (t ? `${t.usual} ms（最长 ${t.longest}）` : "还没有");

const WHY = { net: "声音晚到", app: "手机忙不过来" };
const WHERE = { front: "开着", back: "在后台", dark: "熄屏" };

const STATS = [
  ["发送用的编解码器", (st) => st.codec ?? "?"],
  ["编码码率", (st) => `${st.bitrateKbps ?? "?"} kbps，实际 ${st.txKbps ?? 0}`],
  ["发送", (st) => `${st.txFrames} 帧，${st.txBytes} 字节，静音跳过 ${st.vadSkipped}`],
  ["接收 / 解码", (st) => `${st.rxFrames} / ${st.rxDecoded} 帧`],
  ["丢失 / 恢复 / 补偿 / 拉伸", (st) => `${st.rxLost ?? 0} / ${st.rxRecovered ?? 0} / ${st.rxConcealed ?? 0} / ${st.rxStretched ?? 0}`],
  ["迟到 / 重复 / 乱序", (st) => `${st.rxLate ?? 0} / ${st.rxDuplicate ?? 0} / ${st.rxReordered ?? 0}`],
  ["抖动 / 缓冲", (st) => `${st.jitterMs ?? 0} / ${st.bufferMs ?? 0} ms，目标 ${st.targetBufferMs ?? 0} ms`],
  ["卡顿：断流 / 丢弃 / 追赶", (st) => `${st.rxUnderruns ?? 0} / ${st.rxOverflowDropped ?? 0} / ${st.rxAccelerated ?? 0}`],
  ["断流的原因：声音晚到 / 对方停了", (st) => `${st.rxHeld ?? 0} / ${st.rxEnded ?? 0}`],
  ["跳过停顿 / 防破音", (st) => `${st.rxSkipped ?? 0} / ${st.rxTurnedDown ?? 0} 帧`],
  ["编码一帧", (st) => took(st.encodeMs)],
  ["解码一帧", (st) => took(st.decodeMs)],
  ["软件自己卡住", (st) => (st.appStalls ? `${st.appStalls} 次，最长 ${st.appLongestStallMs} ms` : "没有")],
  ["错误", (st) => `发送 ${st.txErrors}，解码 ${st.rxErrors}，设备 ${st.backendErrors}${st.rxLastDecodeError ? `；${st.rxLastDecodeError}` : ""}`],
];

export function openDiagnostics() {
  const stats = h("section", { class: "card wrap-values" });
  const breaks = h("section", { class: "card wrap-values" });
  const logs = h("div", { class: "logs selectable" });
  const phone = phoneState();
  let shown = 0;
  openDialog({
    title: "诊断和日志", width: 620, height: 680, cls: "tall",
    body: [group("最近的卡顿", breaks), group("语音统计", stats), phone ? group("手机", h("p", { class: "phone-facts selectable" }, JSON.stringify(phone))) : null, group("日志", logs)],
    foot: h("button", { class: "pill", onclick: () => api("/api/logs/clear", {}).catch(fail) }, "清空日志"),
    onClose: follow(() => {
      const st = S.state.voice.stats;
      const rows = st ? STATS.map(([text, fmt]) => [text, fmt(st)]) : [];
      const na = S.state.nativeAudio;
      const ba = S.state.browserAudio;
      if (st && na) rows.push(["播放", na.playing ? `安卓原生，缓冲 ${na.bufferedMs} ms，目标 ${na.wantedMs ?? "?"} ms，断流 ${na.underruns}，丢弃 ${na.overflowDrops}，设备断流 ${na.deviceUnderruns}` : "网页"]);
      else if (st && ba && !ffmpeg()) rows.push(["播放缓冲", `${ba.playbackBufferedMs ?? 0} ms，输出延迟 ${ba.outputLatencyMs ?? "?"} ms，断流 ${ba.playbackUnderruns ?? 0}，丢弃 ${ba.playbackOverflowDrops ?? 0}`]);
      stats.replaceChildren(...(rows.length ? rows.map(([text, value]) => line({ text, value })) : [h("p", { class: "empty" }, "语音没开")]));
      breaks.replaceChildren(...(st?.breaks?.length
        ? st.breaks.slice(0, 8).map((b) => line({ text: `${clockSeconds(b.at)}，${(b.ms / 1000).toFixed(1)} 秒`, value: [WHY[b.why], WHERE[b.where]].filter(Boolean).join("，") }))
        : [h("p", { class: "empty" }, "还没有卡过")]));
      const list = S.state.logs ?? [];
      const id = list.at(-1)?.id ?? -1;
      if (id === shown && logs.children.length === list.length) return;
      shown = id;
      const stick = logs.scrollHeight - logs.scrollTop - logs.clientHeight < 40;
      logs.replaceChildren(...list.map((l) => h("p", { class: l.kind }, h("time", {}, clockSeconds(l.ts)), l.text)));
      if (stick) logs.scrollTop = logs.scrollHeight;
    }),
  });
}

/** After connecting: whether the phone will let messages through. */
export const checkPhone = () => remindPhone(openAlerts);
