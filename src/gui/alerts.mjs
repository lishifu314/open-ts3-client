// What a person wants to know while the window is not in front: private
// messages, pokes, what is written in the channel, a lost connection. The page
// shows them as banners or desktop notifications; on the phone
// NoticeFeed.java does, which also runs while the page sleeps.
import { isForMe, previewText, splitQuote } from "../../gui/ui/format.js";

/** Where a tap leads: a unique id for a private conversation, or this for the chat of our channel. */
export const CHANNEL = "#";
const MAX_NAMES = 300;

/** Whether everything in the channel is told, or only what is for us. A phone is mostly in the pocket. */
export const tellsAll = (settings, platform) => (settings.channelNotices || (platform === "android" ? "all" : "mine")) === "all";

export class Alerts {
  #listeners = new Set();
  #seq = 0;

  constructor(controller) { this.c = controller; }

  on(fn) {
    this.#listeners.add(fn);
    return () => this.#listeners.delete(fn);
  }

  /** `sound` names one of the page's sounds; `quiet` when none should be heard at all. */
  #tell(note) {
    const { c } = this;
    const full = { id: ++this.#seq, at: Date.now(), uid: "", who: "", title: "", text: "", notify: c.settings.notify, quiet: !c.settings.sounds || c.outputMuted, ...note };
    for (const fn of this.#listeners) { try { fn(full); } catch { /* that page is gone */ } }
  }

  /** Silenced by hand. Being called by name and pokes still come. */
  #silenced(uid) { return Boolean(this.c.store.data.contacts[uid]?.quiet); }

  private(uid, name, text) {
    if (this.#silenced(uid)) return;
    this.#tell({ kind: "private", uid, who: name, title: name || "私聊", text: previewText(text), sound: "message" });
  }

  poke(uid, name, text) {
    this.#tell({ kind: "poke", uid, who: name, title: `${name} 戳了你一下`, text: text ? previewText(text) : "", sound: "poke" });
  }

  channel(from, uid, text) {
    const { c } = this;
    const me = c.client?.nickname || c.activeProfile?.nickname || "";
    const names = c.snapshot.clients.slice(0, MAX_NAMES).map((x) => x.nickname);
    const mine = isForMe(text, me, names);
    const room = c._channelName(Number(c.client?.channelID ?? 0));
    if (mine) {
      const title = `${from} ${splitQuote(text).quote?.name ? "回复了你" : "叫你"}`;
      return void this.#tell({ kind: "called", uid: CHANNEL, who: from, face: uid, room, title, text: previewText(text), sound: "call" });
    }
    // A bot answers every request in the chat: nobody needs a banner for that. Those with other names are silenced by hand.
    if (!tellsAll(c.settings, c.platform) || this.#silenced(uid) || /机器人|\bbot\b|bot$/i.test(from)) return;
    this.#tell({ kind: "channel", uid: CHANNEL, who: from, face: uid, room, title: from, text: previewText(text), sound: "message" });
  }

  /** Takes the whole way that a message takes, a moment after the person has asked for it. */
  test(ms) {
    clearTimeout(this.testing);
    this.testing = setTimeout(() => this.#tell({ kind: "test", title: "收到了", text: "消息就会这样弹出来", sound: "message", notify: true }), ms);
  }

  lost() { this.#tell({ kind: "lost", title: "和服务器断开了", text: "正在自动重连" }); }
}
