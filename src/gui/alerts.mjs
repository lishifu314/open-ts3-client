// What a person wants to know while the window is not in front: private
// messages, pokes, what is written in the channel, a lost connection. The page
// shows them as banners or desktop notifications; on the phone
// NoticeFeed.java does, which also runs while the page sleeps.
import { isForMe, previewText, snowOf, splitQuote } from "../../gui/ui/format.js";

/** Where a tap leads: a unique id for a private conversation, or this for the chat of our channel. */
export const CHANNEL = "#";
const MAX_NAMES = 300;

/** Whether everything in the channel is told, or only what is for us. A phone is mostly in the pocket. */
export const tellsAll = (settings, platform) => (settings.channelNotices || (platform === "android" ? "all" : "mine")) === "all";

/** The song bots have a name that says so, or carry the song in it, with a note in front. */
export const isBot = (name, text) => /机器人|\bbot\b|bot$/i.test(name) || /^\s*[♪♫🎵🎶]/u.test(name) || /^\s*[♪♫🎵🎶]/u.test(text);

/** One of the drawn stickers, by the name of its file. */
const stickerOf = (text) => snowOf(splitQuote(text).body)?.[0] ?? "";

export class Alerts {
  #listeners = new Set();
  #seq = 0;

  constructor(controller) { this.c = controller; }

  on(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** For the phone's notifications: whose picture to show. */
  #face(uid, nick) { return { face: uid, nick, avatar: this.c.snapshot.clients.find((x) => x.uid === uid)?.avatar ?? "" }; }

  /** `sound` names one of the page's sounds; `quiet` when none should be heard at all. */
  #tell(note) {
    const { c } = this;
    const full = { id: ++this.#seq, at: Date.now(), uid: "", who: "", title: "", text: "", notify: c.settings.notify, quiet: !c.settings.sounds || c.outputMuted, ...note };
    for (const fn of this.#listeners) { try { fn(full); } catch { /* that page is gone */ } }
  }

  /** Silenced by hand. Being called by name and pokes still come. */
  #silenced(uid) { return Boolean(this.c.store.data.contacts[uid]?.quiet); }

  /** The note that was given to someone, else the nickname. */
  #called(uid, name) { return this.c.store.data.contacts[uid]?.note || name; }

  private(uid, nick, text) {
    if (this.#silenced(uid)) return;
    const name = this.#called(uid, nick);
    this.#tell({ kind: "private", uid, who: name, ...this.#face(uid, nick), title: name || "私聊", text: previewText(text), sticker: stickerOf(text), sound: "message" });
  }

  /** A message that is gone again: a notification may still show it. `uid`: the private chat, or "" for the channel. */
  recalled(uid, by, text) { this.#tell({ kind: "recalled", uid: uid || CHANNEL, face: by, text: previewText(text), quiet: true }); }

  poke(uid, nick, text) {
    const name = this.#called(uid, nick);
    this.#tell({ kind: "poke", uid, who: name, ...this.#face(uid, nick), title: `${name} 戳了你一下`, text: text ? previewText(text) : "", sound: "poke" });
  }

  channel(from, uid, text) {
    const { c } = this;
    const me = c.client?.nickname || c.activeProfile?.nickname || "";
    const names = c.snapshot.clients.slice(0, MAX_NAMES).map((x) => x.nickname);
    const mine = isForMe(text, me, names);
    const room = c._channelName(Number(c.client?.channelID ?? 0));
    const name = this.#called(uid, from);
    if (mine) {
      const title = `${name} ${splitQuote(text).quote?.name ? "回复了你" : "叫你"}`;
      return void this.#tell({ kind: "called", uid: CHANNEL, who: name, ...this.#face(uid, from), room, title, text: previewText(text), sticker: stickerOf(text), sound: "call" });
    }
    // A bot answers every request in the chat: nobody needs a banner for that. Those with other names are silenced by hand.
    if (!tellsAll(c.settings, c.platform) || this.#silenced(uid) || isBot(from, text)) return;
    this.#tell({ kind: "channel", uid: CHANNEL, who: name, ...this.#face(uid, from), room, title: name, text: previewText(text), sticker: stickerOf(text), sound: "message" });
  }

  /** Takes the whole way that a message takes, a moment after the person has asked for it. */
  test(ms) {
    clearTimeout(this.testing);
    this.testing = setTimeout(() => this.#tell({ kind: "test", title: "收到了", who: "雪花", nick: "雪花", text: "消息就会这样弹出来", sound: "message", notify: true }), ms);
  }

  /** What the standing notification of the phone says, and whether its button mutes. */
  status() {
    const { c } = this;
    const here = Number(c.client?.channelID ?? 0);
    const on = c.phase === "connected";
    return {
      kind: "state", phase: c.phase, room: on ? c._channelName(here) : "", server: c.client || c.activeProfile ? c._serverInfo().name : "",
      people: on ? c.snapshot.clients.filter((x) => Number(x.channelID) === here).length : 0,
      who: on ? c.snapshot.clients.filter((x) => Number(x.channelID) === here && Number(x.type ?? 0) === 0).slice(0, 6).map((x) => ({ uid: x.uid ?? "", nick: x.nickname ?? "", avatar: x.avatar ?? "" })) : [],
      talking: Boolean(c.voice), muted: c.inputMuted || c.lacksMicrophone, sound: !c.outputMuted,
    };
  }

  lost() { this.#tell({ kind: "lost", title: "和服务器断开了", text: "正在自动重连" }); }
}
