import assert from "node:assert/strict";
import test from "node:test";

import {
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_SAMPLES,
  CAPTURE_FILTER_LATENCY_MS,
  DEFAULT_BITRATE_KBPS,
  DEFAULT_CAPTURE_PROCESSING,
  DEFAULT_VOICE_QUALITY,
  MAX_BITRATE_KBPS,
  PcmFramer,
  VOICE_QUALITY_PRESETS,
  bitrateForQuality,
  buildCaptureArgs,
  buildCaptureFilter,
  captureFilterLatencyMs,
  normalizeCaptureProcessing,
  normalizeVoiceQuality,
  isVoiced,
  listAudioInputs,
  normalizeBitrate,
  normalizeVadThreshold,
  normalizeVolume,
  parseDshowAudioDevices,
  pcmRms,
} from "../src/audio.mjs";

function sinePcm(samples = AUDIO_FRAME_SAMPLES, amplitude = 8000, frequency = 440) {
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const value = Math.round(Math.sin((2 * Math.PI * frequency * i) / 48000) * amplitude);
    pcm.writeInt16LE(value, i * 2);
  }
  return pcm;
}

test("numeric option validators clamp or reject out-of-range values", () => {
  assert.equal(normalizeVolume(undefined), 100);
  assert.equal(normalizeVolume("55"), 55);
  assert.equal(normalizeVolume(0), 0);
  assert.equal(normalizeVolume(101), 100);
  assert.equal(normalizeVolume("loud"), 100);

  assert.equal(normalizeVadThreshold(undefined), 0.005);
  assert.equal(normalizeVadThreshold("0"), 0);
  assert.equal(normalizeVadThreshold(2), 1);
  assert.equal(normalizeVadThreshold(-1), 0);
  assert.equal(normalizeVadThreshold("x"), 0.005);

  assert.equal(normalizeBitrate(undefined), 48);
  assert.equal(normalizeBitrate(64.7), 65);
  assert.equal(normalizeBitrate(1), 6);
  assert.equal(normalizeBitrate(999), 96, "ceiling keeps 20 ms frames under the 484-byte TS3 limit");
  assert.equal(normalizeBitrate(256), 96, "old 256 kbps configs are clamped, not rejected");
  assert.equal(normalizeBitrate("fast"), 48);
});

test("voice quality presets map to bitrates and the default is standard 48 kbps", () => {
  assert.equal(DEFAULT_BITRATE_KBPS, 48);
  assert.equal(MAX_BITRATE_KBPS, 96);
  assert.equal(DEFAULT_VOICE_QUALITY, "standard");
  assert.deepEqual(
    Object.fromEntries(Object.entries(VOICE_QUALITY_PRESETS).map(([k, v]) => [k, v.bitrateKbps])),
    { economy: 24, standard: 48, clear: 64 },
  );
  assert.equal(bitrateForQuality("economy"), 24);
  assert.equal(bitrateForQuality("standard"), 48);
  assert.equal(bitrateForQuality("clear"), 64);
  assert.equal(bitrateForQuality("custom", 40), 40);
  assert.equal(bitrateForQuality("custom", 500), 96);
  assert.equal(bitrateForQuality("nonsense", 40), 40, "unknown preset behaves as custom");
  assert.equal(normalizeVoiceQuality("CLEAR"), "clear");
  assert.equal(normalizeVoiceQuality("bogus"), "standard");
  assert.equal(normalizeVoiceQuality("custom"), "custom");
  for (const preset of Object.values(VOICE_QUALITY_PRESETS)) {
    assert.ok(preset.bitrateKbps <= MAX_BITRATE_KBPS);
  }
});

test("capture processing builds the ffmpeg filter chain and reports its latency", () => {
  assert.deepEqual(DEFAULT_CAPTURE_PROCESSING, { highpass: true, denoise: true, agc: false });
  assert.equal(buildCaptureFilter(), "highpass=f=80,afftdn=nr=12:nf=-40");
  assert.equal(buildCaptureFilter({ highpass: false, denoise: false, agc: false }), "");
  assert.equal(buildCaptureFilter({ highpass: true, denoise: false, agc: true }), "highpass=f=80,speechnorm=e=6:r=0.0005:l=1");
  assert.equal(captureFilterLatencyMs(), CAPTURE_FILTER_LATENCY_MS.denoise);
  assert.equal(captureFilterLatencyMs({ highpass: true, denoise: true, agc: true }), 40);
  assert.equal(captureFilterLatencyMs({ highpass: false, denoise: false, agc: false }), 0);
  assert.deepEqual(normalizeCaptureProcessing({ agc: true, denoise: "yes" }), { highpass: true, denoise: true, agc: true });
  assert.deepEqual(normalizeCaptureProcessing(null), DEFAULT_CAPTURE_PROCESSING);
  assert.doesNotMatch(buildCaptureFilter({ highpass: true, denoise: true, agc: true }), /dynaudnorm/, "no multi-second lookahead filter");
});

test("PCM RMS and voice activity detect silence and signal", () => {
  const silent = Buffer.alloc(AUDIO_FRAME_BYTES);
  const tone = sinePcm();
  assert.equal(pcmRms(silent), 0);
  assert.ok(pcmRms(tone) > 4000);
  assert.equal(pcmRms(Buffer.alloc(0)), 0);
  assert.equal(pcmRms(Buffer.alloc(1)), 0);
  assert.equal(isVoiced(silent, 0.005), false);
  assert.equal(isVoiced(tone, 0.005), true);
  assert.equal(isVoiced(silent, 0), true, "threshold 0 disables VAD");
  assert.equal(isVoiced(tone, 0.8), false);
});

test("PcmFramer reassembles arbitrary chunks into exact 20 ms frames", () => {
  const framer = new PcmFramer();
  const frames = [];
  const source = Buffer.concat([sinePcm(), sinePcm(), sinePcm(100)]);
  frames.push(...framer.push(source.subarray(0, 333)));
  frames.push(...framer.push(source.subarray(333, 5000)));
  frames.push(...framer.push(source.subarray(5000)));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].length, AUDIO_FRAME_BYTES);
  assert.deepEqual(frames[0], source.subarray(0, AUDIO_FRAME_BYTES));
  assert.deepEqual(frames[1], source.subarray(AUDIO_FRAME_BYTES, AUDIO_FRAME_BYTES * 2));
  framer.reset();
  frames.push(...framer.push(sinePcm()));
  assert.equal(frames.length, 3, "partial bytes were discarded by reset");
});

test("parseDshowAudioDevices keeps only audio endpoints", () => {
  const sample = [
    '[dshow @ 000] "Integrated Camera" (video)',
    '[dshow @ 000]   Alternative name "@device_pnp_foo"',
    '[dshow @ 000] "WebcastMate VirtualCamera" (none)',
    '[dshow @ 000] "Microphone (Realtek(R) Audio)" (audio)',
    '[dshow @ 000]   Alternative name "@device_cm_bar"',
    '[dshow @ 000] "CABLE Output (VB-Audio Virtual Cable)" (audio)',
  ].join("\r\n");
  assert.deepEqual(parseDshowAudioDevices(sample), [
    "Microphone (Realtek(R) Audio)",
    "CABLE Output (VB-Audio Virtual Cable)",
  ]);
});

test("capture arguments target 48 kHz mono 16-bit PCM on every platform", () => {
  const windows = buildCaptureArgs({ platform: "win32", format: "dshow", device: "Mic (USB)" });
  assert.ok(windows.includes("-nostdin"));
  const dshowIndex = windows.indexOf("dshow");
  assert.deepEqual(windows.slice(dshowIndex - 1, dshowIndex + 5), ["-f", "dshow", "-audio_buffer_size", "40", "-i", "audio=Mic (USB)"]);
  assert.ok(!windows.includes("-af"), "no filter when processing is not requested");
  assert.deepEqual(windows.slice(-12), ["-vn", "-ac", "1", "-ar", "48000", "-acodec", "pcm_s16le", "-flush_packets", "1", "-f", "s16le", "pipe:1"]);

  const filtered = buildCaptureArgs({ platform: "win32", format: "dshow", device: "Mic", processing: { highpass: true, denoise: false, agc: false } });
  assert.deepEqual(filtered.slice(filtered.indexOf("-af"), filtered.indexOf("-af") + 2), ["-af", "highpass=f=80"]);
  const allOff = buildCaptureArgs({ platform: "win32", format: "dshow", device: "Mic", processing: { highpass: false, denoise: false, agc: false } });
  assert.ok(!allOff.includes("-af"));

  const linux = buildCaptureArgs({ platform: "linux", format: null });
  assert.ok(linux.includes("pulse"));
  assert.equal(linux.at(-1), "pipe:1");

  const mac = buildCaptureArgs({ platform: "darwin", format: "avfoundation", device: ":0" });
  assert.ok(mac.includes("avfoundation"));
  assert.equal(mac.at(-1), "pipe:1");

  assert.throws(() => buildCaptureArgs({ platform: "plan9" }), /没有默认音频输入/);
  assert.throws(() => buildCaptureArgs({ platform: "win32", format: "dshow", device: "" }), /设备名/);
});

test("listAudioInputs returns a clear note on non-Windows platforms", async () => {
  const listed = await listAudioInputs({ platform: "linux" });
  assert.deepEqual(listed.devices, []);
  assert.match(listed.note, /pulse/);
});
