// What a channel's codec setting means for the voice that we send.
//
// A channel names a codec, Opus Voice or Opus Music, and a quality from 0 to
// 10. The bitrates are the ones in TeamSpeak's own client SDK documentation:
// 4096 bit/s for each step of Opus Voice, 7200 for each step of Opus Music.
// gui/ui/codec.js shows the same numbers; test/channel-codec.test.mjs compares.
import { Codec } from "@honeybbq/teamspeak";

const PER_STEP = { voice: 4096, music: 7200 };
export const DEFAULT_CODEC_QUALITY = 6;

/** The quality setting that follows the channel; the other ones have a fixed bitrate. */
export const FOLLOW_CHANNEL = "channel";
/** Following a channel with a low setting does not make the voice worse than this. */
const AT_LEAST = 48_000;

/** The codec settings of a channel: { music, quality, bitsPerSecond }. Old ones (Speex, CELT) count as Opus Voice. */
export function channelCodec(channel) {
  const music = channel?.codec === Codec.OpusMusic;
  const raw = Number(channel?.codecQuality ?? DEFAULT_CODEC_QUALITY);
  const quality = Number.isFinite(raw) ? Math.min(10, Math.max(0, Math.round(raw))) : DEFAULT_CODEC_QUALITY;
  return { music, quality, bitsPerSecond: (quality + 1) * (music ? PER_STEP.music : PER_STEP.voice) };
}

/** What to send into a channel with these audio settings: { music, bitsPerSecond }. */
export function sendingFor(channel, { voiceQuality, bitrateKbps }) {
  const { music, bitsPerSecond } = channelCodec(channel);
  return { music, bitsPerSecond: voiceQuality === FOLLOW_CHANNEL ? Math.max(AT_LEAST, bitsPerSecond) : bitrateKbps * 1000 };
}
