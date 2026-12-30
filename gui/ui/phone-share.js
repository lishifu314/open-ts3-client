// The phone's screen. A WebView cannot capture it, so the app does it itself
// (android/…/ScreenShare.java), and the connections to the viewers are there as
// well. PhonePeer looks to share.js like an RTCPeerConnection, as far as that
// one uses it.
import { S } from "./core.js";
import { iceServers } from "./ice.js";

const shell = () => globalThis.OTS3Shell;
export const phoneCanShare = () => Boolean(shell()?.share);

const waiting = new Map(); // number of a call -> { resolve, reject }
const peers = new Map(); // id -> PhonePeer
let calls = 0;
let ids = 0;
let onEnd = () => {};

/** One call to the app; resolves with its answer. */
function ask(what, more = {}) {
  return new Promise((resolve, reject) => {
    calls += 1;
    waiting.set(calls, { resolve, reject });
    shell().share(JSON.stringify({ do: what, call: calls, ...more }));
  });
}
const tell = (what, more = {}) => shell()?.share?.(JSON.stringify({ do: what, ...more }));

globalThis.OTS3Share = (m) => {
  if (m.type === "answer") {
    const call = waiting.get(m.call);
    waiting.delete(m.call);
    if (m.error) call?.reject(new Error(m.error));
    else call?.resolve(m);
  } else if (m.type === "ended") onEnd(m.cause);
  else peers.get(m.id)?.hear(m);
};

/** Android asks first. False: the user said no; else { sound }: whether what the phone plays goes along. `ended` is called when Android stops it. */
export async function startPhone({ width, height, frameRate, hint, sound }, ended) {
  onEnd = ended;
  const { result } = await ask("start", { width, height, fps: frameRate, still: hint !== "motion", sound });
  return result === "cancelled" ? false : { sound: result === "with-sound" };
}
export const stopPhone = () => tell("stop");

/**
 * An offer with fewer codecs. The app's library cannot be told which ones to
 * offer, and with all of them the description is too long for the server.
 */
export function fewerCodecs(sdp) {
  const wanted = (name, format) => {
    if (/^(opus|vp8)$/i.test(name)) return true;
    return /^h264$/i.test(name) && /packetization-mode=1/.test(format) && /profile-level-id=42e0/i.test(format);
  };
  return sdp.split(/(?=^m=)/m).map((part) => {
    if (!part.startsWith("m=")) return part;
    const lines = part.split("\r\n");
    const names = new Map(lines.map((l) => /^a=rtpmap:(\d+) ([^/]+)/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
    const formats = new Map(lines.map((l) => /^a=fmtp:(\d+) (.*)/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]));
    const keep = new Set([...names].filter(([type, name]) => wanted(name, formats.get(type) ?? "")).map(([type]) => type));
    for (const [type, name] of names) if (/^rtx$/i.test(name) && keep.has(/apt=(\d+)/.exec(formats.get(type) ?? "")?.[1])) keep.add(type);
    if (!keep.size) return part;
    const [media, port, protocol, ...types] = lines[0].split(" ");
    lines[0] = [media, port, protocol, ...types.filter((type) => keep.has(type))].join(" ");
    return lines.filter((l) => { const type = /^a=(?:rtpmap|fmtp|rtcp-fb):(\d+) /.exec(l)?.[1]; return !type || keep.has(type); }).join("\r\n");
  }).join("");
}

export class PhonePeer extends EventTarget {
  signalingState = "stable";
  connectionState = "new";
  iceGatheringState = "new";
  localDescription = null;
  remoteDescription = null;

  constructor({ bitrate, frameRate, hint }) {
    super();
    ids += 1;
    this.id = ids;
    this.quality = { bitrate, fps: frameRate, still: hint !== "motion" };
    peers.set(this.id, this);
  }

  /** What the app reports about this connection. */
  hear(m) {
    if (m.sdp) this.localDescription = { type: "offer", sdp: m.sdp };
    const event = { candidate: "icecandidate", gathering: "icegatheringstatechange", connection: "connectionstatechange" }[m.type];
    if (m.type === "gathering") this.iceGatheringState = m.state;
    if (m.type === "connection") this.connectionState = m.state;
    if (event) this.dispatchEvent(Object.assign(new Event(event), m.type === "candidate" ? { candidate: new RTCIceCandidate(m.candidate) } : {}));
  }

  async createOffer() {
    const { sdp } = await ask("offer", { id: this.id, iceServers: iceServers(S.state.settings), ...this.quality });
    return { type: "offer", sdp: fewerCodecs(sdp) };
  }

  async setLocalDescription(description) {
    await ask("local", { id: this.id, sdp: description.sdp });
    this.localDescription ??= description;
    this.signalingState = "have-local-offer";
  }

  async setRemoteDescription(description) {
    await ask("remote", { id: this.id, sdp: description.sdp });
    this.remoteDescription = description;
    this.signalingState = "stable";
  }

  addIceCandidate({ candidate, sdpMid = null, sdpMLineIndex = 0 }) {
    return ask("candidate", { id: this.id, candidate, sdpMid, sdpMLineIndex });
  }

  close() {
    if (this.signalingState === "closed") return;
    this.signalingState = "closed";
    this.connectionState = "closed";
    peers.delete(this.id);
    tell("close", { id: this.id });
  }
}
