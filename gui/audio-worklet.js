// AudioWorklet processors for the browser audio bridge.
// Wire format: 20 ms frames of 48 kHz signed 16-bit PCM, mono or interleaved
// stereo, one a message.
/* global sampleRate, currentTime, registerProcessor, AudioWorkletProcessor */

const WIRE_RATE = 48000;
const FRAME_SAMPLES = 960;

/** Microphone -> frames of 960 Int16 samples, or 960 interleaved pairs in stereo, posted to the main thread. */
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.channels = options?.processorOptions?.channels === 2 ? 2 : 1;
    this.step = sampleRate / WIRE_RATE; // input samples per output sample
    this.pos = 0; // fractional read position for resampling
    this.prev = [0, 0];
    this.frame = new Int16Array(FRAME_SAMPLES * this.channels);
    this.fill = 0;
    this.frames = 0;
  }

  emit(value) {
    const v = value > 1 ? 1 : value < -1 ? -1 : value;
    this.frame[this.fill++] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
    if (this.fill === this.frame.length) {
      const out = this.frame;
      this.frame = new Int16Array(out.length);
      this.fill = 0;
      this.frames += 1;
      this.port.postMessage(out.buffer, [out.buffer]);
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const n = input[0].length;
    let sides = this.channels === 2 ? [input[0], input[1] ?? input[0]] : [input[0]];
    if (this.channels === 1 && input.length > 1) {
      // Down-mix to mono.
      const mono = new Float32Array(n);
      for (let c = 0; c < input.length; c += 1) {
        const ch = input[c];
        for (let i = 0; i < n; i += 1) mono[i] += ch[i] / input.length;
      }
      sides = [mono];
    }
    if (this.step === 1) {
      for (let i = 0; i < n; i += 1) for (const side of sides) this.emit(side[i]);
      return true;
    }
    // Linear resampling to 48 kHz when the context runs at another rate.
    while (this.pos < n) {
      const i = Math.floor(this.pos);
      const frac = this.pos - i;
      sides.forEach((side, c) => {
        const a = i === 0 ? this.prev[c] : side[i - 1];
        this.emit(a + (side[i] - a) * frac);
      });
      this.pos += this.step;
    }
    this.pos -= n;
    this.prev = sides.map((side) => side[n - 1]);
    return true;
  }
}

/**
 * Ring buffer of received frames -> speaker, with prebuffer and a latency cap.
 * Frames are mono (960 samples) or interleaved stereo (1920). An underrun while
 * audio is still arriving deepens the prebuffer, so a device with uneven
 * delivery settles at the depth it needs instead of breaking up all the time.
 */
class PlaybackProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const ms = Number(options?.processorOptions?.prebufferMs) || 40;
    this.capacity = WIRE_RATE; // 1 s of storage; the latency cap is far lower
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.read = 0;
    this.size = 0;
    this.prebuffer = Math.round((WIRE_RATE * ms) / 1000);
    this.maxPrebuffer = Math.max(this.prebuffer, Math.round(WIRE_RATE * 0.2));
    this.playing = false;
    this.overflowDrops = 0;
    this.underruns = 0;
    this.emptiedAt = -1;
    this.step = WIRE_RATE / sampleRate; // wire samples per output sample
    this.pos = 0;
    this.l0 = 0; this.r0 = 0; // previous and current wire samples
    this.l1 = 0; this.r1 = 0;
    this.gain = 0; // ramps over 5 ms at start/stop, so gaps do not click
    this.ramp = 1 / (sampleRate * 0.005);
    this.lastStats = 0;
    this.port.onmessage = (event) => {
      const msg = event.data;
      if (msg instanceof ArrayBuffer) this.push(new Int16Array(msg));
      else if (msg && msg.type === "flush") {
        this.read = 0; this.size = 0; this.playing = false; this.emptiedAt = -1;
      }
    };
  }

  push(samples) {
    const stereo = samples.length === FRAME_SAMPLES * 2;
    const count = stereo ? samples.length / 2 : samples.length;
    if (this.emptiedAt >= 0) {
      // Audio resumed right after we ran dry: late delivery, not a pause in speech.
      if (currentTime - this.emptiedAt < 0.1) {
        this.underruns += 1;
        this.prebuffer = Math.min(this.maxPrebuffer, this.prebuffer + FRAME_SAMPLES);
      }
      this.emptiedAt = -1;
    }
    // Drop whole old frames rather than let latency build up.
    const maxBuffered = this.prebuffer + WIRE_RATE * 0.16;
    while (this.size + count > maxBuffered && this.size >= FRAME_SAMPLES) {
      this.read = (this.read + FRAME_SAMPLES) % this.capacity;
      this.size -= FRAME_SAMPLES;
      this.overflowDrops += 1;
    }
    let w = (this.read + this.size) % this.capacity;
    for (let i = 0; i < count; i += 1) {
      this.left[w] = (stereo ? samples[i * 2] : samples[i]) / 32768;
      this.right[w] = stereo ? samples[i * 2 + 1] / 32768 : this.left[w];
      w = w + 1 === this.capacity ? 0 : w + 1;
    }
    this.size += count;
  }

  advance() {
    this.l0 = this.l1; this.r0 = this.r1;
    this.l1 = this.left[this.read];
    this.r1 = this.right[this.read];
    this.read = this.read + 1 === this.capacity ? 0 : this.read + 1;
    this.size -= 1;
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const n = out[0].length;
    const L = out[0];
    const R = out[1];
    if (!this.playing && this.size >= this.prebuffer) this.playing = true;
    for (let i = 0; i < n; i += 1) {
      let live = false;
      if (this.playing) {
        this.pos += this.step;
        while (this.pos >= 1 && this.size > 0) { this.advance(); this.pos -= 1; }
        if (this.pos >= 1) {
          this.playing = false; // ran dry: prebuffer again
          this.pos = 0;
          this.emptiedAt = currentTime;
        } else live = true;
      }
      this.gain = live ? Math.min(1, this.gain + this.ramp) : Math.max(0, this.gain - this.ramp);
      // Linear interpolation; at 48 kHz pos is always 0 and this is exact.
      const f = this.step === 1 ? 1 : this.pos;
      const l = (this.l0 + (this.l1 - this.l0) * f) * this.gain;
      const r = (this.r0 + (this.r1 - this.r0) * f) * this.gain;
      if (R) { L[i] = l; R[i] = r; } else L[i] = (l + r) / 2;
    }
    if (currentTime - this.lastStats > 0.5) {
      this.lastStats = currentTime;
      this.port.postMessage({
        type: "stats",
        bufferedMs: Math.round((this.size / WIRE_RATE) * 1000),
        underruns: this.underruns,
        overflowDrops: this.overflowDrops,
      });
    }
    return true;
  }
}

registerProcessor("ots3-capture", CaptureProcessor);
registerProcessor("ots3-playback", PlaybackProcessor);
