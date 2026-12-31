// What this app tells itself in other people's phones, beside the chat: take a
// message back, a small reaction to one, and that somebody is typing. TeamSpeak
// has no command for the first two, so they travel as plugin commands: other
// clients do not show them and do not know them either. Whoever uses this app
// answers, and so we can say truthfully with whom a message is really gone.
import { createHash } from "node:crypto";
import { sendChatComposing, sendPluginCommand } from "@honeybbq/teamspeak";

const NAME = "tsnow";
const VERSION = 1;
const MAX_DATA = 700;
const ANSWERS_MS = 1800; // how long to wait for the others' word
const TYPING_MS = 6500;
const DAY = 86_400_000;
export const RECALL_MS = DAY;
/** One reaction of each person for each message. */
export const REACTIONS = Object.freeze(["👍", "❤️", "😂", "😮", "😢", "🎵", "❄️", "👀"]);

export const markOf = (text) => createHash("sha256").update(String(text)).digest("hex").slice(0, 12);

/** The message that is meant: written by this person, with these words; of several the one nearest in time. */
export function findMessage(messages, { by, mark, ts }) {
  let best = null;
  for (const m of messages) {
    if (m.gone || m.kind === "server" || m.kind === "poke" || !by(m) || markOf(m.text) !== mark) continue;
    if (!best || Math.abs(m.ts - ts) <= Math.abs(best.ts - ts)) best = m;
  }
  return best;
}

export function takeBack(message) {
  message.gone = true;
  message.text = "";
  delete message.likes;
}

/** Sets or takes away what one person thinks of a message. True when something changed. */
export function react(message, uid, sign) {
  if (sign && !REACTIONS.includes(sign)) return false;
  const likes = { ...message.likes };
  if ((likes[uid] ?? "") === (sign || "")) return false;
  if (sign) likes[uid] = sign; else delete likes[uid];
  if (Object.keys(likes).length) message.likes = likes; else delete message.likes;
  return true;
}

export class SideNotes {
  constructor(controller) {
    this.c = controller;
    this.typing = new Map(); // unique id -> until when
    this.waiting = new Map(); // key of a recall -> the client ids that answered
    this.timer = null;
  }

  reset() {
    clearTimeout(this.timer);
    this.typing.clear();
    this.waiting.clear();
  }

  /** Those who are writing to us at this moment. */
  typists(now = Date.now()) {
    return [...this.typing].filter(([, until]) => until > now).map(([uid]) => uid);
  }

  /** Where a message stands: {list, message, peer}. `uid` is the other person of a private chat, "" for the channel. */
  #place(uid) {
    return uid ? { messages: this.c.privateChats.peers.get(uid)?.messages ?? [], section: "conversations", store: this.c.privateChats }
      : { messages: this.c.channelLog.messages(this.c.chatChannel), section: "chat", store: this.c.channelLog };
  }

  #changed({ section, store }) {
    store.saveSoon();
    this.c._touch(section);
    this.c._scheduleBroadcast(0);
  }

  async #tell(data, uid) {
    const client = this.c._connected();
    const packed = JSON.stringify({ v: VERSION, ...data });
    if (packed.length > MAX_DATA) throw new Error("太长了");
    if (!uid) return void await sendPluginCommand(client, NAME, packed, "channel");
    const target = this.c._onlineClient(0, uid);
    if (!target) throw new Error("对方不在线，这一条动不了");
    await sendPluginCommand(client, NAME, packed, { clientID: target.id });
  }

  /**
   * Take back one of our own messages. Resolves to who still has it: their
   * apps did not answer, so they use another one.
   */
  async recall({ id, uid = "" }) {
    this.c._connected();
    const place = this.#place(uid);
    const message = place.messages.find((m) => m.id === Number(id));
    if (!message || message.gone) throw new Error("这条已经不在了");
    if (!message.self) throw new Error("只能撤回自己发的");
    if (message.kind === "offline") throw new Error("留言已经存进服务器了，撤不回来");
    if (Date.now() - message.ts > RECALL_MS) throw new Error("超过一天的撤不回来了");
    const mark = markOf(message.text);
    const key = `${uid} ${mark}`;
    const answered = new Set();
    this.waiting.set(key, answered);
    try {
      await this.#tell({ do: "recall", in: uid ? "p" : "c", h: mark, ago: Math.round((Date.now() - message.ts) / 1000) }, uid);
      const text = message.text;
      const others = this.#others(uid);
      takeBack(message);
      this.#changed(place);
      const end = Date.now() + ANSWERS_MS;
      while (Date.now() < end && answered.size < others.length) await new Promise((done) => { setTimeout(done, 60); });
      return { text, still: others.filter((o) => !answered.has(o.id)).map((o) => o.nickname), gone: answered.size };
    } finally {
      this.waiting.delete(key);
    }
  }

  #others(uid) {
    const own = Number(this.c.client?.clientID ?? 0);
    const here = Number(this.c.client?.channelID ?? 0);
    return this.c.snapshot.clients.filter((p) => Number(p.id) !== own && Number(p.type ?? 0) === 0 && (uid ? p.uid === uid : Number(p.channelID) === here))
      .map((p) => ({ id: Number(p.id), nickname: p.nickname }));
  }

  async react({ id, uid = "", sign = "" }) {
    this.c._connected();
    if (sign && !REACTIONS.includes(sign)) throw new Error("没有这个表情");
    const place = this.#place(uid);
    const message = place.messages.find((m) => m.id === Number(id));
    if (!message || message.gone) throw new Error("这条已经不在了");
    const me = this.c.client?.uid ?? "";
    await this.#tell({ do: "react", in: uid ? "p" : "c", by: uid ? (message.self ? "me" : "you") : (message.self ? me : message.uid), h: markOf(message.text), ago: Math.round((Date.now() - message.ts) / 1000), e: sign }, uid);
    if (react(message, me, sign)) this.#changed(place);
  }

  /** Quietly: it is a courtesy, and the other one may just have left. */
  async writing(uid) {
    const target = this.c._onlineClient(0, uid);
    if (target) await sendChatComposing(this.c._connected(), target.id).catch(() => {});
  }

  onTyping(event) {
    const uid = event.uid || this.c._clientUID(event.clientID);
    if (!uid || Number(event.clientID) === Number(this.c.client?.clientID)) return;
    this.typing.set(uid, Date.now() + TYPING_MS);
    this.c._scheduleBroadcast(0);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.typing.clear(); this.c._scheduleBroadcast(0); }, TYPING_MS + 50);
    this.timer.unref?.();
  }

  /** A message came: nobody is typing it any more. */
  arrived(uid) { this.typing.delete(uid); }

  onCommand(event) {
    if (event.name !== NAME || Number(event.invokerID) === Number(this.c.client?.clientID) || String(event.data).length > MAX_DATA) return;
    let note;
    try { note = JSON.parse(event.data); } catch { return; }
    if (note?.v !== VERSION) return;
    const from = event.invokerUID || this.c._clientUID(event.invokerID);
    if (!from) return;
    const mark = String(note.h ?? "");
    if (note.do === "gone") return void this.waiting.get(`${note.in === "p" ? from : ""} ${mark}`)?.add(Number(event.invokerID));
    const inPrivate = note.in === "p";
    const place = this.#place(inPrivate ? from : "");
    const ts = Date.now() - Math.max(0, Number(note.ago) || 0) * 1000;
    if (note.do === "recall") {
      // Only what this very person wrote: the server vouches for who sent the command.
      const message = findMessage(place.messages, { by: (m) => !m.self && (inPrivate || m.uid === from), mark, ts });
      if (message) {
        const { text } = message;
        takeBack(message);
        this.#changed(place);
        this.c.alerts.recalled?.(inPrivate ? from : "", from, text);
      }
      // Also when we never had it: then it is gone here as well.
      sendPluginCommand(this.c._connected(), NAME, JSON.stringify({ v: VERSION, do: "gone", in: note.in, h: mark }), { clientID: Number(event.invokerID) }).catch(() => {});
    } else if (note.do === "react") {
      const me = this.c.client?.uid ?? "";
      const by = inPrivate ? (m) => m.self === (note.by === "you") : (m) => (note.by === me ? m.self : !m.self && m.uid === note.by);
      const message = findMessage(place.messages, { by, mark, ts });
      if (message && react(message, from, String(note.e ?? ""))) this.#changed(place);
    }
  }
}
