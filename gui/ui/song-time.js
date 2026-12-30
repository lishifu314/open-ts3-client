// What plays and where in the song we are. No DOM: the page, the lyrics window
// and the tests use it.

const plain = (name) => String(name ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Which client on our server is this bot of the song site? They share only the
 * name, and while a song plays the bot may put the song in front of its own.
 */
export function clientOf(bot, clients) {
  const name = plain(bot.name);
  if (!name) return null;
  const people = clients.filter((c) => c.type === 0);
  return people.find((c) => plain(c.nickname) === name) ?? people.find((c) => plain(c.nickname).endsWith(` - ${name}`)) ?? people.find((c) => plain(c.nickname).includes(name)) ?? null;
}

/** Bots with a song, each with its client on our server: [{ bot, client }]. */
export const playingHere = (state) => (state?.songs?.bots ?? []).filter((bot) => bot.song && (bot.playing || bot.paused)).map((bot) => ({ bot, client: clientOf(bot, state.clients ?? []) })).filter((x) => x.client);

/** The one that we hear: in our channel, and rather one that plays than one that waits. */
export function heardBot(state) {
  const here = Number(state?.self?.channelID ?? 0);
  const list = playingHere(state).filter((x) => x.client.channelID === here);
  return (list.find((x) => x.bot.playing) ?? list[0])?.bot ?? null;
}

/** Seconds into the song now. */
export function placeOf(bot, now = Date.now()) {
  const place = bot.elapsed + (bot.playing ? Math.max(0, now - bot.at) / 1000 : 0);
  return Math.max(0, bot.duration ? Math.min(place, bot.duration) : place);
}

/** What comes out of the speaker was sent a little earlier: the buffer against gaps. */
export const lateBy = (state) => Math.min(2, ((state?.voice?.stats?.bufferMs ?? 0) + 60) / 1000);

/** The line that is being sung: its index, or -1 before the first. */
export function lineAt(lines, seconds) {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle].time <= seconds + 0.05) low = middle + 1; else high = middle;
  }
  return low - 1;
}

/** 187 -> "3:07" */
export function minutes(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "北窗 / 雪线" of a site is "北窗、雪线" here; commas stay as they are. */
export const artistOf = (song) => song.artist || "未知歌手";
