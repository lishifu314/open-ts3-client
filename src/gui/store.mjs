import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_BITRATE_KBPS,
  DEFAULT_CAPTURE_PROCESSING,
  DEFAULT_VAD_THRESHOLD,
  DEFAULT_VOICE_QUALITY,
  DEFAULT_VOLUME,
  bitrateForQuality,
  normalizeBitrate,
  normalizeCaptureProcessing,
  normalizeVadThreshold,
  normalizeVoiceQuality,
  normalizeVolume,
} from "../audio.mjs";
import { FOLLOW_CHANNEL } from "../channel-codec.mjs";
import { DEFAULT_BROWSER_PROCESSING, normalizeBrowserProcessing } from "./audio-bridge.mjs";

/** "browser": renderer getUserMedia/WebAudio (GUI default). "ffmpeg": ffmpeg + ffplay. */
export const AUDIO_BACKENDS = Object.freeze(["browser", "ffmpeg"]);
export const DEFAULT_AUDIO_BACKEND = "browser";

/** "voice": when the level is above the threshold. "always". "ptt": while a key or button is held. */
export const TRANSMIT_MODES = Object.freeze(["voice", "always", "ptt"]);

/**
 * Defaults for a build of your own, not part of the repository: a file
 * `defaults.local.json` next to package.json, as { "musicUrl": "https://…" }.
 */
function localDefaults() {
  try { return JSON.parse(fs.readFileSync(new URL("../../defaults.local.json", import.meta.url), "utf8")) ?? {}; } catch { return {}; }
}

/** Song-request site shown on the 点歌 page; an empty URL hides the page. */
export const DEFAULT_MUSIC_URL = (() => { try { return normalizeMusicUrl(localDefaults().musicUrl); } catch { return ""; } })();

/** For the screen share: reachable from mainland China and from elsewhere. */
export const DEFAULT_STUN_SERVERS = Object.freeze(["stun.miwifi.com:3478", "stun.hitv.com:3478", "turn.teamspeak.com:3478", "stun.cloudflare.com:3478"]);
const OLD_STUN_SERVERS = "stun.miwifi.com:3478,stun.hitv.com:3478,stun.cloudflare.com:3478"; // the default of 0.4.0, kept in its config files

/** Settings shared by every saved server profile. */
export const DEFAULT_APP_SETTINGS = Object.freeze({
  mic: true,
  playback: true,
  inputDevice: "",
  inputFormat: "",
  vadThreshold: DEFAULT_VAD_THRESHOLD,
  voiceQuality: FOLLOW_CHANNEL,
  settingsVersion: 2, // 1, before 0.4.2, had no voice quality that follows the channel
  bitrateKbps: DEFAULT_BITRATE_KBPS,
  volume: DEFAULT_VOLUME,
  autoVoice: true,
  autoReconnect: true,
  autoConnect: true, // open the program: back to the last server and channel
  audioBackend: DEFAULT_AUDIO_BACKEND,
  browserProcessing: DEFAULT_BROWSER_PROCESSING,
  captureProcessing: DEFAULT_CAPTURE_PROCESSING,
  browserInputDeviceId: "",
  browserOutputDeviceId: "",
  musicUrl: DEFAULT_MUSIC_URL,
  songControls: true, // the song on the lock screen, in the notifications and on the widgets
  musicPage: "own", // the 点歌 page: our "own", or the "site" itself
  transmitMode: "voice",
  saveChats: true,
  pttKey: "",
  muteKey: "",
  globalMuteKey: "",
  snow: 46,
  snowColor: "", // "#rrggbb"; "" is the built-in colour, as for the two below
  backColor: "",
  accentColor: "",
  snowfall: false,
  uiScale: 100, // percent
  sounds: true,
  soundVolume: 40,
  notify: true,
  channelNotices: "", // what others write in the channel: "all" | "mine", only what is for us | "" as fits the device
  showPictures: true,
  overlay: "off",
  overlayCorner: "tl",
  closeToTray: false,
  soundGain: 80, // percent, how loud the sounds of the board go out
  soundKeys: {}, // "mine/sound-….opus" -> "Ctrl+1": keys that also work in games
  stickerMotion: "loop", // the drawn stickers: "loop" | "once" | "off"
  steady: true, // phones: plays silence in the background, so that the phone does not stop the app
  duckSongs: false, // a song gets quieter while somebody talks
  headsetMute: true, // phones: stop listening when the headphones come off, go on when they are back
  look: "ice", // what the panels are made of: "ice" | "plain", which costs less
  updates: true, // look for a new version now and then
  shareQuality: "clear",
  stunServers: DEFAULT_STUN_SERVERS,
  turnServer: "", // host:port of a relay, for two networks that cannot reach each other
  turnUser: "",
  turnPassword: "",
});

/** Small window over games: nobody, whoever talks, or the whole channel. */
export const OVERLAY_MODES = Object.freeze(["off", "talking", "all"]);
export const OVERLAY_CORNERS = Object.freeze(["tl", "tr", "bl", "br"]);
export const SHARE_QUALITIES = Object.freeze(["smooth", "clear", "game"]);

const isColor = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
const color = (v) => (isColor(v) ? v.toLowerCase() : "");
const bool = (v, fallback) => (typeof v === "boolean" ? v : fallback);
const within = (v, min, max, fallback) => (Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback);

/** Host and port of STUN servers, which tell a computer its address on the internet. */
export function normalizeStunServers(raw) {
  if (!Array.isArray(raw) || raw.join() === OLD_STUN_SERVERS) return [...DEFAULT_STUN_SERVERS];
  return [...new Set(raw.map(hostAndPort).filter(Boolean))].slice(0, 5);
}

/** "host", "host:port" or "[ipv6]:port", also with stun: or turn: before it. "" for anything else. */
function hostAndPort(raw) {
  const value = String(raw ?? "").trim().toLowerCase().replace(/^(?:stun|turn)s?:/, "").replace(/\?.*$/, "");
  return /^(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::\d{1,5})?$/.test(value) ? value : "";
}

const MAX_CONTACTS = 2000;
const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** What this computer remembers about a person. Null when there is nothing worth keeping. */
export function normalizeContact(raw) {
  if (!isPlainObject(raw)) return null;
  const volume = Number(raw.volume ?? 100);
  const contact = {
    name: cleanString(raw.name, 80),
    note: cleanString(raw.note, 40), // what we call this one
    friend: Boolean(raw.friend),
    muted: Boolean(raw.muted),
    quiet: Boolean(raw.quiet), // what this one writes makes no banner and no sound
    pinned: Boolean(raw.pinned), // on top of the private chats
    volume: Number.isFinite(volume) ? Math.min(200, Math.max(0, Math.round(volume))) : 100,
  };
  return contact.note || contact.friend || contact.muted || contact.quiet || contact.pinned || contact.volume !== 100 ? contact : null;
}

/** Our way into the song-request site: the cookie that the password bought, and which bot it is. */
export function normalizeSongSite(raw) {
  if (!isPlainObject(raw) || !/^https?:\/\/[^/\s]{1,200}$/.test(raw.origin ?? "")) return null;
  const cookies = Object.fromEntries(Object.entries(isPlainObject(raw.cookies) ? raw.cookies : {}).filter(([k, v]) => /^[\w.-]{1,60}$/.test(k) && typeof v === "string" && /^[^\s;,]{1,2000}$/.test(v)).slice(0, 10));
  return { origin: raw.origin, cookies, bot: /^[0-9a-f-]{36}$/.test(raw.bot ?? "") ? raw.bot : "" };
}

function normalizeContacts(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [uid, value] of Object.entries(raw).slice(0, MAX_CONTACTS)) {
    const contact = /^[A-Za-z0-9+/=]{8,64}$/.test(uid) ? normalizeContact(value) : null;
    if (contact) out[uid] = contact;
  }
  return out;
}

const isIcon = (v) => typeof v === "string" && /^[a-z0-9-]{1,40}:[a-z]{2,10}$/.test(v);

/** { server address: { channel id: "icon:colour" } } */
function normalizeChannelIcons(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const [server, icons] of Object.entries(raw).slice(0, 200)) {
    if (!isPlainObject(icons)) continue;
    const kept = Object.entries(icons).filter(([id, icon]) => /^\d{1,20}$/.test(id) && isIcon(icon)).slice(0, 1000);
    if (kept.length) out[server.slice(0, 300)] = Object.fromEntries(kept);
  }
  return out;
}

export function defaultConfigFile() {
  return path.join(os.homedir(), ".open-ts3-client", "gui-config.json");
}

function cleanString(value, maxLength = 300) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, maxLength);
}

/** Only https: the Android app blocks cleartext, and the site has a login. */
export function normalizeMusicUrl(input) {
  const value = cleanString(input, 500);
  if (!value) return "";
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/]+:\d+(\/|$)/.test(value) ? value : `https://${value}`);
  } catch {
    throw new Error("点歌站网址不正确");
  }
  if (url.protocol !== "https:" || !url.hostname) throw new Error("点歌站网址需要以 https:// 开头");
  if (url.username || url.password) throw new Error("点歌站网址里不能带用户名或密码");
  return url.href;
}

/**
 * Normalize a profile received from the UI or loaded from disk. Passwords are
 * kept in the local config because saved servers need them to reconnect; they
 * are never logged.
 */
export function normalizeProfile(input = {}, { createId = true } = {}) {
  const profile = {
    id: cleanString(input.id, 80) || (createId ? randomUUID() : ""),
    name: cleanString(input.name, 80),
    address: cleanString(input.address, 300),
    nickname: cleanString(input.nickname, 80),
    serverPassword: String(input.serverPassword ?? "").slice(0, 300),
    defaultChannel: cleanString(input.defaultChannel, 100),
    channelPassword: String(input.channelPassword ?? "").slice(0, 300),
    identityFile: cleanString(input.identityFile, 500),
  };
  if (!profile.name) profile.name = profile.address ? `${profile.nickname || "TS3"} @ ${profile.address}` : "";
  return profile;
}

export function normalizeAppSettings(input = {}) {
  const raw = input && typeof input === "object" ? input : {};
  const defaults = DEFAULT_APP_SETTINGS;
  const normalized = {
    mic: typeof raw.mic === "boolean" ? raw.mic : defaults.mic,
    playback: typeof raw.playback === "boolean" ? raw.playback : defaults.playback,
    inputDevice: cleanString(raw.inputDevice, 300),
    inputFormat: cleanString(raw.inputFormat, 40),
    autoVoice: typeof raw.autoVoice === "boolean" ? raw.autoVoice : defaults.autoVoice,
    autoConnect: bool(raw.autoConnect, defaults.autoConnect),
    autoReconnect: typeof raw.autoReconnect === "boolean" ? raw.autoReconnect : defaults.autoReconnect,
    audioBackend: AUDIO_BACKENDS.includes(raw.audioBackend) ? raw.audioBackend : defaults.audioBackend,
    browserProcessing: normalizeBrowserProcessing(raw.browserProcessing),
    captureProcessing: normalizeCaptureProcessing(raw.captureProcessing),
    browserInputDeviceId: cleanString(raw.browserInputDeviceId, 300),
    browserOutputDeviceId: cleanString(raw.browserOutputDeviceId, 300),
    transmitMode: TRANSMIT_MODES.includes(raw.transmitMode) ? raw.transmitMode : defaults.transmitMode,
    saveChats: typeof raw.saveChats === "boolean" ? raw.saveChats : defaults.saveChats,
    pttKey: cleanString(raw.pttKey, 40),
    muteKey: cleanString(raw.muteKey, 40),
    globalMuteKey: cleanString(raw.globalMuteKey, 60),
    snow: Number.isFinite(raw.snow) ? Math.min(100, Math.max(0, Math.round(raw.snow))) : defaults.snow, // wallpaper strength, 0 is off
    snowColor: color(raw.snowColor),
    backColor: color(raw.backColor),
    accentColor: color(raw.accentColor),
    snowfall: bool(raw.snowfall, defaults.snowfall),
    uiScale: within(raw.uiScale, 80, 140, defaults.uiScale),
    sounds: bool(raw.sounds, defaults.sounds),
    soundVolume: within(raw.soundVolume, 0, 100, defaults.soundVolume),
    notify: bool(raw.notify, defaults.notify),
    channelNotices: ["all", "mine"].includes(raw.channelNotices) ? raw.channelNotices : defaults.channelNotices,
    showPictures: bool(raw.showPictures, defaults.showPictures),
    overlay: OVERLAY_MODES.includes(raw.overlay) ? raw.overlay : defaults.overlay,
    overlayCorner: OVERLAY_CORNERS.includes(raw.overlayCorner) ? raw.overlayCorner : defaults.overlayCorner,
    closeToTray: bool(raw.closeToTray, defaults.closeToTray),
    soundGain: within(raw.soundGain, 0, 100, defaults.soundGain),
    soundKeys: Object.fromEntries(Object.entries(raw.soundKeys && typeof raw.soundKeys === "object" && !Array.isArray(raw.soundKeys) ? raw.soundKeys : {})
      .filter(([id, key]) => /^(built-in|mine|server)\/[^/\\]{1,200}$/.test(id) && typeof key === "string" && key).slice(0, 60).map(([id, key]) => [id, key.slice(0, 60)])),
    stickerMotion: ["once", "off"].includes(raw.stickerMotion) ? raw.stickerMotion : defaults.stickerMotion,
    steady: bool(raw.steady, defaults.steady),
    songControls: bool(raw.songControls, defaults.songControls),
    musicPage: raw.musicPage === "site" ? "site" : defaults.musicPage,
    look: raw.look === "plain" ? "plain" : defaults.look,
    duckSongs: bool(raw.duckSongs, defaults.duckSongs),
    headsetMute: bool(raw.headsetMute, defaults.headsetMute),
    updates: bool(raw.updates, defaults.updates),
    shareQuality: SHARE_QUALITIES.includes(raw.shareQuality) ? raw.shareQuality : defaults.shareQuality,
    stunServers: normalizeStunServers(raw.stunServers),
    turnServer: hostAndPort(raw.turnServer),
    turnUser: cleanString(raw.turnUser, 200),
    turnPassword: cleanString(raw.turnPassword, 200),
  };
  try {
    normalized.musicUrl = normalizeMusicUrl(raw.musicUrl ?? defaults.musicUrl);
  } catch {
    normalized.musicUrl = defaults.musicUrl;
  }
  try {
    normalized.vadThreshold = normalizeVadThreshold(raw.vadThreshold ?? defaults.vadThreshold);
  } catch {
    normalized.vadThreshold = defaults.vadThreshold;
  }
  // Configs from before presets existed carry only bitrateKbps: keep that
  // bitrate as "custom" unless it was the old 32 kbps default, which moves to
  // the new default.
  const legacy = raw.voiceQuality === undefined && raw.bitrateKbps !== undefined;
  if (legacy) {
    normalized.voiceQuality = Number(raw.bitrateKbps) === 32 ? defaults.voiceQuality : "custom";
  } else if (raw.voiceQuality === FOLLOW_CHANNEL || (raw.voiceQuality === DEFAULT_VOICE_QUALITY && raw.settingsVersion !== 2)) {
    // "standard" was the default until 0.4.1; following the channel is never less than it.
    normalized.voiceQuality = FOLLOW_CHANNEL;
  } else {
    normalized.voiceQuality = normalizeVoiceQuality(raw.voiceQuality, defaults.voiceQuality);
  }
  let custom;
  try {
    custom = normalizeBitrate(raw.bitrateKbps ?? defaults.bitrateKbps);
  } catch {
    custom = defaults.bitrateKbps;
  }
  normalized.settingsVersion = 2;
  normalized.bitrateKbps = bitrateForQuality(normalized.voiceQuality, custom);
  try {
    normalized.volume = normalizeVolume(raw.volume ?? defaults.volume);
  } catch {
    normalized.volume = defaults.volume;
  }
  return normalized;
}

const EMPTY = () => ({ version: 1, profiles: [], settings: { ...DEFAULT_APP_SETTINGS }, lastProfileId: null, last: normalizeLast(null), contacts: {}, channelIcons: {}, songSite: null });

/** Where we were and how, to be there again after the next start. */
function normalizeLast(raw) {
  const id = Number(raw?.channelID);
  return {
    profileID: cleanString(raw?.profileID, 80), channelID: Number.isInteger(id) && id > 0 ? id : 0, channel: cleanString(raw?.channel, 100), password: cleanString(raw?.password, 200),
    voice: typeof raw?.voice === "boolean" ? raw.voice : null, muted: raw?.muted === true, deaf: raw?.deaf === true,
  };
}

/**
 * Small synchronous JSON store for saved servers and audio settings. Writes are
 * atomic (temp file + rename) so a crash cannot leave a half-written config.
 */
export class AppStore {
  constructor(file = defaultConfigFile()) {
    this.file = file;
    this.data = EMPTY();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const rawProfiles = Array.isArray(parsed?.profiles) ? parsed.profiles : [];
      const seen = new Set();
      const profiles = [];
      for (const item of rawProfiles) {
        const profile = normalizeProfile(item);
        if (!profile.id || seen.has(profile.id) || !profile.address) continue;
        seen.add(profile.id);
        profiles.push(profile);
      }
      this.data = {
        version: 1,
        profiles,
        settings: normalizeAppSettings(parsed?.settings),
        lastProfileId: typeof parsed?.lastProfileId === "string" ? parsed.lastProfileId : null,
        last: normalizeLast(parsed?.last),
        contacts: normalizeContacts(parsed?.contacts),
        channelIcons: normalizeChannelIcons(parsed?.channelIcons),
        songSite: normalizeSongSite(parsed?.songSite),
      };
    } catch (error) {
      if (error?.code !== "ENOENT") {
        // A corrupt config should not prevent the client from starting. Keep a
        // backup for manual recovery and continue with defaults.
        try {
          fs.copyFileSync(this.file, `${this.file}.corrupt-${Date.now()}`);
        } catch { /* nothing else to preserve */ }
      }
      this.data = EMPTY();
    }
    return this.data;
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, `${JSON.stringify(this.data, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temp, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* Windows does not map POSIX modes */ }
  }

  /** Part of `last`; writes the file only when it changes something. */
  remember(patch) {
    const next = normalizeLast({ ...this.data.last, ...patch });
    if (JSON.stringify(next) === JSON.stringify(this.data.last)) return;
    this.data.last = next;
    this.save();
  }

  upsertProfile(profile) {
    const normalized = normalizeProfile(profile);
    const index = this.data.profiles.findIndex((item) => item.id === normalized.id);
    if (index >= 0) this.data.profiles[index] = normalized;
    else this.data.profiles.push(normalized);
    this.data.lastProfileId = normalized.id;
    this.save();
    return normalized;
  }

  removeProfile(id) {
    const before = this.data.profiles.length;
    this.data.profiles = this.data.profiles.filter((item) => item.id !== id);
    if (this.data.lastProfileId === id) this.data.lastProfileId = this.data.profiles[0]?.id ?? null;
    if (this.data.profiles.length !== before) this.save();
    return this.data.profiles.length !== before;
  }

  setSongSite(value) {
    this.data.songSite = normalizeSongSite(value);
    this.save();
  }

  updateContact(uid, patch) {
    if (!/^[A-Za-z0-9+/=]{8,64}$/.test(uid)) throw new Error("成员标识不正确");
    const next = { ...(this.data.contacts[uid] ?? {}) };
    for (const key of ["name", "note", "friend", "muted", "quiet", "pinned", "volume"]) if (patch[key] !== undefined) next[key] = patch[key];
    const contact = normalizeContact(next);
    const { [uid]: _old, ...others } = this.data.contacts;
    this.data.contacts = contact ? { ...others, [uid]: contact } : others;
    this.save();
  }

  setChannelIcon(server, channelID, icon) {
    if (icon && !isIcon(icon)) throw new Error("频道图标不正确");
    const { [channelID]: _old, ...others } = this.data.channelIcons[server] ?? {};
    this.data.channelIcons = { ...this.data.channelIcons, [server]: icon ? { ...others, [channelID]: icon } : others };
    this.save();
  }

  updateSettings(settings) {
    this.data.settings = normalizeAppSettings({ ...this.data.settings, ...settings });
    this.save();
    return this.data.settings;
  }
}

export function normalizeServerAddress(input) {
  let value = cleanString(input, 300);
  if (!value) return "";
  value = value.replace(/^teamspeak:\/\//i, "").replace(/^ts3:\/\//i, "");
  value = value.replace(/\/+$/, "");
  if (value.startsWith("[")) {
    if (/^\[[^\]]+\]$/.test(value)) return `${value}:9987`;
    return value;
  }
  const colons = (value.match(/:/g) ?? []).length;
  if (colons === 0) return `${value}:9987`;
  return value;
}
