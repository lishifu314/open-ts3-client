// How two computers find a way to each other for the screen share.
//
// Each side collects its addresses: the ones in its own network, the one the
// internet sees (asked of a STUN server), and, if set up, one on a relay (TURN).
// Both then try every pair. Between two strict networks only a relay works.
import { S } from "./core.js";

const GATHER_MS = 1500; // the public address is there within a few hundred ms
const SETTLE_MS = 250; // after it: the same from the other servers and networks

export function iceServers({ stunServers, turnServer, turnUser, turnPassword }) {
  const servers = stunServers.length ? [{ urls: stunServers.map((s) => `stun:${s}`) }] : [];
  if (turnServer && turnUser && turnPassword) servers.push({ urls: [`turn:${turnServer}?transport=udp`, `turn:${turnServer}?transport=tcp`], username: turnUser, credential: turnPassword });
  return servers;
}
export const hasRelay = () => iceServers(S.state.settings).some((s) => s.username);

export const connection = (more = {}) => new RTCPeerConnection({ iceServers: iceServers(S.state.settings), bundlePolicy: "max-bundle", ...more });

/** TCP candidates never work between two homes, and every one is a command to the server. */
export const useful = (c) => Boolean(c?.candidate) && !/ tcp /i.test(c.candidate);
const kindOf = (text) => / typ (\w+)/.exec(text)?.[1] ?? "";
/** The same candidate reads a little differently in an SDP: compare up to its type. */
const keyOf = (text) => text.replace(/^(?:a=)?candidate:/, "").replace(/( typ \w+).*$/s, "$1");

/** Wait until this side knows its addresses, but not for a server that does not answer. */
export function gathered(pc) {
  return new Promise((resolve) => {
    let timer = 0;
    const done = () => { clearTimeout(timer); resolve(); };
    const wait = (ms) => { clearTimeout(timer); timer = setTimeout(done, ms); };
    const best = hasRelay() ? "relay" : "srflx";
    const check = () => { if (pc.iceGatheringState === "complete" || pc.signalingState === "closed") done(); };
    pc.addEventListener("icegatheringstatechange", check);
    let found = false;
    pc.addEventListener("icecandidate", ({ candidate }) => { if (!found && kindOf(candidate?.candidate ?? "") === best) { found = true; wait(SETTLE_MS); } });
    wait(GATHER_MS);
    check();
  });
}

/** Bytes that a text takes in a command, about: line ends, spaces and slashes are escaped, once more inside JSON. */
export function wireSize(text) {
  let size = 0;
  for (const c of text) size += c === "\r" || c === "\n" ? 3 : c === " " || c === "/" || c === "|" ? 2 : c === "\\" ? 4 : c === '"' ? 3 : 1;
  return size;
}
const MAX_WIRE = 8700; // the server drops a line of more than about 9200

/**
 * The description to send, with this side's addresses in it: one command
 * instead of one for each. `found` are all candidates so far; `rest` is what
 * did not go in and has to follow by itself.
 */
export function describeWith(sdp, found) {
  let lines = sdp.split("\r\n").filter((line) => !/^a=candidate:.* tcp /i.test(line));
  // Too long: leave out the addresses of the own network first, then others from the end.
  while (wireSize(lines.join("\r\n")) > MAX_WIRE) {
    const at = lines.findLastIndex((line) => /^a=candidate:.* typ host/.test(line));
    const drop = at >= 0 ? at : lines.findLastIndex((line) => line.startsWith("a=candidate:"));
    if (drop < 0) break;
    lines = lines.filter((_line, i) => i !== drop);
  }
  const inside = new Set(lines.filter((line) => line.startsWith("a=candidate:")).map(keyOf));
  return { sdp: lines.join("\r\n"), rest: found.filter((c) => !inside.has(keyOf(c.candidate))) };
}

/** Kinds of addresses in a description and in single candidates: host, srflx, relay; "v6" for a public IPv6 one. */
export function addressKinds(sdp, candidates = []) {
  const all = [...(sdp ?? "").split("\r\n").filter((line) => line.startsWith("a=candidate:")), ...candidates.map((c) => c.candidate)].filter((text) => !/ tcp /i.test(text));
  const kinds = new Set(all.map(kindOf).filter(Boolean));
  if (all.some((text) => /^[23][0-9a-f]{0,3}:/i.test(text.split(" ")[4] ?? ""))) kinds.add("v6");
  return kinds;
}

const reachable = (kinds) => kinds.has("srflx") || kinds.has("relay") || kinds.has("v6");

/** Why two sides did not connect, in words. */
export function whyNot(mine, theirs, name) {
  if (!theirs.size) return `没收到 ${name} 的网络地址`;
  if (!reachable(mine)) return "你这边拿不到公网地址，可能是路由器或防火墙拦了 UDP";
  if (!reachable(theirs)) return `${name} 那边拿不到公网地址，可能是路由器或防火墙拦了 UDP`;
  if (mine.has("relay") || theirs.has("relay")) return "中转服务器也没连通";
  return "两边的网络不能直连，要用中转服务器";
}

/* ---------------- checking the own network ---------------- */

function collect(config, ms) {
  return new Promise((resolve) => {
    const found = [];
    const pc = new RTCPeerConnection(config);
    const done = () => { clearTimeout(timer); pc.close(); resolve(found); };
    const timer = setTimeout(done, ms);
    pc.addEventListener("icecandidate", ({ candidate }) => { if (!candidate) done(); else if (useful(candidate)) found.push(candidate); });
    pc.createDataChannel("check");
    pc.createOffer().then((offer) => pc.setLocalDescription(offer)).catch(done);
  });
}

/**
 * A strict network gives the same socket another public port for every server
 * it talks to, so the address learned from STUN is of no use to the other side.
 * null: cannot be told.
 */
export function isStrict(candidates) {
  const ports = new Map();
  for (const c of candidates) {
    if (c.type !== "srflx" || !c.relatedPort || /:/.test(c.address ?? "")) continue;
    const base = `${c.relatedAddress}:${c.relatedPort}`;
    if (!ports.has(base)) ports.set(base, new Set());
    ports.get(base).add(c.port);
  }
  if (!ports.size) return null;
  return [...ports.values()].some((set) => set.size > 1);
}

export async function checkNetwork(settings = S.state.settings) {
  const relay = iceServers(settings).filter((s) => s.username);
  const [all, each, relayed] = await Promise.all([
    collect({ iceServers: iceServers({ ...settings, turnServer: "" }) }, 5000),
    Promise.all(settings.stunServers.map(async (server) => ({ server, ok: (await collect({ iceServers: [{ urls: `stun:${server}` }] }, 5000)).some((c) => c.type === "srflx") }))),
    relay.length ? collect({ iceServers: relay, iceTransportPolicy: "relay" }, 7000) : null,
  ]);
  const answered = each.filter((x) => x.ok).length;
  return {
    stun: each, answered, publicAddress: all.some((c) => c.type === "srflx"),
    strict: answered > 1 ? isStrict(all) : null, // one server cannot show a difference
    ipv6: addressKinds("", all).has("v6"), relay: relayed && relayed.length > 0,
  };
}
