// The codec of a channel, in the words and numbers of the official client.
// The bitrates are those of src/channel-codec.mjs.
const FRAMES = 50; // packets a second, 20 ms each
const HEADERS = 45; // bytes around the sound in each packet: IP, UDP and TeamSpeak's own

export const bitsOf = (music, quality) => (quality + 1) * (music ? 7200 : 4096);
export const codecName = (music) => (music ? "Opus Music" : "Opus Voice");

/** KiB/s while someone talks, as the official client shows it. */
export const bandwidth = (music, quality) => (((Math.ceil(bitsOf(music, quality) / 8 / FRAMES) + HEADERS) * FRAMES) / 1024).toFixed(2);

export const codecText = (music, quality) => `${codecName(music)}，${quality} 档，${bandwidth(music, quality)} KiB/s`;
