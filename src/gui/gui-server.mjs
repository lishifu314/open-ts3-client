import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fromNodeWritable } from "@honeybbq/teamspeak";
import { STATE_SECTIONS } from "./controller.mjs";
import { getFile, imageType, pictureType, putFile } from "./file-store.mjs";
import { MAX_PCM_BYTES, makeSound, readSound, shareSound } from "./sounds.mjs";
import { MAX_STICKER_BYTES, shareSticker } from "./stickers.mjs";
import { explainError } from "./ts3-errors.mjs";
import { filePath } from "./ts3-actions.mjs";
import { readRange, videoType } from "./videos.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webp": "image/webp",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
};

/** CSP for the GUI; the audio WebSocket is allowed only on this server's own origin. */
function contentSecurityPolicy(wsOrigin) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self'${wsOrigin ? ` ${wsOrigin}` : ""}`,
    "media-src 'self' blob:",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function defaultGuiDir() {
  return path.resolve(__dirname, "../../gui");
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

async function readJsonBody(req, limit = 128 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new HttpError(413, "请求体过大");
    chunks.push(chunk);
  }
  if (total === 0) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "请求体不是合法 JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpError(400, "请求体需要 JSON 对象");
  }
  return parsed;
}

async function readBytes(req, limit) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total <= limit) chunks.push(chunk);
    else if (total > limit * 8) break; // read on for a while: who is cut off while sending never sees the answer
  }
  if (total > limit) throw new HttpError(413, "太大了");
  return Buffer.concat(chunks);
}

/** `forever`: the address changes when the picture does. */
function sendImage(res, data, type, forever) {
  res.writeHead(200, {
    "Content-Type": type,
    "Content-Length": data.length,
    "Content-Disposition": "inline",
    "Cache-Control": forever ? "private, max-age=31536000, immutable" : "private, max-age=600",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(data);
}

/** RFC 6266: a plain ASCII name for old software, the real one in UTF-8. */
function attachment(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function safeStaticPath(root, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const relative = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const resolved = path.resolve(root, relative);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return null;
  return resolved;
}

/**
 * Local HTTP + SSE server for the GUI. It has no authentication because it only
 * binds to loopback by default; do not expose it to untrusted networks.
 */
export async function createGuiServer({
  controller,
  port = 38473,
  host = "127.0.0.1",
  guiDir = defaultGuiDir(),
  autoFallbackPort = true,
} = {}) {
  if (!controller) throw new Error("createGuiServer 需要 controller");
  const root = path.resolve(guiDir);
  const sseClients = new Set();
  let wsOrigin = null;
  let ownOrigin = null;

  /**
   * Any web page can send requests to a local port. A browser names the page in
   * Origin, and a rebound DNS name shows in Host, so requests from other pages
   * are refused before they can use this account on the server.
   */
  function checkSender(req) {
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== ownOrigin) throw new HttpError(403, "不接受其他网页的请求");
    const name = String(req.headers.host ?? "").replace(/:\d+$/, "");
    if (!["127.0.0.1", "localhost", "[::1]", host].includes(name)) throw new HttpError(403, "地址不正确");
  }

  async function handleApi(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    if (route.startsWith("POST /api/action/")) {
      const body = await readJsonBody(req);
      const result = await controller.action(url.pathname.slice("/api/action/".length), body);
      return sendJson(res, 200, { ok: true, ...result });
    }
    switch (route) {
      case "GET /api/avatar": {
        const image = await controller.getAvatar(url.searchParams.get("uid") ?? "", url.searchParams.get("hash") ?? "");
        if (!image) throw new HttpError(404, "没有头像");
        return sendImage(res, image.data, image.type, true); // the address holds the hash
      }
      case "POST /api/avatar":
        return sendJson(res, 200, { ok: true, ...(await controller.setAvatar(await readBytes(req, 2 * 1024 * 1024))) });
      case "POST /api/identity": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, ...controller.importIdentity(body.identity, body.profileID) });
      }
      case "GET /api/song-cover": {
        const image = await controller.songSite.cover(url.searchParams.get("key") ?? "").catch(() => null);
        if (!image) throw new HttpError(404, "没有封面");
        return sendImage(res, image.data, image.type, true); // the key is made from its address
      }
      case "GET /api/sticker": {
        const { data, type } = controller.stickers.read(url.searchParams.get("id") ?? "");
        return sendImage(res, data, type, true); // the id is made from the content
      }
      case "POST /api/sticker": {
        const data = await readBytes(req, MAX_STICKER_BYTES);
        if (url.searchParams.get("to") !== "server") return sendJson(res, 200, { ok: true, ...controller.stickers.add(data) });
        try {
          return sendJson(res, 200, { ok: true, ...(await shareSticker(controller, data)) });
        } catch (error) { throw explainError(error); }
      }
      case "GET /api/sound": {
        const data = await readSound(controller, url.searchParams.get("from") ?? "", url.searchParams.get("file") ?? "").catch((error) => { throw explainError(error); });
        return sendImage(res, data, "audio/ogg", true); // the name is made from the content
      }
      case "POST /api/sound": {
        const q = url.searchParams;
        const pcm = await readBytes(req, MAX_PCM_BYTES);
        const { file, data } = makeSound(pcm, q.get("channels") === "2" ? 2 : 1, { sign: q.get("sign"), name: q.get("name") });
        try {
          return sendJson(res, 200, { ok: true, file, ...(q.get("to") === "server" ? await shareSound(controller, file, data) : controller.sounds.add(file, data)) });
        } catch (error) { throw explainError(error); }
      }
      case "GET /api/file":
        if (url.searchParams.get("play") === "1") return sendVideo(req, res, url);
        return url.searchParams.get("view") === "1" ? sendPicture(res, url) : sendFile(res, url);
      case "POST /api/file":
        return receiveFile(req, res, url);
      case "GET /api/health":
        return sendJson(res, 200, { ok: true, service: "open-ts3-client-gui", timestamp: Date.now() });
      case "GET /api/bootstrap":
      case "GET /api/state":
        return sendJson(res, 200, { ok: true, state: controller.getState() });
      case "POST /api/connect": {
        const body = await readJsonBody(req);
        const result = await controller.connect(body.profile ?? body, {
          save: body.save !== false,
          settings: body.settings ?? null,
          autoVoice: Object.hasOwn(body, "autoVoice") ? Boolean(body.autoVoice) : null,
        });
        return sendJson(res, 200, { ok: true, ...result, state: controller.getState() });
      }
      case "POST /api/disconnect":
        return sendJson(res, 200, { ok: true, ...(await controller.disconnect()), state: controller.getState() });
      case "POST /api/message": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, ...(await controller.sendMessage(body.text)), state: controller.getState() });
      }
      case "POST /api/join": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, {
          ok: true,
          ...(await controller.joinChannel(body.channelID, body.password ?? "")),
          state: controller.getState(),
        });
      }
      case "POST /api/voice": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, ...(await controller.setVoice(body)), state: controller.getState() });
      }
      case "POST /api/music-url": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, musicUrl: controller.setMusicUrl(body.url), state: controller.getState() });
      }
      case "POST /api/mute": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, ...(await controller.setMute(body)), state: controller.getState() });
      }
      case "POST /api/audio/refresh":
        return sendJson(res, 200, { ok: true, audio: await controller.refreshAudio(), state: controller.getState() });
      case "POST /api/profiles/delete": {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { ok: true, removed: controller.removeProfile(body.id), state: controller.getState() });
      }
      case "POST /api/chat/clear":
        controller.clearChat();
        return sendJson(res, 200, { ok: true, state: controller.getState() });
      case "POST /api/logs/clear":
        controller.clearLogs();
        return sendJson(res, 200, { ok: true, state: controller.getState() });
      default:
        throw new HttpError(404, "接口不存在");
    }
  }

  const fileTarget = (url) => {
    const channelID = Number(url.searchParams.get("channel"));
    if (!Number.isSafeInteger(channelID) || channelID <= 0) throw new HttpError(400, "频道不正确");
    const password = url.searchParams.get("password");
    return { client: controller._connected(), channelID: BigInt(channelID), file: filePath(url.searchParams.get("path")), options: password ? { password } : {} };
  };

  /** A picture to show in the chat. `v` names its version, so it can be kept. */
  async function sendPicture(res, url) {
    const { client, channelID, file, options } = fileTarget(url);
    if (!pictureType(file)) throw new HttpError(415, "不是图片");
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    const version = url.searchParams.get("v") ?? "";
    let data;
    try {
      data = await controller.pictures.get(client, { channelID, file, version, options }, gone.signal);
    } catch (error) {
      throw explainError(error);
    }
    const type = imageType(data);
    if (!type) throw new HttpError(415, "不是图片");
    sendImage(res, data, type, Boolean(version));
  }

  /** A video to play. The player asks for the parts that it wants. */
  async function sendVideo(req, res, url) {
    const { client, channelID, file, options } = fileTarget(url);
    const type = videoType(file);
    if (!type) throw new HttpError(415, "不是能放的视频");
    const gone = new AbortController();
    res.on("close", () => gone.abort());
    let video;
    try {
      video = await controller.videos.open(client, { channelID, file, version: url.searchParams.get("v") ?? "", size: Number(url.searchParams.get("size")) || 0, options });
    } catch (error) {
      throw explainError(error);
    }
    try {
      const range = readRange(req.headers.range, video.size);
      if (range === false) { res.writeHead(416, { "Content-Range": `bytes */${video.size}` }); return void res.end(); }
      const { start, end } = range ?? { start: 0, end: video.size - 1 };
      res.writeHead(range ? 206 : 200, {
        "Content-Type": type, "Content-Length": end - start + 1, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        ...(range ? { "Content-Range": `bytes ${start}-${end}/${video.size}` } : {}),
      });
      for (let at = start; at <= end && !gone.signal.aborted;) {
        const part = await controller.videos.read(video, at, end, gone.signal);
        if (!part) break;
        at += part.length;
        if (!res.write(part) && !gone.signal.aborted) await new Promise((resolve) => { res.once("drain", resolve); res.once("close", resolve); });
      }
      res.end();
    } catch {
      res.destroy(); // cut off, not a short file
    } finally {
      controller.videos.leave(video);
    }
  }

  /** A channel file, straight from the TeamSpeak server to the browser. Only ever saved, never shown. */
  async function sendFile(res, url) {
    const { client, channelID, file, options } = fileTarget(url);
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      await getFile(client, channelID, file, {
        ...options, signal: abort.signal, dest: fromNodeWritable(res),
        // Set, not sent: they go out with the first bytes, so that a refusal can
        // still be answered as an error.
        onInfo: ({ size }) => {
          res.setHeader("Content-Type", "application/octet-stream");
          if (size !== null) res.setHeader("Content-Length", String(size));
          res.setHeader("Content-Disposition", attachment(path.posix.basename(file)));
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-Content-Type-Options", "nosniff");
        },
      });
      res.end();
    } catch (error) {
      if (res.headersSent) return res.destroy(); // a cut-off download, not a short file
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      throw explainError(error);
    }
  }

  async function receiveFile(req, res, url) {
    const { client, channelID, file, options } = fileTarget(url);
    const size = Number(req.headers["content-length"]);
    if (!Number.isSafeInteger(size) || size <= 0) throw new HttpError(411, "文件是空的");
    const abort = new AbortController();
    req.on("aborted", () => abort.abort());
    try {
      await putFile(client, channelID, file, req, {
        ...options, size, overwrite: url.searchParams.get("overwrite") === "1", signal: abort.signal,
      });
    } catch (error) {
      throw explainError(error);
    }
    return sendJson(res, 200, { ok: true });
  }

  async function handleStatic(req, res, url) {
    const filePath = safeStaticPath(root, url.pathname);
    if (!filePath) throw new HttpError(403, "路径无效");
    let stat;
    try {
      stat = await fs.stat(filePath);
    } catch {
      throw new HttpError(404, "文件不存在");
    }
    if (!stat.isFile()) throw new HttpError(404, "文件不存在");
    const data = await fs.readFile(filePath);
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": data.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": contentSecurityPolicy(wsOrigin),
    });
    res.end(data);
  }

  function handleEvents(req, res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
      "X-Content-Type-Options": "nosniff",
    });
    res.write("retry: 1500\n\n");
    // The first event holds everything; later ones leave out the large sections
    // this page already has. The page merges them.
    const known = Object.fromEntries(STATE_SECTIONS.map((name) => [name, 0]));
    const send = () => {
      try {
        res.write(`event: state\ndata: ${JSON.stringify(controller.getState(known))}\n\n`);
      } catch { /* connection is closing */ }
    };
    send();
    const unsubscribe = controller.subscribe(send);
    const unsignal = controller.onSignal?.((message) => {
      try { res.write(`event: signal\ndata: ${JSON.stringify(message)}\n\n`); } catch { /* connection is closing */ }
    });
    const unalert = controller.alerts?.on((note) => {
      try { res.write(`event: alert\ndata: ${JSON.stringify(note)}\n\n`); } catch { /* connection is closing */ }
    });
    const heartbeat = setInterval(() => {
      try { res.write(": ping\n\n"); } catch { /* connection is closing */ }
    }, 15_000);
    heartbeat.unref?.();
    const cleanup = () => {
      clearInterval(heartbeat);
      unsubscribe();
      unsignal?.();
      unalert?.();
      sseClients.delete(res);
    };
    sseClients.add(res);
    req.on("close", cleanup);
    res.on("error", cleanup);
  }

  /** For NoticeFeed.java: one JSON object a line, and an empty line now and then to show that we live. */
  function handleAlerts(req, res) {
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    res.write("\n");
    const line = (text) => { try { res.write(`${text}\n`); } catch { /* connection is closing */ } };
    const off = controller.alerts.on((note) => { if (note.notify) line(JSON.stringify(note)); });
    let said = "";
    const status = () => { const now = JSON.stringify(controller.alerts.status()); if (now !== said) line(said = now); };
    status();
    const unfollow = controller.subscribe(status);
    const unsing = controller.playing.on((now) => line(JSON.stringify(now)));
    const beat = setInterval(() => line(""), 15_000);
    beat.unref?.();
    sseClients.add(res);
    const cleanup = () => { clearInterval(beat); off(); unfollow(); unsing(); sseClients.delete(res); };
    req.on("close", cleanup);
    res.on("error", cleanup);
  }

  const server = http.createServer((req, res) => {
    (async () => {
      const url = new URL(req.url ?? "/", "http://localhost");
      checkSender(req);
      if (url.pathname === "/api/events" && req.method === "GET") {
        handleEvents(req, res);
        return;
      }
      if (url.pathname === "/api/alerts" && req.method === "GET") {
        handleAlerts(req, res);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") throw new HttpError(405, "请求方法不支持");
      await handleStatic(req, res, url);
    })().catch((error) => {
      if (res.headersSent) {
        try { res.end(); } catch { /* response already closed */ }
        return;
      }
      const status = Number(error?.status) || (error instanceof HttpError ? error.status : 400);
      const message = error?.message ? String(error.message) : "请求失败";
      sendJson(res, status, { ok: false, error: message });
    });
  });

  async function listenOn(preferredPort) {
    await new Promise((resolve, reject) => {
      const onError = (error) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(preferredPort, host);
    });
  }

  let chosenPort = Number(port);
  try {
    await listenOn(chosenPort);
  } catch (error) {
    if (error?.code === "EADDRINUSE" && autoFallbackPort && chosenPort !== 0) {
      chosenPort = 0;
      await listenOn(0);
    } else {
      throw error;
    }
  }

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : chosenPort;
  const url = `http://${host}:${actualPort}`;
  ownOrigin = url;
  wsOrigin = `ws://${host}:${actualPort}`;
  // Browser audio bridge: only pages served by this server may open the socket.
  controller.audioBridge?.attach(server, { allowOrigin: (origin) => origin === url });

  async function close() {
    for (const res of sseClients) {
      try { res.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
    await new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  return { server, controller, host, port: actualPort, url, close };
}
