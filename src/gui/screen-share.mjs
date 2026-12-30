// TeamSpeak 6 screen share, the part between this app and the server.
//
// The video goes from the sharer to each viewer directly over WebRTC, which the
// page does (gui/ui/share.js). Here is only the signalling: who shares, who may
// watch, and carrying SDP and ICE between the page and the server. `emit`
// sends one message to the page; `onChange` says that state() changed.
import { ErrorCode, ServerError } from "@honeybbq/teamspeak";
import { Streams, StreamEndedError, StreamJoinDeniedError, StreamPayloadTooLargeError, StreamsUnsupportedError, StreamTransportUnsupportedError } from "@honeybbq/teamspeak/stream";

/** Each viewer is one more video that this computer encodes and uploads. */
export const MAX_VIEWERS = 8;
const WATCH_TIMEOUT_MS = 60_000;
const SEND = { timeoutMs: 30_000 }; // the server may make us wait: src/pace.mjs
const LOOK_AGAIN_MS = 4_000;
const LOOKS = 6;
const MAX_SDP = 32 * 1024;

const sdp = (value) => {
  const text = String(value ?? "");
  if (!text.startsWith("v=0") || text.length > MAX_SDP) throw new Error("画面参数不正确");
  return text;
};

function candidate(value) {
  if (!value || typeof value.candidate !== "string" || value.candidate.length > 1000) throw new Error("连接参数不正确");
  return { candidate: value.candidate, sdpMid: typeof value.sdpMid === "string" ? value.sdpMid : null, sdpMLineIndex: Number.isInteger(value.sdpMLineIndex) ? value.sdpMLineIndex : null };
}

/** The library's errors in words for the user. */
export function explainShare(error) {
  let text = null;
  if (error instanceof StreamsUnsupportedError) text = "这个服务器不能共享屏幕，要用 TeamSpeak 6 服务器";
  else if (error instanceof StreamJoinDeniedError) text = "对方没有同意";
  else if (error instanceof StreamEndedError) text = "共享已经结束了";
  else if (error instanceof StreamTransportUnsupportedError) text = "这个共享的传输方式还不支持";
  else if (error instanceof StreamPayloadTooLargeError) text = "画面参数太长，服务器不收";
  else if (error?.name === "TimeoutError" || /tim(ed|e) ?out/i.test(error?.message ?? "")) text = "对方没有回应";
  else if (error?.name === "AbortError") text = "取消了";
  return text ? new Error(text, { cause: error }) : error;
}

export class ScreenShare {
  constructor({ client, emit, onChange, sameChannel }) {
    this.client = client;
    this.emit = emit;
    this.onChange = onChange;
    this.sameChannel = sameChannel; // (client id) => boolean
    this.mine = null; // { stream, ask, requests: Map, peers: Map } while sharing
    this.views = new Map(); // stream id -> { abort, view }
    this.looked = new Map(); // client id -> { at, times }: whose streams were asked for
    this.audience = new Map(); // stream id -> Set of client ids, as far as the server told us
    this.streams = new Streams(client);
    const change = () => this.onChange();
    this.streams.on("started", change);
    this.streams.on("updated", change);
    this.streams.on("stopped", ({ info }) => { this.audience.delete(info.id); change(); });
    this.streams.on("viewerJoined", ({ info, clientId }) => {
      if (!this.audience.has(info.id)) this.audience.set(info.id, new Set());
      this.audience.get(info.id).add(Number(clientId));
      change();
    });
    this.streams.on("viewerLeft", ({ info, clientId }) => { this.audience.get(info.id)?.delete(Number(clientId)); change(); });
    this.streams.on("error", () => {});
    this.streams.on("warning", () => {});
  }

  get supported() {
    return this.client.status === "connected" && this.streams.supported;
  }

  state() {
    if (!this.supported) return { supported: false, list: [], mine: null, watching: [] };
    const people = (ids) => [...ids].map(Number);
    return {
      supported: true,
      list: this.streams.list().filter((info) => info.id !== this.mine?.stream.id).map((info) => ({
        id: info.id, clientID: Number(info.clientId), name: info.name, audio: info.audio,
        source: typeof info.source === "string" ? info.source : "screen", viewers: this.audience.get(info.id)?.size ?? 0,
      })),
      mine: this.mine ? { id: this.mine.stream.id, name: this.mine.stream.info.name, ask: this.mine.ask, viewers: people(this.mine.peers.keys()), waiting: people([...this.mine.requests].filter(([, r]) => !r.auto).map(([id]) => id)) } : null,
      watching: [...this.views].filter(([, entry]) => entry.view).map(([id]) => id),
    };
  }

  /**
   * The library asks once about someone who is already sharing when we come in.
   * Should that be lost, there would never be anything to click: ask again.
   */
  lookAgain() {
    if (!this.supported) return;
    const known = new Set(this.streams.list().map((info) => Number(info.clientId)));
    for (const person of this.client.view?.clients?.values() ?? []) {
      const id = Number(person.id);
      if (!person.isStreaming) { this.looked.delete(id); continue; }
      if (id === Number(this.client.clientID) || known.has(id)) continue;
      const seen = this.looked.get(id) ?? { at: Date.now(), times: 0 }; // the first look is the library's
      this.looked.set(id, seen);
      if (seen.times >= LOOKS || Date.now() - seen.at < LOOK_AGAIN_MS) continue;
      seen.at = Date.now();
      seen.times += 1;
      this.client.send({ command: "requeststreaminfo", params: [["clid", id]] }).catch(() => {});
    }
  }

  /* ---------------- sharing ---------------- */

  async publish({ name, audio = false, source = "screen", ask = false }) {
    if (this.mine) throw new Error("已经在共享了");
    const stream = await this.streams.publish({ name: String(name || "屏幕").slice(0, 60), audio: Boolean(audio), source: source === "window" ? "window" : "screen", viewerLimit: MAX_VIEWERS });
    const mine = { stream, ask: Boolean(ask), requests: new Map(), peers: new Map() };
    this.mine = mine;
    stream.on("request", (request) => this.#onRequest(mine, request));
    stream.on("ended", ({ cause }) => {
      if (this.mine === mine) this.mine = null;
      this.emit({ type: "share-ended", cause });
      this.onChange();
    });
    this.onChange();
    return { id: stream.id };
  }

  #onRequest(mine, request) {
    const viewer = Number(request.viewer.clientId);
    if (mine.peers.size + mine.requests.size >= MAX_VIEWERS) return void request.deny({ reason: "人满了" }).catch(() => {});
    const auto = !mine.ask && this.sameChannel(viewer);
    mine.requests.set(viewer, { request, auto });
    request.on("closed", () => {
      if (mine.requests.get(viewer)?.request === request) mine.requests.delete(viewer);
      this.emit({ type: "request-closed", viewer });
      this.onChange();
    });
    this.emit({ type: "request", viewer, name: request.viewer.nickname ?? `客户端 ${viewer}`, auto });
    this.onChange();
  }

  /** The page made an offer for this viewer: let him in. */
  async accept(viewer, offer) {
    const mine = this.mine;
    const waiting = mine?.requests.get(viewer);
    if (!waiting) throw new Error("他已经不看了");
    const peer = await waiting.request.accept(sdp(offer), SEND);
    mine.requests.delete(viewer);
    mine.peers.set(viewer, peer);
    peer.on("answer", (text) => this.emit({ type: "answer", viewer, sdp: text }));
    peer.on("candidate", (value) => this.emit({ type: "candidate", viewer, candidate: value }));
    peer.on("closed", () => {
      if (mine.peers.get(viewer) !== peer) return;
      mine.peers.delete(viewer);
      this.emit({ type: "viewer-left", viewer });
      this.onChange();
    });
    this.onChange();
    return {};
  }

  /**
   * The connection to this viewer came to nothing. As long as he counts as let
   * in, the library takes his next request for a repeat and says nothing about it.
   */
  async drop(viewer) {
    const peer = this.mine?.peers.get(viewer);
    if (!peer) return {};
    this.mine.peers.delete(viewer);
    await peer.close();
    this.onChange();
    return {};
  }

  async deny(viewer) {
    const waiting = this.mine?.requests.get(viewer);
    if (!waiting) return {};
    this.mine.requests.delete(viewer);
    this.onChange();
    await waiting.request.deny({ reason: "对方没有同意" });
    return {};
  }

  async stop() {
    const mine = this.mine;
    this.mine = null;
    this.onChange();
    await mine?.stream.stop();
    return {};
  }

  /* ---------------- watching ---------------- */

  async watch(id) {
    if (this.views.has(id)) await this.leave(id);
    const entry = { abort: new AbortController(), view: null };
    this.views.set(id, entry);
    try {
      const view = await this.#join(id, entry.abort.signal);
      if (this.views.get(id) !== entry) { await view.leave().catch(() => {}); throw new Error("取消了"); }
      entry.view = view;
      view.on("candidate", (value) => this.emit({ type: "candidate", stream: id, candidate: value }));
      view.on("offer", (text) => this.emit({ type: "offer", stream: id, sdp: text }));
      view.on("closed", ({ cause }) => {
        if (this.views.get(id) !== entry) return;
        this.views.delete(id);
        this.emit({ type: "watch-ended", stream: id, cause });
        this.onChange();
      });
      this.onChange();
      return { offer: view.offer };
    } catch (error) {
      if (this.views.get(id) === entry) this.views.delete(id);
      throw error;
    }
  }

  /** The server still has us in from before, as after a crash: leave, and ask once more. */
  async #join(id, signal) {
    const ask = () => this.streams.watch(id, { signal, timeoutMs: WATCH_TIMEOUT_MS });
    try {
      return await ask();
    } catch (error) {
      const owner = this.streams.get(id)?.clientId;
      if (!(error instanceof ServerError) || error.code !== ErrorCode.StreamAlreadyJoined || owner === undefined) throw error;
      await this.client.send({ command: "joinstreamrequest", params: [["id", id], ["clid", owner], ["msg", ""], ["is_remove", true]] }, SEND);
      return ask();
    }
  }

  async answer(id, text) {
    await this.#view(id).answer(sdp(text), SEND);
    return {};
  }

  #view(id) {
    const view = this.views.get(id)?.view;
    if (!view) throw new Error("共享已经结束了");
    return view;
  }

  /** An ICE candidate of this side, for a viewer or for the stream being watched. */
  async sendCandidate({ viewer, stream, candidate: value }) {
    const peer = viewer ? this.mine?.peers.get(Number(viewer)) : this.#view(stream);
    await peer?.sendCandidate(candidate(value), SEND);
    return {};
  }

  async leave(id) {
    const entry = this.views.get(id);
    if (!entry) return {};
    this.views.delete(id);
    entry.abort.abort();
    this.onChange();
    await entry.view?.leave(SEND);
    return {};
  }

  /** A new page has none of the old one's connections. */
  async reset() {
    await Promise.allSettled([this.stop(), ...[...this.views.keys()].map((id) => this.leave(id))]);
    return {};
  }

  dispose() {
    this.mine = null;
    this.views.clear();
    this.streams.dispose();
  }
}
