// What stands in a QR code: the way to a channel, or to a person. It is an
// ordinary TeamSpeak link, "ts3server://host?port=…&cid=…", with a few words of
// our own that other clients pass over: whoever scans it with the official app
// at least gets to the server. Nothing here touches the page, so the tests can
// use it as it is.

const PORT = 9987;

const clean = (value, max) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);

/** "host:port" as it is typed; the usual port is left out. */
const together = (host, port) => (port && port !== PORT ? `${host}:${port}` : host);
function apart(address) {
  const m = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(String(address ?? "").trim());
  return m ? { host: m[1], port: Number(m[2]) || PORT } : { host: "", port: PORT };
}

/**
 * `server`: { address, uid, name, password }, `channel`: { id, name, password } or
 * null, `friend`: { uid, name } or null.
 */
export function inviteLink({ server, channel = null, friend = null }) {
  const { host, port } = apart(server.address);
  const q = [["port", port], ["password", server.password], ["cid", channel?.id], ["channel", channel?.name], ["channelpassword", channel?.password],
    ["sid", server.uid], ["sname", server.name], ["friend", friend?.uid], ["name", friend?.name]];
  return `ts3server://${host}?${q.filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
}

/** The same the other way round, or null when it is something else. */
export function readInvite(text) {
  const value = String(text ?? "").trim();
  // https://www.teamspeak.com/invite/host/?port=… is what the official client copies.
  const web = /^https?:\/\/(?:www\.)?(?:teamspeak\.com\/invite|invite\.teamspeak\.com)\/([^/?#]+)\/?(\?.*)?$/i.exec(value);
  const own = /^ts3server:\/\/([^/?#]+)\/?(\?[^#]*)?/i.exec(value);
  const found = own ?? web;
  if (!found) return null;
  let q;
  let host;
  try {
    q = new URLSearchParams(found[2] ?? "");
    host = decodeURIComponent(found[1]);
  } catch { return null; }
  const at = apart(host);
  if (!/^(?:[\p{L}\p{N}](?:[\p{L}\p{N}.-]*[\p{L}\p{N}])?|\[[0-9a-f:.]+\])$/iu.test(at.host)) return null;
  const port = Number(q.get("port")) || at.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const cid = Number(q.get("cid"));
  const channel = Number.isSafeInteger(cid) && cid > 0 ? cid : 0;
  const uid = q.get("friend") ?? "";
  return {
    server: { address: together(at.host, port), uid: clean(q.get("sid"), 64), name: clean(q.get("sname"), 80), password: clean(q.get("password"), 300) },
    channel: channel || q.get("channel") ? { id: channel, name: clean(q.get("channel"), 100), password: clean(q.get("channelpassword"), 300) } : null,
    friend: /^[A-Za-z0-9+/=]{8,64}$/.test(uid) ? { uid, name: clean(q.get("name"), 80) } : null,
  };
}

/** Whether an invitation leads to the server that we are on: { address, uid }. A server can have several addresses. */
export function sameServer(invited, ours) {
  if (invited.uid && ours.uid) return invited.uid === ours.uid;
  const [a, b] = [apart(invited.address), apart(ours.address)];
  return a.host.toLowerCase() === b.host.toLowerCase() && a.port === b.port;
}
