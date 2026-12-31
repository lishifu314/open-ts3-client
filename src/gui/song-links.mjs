// A link to a list of songs, as people copy it from other programs, often with
// words around it -> { platform, id, kind }. Short links have to be followed first.

const KINDS = [
  ["netease", "playlist", /music\.163\.com\/.*?(?:playlist|toplist)(?:\?(?:[^\s#]*?&)?id=|\/)(\d{3,20})/i],
  ["netease", "album", /music\.163\.com\/.*?album(?:\?(?:[^\s#]*?&)?id=|\/)(\d{3,20})/i],
  ["qq", "playlist", /y\.qq\.com\/.*?(?:playlist\/|taoge\.html\?(?:[^\s#]*?&)?id=|playlist\.html\?(?:[^\s#]*?&)?id=)(\d{3,20})/i],
  ["spotify", "playlist", /(?:open\.spotify\.com\/(?:intl-[\w-]+\/)?playlist\/|spotify:playlist:)([A-Za-z0-9]{16,40})/],
  ["youtube", "playlist", /(?:youtube\.com|youtu\.be)\/[^\s#]*?[?&]list=([\w-]{10,60})/i],
  ["netease", "song", /music\.163\.com\/.*?song(?:\?(?:[^\s#]*?&)?id=|\/)(\d{3,20})/i],
  ["qq", "song", /y\.qq\.com\/.*?(?:songDetail\/|song\.html\?(?:[^\s#]*?&)?song(?:mid|id)=|playsong\.html\?(?:[^\s#]*?&)?song(?:mid|id)=)(\w{6,20})/i],
  ["spotify", "song", /(?:open\.spotify\.com\/(?:intl-[\w-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{16,40})/],
  ["youtube", "song", /(?:youtube\.com\/(?:watch\?(?:[^\s#]*?&)?v=|shorts\/)|youtu\.be\/)([\w-]{11})/i],
  ["kugou", "playlist", /kugou\.com\/.*?(?:songlist\/|special\/single\/|global_collection_id=)([\w-]{3,60})/i],
];
/** Hosts that only lead on to one of the above. */
const SHORT = /^(?:163cn\.tv|c\d*\.y\.qq\.com|spotify\.link|t\d*\.kugou\.com)$/i;
const HOPS = 5;

export function readLink(text) {
  const value = String(text ?? "").trim();
  for (const [platform, kind, pattern] of KINDS) {
    const id = pattern.exec(value)?.[1];
    if (id) return { platform, kind, id };
  }
  return /^\d{5,20}$/.test(value) ? { platform: "netease", kind: "playlist", id: value } : null;
}

/** The same for short links. `fetcher` is for the tests. */
export async function followLink(text, fetcher = fetch) {
  const direct = readLink(text);
  if (direct) return direct;
  let address = /https?:\/\/[^\s"'<>\u4e00-\u9fff（）()]+/i.exec(String(text ?? ""))?.[0] ?? "";
  for (let i = 0; i < HOPS && address; i += 1) {
    let url;
    try { url = new URL(address); } catch { return null; }
    if (!SHORT.test(url.hostname)) return null; // we go nowhere else
    url.protocol = "https:";
    const res = await fetcher(url.href, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14) Mobile" } });
    const next = res.headers.get("location") ?? "";
    const page = next ? "" : (await res.text().catch(() => "")).slice(0, 200_000);
    const found = readLink(next) ?? readLink(decode(next)) ?? readLink(page.replaceAll("\\/", "/"));
    if (found) return found;
    address = next ? new URL(next, url).href : "";
  }
  return null;
}
const decode = (value) => { try { return decodeURIComponent(value); } catch { return ""; } };

/** Which song other programs say that they share: "分享周杰伦的单曲《晴天》: https://…", "周杰伦《晴天》 https://…". Null for a list. */
export function readShared(words) {
  const all = String(words ?? "").replace(/https?:\/\/\S+/g, " ").replace(/[（(]来自[^）)]*[）)]/g, " ").replace(/@\S+/g, " ");
  const m = /^(.*?)《([^《》]{1,100})》(.*)$/s.exec(all);
  if (!m || /歌单|专辑|播客|电台/.test(m[1])) return null;
  const artist = m[1].replace(/.*分享/s, "").replace(/(?:创建|演唱|发布)?的(?:单曲|歌曲|歌|音乐)?\s*$/, "").replace(/^[\s:：]+|[\s:：]+$/g, "");
  return { name: m[2].trim(), artist: artist.slice(0, 100) };
}

/* ---------------- the same song elsewhere ---------------- */

// By hand: the Node inside the phone app has no tables of letters.
const SIGNS = /[\s\u0000-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u00bf\u2000-\u206f\u2190-\u2bff\u3000-\u303f\u30fb\uff00-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/g;
/** Without what is in brackets, and without spaces and signs. */
const plain = (name) => String(name ?? "").toLowerCase().normalize("NFKC").replace(/[（(［[【].*?[）)\]］】]/g, "").replace(/\b(?:feat|ft)\.?\s.*$/, "").replace(SIGNS, "");
const people = (artist) => String(artist ?? "").split(/\s*[/、,&;]\s*|\s+(?:feat|ft)\.?\s+/i).map(plain).filter(Boolean);

/** The one of `found` that is this song, or null: same name, and a singer or the length has to fit. */
export function sameSong(song, found) {
  const name = plain(song.name);
  const singers = people(song.artist);
  let best = null;
  for (const other of found) {
    const theirs = plain(other.name);
    if (!name || !theirs || (theirs !== name && !(name.length > 3 && theirs.includes(name)) && !(theirs.length > 3 && name.includes(theirs)))) continue;
    const singer = people(other.artist).some((x) => singers.some((y) => x === y || (x.length > 2 && y.includes(x)) || (y.length > 2 && x.includes(y))));
    const off = song.duration && other.duration ? Math.abs(song.duration - other.duration) : 30;
    if (!singer && off > 3) continue;
    const score = (theirs === name ? 4 : 0) + (singer ? 6 : 0) - Math.min(off, 60) / 6;
    if (score > (best?.score ?? 0)) best = { other, score };
  }
  return best?.other ?? null;
}
