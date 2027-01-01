import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getOwnPermissions, moveClient, permissionByName, updateClient } from "@honeybbq/teamspeak";
import { muteClients, parseIdentity, subscribeAllChannels } from "@honeybbq/teamspeak/client";
import { loadOrCreateIdentity } from "../identity.mjs";
import {
  VOICE_QUALITY_PRESETS,
  bitrateForQuality,
  listAudioInputs,
  normalizeBitrate,
  normalizeCaptureProcessing,
  normalizeVadThreshold,
  normalizeVoiceQuality,
  normalizeVolume,
} from "../audio.mjs";
import { BrowserAudioBridge, normalizeBrowserProcessing } from "./audio-bridge.mjs";
import {
  connectTs3Client,
  createTs3Client,
  fetchSnapshot,
  safeDisplay,
  sendChannelMessage,
} from "../ts3-client.mjs";
import { FOLLOW_CHANNEL, channelCodec, sendingFor } from "../channel-codec.mjs";
import { startVoiceSession } from "../voice-client.mjs";
import {
  AUDIO_BACKENDS,
  AppStore,
  TRANSMIT_MODES,
  normalizeAppSettings,
  normalizeMusicUrl,
  normalizeProfile,
  normalizeServerAddress,
} from "./store.mjs";
import { ChannelLog, ChatStore, isAvatarHash } from "./chat-store.mjs";
import { SongSite } from "./song-site.mjs";
import { imageType, putAvatar, takeAvatar } from "./file-store.mjs";
import { Pictures } from "./pictures.mjs";
import { Videos } from "./videos.mjs";
import { ScreenShare } from "./screen-share.mjs";
import { Player, SoundBox } from "./sounds.mjs";
import { StickerBox } from "./stickers.mjs";
import { ACTIONS, OWN_PERMISSIONS, REGULAR_GROUP } from "./ts3-actions.mjs";
import { explainError, isRefusal } from "./ts3-errors.mjs";
import { Updates } from "./updates.mjs";
import { Alerts } from "./alerts.mjs";
import { NowPlaying } from "./now-playing.mjs";
import { OUR_MARK } from "./client-words.mjs";
import { SideNotes } from "./side-notes.mjs";

const MAX_LOGS = 200;
const MAX_NOTICES = 30;
const SPEAKING_TTL_MS = 900;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const MAX_CACHED_AVATARS = 200;
/** A phone may still be looking for a network when the program opens. */
const RESUME_WAITS_MS = [0, 2_000, 5_000, 10_000, 20_000, 30_000, 60_000];

/** Parts of the state that are large and change rarely; see getState(). */
export const STATE_SECTIONS = Object.freeze(["chat", "logs", "conversations", "groups", "songs", "update"]);

function emptySnapshot() {
  return { channels: [], clients: [], source: "none", limitations: [] };
}

function codecOf(channel) {
  const { music, quality } = channelCodec(channel);
  return { music, quality };
}

function errorText(error, maxLength = 500) {
  return safeDisplay(error?.message ?? error, maxLength);
}

/** Like safeDisplay, but a message keeps its line breaks. */
function messageText(value, maxLength = 4000) {
  const lines = String(value ?? "").replace(/\r\n?/g, "\n").split("\n").map((line) => safeDisplay(line, maxLength));
  const clean = lines.join("\n").trim();
  return clean.length <= maxLength ? clean : `${clean.slice(0, maxLength - 1)}…`;
}

function booleanField(payload, key, target) {
  if (Object.hasOwn(payload, key)) {
    if (typeof payload[key] !== "boolean") throw new Error(`参数 ${key} 需要布尔值`);
    target[key] = payload[key];
  }
}

function stringField(payload, key, target, maxLength) {
  if (Object.hasOwn(payload, key)) {
    target[key] = safeDisplay(payload[key] ?? "", maxLength);
  }
}

/** Resolve the GUI identity path, including the blank-field default and `~`. */
export function resolveIdentityFile(value, home = os.homedir()) {
  const raw = String(value ?? "").trim();
  if (!raw) return path.join(home, ".open-ts3-client", "identity.txt");
  if (raw === "~") return home;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return path.join(home, ...raw.slice(2).split(/[\\/]+/).filter(Boolean));
  return path.resolve(raw);
}

/**
 * Application controller shared by the local HTTP server, the CLI web launcher
 * and Electron. It owns every connection/voice resource and exposes a plain JSON
 * state snapshot to the UI.
 */
export class GuiController {
  constructor({
    store = new AppStore(),
    platform = process.platform,
    appVersion = "0.1.0",
    connectTimeoutMs = 15_000,
    loadAudio = true,
    audioLister = listAudioInputs,
    audioBridge = null,
    nativePlayback = null,
  } = {}) {
    store.load();
    this.store = store;
    this.appVersion = appVersion;
    this.platform = platform;
    this.connectTimeoutMs = connectTimeoutMs;
    this.audioLister = audioLister;

    this.settings = normalizeAppSettings(store.data.settings);
    this.profiles = store.data.profiles.map((profile) => ({ ...profile }));
    this.lastProfileId = store.data.lastProfileId;

    this.phase = "disconnected";
    this.error = null;
    this.activeProfile = null;
    this.client = null;
    this.unsubs = [];
    this.generation = 0;
    this.snapshot = emptySnapshot();
    this.snapshotSource = "none";
    this.voice = null;
    this.voiceStarting = false;
    this.voiceError = null;
    this.voiceOp = Promise.resolve();
    this.inputMuted = false;
    this.outputMuted = false;
    this.headphonesOut = false; // not listening because they came off
    this.speaking = new Map();
    this.logs = [];
    this.logSeq = 0;
    this.revisions = Object.fromEntries(STATE_SECTIONS.map((name) => [name, 1]));
    this.derivedKeys = {};
    this.privateChats = new ChatStore();
    this.channelLog = new ChannelLog();
    this.chatChannel = 0; // whose log the page shows
    this.notices = []; // pokes, whispers and kicks that the UI shows once
    this.noticeSeq = 0;
    this.away = null; // { message } while away
    this.sideNotes = new SideNotes(this);
    this.sleepAt = 0; // when we go by ourselves, for those who fall asleep with the music
    this.sleepTimer = null;
    this.whisper = null; // { clientIDs, channelIDs } while whispering
    this.whispersIn = new Map();
    this.mutedClients = new Set();
    this.ownPermissions = null; // name -> value; null when the server does not tell
    this.permissionTimer = null;
    this.permissionTable = null;
    this.avatars = new Map(); // "uid hash" -> { type, data }
    this.avatarFailures = new Set(); // keys already in the log
    this.pictures = new Pictures(this._dataDir("pictures"));
    this.videos = new Videos(this._dataDir("videos"));
    this.stickers = new StickerBox(this._dataDir("stickers"));
    this.sounds = new SoundBox(this._dataDir("sounds"));
    this.player = new Player();
    this.lacksMicrophone = false; // muted only because no microphone could be opened
    this.sounding = null; // { key, ms, at } while a sound of the board goes out
    this.placed = new Map(); // file name -> where this server has the sticker
    this.songSite = new SongSite({
      saved: store.data.songSite,
      save: (songSite) => store.setSongSite(songSite),
      onChange: () => { this._touch("songs"); this._scheduleBroadcast(20); },
      names: () => this.snapshot.clients.map((c) => c.nickname ?? ""),
      me: () => this.client?.nickname || this.activeProfile?.nickname || "",
    });
    this.updates = new Updates({ platform, dir: this._dataDir("updates"), onChange: () => { this._touch("update"); this._scheduleBroadcast(20); } });
    this.updates.follow(this.settings.updates);
    this.songSite.open(this.settings.musicUrl);
    this.alerts = new Alerts(this);
    this.resuming = false; // on the way back to the last server after the start
    this.voiceWaits = false; // for the page, which has the microphone
    this.share = null; // ScreenShare of the current connection
    this.signalListeners = new Set();
    this.channelPasswords = new Map(); // channel id -> password that let us in
    this.homeChannel = 0; // where we are, to return there after a dropped connection
    this.listeners = new Set();
    this.playing = new NowPlaying(this);
    this.broadcastTimer = null;
    this.refreshTimer = null;
    this.lastStatsBroadcast = 0;

    this.audio = {
      platform,
      devices: [],
      note: "尚未加载录音设备。",
      loading: false,
      error: null,
    };

    this.audioBridge = audioBridge ?? new BrowserAudioBridge({
      onStatus: () => {
        this._scheduleBroadcast(40);
        if (this.voiceWaits && this.audioBridge.renderer.connected) { this.voiceWaits = false; this._startVoice(); }
      },
    });
    this.nativePlayback = nativePlayback; // Android: AudioTrack instead of WebAudio output
    if (nativePlayback) nativePlayback.onEvent = (event) => this._headphones(event);
    this._configureBridge();

    this.tickTimer = setInterval(() => this._tick(), 200);
    this.tickTimer.unref?.();

    if (loadAudio) {
      this.refreshAudio().catch(() => {});
    }
  }

  /* ------------------------------------------------------------------ */
  /* subscriptions and state                                             */
  /* ------------------------------------------------------------------ */

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Screen share messages for the page: each goes out once, right away. */
  onSignal(listener) {
    this.signalListeners.add(listener);
    return () => this.signalListeners.delete(listener);
  }

  _emitNow() {
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    for (const listener of this.listeners) {
      try { listener(this); } catch { /* UI listener failure */ }
    }
  }

  _scheduleBroadcast(delay = 50) {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      this._emitNow();
    }, delay);
    this.broadcastTimer.unref?.();
  }

  _tick() {
    const now = Date.now();
    let changed = false;
    for (const active of [this.speaking, this.whispersIn]) {
      for (const [clientID, expiresAt] of active) {
        if (expiresAt <= now) {
          active.delete(clientID);
          changed = true;
        }
      }
    }
    if (changed) this._scheduleBroadcast(0);
    if (this.voice && this.phase === "connected" && now - this.lastStatsBroadcast >= 1000) {
      this.lastStatsBroadcast = now;
      this._scheduleBroadcast(0);
    }
  }

  _syncProfiles() {
    this.profiles = this.store.data.profiles.map((profile) => ({ ...profile }));
    this.lastProfileId = this.store.data.lastProfileId;
  }

  _serverInfo() {
    const server = this.client?.view?.server;
    const port = /:(\d+)$/.exec(this.activeProfile?.address ?? "")?.[1];
    return {
      uid: this.client?.serverCapabilities?.serverUID ?? "",
      host: this.client?.remoteHost ?? "",
      port: Number(port) || 9987,
      name: server?.name || this.activeProfile?.address || "TeamSpeak 3",
      welcomeMessage: server?.welcomeMessage || "",
      hostMessage: server?.hostMessage || "",
      maxClients: Number.isFinite(server?.maxClients) ? server.maxClients : null,
    };
  }

  _voiceInfo() {
    const stats = this.voice ? this.voice.getStats() : null;
    return {
      active: Boolean(this.voice),
      starting: this.voiceStarting,
      error: this.voiceError,
      mode: this.voice?.mode ?? null,
      micEnabled: this.voice?.micEnabled ?? this.settings.mic,
      playbackEnabled: this.voice?.playbackEnabled ?? this.settings.playback,
      inputMuted: this.inputMuted,
      outputMuted: this.outputMuted,
      headphonesOut: this.headphonesOut,
      sound: this.sounding,
      captureDevice: stats?.captureDevice ?? null,
      playbackBufferedBytes: stats?.playbackBufferedBytes ?? 0,
      stats: stats ? { ...stats } : null,
    };
  }

  _touch(section) {
    this.revisions[section] += 1;
  }

  /** Bump sections that depend on the server view only when they really differ. */
  _touchDerived() {
    const peers = this.privateChats.peers;
    const online = this.snapshot.clients.filter((c) => peers.has(c.uid)).map((c) => `${c.uid} ${c.id} ${c.avatar ?? ""}`).sort();
    for (const [section, key] of [["conversations", online.join("|")], ["groups", JSON.stringify(this._groups())]]) {
      if (this.derivedKeys[section] === key) continue;
      this.derivedKeys[section] = key;
      this._touch(section);
    }
  }

  _groups() {
    const view = this.client?.view;
    const plain = (group) => ({
      id: Number(group.id),
      name: group.name,
      sortID: Number(group.sortID ?? 0),
      modifyPower: Number(group.modifyPower ?? 0),
      memberAddPower: Number(group.memberAddPower ?? 0),
      memberRemovePower: Number(group.memberRemovePower ?? 0),
    });
    const list = (groups) => [...(groups?.values?.() ?? [])].filter((g) => Number(g.type) === REGULAR_GROUP)
      .map(plain).sort((a, b) => a.sortID - b.sortID || a.id - b.id);
    return {
      server: list(view?.serverGroups),
      channel: list(view?.channelGroups),
      defaultServerGroup: Number(view?.server?.defaultServerGroup ?? 0),
      defaultChannelGroup: Number(view?.server?.defaultChannelGroup ?? 0),
    };
  }

  _conversations() {
    const online = new Map(this.snapshot.clients.filter((c) => c.uid).map((c) => [c.uid, c]));
    return this.privateChats.list().map((peer) => {
      const live = online.get(peer.uid);
      return { ...peer, clientID: live ? Number(live.id) : 0, avatar: live?.avatar ?? peer.avatar };
    });
  }

  /** The page shows the log of the channel we are in. While reconnecting we are in none: it stays with the last one. */
  _followChat() {
    const now = this.phase === "reconnecting" ? 0 : Number(this.client?.channelID ?? 0);
    if (!now || now === this.chatChannel) return;
    this.chatChannel = now;
    this._touch("chat");
  }

  _channelChat() {
    const { faces } = this.channelLog;
    return this.channelLog.messages(this.chatChannel).map((message) => ({ ...message, avatar: faces.get(message.uid) ?? "" }));
  }

  /**
   * The state as plain JSON. With `known`, the revisions a listener already has,
   * the large sections it is up to date with are left out: they would otherwise
   * be sent again with every change of who is talking.
   */
  getState(known = null) {
    this._followChat();
    const state = this._liveState();
    const sections = {
      chat: () => this._channelChat(),
      logs: () => this.logs.map((entry) => ({ ...entry })),
      conversations: () => this._conversations(),
      groups: () => this._groups(),
      songs: () => this.songSite.state(),
      update: () => this.updates.found,
    };
    for (const name of STATE_SECTIONS) {
      if (known && known[name] === this.revisions[name]) continue;
      state[name] = sections[name]();
      if (known) known[name] = this.revisions[name];
    }
    return state;
  }

  _liveState() {
    const client = this.client;
    const connectedOrReconnecting = this.phase === "connected" || this.phase === "reconnecting";
    const roundTrip = client?.roundTrip;
    return {
      app: {
        version: this.appVersion,
        platform: this.platform,
        dataFile: this.store.file,
      },
      phase: this.phase,
      connected: this.phase === "connected",
      reconnecting: this.phase === "reconnecting",
      resuming: this.resuming,
      error: this.error,
      address: this.activeProfile?.address ?? "",
      profile: this.activeProfile ? { ...this.activeProfile } : null,
      profiles: this.profiles.map((profile) => ({ ...profile })),
      self: client && connectedOrReconnecting
        ? {
            id: Number(client.clientID),
            nickname: this.activeProfile?.nickname ?? "",
            channelID: Number(client.channelID ?? 0),
            session: Number(client.session ?? 0),
            pingMs: roundTrip ? Math.round(roundTrip.meanMs * 10) / 10 : null,
            uid: client.uid ?? "",
            away: this.away ? { ...this.away } : null,
          }
        : null,
      typing: this.sideNotes.typists(),
      sleepAt: this.sleepAt,
      streams: this.share?.state() ?? { supported: false, list: [], mine: null, watching: [] },
      permissions: this.ownPermissions,
      whisper: this.whisper,
      whispersIn: [...this.whispersIn.keys()],
      notices: this.notices.map((notice) => ({ ...notice })),
      contacts: this.store.data.contacts,
      channelIcons: this.store.data.channelIcons[this._serverKey()] ?? {},
      server: this._serverInfo(),
      channels: this.snapshot.channels.map((channel) => ({
        id: Number(channel.id ?? 0),
        parentID: Number(channel.parentID ?? 0),
        name: channel.name,
        topic: channel.topic ?? "",
        order: Number(channel.order ?? 0),
        hasPassword: Boolean(channel.hasPassword),
        isDefault: Boolean(channel.isDefault),
        maxClients: channel.maxClients ?? -1,
        totalClients: channel.totalClients,
        neededTalkPower: channel.neededTalkPower ?? 0,
        ...codecOf(channel),
        isPermanent: Boolean(channel.isPermanent),
        isSemiPermanent: Boolean(channel.isSemiPermanent),
      })),
      clients: this.snapshot.clients.map((item) => ({
        id: Number(item.id ?? 0),
        nickname: item.nickname,
        type: Number(item.type ?? 0),
        channelID: Number(item.channelID ?? 0),
        databaseID: Number(item.databaseID ?? 0),
        isAway: Boolean(item.isAway),
        awayMessage: item.awayMessage ?? "",
        isRecording: Boolean(item.isRecording),
        isPrioritySpeaker: Boolean(item.isPrioritySpeaker),
        isChannelCommander: Boolean(item.isChannelCommander),
        isTalker: Boolean(item.isTalker),
        isInputMuted: Boolean(item.isInputMuted),
        isOutputMuted: Boolean(item.isOutputMuted),
        isOutputOnlyMuted: Boolean(item.isOutputOnlyMuted),
        hasInputHardware: Boolean(item.hasInputHardware),
        hasOutputHardware: Boolean(item.hasOutputHardware),
        talkPower: item.talkPower ?? 0,
        serverGroups: (item.serverGroups ?? []).map((groupId) => Number(groupId)),
        channelGroupID: Number(item.channelGroupID ?? 0),
        uid: item.uid ?? "",
        avatar: item.avatar ?? "",
        isRequestingTalk: Boolean(item.isRequestingTalk),
        isMuted: this.mutedClients.has(Number(item.id)),
      })),
      source: this.snapshot.source,
      limitations: [...this.snapshot.limitations],
      voice: this._voiceInfo(),
      settings: { ...this.settings },
      audio: { ...this.audio, devices: [...this.audio.devices] },
      browserAudio: this.audioBridge.getStatus(),
      nativeAudio: this.nativePlayback?.getStatus() ?? null,
      qualityPresets: Object.entries(VOICE_QUALITY_PRESETS).map(([id, preset]) => ({
        id,
        label: preset.label,
        bitrateKbps: preset.bitrateKbps,
      })),
      speaking: [...this.speaking.keys()],
      lastProfileId: this.lastProfileId,
    };
  }

  /* ------------------------------------------------------------------ */
  /* activity, chat                                                      */
  /* ------------------------------------------------------------------ */

  addLog(kind, text) {
    const entry = {
      id: ++this.logSeq,
      ts: Date.now(),
      kind,
      text: safeDisplay(text, 600),
    };
    this.logs.push(entry);
    if (this.logs.length > MAX_LOGS) this.logs.splice(0, this.logs.length - MAX_LOGS);
    this._touch("logs");
    this._scheduleBroadcast(25);
    return entry;
  }

  /** Into the log of the channel we are in. */
  _addMessage({ kind, from = "", uid = "", text, self = false }) {
    this._followChat();
    const channelID = this.chatChannel;
    const message = this.channelLog.add(channelID, this._channelName(channelID), {
      kind, from: safeDisplay(from, 80), uid, text: messageText(text), self,
    });
    this.channelLog.face(uid, this.snapshot.clients.find((item) => uid && item.uid === uid)?.avatar);
    this._touch("chat");
    this._scheduleBroadcast(20);
    return message;
  }

  /** Forget what was said in the channels of this server. */
  clearChat() {
    this.channelLog.clear();
    this._touch("chat");
    this._emitNow();
  }

  clearLogs() {
    this.logs = [];
    this._touch("logs");
    this._emitNow();
  }

  _channelName(channelID) {
    const channel = this.snapshot.channels.find((item) => Number(item.id) === Number(channelID));
    if (channel) return channel.name;
    const live = this.client?.view?.channel?.(Number(channelID));
    return live?.name ?? `#${channelID}`;
  }

  _clientName(clientID) {
    const record = this.snapshot.clients.find((item) => Number(item.id) === Number(clientID));
    if (record) return record.nickname;
    return this.client?.view?.client?.(Number(clientID))?.nickname ?? `客户端 ${clientID}`;
  }

  _handleTextMessage(client, event) {
    if (client !== this.client) return;
    const kind = event.targetMode === 1 ? "private" : event.targetMode === 2 ? "channel" : "server";
    const own = Number(event.invokerID) === Number(client.clientID);
    // The echo of what we sent: sendMessage() and the private chat add it themselves,
    // and it may arrive before the server's answer to the command.
    if (own && kind !== "server") return;
    const uid = event.invokerUID || this._clientUID(event.invokerID);
    if (kind === "private") {
      if (!uid) return;
      this.sideNotes.arrived(uid);
      this._addPrivate(uid, event.invokerName, { text: event.message });
      this.alerts.private(uid, safeDisplay(event.invokerName, 80), event.message);
      return;
    }
    this._addMessage({ kind, from: event.invokerName, uid, text: event.message });
    if (kind === "channel") this.alerts.channel(safeDisplay(event.invokerName, 80), uid, event.message);
  }

  _clientUID(clientID) {
    const same = (item) => Number(item.id) === Number(clientID);
    return this.snapshot.clients.find(same)?.uid ?? this.client?.view?.client?.(Number(clientID))?.uid ?? "";
  }

  /** The online client with this id or unique id, or null. */
  _onlineClient(clientID, uid) {
    const list = [...this.snapshot.clients, ...(this.client?.view?.clients?.values?.() ?? [])];
    const found = list.find((item) => clientID && Number(item.id) === Number(clientID) && (!uid || !item.uid || item.uid === uid))
      ?? (uid ? list.find((item) => item.uid === uid) : null);
    return found ? { id: Number(found.id), uid: found.uid ?? "", nickname: found.nickname } : null;
  }

  /* ------------------------------------------------------------------ */
  /* private chat, notices, contacts                                     */
  /* ------------------------------------------------------------------ */

  _addPrivate(uid, name, { text, self = false, kind = "text" }) {
    if (!uid) return;
    const message = this.privateChats.add(uid, safeDisplay(name, 80), { text: messageText(text), self, kind });
    const avatar = this.snapshot.clients.find((item) => item.uid === uid)?.avatar;
    if (isAvatarHash(avatar)) this.privateChats.open(uid).avatar = avatar;
    this._touch("conversations");
    this._scheduleBroadcast(20);
    return message;
  }

  readPrivate(uid) {
    if (this.privateChats.read(uid)) {
      this._touch("conversations");
      this._scheduleBroadcast(20);
    }
  }

  clearPrivate(uid) {
    this.privateChats.remove(uid);
    this._touch("conversations");
    this._emitNow();
  }

  _notice(kind, from, text, uid = "") {
    this.notices.push({ id: ++this.noticeSeq, ts: Date.now(), kind, from: safeDisplay(from, 80), text: messageText(text, 400), uid });
    if (this.notices.length > MAX_NOTICES) this.notices.splice(0, this.notices.length - MAX_NOTICES);
    this._scheduleBroadcast(20);
  }

  _dataDir(name) {
    return path.join(path.dirname(this.store.file), name);
  }

  _saveChats() {
    this.privateChats.save();
    this.channelLog.save();
  }

  _chatFiles(client) {
    const key = `${this._serverKey()}|${client.uid ?? ""}`;
    return { people: ChatStore.fileFor(this._dataDir("chats"), key), channels: ChannelLog.fileFor(this._dataDir("chats"), key) };
  }

  /** Nothing of the last server while the next one is being connected. */
  _closeChats() {
    this._saveChats();
    this.privateChats = new ChatStore();
    this.channelLog = new ChannelLog();
    this.chatChannel = 0;
    this._touch("chat");
    this._touch("conversations");
  }

  /** Only a connected client knows its unique id, which names the files. */
  _openChats(client) {
    // Said while we were connecting.
    const people = [...this.privateChats.peers.values()];
    const channels = [...this.channelLog.channels.values()];
    const files = this.settings.saveChats ? this._chatFiles(client) : {};
    this.privateChats = new ChatStore(files.people);
    this.channelLog = new ChannelLog(files.channels);
    for (const peer of people) for (const message of peer.messages) this.privateChats.add(peer.uid, peer.name, message);
    for (const channel of channels) for (const message of channel.messages) this.channelLog.add(channel.id, channel.name, message);
    this._touch("chat");
    this._touch("conversations");
  }

  /** Friend mark, own volume and local mute of one person, kept by unique id. */
  updateContact(uid, patch) {
    if (!uid) throw new Error("这个人没有唯一标识，不能保存设置");
    this.store.updateContact(uid, patch);
    this._applyContacts();
    this._emitNow();
  }

  setClientMuted(clientID, muted) {
    if (muted) this.mutedClients.add(clientID);
    else this.mutedClients.delete(clientID);
    const uid = this._clientUID(clientID);
    if (uid) this.store.updateContact(uid, { name: this._clientName(clientID), muted });
    this._emitNow();
  }

  /** Saved volumes and mutes apply to whoever is online now. */
  _applyContacts() {
    const contacts = this.store.data.contacts;
    const volumes = new Map();
    const mute = [];
    const ids = new Set();
    for (const item of this.snapshot.clients) {
      const clientID = Number(item.id);
      ids.add(clientID);
      const contact = item.uid ? contacts[item.uid] : null;
      if (contact && contact.volume !== 100) volumes.set(clientID, contact.volume / 100);
      if (contact?.muted && !this.mutedClients.has(clientID)) mute.push(clientID);
    }
    for (const clientID of this.mutedClients) if (!ids.has(clientID)) this.mutedClients.delete(clientID);
    this.voice?.setClientVolumes?.(volumes);
    const client = this.client;
    if (mute.length && client) {
      for (const clientID of mute) this.mutedClients.add(clientID);
      muteClients(client, mute).catch(() => { for (const clientID of mute) this.mutedClients.delete(clientID); });
    }
  }

  _serverKey() {
    return String(this.activeProfile?.address ?? "").toLowerCase();
  }

  setChannelIcon(channelID, icon) {
    this.store.setChannelIcon(this._serverKey(), channelID, icon);
    this._emitNow();
  }

  /* ------------------------------------------------------------------ */
  /* actions                                                             */
  /* ------------------------------------------------------------------ */

  /** Run one entry of ts3-actions.mjs; errors come back in plain words. */
  async action(name, payload = {}) {
    if (!Object.hasOwn(ACTIONS, name)) throw new Error("没有这个操作");
    try {
      return (await ACTIONS[name](this, payload)) ?? {};
    } catch (error) {
      throw explainError(error);
    }
  }

  _connected() {
    if (!this.client || this.phase !== "connected") throw new Error("尚未连接到服务器");
    return this.client;
  }

  /** Ask what this identity may do. Servers that do not say leave it at null. */
  _refreshOwnPermissions(delay = 200) {
    clearTimeout(this.permissionTimer);
    this.permissionTimer = setTimeout(async () => {
      const client = this.client;
      if (!client || this.phase !== "connected") return;
      let next = null;
      try {
        const rows = await getOwnPermissions(client, OWN_PERMISSIONS.map((name) => permissionByName(name)), { timeoutMs: 8_000 });
        next = Object.fromEntries(OWN_PERMISSIONS.map((name, i) => [name, rows[i].value]));
      } catch { /* without b_client_permissionoverview_own the server refuses: show everything */ }
      if (client !== this.client) return;
      this.ownPermissions = next;
      this._scheduleBroadcast(0);
    }, delay);
    this.permissionTimer.unref?.();
  }

  async setAway(away, message = "") {
    const client = this._connected();
    await updateClient(client, { isAway: away, awayMessage: away ? message : "" });
    this.away = away ? { message } : null;
    this._scheduleSnapshotRefresh(60);
    this._emitNow();
  }

  rename(nickname) {
    if (!this.activeProfile) return;
    this.activeProfile = { ...this.activeProfile, nickname };
    if (this.profiles.some((profile) => profile.id === this.activeProfile.id)) {
      this.store.upsertProfile(this.activeProfile);
      this._syncProfiles();
    }
    this._scheduleSnapshotRefresh(60);
    this._emitNow();
  }

  exportIdentity() {
    const file = resolveIdentityFile(this.activeProfile?.identityFile);
    let identity;
    try {
      identity = fs.readFileSync(file, "utf8").trim();
    } catch {
      throw new Error("还没有身份文件，连接一次服务器后会自动生成");
    }
    return { file, identity };
  }

  /** Save a backed-up identity as a new file; existing identities stay untouched. */
  importIdentity(value, profileID = "") {
    const identity = String(value ?? "").trim();
    try {
      parseIdentity(identity);
    } catch {
      throw new Error("这不是本应用导出的身份");
    }
    const dir = path.dirname(resolveIdentityFile(""));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `identity-${Date.now()}.txt`);
    fs.writeFileSync(file, `${identity}\n`, { mode: 0o600, flag: "wx" });
    const profile = this.profiles.find((item) => item.id === profileID);
    if (profile) {
      const last = this.lastProfileId;
      this.store.upsertProfile({ ...profile, identityFile: file });
      this.store.data.lastProfileId = last;
      this.store.save();
      this._syncProfiles();
      this._emitNow();
    }
    return { file };
  }

  /* ------------------------------------------------------------------ */
  /* avatars                                                             */
  /* ------------------------------------------------------------------ */

  /** The avatar with this hash of this person: { type, data }, or null. */
  async getAvatar(uid, hash) {
    if (!/^[A-Za-z0-9+/=]{8,64}$/.test(uid) || !isAvatarHash(hash)) return null;
    const key = `${uid} ${hash}`;
    if (this.avatars.has(key)) return this.avatars.get(key);
    const dir = this._dataDir("avatars");
    const file = path.join(dir, hash);
    const remember = (data) => {
      const type = imageType(data);
      const entry = type ? { type, data } : null;
      this.avatars.set(key, entry);
      if (this.avatars.size > MAX_CACHED_AVATARS) this.avatars.delete(this.avatars.keys().next().value);
      return entry;
    };
    try {
      return remember(fs.readFileSync(file));
    } catch { /* not on disk yet */ }
    const client = this.client;
    if (!client || this.phase !== "connected") return null;
    const pending = takeAvatar(client, uid, { maxSize: MAX_AVATAR_BYTES }).then((data) => {
      const entry = data ? remember(Buffer.from(data)) : null;
      if (!entry) throw new Error(data ? "不认识的图片格式" : "服务器上没有这个文件");
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, entry.data);
      } catch { /* only a cache */ }
      return entry;
    });
    this.avatars.set(key, pending); // several <img> ask at once
    try {
      return await pending;
    } catch (error) {
      this.avatars.delete(key); // try again next time
      if (!this.avatarFailures.has(key)) {
        this.avatarFailures.add(key);
        const name = this.snapshot.clients.find((item) => item.uid === uid)?.nickname ?? "";
        const port = /ECONN|ETIMEDOUT|EHOST|timed? ?out|connect/i.test(`${error.code ?? ""} ${error.cause?.code ?? ""} ${error.message}`) ? "，服务器的文件端口（一般是 TCP 30033）可能没有开放" : "";
        this.addLog("warn", `${safeDisplay(name, 40)} 的头像取不到：${errorText(error, 200)}${port}`);
      }
      return null;
    }
  }

  async setAvatar(data) {
    const client = this._connected();
    if (!imageType(data)) throw new Error("头像要用 JPG、PNG、GIF 或 WebP 图片");
    if (data.length > MAX_AVATAR_BYTES) throw new Error("图片太大了");
    let hash;
    try {
      hash = await putAvatar(client, data);
    } catch (error) {
      throw explainError(error);
    }
    this.avatars.set(`${client.uid} ${hash}`, { type: imageType(data), data: Buffer.from(data) });
    const own = this.snapshot.clients.find((item) => Number(item.id) === Number(client.clientID));
    if (own) this._patchClient(own, { avatar: hash });
    this._scheduleSnapshotRefresh(300);
    this._emitNow();
    return { hash };
  }

  forgetOwnAvatar() {
    const own = this.snapshot.clients.find((item) => Number(item.id) === Number(this.client?.clientID));
    if (own) this._patchClient(own, { avatar: "" });
    this._scheduleSnapshotRefresh(300);
    this._emitNow();
  }

  _patchClient(entry, patch) {
    this.snapshot = { ...this.snapshot, clients: this.snapshot.clients.map((item) => (item === entry ? { ...item, ...patch } : item)) };
  }

  /* ------------------------------------------------------------------ */
  /* whisper and push-to-talk                                            */
  /* ------------------------------------------------------------------ */

  setWhisper(targets) {
    if (targets) {
      if (!this.voice || !this.settings.mic) throw new Error("先打开语音和麦克风，才能密语");
      if (this.inputMuted) throw new Error("麦克风已闭麦，先打开再密语");
    }
    this.whisper = targets;
    this.voice?.setWhisper(targets);
    this._emitNow();
    return {};
  }

  setPushToTalk(active) {
    this.voice?.setPushToTalk(active);
  }

  _handleVoiceActivity(activity) {
    const clientID = Number(activity?.clientID);
    if (!clientID) return;
    if (activity.whisper) {
      if (!this.whispersIn.has(clientID)) this._notice("whisper", this._clientName(clientID), "", this._clientUID(clientID));
      this.whispersIn.set(clientID, Date.now() + SPEAKING_TTL_MS);
      this._scheduleBroadcast(20);
      return;
    }
    this.speaking.set(clientID, Date.now() + SPEAKING_TTL_MS);
    this._scheduleBroadcast(20);
  }

  /* ------------------------------------------------------------------ */
  /* identity, connection, snapshot                                      */
  /* ------------------------------------------------------------------ */

  async connect(profileInput, { save = true, settings: settingsPatch = null, autoVoice = null, muted = false, deaf = false } = {}) {
    if (!profileInput || typeof profileInput !== "object") throw new Error("缺少连接参数");
    if (this.phase !== "disconnected") await this.disconnect();

    const profile = normalizeProfile(profileInput);
    profile.address = normalizeServerAddress(profile.address);
    if (!profile.address) throw new Error("请输入服务器地址");
    if (!profile.nickname) throw new Error("请输入昵称");
    if (!profile.name) profile.name = `${profile.nickname} @ ${profile.address}`;

    const settings = normalizeAppSettings({ ...this.settings, ...(settingsPatch ?? {}) });
    this.settings = this.store.updateSettings(settings);

    if (save) {
      this.store.upsertProfile(profile);
      this._syncProfiles();
    } else {
      this.lastProfileId = profile.id;
    }
    this.activeProfile = { ...profile };
    this.error = null;
    this.voiceError = null;
    this.voiceStarting = false;
    this.voiceWaits = false;
    this.inputMuted = muted;
    this.outputMuted = deaf;
    this.logs = [];
    this.logSeq = 0;
    this._touch("logs");
    this._closeChats();
    this._forgetSession();
    this.snapshot = emptySnapshot();
    this.snapshotSource = "none";

    const generation = ++this.generation;
    let client = null;
    this.phase = "connecting";
    this._emitNow();

    try {
      const identityInfo = loadOrCreateIdentity({
        identityFile: resolveIdentityFile(profile.identityFile),
      });
      const options = {
        addr: profile.address,
        nickname: profile.nickname,
        serverPassword: profile.serverPassword || undefined,
        defaultChannel: profile.defaultChannel || undefined,
        channelPassword: profile.channelPassword || undefined,
        noReconnect: !this.settings.autoReconnect,
        connectTimeoutMs: this.connectTimeoutMs,
        verbose: false,
      };
      client = createTs3Client(identityInfo.identity, options, { loggerPrefix: "[gui]", onFlood: () => this._noteFlood() });
      this.client = client;
      this._attachClientEvents(client);
      this._attachShare(client);

      await connectTs3Client(client, options);
      if (this.client !== client || this.generation !== generation) {
        await client.disconnect({ reasonMessage: "superseded" }).catch(() => {});
        return { ok: true, cancelled: true };
      }

      const snapshot = await fetchSnapshot(client);
      if (this.client !== client || this.generation !== generation) {
        await client.disconnect({ reasonMessage: "superseded" }).catch(() => {});
        return { ok: true, cancelled: true };
      }
      this.snapshot = snapshot;
      this.snapshotSource = snapshot.source;
      this.phase = "connected";
      this._openChats(client);
      this._touch("groups");
      this._sessionReady(client);
      this.addLog("ok", `已连接到 ${profile.address}，昵称 ${profile.nickname}，客户端 ID ${client.clientID}`);
      if (identityInfo.source === "generated" && identityInfo.identityFile) {
        this.addLog("info", `已创建新的本地身份文件：${identityInfo.identityFile}`);
      }

      await this._goBack(profile);
      if (this.client !== client || this.generation !== generation) return { ok: true, cancelled: true };
      await this._openVoice(autoVoice ?? this.settings.autoVoice);
      this._emitNow();
      return { ok: true };
    } catch (error) {
      if (generation !== this.generation) return { ok: true, cancelled: true };
      if (this.client !== client) throw new Error(this.error || errorText(error), { cause: error });
      const message = errorText(error);
      this._detachClientEvents();
      this.client = null;
      await this._stopVoice({ silent: true, preserveError: true });
      if (client) await client.disconnect({ reasonMessage: "connect failed" }).catch(() => {});
      this.snapshot = emptySnapshot();
      this.snapshotSource = "none";
      this.phase = "disconnected";
      this.error = message;
      this.addLog("error", `连接失败：${message}`);
      this._emitNow();
      throw new Error(message, { cause: error });
    }
  }

  /** State that belongs to one connection only. */
  _forgetSession() {
    this.sideNotes.reset();
    clearTimeout(this.sleepTimer);
    this.sleepAt = 0;
    this.channelPasswords.clear();
    this.placed.clear();
    this.homeChannel = 0;
    this.speaking.clear();
    this.whispersIn.clear();
    this.mutedClients.clear();
    this.whisper = null;
    this.away = null;
    this.ownPermissions = null;
    this.permissionTable = null;
    this.notices = [];
    clearTimeout(this.permissionTimer);
    this._touch("groups");
    this._touch("conversations");
  }

  _leaveSession() {
    const kicks = this.notices.filter((notice) => notice.kind === "kick");
    this._saveChats();
    this._forgetSession();
    this.notices = kicks; // still worth showing on the sign-in page
  }

  /** Leave after so many minutes; 0 stays. */
  sleepIn(minutes) {
    const wait = Math.min(12 * 60, Math.max(0, Math.round(Number(minutes) || 0))) * 60_000;
    clearTimeout(this.sleepTimer);
    this.sleepAt = wait ? Date.now() + wait : 0;
    if (wait) {
      this.sleepTimer = setTimeout(() => {
        this.sleepAt = 0;
        this.addLog("info", "睡眠定时到了，已断开");
        this.disconnect().catch(() => {});
      }, wait);
      this.sleepTimer.unref?.();
    }
    this._emitNow();
  }

  /** After every (re)connect: see the people in all channels, and what we may do. */
  _sessionReady(client) {
    this.mutedClients.clear();
    subscribeAllChannels(client).then(() => this._scheduleSnapshotRefresh(150)).catch(() => { /* not allowed: only our channel */ });
    // Others who use this app can see so. Told afterwards: nothing here may get in the way of connecting.
    updateClient(client, { metaData: `${OUR_MARK}/${this.appVersion}` }).catch(() => {});
    if (this.away) updateClient(client, { isAway: true, awayMessage: this.away.message }).catch(() => {});
    this._refreshOwnPermissions();
    this._applyContacts();
  }

  _attachClientEvents(client) {
    const add = (event, handler) => {
      try {
        const unsubscribe = client.on(event, (...args) => {
          if (client !== this.client) return;
          try { handler(...args); } catch { /* listener must not break SDK dispatch */ }
        });
        if (typeof unsubscribe === "function") this.unsubs.push(unsubscribe);
      } catch { /* event type not supported by this SDK version */ }
    };

    add("textMessage", (event) => this._handleTextMessage(client, event));
    add("pluginCommand", (event) => this.sideNotes.onCommand(event));
    add("clientChatComposing", (event) => this.sideNotes.onTyping(event));
    add("viewChanged", () => this._scheduleSnapshotRefresh(90));
    add("viewReady", () => this._scheduleSnapshotRefresh(60));
    add("clientEnter", (event) => {
      if (this.phase === "connected" && Number(event.id) !== Number(client.clientID)) {
        this._scheduleSnapshotRefresh(150);
      } else {
        this._scheduleSnapshotRefresh(150);
      }
    });
    add("clientLeave", (event) => {
      if (this.phase === "connected" && Number(event.clientID) !== Number(client.clientID)) {
        const name = event.previous?.nickname ?? `客户端 ${event.clientID}`;
        this.addLog("info", `${name} 离开了服务器`);
      }
      this._scheduleSnapshotRefresh(150);
    });
    add("clientMoved", (event) => {
      if (this.phase === "connected") {
        const channel = this._channelName(event.targetChannelID);
        if (Number(event.clientID) === Number(client.clientID)) {
          this.addLog("info", `你已加入频道：${channel}`);
          this._rememberPlace(event.targetChannelID);
        } else {
          this.addLog("info", `${this._clientName(event.clientID)} 加入了频道：${channel}`);
        }
      }
      this._scheduleSnapshotRefresh(120);
    });
    add("clientUpdated", () => this._scheduleSnapshotRefresh(120));
    add("channelCreated", () => this._scheduleSnapshotRefresh(150));
    add("channelEdited", () => this._scheduleSnapshotRefresh(150));
    add("channelDeleted", () => this._scheduleSnapshotRefresh(150));
    add("clientServerGroupAdded", (event) => this._onGroupChange(client, event));
    add("clientServerGroupRemoved", (event) => this._onGroupChange(client, event));
    add("clientChannelGroupChanged", (event) => this._onGroupChange(client, event));
    add("channelMoved", () => this._scheduleSnapshotRefresh(150));
    add("kicked", (event) => {
      this._notice("kick", event.invokerName || "服务器", event.reasonMessage || "");
      this.addLog("warn", `你被 ${safeDisplay(event.invokerName || "服务器", 80)} 移出：${safeDisplay(event.reasonMessage || "未提供原因", 200)}`);
    });
    add("poked", (event) => {
      this.addLog("poke", `${event.invokerName} 戳了你${event.message ? `：${event.message}` : ""}`);
      this._notice("poke", event.invokerName, event.message, event.invokerUID);
      this._addPrivate(event.invokerUID, event.invokerName, { text: event.message, kind: "poke" });
      this.alerts.poke(event.invokerUID, safeDisplay(event.invokerName, 80), event.message);
    });
    add("connected", (event) => {
      if (!event?.reconnected) return;
      this.phase = "connected";
      this.error = null;
      this.addLog("ok", "已重新连接到服务器");
      this._returnToChannel(client).catch(() => {});
      this._sessionReady(client);
      this._scheduleSnapshotRefresh(40);
    });
    add("disconnected", (event) => {
      this._onClientDisconnected(client, event).catch(() => {});
    });
  }

  /** A dropped connection ends in the default channel: go back to where we were. */
  async _returnToChannel(client) {
    const channelID = this.homeChannel;
    if (!channelID || Number(client.channelID) === channelID) return;
    const password = this.channelPasswords.get(channelID);
    await moveClient(client, client.clientID, BigInt(channelID), password ? { password } : undefined);
    this.addLog("info", `回到了频道：${this._channelName(channelID)}`);
  }

  _onGroupChange(client, event) {
    // What we may do follows from our groups.
    if (Number(event.clientID) === Number(client.clientID)) this._refreshOwnPermissions();
    this._scheduleSnapshotRefresh(120);
  }

  /** The server slows us down: worth one line in the log, not one per command. */
  _noteFlood() {
    if (Date.now() - (this.floodNotedAt ?? 0) < 60_000) return;
    this.floodNotedAt = Date.now();
    this.addLog("warn", "服务器嫌发得太快，放慢一点再发");
  }

  _attachShare(client) {
    this._dropShare();
    try {
      this.share = new ScreenShare({
        client,
        emit: (message) => { for (const listener of this.signalListeners) { try { listener(message); } catch { /* page is gone */ } } },
        onChange: () => this._scheduleBroadcast(20),
        sameChannel: (clientID) => Number(client.view?.client?.(clientID)?.channelID ?? -1) === Number(client.channelID ?? 0),
      });
    } catch (error) {
      this.share = null; // everything else works without it
      this.addLog("warn", `屏幕共享不可用：${errorText(error, 200)}`);
    }
  }

  _dropShare() {
    const share = this.share;
    this.share = null;
    try { share?.dispose(); } catch { /* the connection is gone */ }
  }

  _detachClientEvents() {
    this._dropShare();
    const unsubs = this.unsubs;
    this.unsubs = [];
    for (const unsubscribe of unsubs) {
      try { unsubscribe(); } catch { /* already detached */ }
    }
  }

  _scheduleSnapshotRefresh(delay = 120) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this._refreshSnapshot().catch(() => {});
    }, delay);
    this.refreshTimer.unref?.();
  }

  _viewSnapshot(client) {
    return {
      channels: [...client.view.channels.values()],
      clients: [...client.view.clients.values()],
      source: "view",
      limitations: ["当前身份缺少完整列表权限，仅显示实时可见的频道和客户端"],
    };
  }

  async _refreshSnapshot() {
    const client = this.client;
    if (!client || this.phase !== "connected") return;
    let snapshot;
    if (this.snapshotSource === "view") {
      snapshot = this._viewSnapshot(client);
    } else {
      snapshot = await fetchSnapshot(client);
      if (this.client !== client || this.phase !== "connected") return;
    }
    this.snapshot = snapshot;
    this.snapshotSource = snapshot.source;
    this.homeChannel = Number(client.channelID ?? 0) || this.homeChannel;
    this._touchDerived();
    this._applyContacts();
    this._followChannel();
    this.share?.lookAgain();
    this._scheduleBroadcast(0);
  }

  async _onClientDisconnected(client, event) {
    if (client !== this.client) return;
    if (event?.willReconnect) {
      if (this.phase === "connected") this.alerts.lost();
      this.phase = "reconnecting";
      const detail = event.error ? `：${errorText(event.error, 240)}` : "";
      this.addLog("warn", `连接中断，正在自动重连${detail}`);
      this._emitNow();
      return;
    }
    const detail = event?.error ? errorText(event.error, 300) : "";
    await this._cleanupGoneConnection(detail ? `与服务器的连接已断开：${detail}` : "与服务器的连接已断开", detail || null);
  }

  async _cleanupGoneConnection(logText, error = null) {
    clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this._detachClientEvents();
    this.client = null;
    await this._stopVoice({ silent: true, preserveError: true });
    this.snapshot = emptySnapshot();
    this.snapshotSource = "none";
    this._leaveSession();
    this.phase = "disconnected";
    if (error) this.error = error;
    this.addLog("warn", logText);
    this._emitNow();
  }

  /**
   * Right after the start: back to the last server and channel, without a
   * question. Without a network it tries again for a while, until the person
   * does something.
   */
  async resume({ waits = RESUME_WAITS_MS } = {}) {
    const profile = this.profiles.find((item) => item.id === this.lastProfileId);
    if (!this.settings.autoConnect || !profile || this.phase !== "disconnected") return false;
    const { voice, muted, deaf } = this.store.data.last;
    this.resuming = true;
    let mine = this.generation;
    try {
      for (const wait of waits) {
        if (wait) await new Promise((done) => { setTimeout(done, wait).unref?.(); });
        if (this.generation !== mine || this.phase !== "disconnected") return false;
        mine += 1; // connect() counts one up
        try {
          await this.connect(profile, { autoVoice: voice, muted, deaf });
          return this.phase === "connected";
        } catch (error) { if (isRefusal(error)) return false; } // else once more in a moment; the page shows why
      }
      return false;
    } finally {
      this.resuming = false;
      this._emitNow();
    }
  }

  /** To the channel where we were last time. A default channel of the profile comes first. */
  async _goBack(profile) {
    const { profileID, channelID, channel, password } = this.store.data.last;
    if (profileID !== profile.id) this._rememberPlace(this.client?.channelID);
    if (profile.defaultChannel || profileID !== profile.id) return;
    const list = this.snapshot.channels;
    const found = list.find((item) => Number(item.id) === channelID && item.name === channel) ?? list.find((item) => item.name === channel) ?? list.find((item) => Number(item.id) === channelID);
    if (!found || Number(found.id) === Number(this.client?.channelID)) return;
    try {
      await this.joinChannel(found.id, password || profile.channelPassword || "");
    } catch (error) {
      this.addLog("warn", `没能回到上次的频道 ${channel}：${errorText(error, 200)}`);
    }
  }

  /** After connecting. Right after the start the page, which has the microphone, is not there yet: then once it is. */
  async _openVoice(wanted) {
    this.voiceWaits = Boolean(wanted) && this.resuming && this.settings.audioBackend === "browser" && !this.audioBridge.renderer.connected;
    if (wanted && !this.voiceWaits) await this._startVoice();
  }

  _rememberPlace(channelID) {
    const id = Number(channelID);
    const channel = this.snapshot.channels.find((item) => Number(item.id) === id);
    if (!this.activeProfile?.id || !channel) return;
    this.store.remember({ profileID: this.activeProfile.id, channelID: id, channel: channel.name, password: this.channelPasswords.get(id) ?? "" });
  }

  async disconnect() {
    const client = this.client;
    const generation = ++this.generation;
    this.voiceWaits = false;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    if (!client && this.phase === "disconnected") return { ok: true };
    this.phase = "disconnecting";
    this._emitNow();
    await this._stopVoice({ silent: true });
    this._detachClientEvents();
    this.client = null;
    if (client) {
      try {
        await client.disconnect({ reasonMessage: "open-ts3-client 已断开连接" });
      } catch { /* the connection may already be gone */ }
    }
    if (generation === this.generation) {
      this.snapshot = emptySnapshot();
      this.snapshotSource = "none";
      this._leaveSession();
      this.phase = "disconnected";
      this.error = null;
      this.addLog("info", "已断开连接");
      this._emitNow();
    }
    return { ok: true };
  }

  async sendMessage(textInput) {
    const text = String(textInput ?? "").replace(/\r\n/g, "\n").trim();
    if (!text) throw new Error("消息不能为空");
    // The server refuses more than 1024 bytes, which is about 340 Chinese characters.
    if (Buffer.byteLength(text) > 1024) throw new Error("消息太长了（中文大约 340 字以内）");
    const client = this.client;
    if (!client || this.phase !== "connected") throw new Error("尚未连接到服务器");
    try {
      await sendChannelMessage(client, text);
    } catch (error) {
      throw explainError(error);
    }
    this._addMessage({ kind: "channel", from: this.activeProfile?.nickname ?? "", uid: client.uid ?? "", text, self: true });
    this._emitNow();
    return { ok: true };
  }

  async joinChannel(channelIDInput, password = "") {
    const client = this.client;
    if (!client || this.phase !== "connected") throw new Error("尚未连接到服务器");
    const channelID = Number(channelIDInput);
    if (!Number.isInteger(channelID) || channelID <= 0) throw new Error("无效的频道 ID");
    if (channelID === Number(client.channelID)) return { ok: true, unchanged: true };
    const channel = this.snapshot.channels.find((item) => Number(item.id) === channelID);
      if (!channel) throw new Error("频道不存在，或当前身份看不到该频道");
    const secret = typeof password === "string" ? password : "";
    if (channel.hasPassword && !secret) throw new Error("该频道需要密码");
    try {
      await moveClient(client, client.clientID, BigInt(channelID), secret ? { password: secret } : undefined);
    } catch (error) {
      throw explainError(error);
    }
    if (secret) this.channelPasswords.set(channelID, secret);
    this._rememberPlace(channelID);
    this.addLog("info", `正在加入频道：${channel.name}`);
    this._scheduleSnapshotRefresh(80);
    this._scheduleBroadcast(0);
    return { ok: true };
  }

  /* ------------------------------------------------------------------ */
  /* audio settings and voice                                            */
  /* ------------------------------------------------------------------ */

  async refreshAudio() {
    if (this.audio.loading) return { ...this.audio, devices: [...this.audio.devices] };
    this.audio = { ...this.audio, loading: true, error: null };
    this._scheduleBroadcast(0);
    try {
      const result = await this.audioLister();
      this.audio = {
        platform: result.platform ?? this.platform,
        devices: Array.isArray(result.devices) ? result.devices.map((device) => safeDisplay(device, 300)) : [],
        note: result.note ?? "",
        loading: false,
        error: null,
      };
    } catch (error) {
      this.audio = {
        ...this.audio,
        loading: false,
        error: errorText(error, 400),
      };
    }
    this._scheduleBroadcast(0);
    return { ...this.audio, devices: [...this.audio.devices] };
  }

  _mergeAudioSettings(payload) {
    if (!payload || typeof payload !== "object") throw new Error("缺少音频参数");
    const next = { ...this.settings };
    booleanField(payload, "mic", next);
    booleanField(payload, "playback", next);
    booleanField(payload, "autoVoice", next);
    stringField(payload, "inputDevice", next, 300);
    stringField(payload, "inputFormat", next, 40);
    booleanField(payload, "saveChats", next);
    stringField(payload, "pttKey", next, 40);
    stringField(payload, "muteKey", next, 40);
    stringField(payload, "globalMuteKey", next, 60);
    // Checked by normalizeAppSettings: what does not fit becomes the default.
    for (const key of ["channelNotices", "musicPage", "stickerMotion", "steady", "look", "snow", "snowColor", "backColor", "accentColor", "uiScale", "soundVolume", "overlay", "overlayCorner", "soundGain", "soundKeys", "shareQuality", "stunServers", "turnServer", "turnUser", "turnPassword"]) {
      if (Object.hasOwn(payload, key)) next[key] = payload[key];
    }
    for (const key of ["snowfall", "sounds", "notify", "showPictures", "closeToTray", "updates", "autoConnect", "duckSongs", "headsetMute"]) booleanField(payload, key, next);
    if (Object.hasOwn(payload, "transmitMode")) {
      if (!TRANSMIT_MODES.includes(payload.transmitMode)) throw new Error("未知的说话方式");
      next.transmitMode = payload.transmitMode;
    }
    if (Object.hasOwn(payload, "vadThreshold")) next.vadThreshold = normalizeVadThreshold(payload.vadThreshold);
    if (Object.hasOwn(payload, "volume")) next.volume = normalizeVolume(payload.volume);
    // Quality: a preset sets the bitrate; an explicit bitrate alone means custom.
    if (Object.hasOwn(payload, "voiceQuality")) {
      next.voiceQuality = payload.voiceQuality === FOLLOW_CHANNEL ? FOLLOW_CHANNEL : normalizeVoiceQuality(payload.voiceQuality, next.voiceQuality);
    } else if (Object.hasOwn(payload, "bitrateKbps")) {
      next.voiceQuality = "custom";
    }
    const custom = Object.hasOwn(payload, "bitrateKbps") ? normalizeBitrate(payload.bitrateKbps) : next.bitrateKbps;
    next.bitrateKbps = bitrateForQuality(next.voiceQuality, custom);
    if (Object.hasOwn(payload, "audioBackend")) {
      if (!AUDIO_BACKENDS.includes(payload.audioBackend)) throw new Error("未知的音频后端");
      next.audioBackend = payload.audioBackend;
    }
    if (Object.hasOwn(payload, "browserProcessing")) {
      next.browserProcessing = normalizeBrowserProcessing({ ...next.browserProcessing, ...(payload.browserProcessing ?? {}) });
    }
    if (Object.hasOwn(payload, "captureProcessing")) {
      next.captureProcessing = normalizeCaptureProcessing({ ...next.captureProcessing, ...(payload.captureProcessing ?? {}) });
    }
    stringField(payload, "browserInputDeviceId", next, 300);
    stringField(payload, "browserOutputDeviceId", next, 300);
    return normalizeAppSettings(next);
  }

  /** Push device/processing/volume to the renderer bridge (applies live). */
  _configureBridge() {
    this.audioBridge?.configure({
      processing: this.settings.browserProcessing,
      inputDeviceId: this.settings.browserInputDeviceId,
      outputDeviceId: this.settings.browserOutputDeviceId,
      volume: this.settings.volume,
    });
    // Echo cancellation needs the played audio on the call path it listens to.
    this.nativePlayback?.configure({
      volume: this.settings.volume,
      callAudio: this.settings.browserProcessing.echoCancellation,
    });
  }

  /** Turning saving off deletes the files; what is open stays until the app closes. */
  _changeChatSaving() {
    const files = this._chatFiles(this.client);
    for (const [store, file] of [[this.privateChats, files.people], [this.channelLog, files.channels]]) {
      if (!this.settings.saveChats) fs.rmSync(file, { force: true });
      store.file = this.settings.saveChats ? file : null;
      store.save();
    }
  }

  /** Codec and bitrate for our voice, from the channel we are in and the settings. */
  _sending() {
    const own = Number(this.client?.channelID ?? 0);
    const channel = this.client?.view?.channel?.(BigInt(own)) ?? this.snapshot.channels.find((item) => Number(item.id) === own);
    return sendingFor(channel, this.settings);
  }

  /** After moving, after somebody edits the channel, and after a change in the settings. */
  _followChannel() {
    const sending = this._sending();
    if (this.audioBridge.getStatus().config.captureChannels !== (sending.music ? 2 : 1)) this.audioBridge.configure({ captureChannels: sending.music ? 2 : 1 });
    if (this.voice?.setSending?.(sending)) this._scheduleBroadcast(0);
  }

  /** Whether moving from `before` to `after` needs the voice session restarted. */
  _needsVoiceRestart(before, after) {
    const keys = ["mic", "playback", "audioBackend", "vadThreshold"];
    if (after.audioBackend === "ffmpeg") {
      keys.push("inputDevice", "inputFormat", "volume");
      if (JSON.stringify(before.captureProcessing) !== JSON.stringify(after.captureProcessing)) return true;
    }
    return keys.some((key) => before[key] !== after[key]);
  }

  async setVoice(payload = {}) {
    if (!payload || typeof payload !== "object") throw new Error("缺少语音参数");
    const wasActive = Boolean(this.voice);
    const enabled = Object.hasOwn(payload, "enabled") ? payload.enabled : undefined;
    if (enabled !== undefined && typeof enabled !== "boolean") throw new Error("参数 enabled 需要布尔值");

    const before = this.settings;
    const next = this._mergeAudioSettings(payload);
    this.settings = this.store.updateSettings(next);
    // Device, processing and volume changes of the browser backend apply live.
    this._configureBridge();
    this.voice?.setTransmitMode?.(this.settings.transmitMode);
    this.voice?.setDuck?.(this.settings.duckSongs);
    this._followChannel();
    if (before.saveChats !== this.settings.saveChats && this.client) this._changeChatSaving();
    if (before.updates !== this.settings.updates) this.updates.follow(this.settings.updates);
    const restart = this._needsVoiceRestart(before, this.settings);
    if (enabled !== undefined) { this.store.remember({ voice: enabled }); this.voiceWaits = false; }

    if (enabled === false) {
      await this._stopVoice({ silent: true });
      this.voiceError = null;
      this.addLog("info", "语音已关闭");
      this._emitNow();
      return { ok: true, active: false };
    }

    if (!this.client || this.phase !== "connected") {
      this._scheduleBroadcast(0);
      return { ok: true, active: false };
    }

    if (enabled === true || (wasActive && restart)) {
      if (!this.settings.mic && !this.settings.playback) {
        await this._stopVoice({ silent: true });
        this.voiceError = "麦克风和扬声器都已关闭，语音已停止";
        this.addLog("warn", this.voiceError);
      } else {
        await this._startVoice();
        if (wasActive && this.voice) this.addLog("info", "音频设置已更新，语音已按新设置重启");
      }
    }
    this._emitNow();
    return { ok: true, active: Boolean(this.voice) };
  }

  _runVoiceOp(task) {
    const next = this.voiceOp.then(task, task);
    this.voiceOp = next.catch(() => {});
    return next;
  }

  _startVoice(options = {}) {
    return this._runVoiceOp(() => this._startVoiceNow(options));
  }

  _stopVoice(options = {}) {
    return this._runVoiceOp(() => this._stopVoiceNow(options));
  }

  async _startVoiceNow({ silent = false } = {}) {
    const client = this.client;
    if (!client || this.phase !== "connected") return;
    await this._stopVoiceNow({ silent: true, preserveError: true });
    if (client !== this.client || this.phase !== "connected") return;

    if (!this.settings.mic && !this.settings.playback) {
      this.voice = null;
      this.voiceStarting = false;
      this.voiceError = "麦克风和扬声器都已关闭";
      this._scheduleBroadcast(0);
      return;
    }

    this.voiceStarting = true;
    this.voiceError = null;
    this._scheduleBroadcast(0);

    try {
      const browser = this.settings.audioBackend === "browser";
      this._followChannel(); // the microphone opens in mono or stereo
      const open = (mic) => startVoiceSession(client, {
        mic,
        playback: this.settings.playback,
        inputFormat: this.settings.inputFormat || undefined,
        inputDevice: this.settings.inputDevice || undefined,
        vadThreshold: this.settings.vadThreshold,
        transmitMode: this.settings.transmitMode,
        sending: this._sending(),
        volume: this.settings.volume,
        jitter: { minTargetFrames: this.platform === "android" ? 3 : 2 }, // mobile networks start deeper
        playbackChannels: browser ? 2 : 1, // music bots send stereo Opus Music
        processing: browser ? null : this.settings.captureProcessing,
        createCapture: browser ? this.audioBridge.createCapture : null,
        createPlayback: browser
          ? (this.nativePlayback?.connected ? this.nativePlayback : this.audioBridge).createPlayback
          : null,
        onError: (error) => {
          if (session !== this.voice) return;
          const message = errorText(error, 400);
          this.voiceError = message;
          this.addLog("error", `语音：${message}`);
          this._scheduleBroadcast(30);
        },
        onActivity: (activity) => this._handleVoiceActivity(activity),
      });
      let lack = "";
      let session = await open(this.settings.mic).catch((error) => {
        if (!error.noMicrophone || !this.settings.playback || client !== this.client || this.phase !== "connected") throw error;
        lack = errorText(error, 300).replace(/^界面麦克风启动失败: /, "");
        return null;
      });
      session ??= await open(false); // no microphone: at least hear the others
      if (client !== this.client || this.phase !== "connected" || this.generation === 0) {
        await session.stop().catch(() => {});
        return;
      }
      this.voice = session;
      this.voiceStarting = false;
      if (lack) {
        this.lacksMicrophone ||= !this.inputMuted; // muted by us, not by the person
        this.inputMuted = true;
        this.voiceError = `麦克风打不开，现在只能听（${lack}）`;
        this.addLog("warn", `${this.voiceError}。弄好以后点一下麦克风就能说话。`);
      } else if (this.lacksMicrophone) {
        this.lacksMicrophone = false;
        this.inputMuted = false;
      }
      this._followChannel(); // in case we moved meanwhile
      this._applyContacts();
      session.setDuck?.(this.settings.duckSongs);
      try {
        if (this.inputMuted) await session.setInputMuted(true);
        if (this.outputMuted) await session.setOutputMuted(true);
      } catch (error) {
        this.voiceError = errorText(error, 400);
      }
      if (!silent) {
        const mode = session.mode === "full-duplex" ? "全双工" : session.mode === "mic-only" ? "仅发送" : "仅播放";
        const input = session.capture?.description ? `，麦克风：${session.capture.description}` : "";
        this.addLog("ok", `语音已开启（${mode}）${input}`);
      }
    } catch (error) {
      if (client !== this.client) return;
      this.voice = null;
      this.voiceStarting = false;
      this.voiceError = errorText(error, 500);
      this.addLog("error", `语音启动失败：${this.voiceError}`);
    }
    this._scheduleBroadcast(0);
  }

  async _stopVoiceNow({ silent = true, preserveError = false } = {}) {
    const session = this.voice;
    this.voice = null;
    this.whisper = null;
    this.voiceStarting = false;
    if (!preserveError) this.voiceError = null;
    if (!session) return;
    try {
      await session.stop();
    } catch (error) {
      if (!silent) this.addLog("warn", `停止语音时出错：${errorText(error, 300)}`);
    }
  }

  /** The phone's headphones came off or are back. What was heard in private does not go on aloud. */
  _headphones(event) {
    if (event === "unplugged") {
      if (!this.settings.headsetMute || !this.voice || this.outputMuted) return;
      this.addLog("info", "耳机断开了，先停了收听");
      this.setMute({ output: true }, { byHeadphones: true }).catch(() => {});
    } else if (event === "plugged" && this.headphonesOut) {
      this.addLog("info", "耳机接回来了，继续收听");
      this.setMute({ output: false }, { byHeadphones: true }).catch(() => {});
    }
  }

  async setMute(payload = {}, { byHeadphones = false } = {}) {
    if (!payload || typeof payload !== "object") throw new Error("缺少静音参数");
    if (!Object.hasOwn(payload, "input") && !Object.hasOwn(payload, "output")) {
      throw new Error("没有要修改的静音状态");
    }
    if (Object.hasOwn(payload, "input") && typeof payload.input !== "boolean") throw new Error("参数 input 需要布尔值");
    if (Object.hasOwn(payload, "output") && typeof payload.output !== "boolean") throw new Error("参数 output 需要布尔值");

    await this._runVoiceOp(async () => {
      const session = this.voice;
      const tasks = [];
      if (Object.hasOwn(payload, "input")) {
        this.inputMuted = payload.input;
        this.store.remember({ muted: payload.input });
        this.lacksMicrophone = false;
        if (payload.input) this.whisper = null;
        if (session) tasks.push(session.setInputMuted(payload.input));
      }
      if (Object.hasOwn(payload, "output")) {
        this.outputMuted = payload.output;
        this.headphonesOut = byHeadphones && payload.output;
        if (!byHeadphones) this.store.remember({ deaf: payload.output }); // the next start is not silent because of them
        if (session) tasks.push(session.setOutputMuted(payload.output));
      }
      if (this.inputMuted) this.speaking.delete(Number(this.client?.clientID));
      if (this.outputMuted) this.speaking.clear();
      const results = await Promise.allSettled(tasks);
      const failed = results.find((result) => result.status === "rejected");
      if (failed) {
        this.voiceError = `同步静音状态失败：${errorText(failed.reason, 300)}`;
        this.addLog("warn", this.voiceError);
      }
      // We could only listen so far: is there a microphone now?
      if (payload.input === false && session && !session.micEnabled && this.settings.mic) await this._startVoiceNow({ silent: true });
      this._emitNow();
    });
    return { inputMuted: this.inputMuted, outputMuted: this.outputMuted };
  }

  /** Address of the song-request site; throws on anything but https (or empty). */
  setMusicUrl(value) {
    const musicUrl = normalizeMusicUrl(value);
    this.settings = this.store.updateSettings({ ...this.settings, musicUrl });
    this.songSite.open(musicUrl);
    this._emitNow();
    return musicUrl;
  }

  removeProfile(id) {
    const removed = this.store.removeProfile(String(id));
    this._syncProfiles();
    this._emitNow();
    return removed;
  }

  async close() {
    clearInterval(this.tickTimer);
    clearTimeout(this.broadcastTimer);
    this.broadcastTimer = null;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    clearTimeout(this.permissionTimer);
    this.updates.follow(false);
    await this.disconnect().catch(() => {});
    this._saveChats();
    await this.videos.close().catch(() => {});
    this.songSite.close();
    await this.voiceOp.catch(() => {});
    await this.audioBridge?.close().catch(() => {});
    await this.nativePlayback?.close().catch(() => {});
    this.listeners.clear();
  }
}
