// What was said on one server, kept on this device so that it is still there
// after a restart. TeamSpeak itself stores no chat history.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const MAX_PEERS = 60;
const MAX_CHANNELS = 60;
const MAX_MESSAGES = 500; // of one conversation or channel
const MAX_TEXT = 8000;
const SAVE_DELAY_MS = 600;

/** The mark of an avatar, by which a new one is noticed: an MD5 so far. "" when it is none. */
export const isAvatarHash = (v) => (/^[0-9a-zA-Z]{8,128}$/.test(String(v ?? "")) ? String(v) : "");

const list = (value) => (Array.isArray(value) ? value : []);
/** What stays of a message beside its words: that it was taken back, and what others think of it. */
const marks = (m) => {
  const likes = Object.entries(m.likes && typeof m.likes === "object" ? m.likes : {}).filter(([uid, sign]) => uid.length <= 64 && typeof sign === "string" && sign.length <= 8).slice(0, 60);
  return { ...(m.gone ? { gone: true } : {}), ...(likes.length ? { likes: Object.fromEntries(likes) } : {}) };
};
const newest = (conversation) => conversation.messages.at(-1)?.ts ?? 0;

/** Something that is written to a JSON file a moment after it changed. */
class Kept {
  #timer = null;

  /** `file` null keeps everything in memory only. */
  constructor(file) {
    this.file = file;
  }

  /** What the file holds; null on first use and when it cannot be read: then it stays until the next save. */
  load() {
    if (!this.file) return null;
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return null;
    }
  }

  saveSoon() {
    if (!this.file || this.#timer) return;
    this.#timer = setTimeout(() => this.save(), SAVE_DELAY_MS);
    this.#timer.unref?.();
  }

  save() {
    clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.file) return;
    const data = this.toFile();
    try {
      if (!data) {
        fs.rmSync(this.file, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp-${process.pid}`;
      fs.writeFileSync(temp, JSON.stringify({ version: 1, ...data }), { mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch (error) {
      console.error(`[gui] 聊天记录保存失败：${error?.message ?? error}`);
    }
  }
}

const fileName = (serverKey) => createHash("sha256").update(serverKey).digest("hex").slice(0, 24);

/** Private conversations, by the unique id of the other person. */
export class ChatStore extends Kept {
  static fileFor = (dir, serverKey) => path.join(dir, `${fileName(serverKey)}.json`);

  constructor(file = null) {
    super(file);
    this.peers = new Map();
    this.seq = 0;
    for (const raw of list(this.load()?.peers).slice(0, MAX_PEERS)) {
      if (typeof raw?.uid !== "string" || !raw.uid) continue;
      this.peers.set(raw.uid, {
        uid: raw.uid,
        name: String(raw.name ?? "").slice(0, 80),
        avatar: isAvatarHash(raw.avatar),
        unread: Math.max(0, Number(raw.unread) || 0),
        messages: list(raw.messages).slice(-MAX_MESSAGES).filter((m) => typeof m?.text === "string").map((m) => ({
          id: ++this.seq,
          ts: Number(m.ts) || 0,
          kind: ["text", "poke", "offline"].includes(m.kind) ? m.kind : "text",
          self: Boolean(m.self),
          text: m.text.slice(0, MAX_TEXT),
          ...marks(m),
        })),
      });
    }
  }

  /** The conversation with this unique id, created when it does not exist yet. */
  open(uid, name = "") {
    let peer = this.peers.get(uid);
    if (!peer) {
      peer = { uid, name, avatar: "", unread: 0, messages: [] };
      this.peers.set(uid, peer);
      if (this.peers.size > MAX_PEERS) this.peers.delete([...this.peers.values()].filter((p) => p !== peer).sort((a, b) => newest(a) - newest(b))[0].uid);
    }
    if (name) peer.name = name;
    return peer;
  }

  add(uid, name, { text, self = false, kind = "text", ts = Date.now() }) {
    const peer = this.open(uid, name);
    const message = { id: ++this.seq, ts, kind, self: Boolean(self), text };
    peer.messages.push(message);
    if (peer.messages.length > MAX_MESSAGES) peer.messages.splice(0, peer.messages.length - MAX_MESSAGES);
    if (!self) peer.unread += 1;
    this.saveSoon();
    return message;
  }

  read(uid) {
    const peer = this.peers.get(uid);
    if (!peer?.unread) return false;
    peer.unread = 0;
    this.saveSoon();
    return true;
  }

  remove(uid) {
    const removed = uid === undefined ? this.peers.size > 0 : this.peers.delete(uid);
    if (uid === undefined) this.peers.clear();
    if (removed) this.save();
    return removed;
  }

  /** Newest conversation first. */
  list() {
    return [...this.peers.values()].sort((a, b) => newest(b) - newest(a)).map((peer) => ({ ...peer, messages: peer.messages.map((m) => ({ ...m })) }));
  }

  toFile() {
    const peers = this.list().filter((p) => p.messages.length > 0);
    return peers.length ? { peers } : null;
  }
}

/**
 * What was said in each channel while we were in it. Ids go on across
 * channels, so a larger one is always newer; `old` marks what came from the file.
 */
export class ChannelLog extends Kept {
  static fileFor = (dir, serverKey) => path.join(dir, `${fileName(serverKey)}-channels.json`);

  constructor(file = null) {
    super(file);
    this.channels = new Map(); // id -> { id, name, messages }
    this.faces = new Map(); // unique id -> the last avatar mark
    this.seq = 0;
    const saved = this.load();
    for (const [uid, mark] of Object.entries(saved?.faces ?? {})) if (isAvatarHash(mark)) this.faces.set(uid, mark);
    for (const raw of list(saved?.channels).slice(0, MAX_CHANNELS)) {
      const id = Number(raw?.id);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      this.channels.set(id, {
        id,
        name: String(raw.name ?? "").slice(0, 80),
        messages: list(raw.messages).slice(-MAX_MESSAGES).filter((m) => typeof m?.text === "string").map((m) => ({
          id: ++this.seq,
          ts: Number(m.ts) || 0,
          kind: m.kind === "server" ? "server" : "channel",
          from: String(m.from ?? "").slice(0, 80),
          uid: String(m.uid ?? "").slice(0, 64),
          self: Boolean(m.self),
          text: m.text.slice(0, MAX_TEXT),
          ...marks(m),
          old: true,
        })),
      });
    }
  }

  messages(channelID) {
    return this.channels.get(Number(channelID))?.messages ?? [];
  }

  add(channelID, name, { kind = "channel", from = "", uid = "", text, self = false, ts = Date.now() }) {
    const id = Number(channelID);
    let channel = this.channels.get(id);
    if (!channel) {
      channel = { id, name, messages: [] };
      this.channels.set(id, channel);
      if (this.channels.size > MAX_CHANNELS) this.channels.delete([...this.channels.values()].filter((c) => c !== channel).sort((a, b) => newest(a) - newest(b))[0].id);
    }
    if (name) channel.name = name;
    const message = { id: ++this.seq, ts, kind, from, uid, self: Boolean(self), text };
    channel.messages.push(message);
    if (channel.messages.length > MAX_MESSAGES) channel.messages.splice(0, channel.messages.length - MAX_MESSAGES);
    this.saveSoon();
    return message;
  }

  /** Who wrote may be offline when the chat is read: their picture is still asked for by its mark. */
  face(uid, mark) {
    if (!uid || !isAvatarHash(mark) || this.faces.get(uid) === mark) return;
    this.faces.set(uid, mark);
    this.saveSoon();
  }

  clear() {
    this.channels.clear();
    this.faces.clear();
    this.save();
  }

  toFile() {
    const channels = [...this.channels.values()].filter((c) => c.messages.length > 0)
      .map((c) => ({ ...c, messages: c.messages.map(({ id: _id, old: _old, ...m }) => m) }));
    if (!channels.length) return null;
    const writers = new Set(channels.flatMap((c) => c.messages.map((m) => m.uid)));
    return { channels, faces: Object.fromEntries([...this.faces].filter(([uid]) => writers.has(uid))) };
  }
}
