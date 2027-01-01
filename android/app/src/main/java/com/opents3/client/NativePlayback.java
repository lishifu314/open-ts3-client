package com.opents3.client;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioAttributes;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.os.SystemClock;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Plays the mixed voice from the Node backend (src/gui/native-playback.mjs,
 * which describes the protocol) through AudioTrack. The socket thread fills a
 * ring buffer; an audio-priority thread keeps the track fed from it, with
 * silence when nobody is talking, so the device clock drives playback.
 *
 * How much is kept waiting in the ring follows what this phone needs: more after
 * it ran dry, less again once it has been far from that for a while.
 */
final class NativePlayback {
    private static final String TAG = "OTS3";
    private static final int RATE = 48000;
    private static final int CHANNELS = 2;
    private static final int CHUNK = RATE / 100 * CHANNELS; // 10 ms of samples
    private static final int FRAME = RATE / 50 * CHANNELS;  // 20 ms of samples
    private static final int MIN_PREBUFFER = FRAME * 2;     // 40 ms
    private static final int MAX_PREBUFFER = FRAME * 8;     // 160 ms
    private static final int SPARE = FRAME * 3 / 2;         // this much was always left: too much is waiting
    private static final int CALM = 100 * 60;               // pulls: a minute of sound
    private static final int LONGEST_CALM = CALM * 30;
    private static final int RAMP = RATE / 200;             // 5 ms fades around gaps

    private final File socketFile;
    private final short[] ring = new short[RATE * CHANNELS]; // 1 s; guarded by ring
    private int read;
    private int size;
    private int prebuffer = FRAME * 3; // 60 ms
    private boolean running;           // audio is flowing (prebuffer was reached)
    private long emptiedAt;            // when it ran dry; 0 = not
    private int underruns;
    private int overflowDrops;
    private boolean over;              // the sender said that nothing follows for now
    private int lowest = Integer.MAX_VALUE; // what was left at the worst moment of a calm stretch
    private int calm;                  // pulls since it began
    private int calmEnough = CALM;     // so many before less has to wait; longer after every time it ran dry
    private long levelSum;             // how full the ring was, for the average since the last report
    private int levelCount;

    private volatile float volume = 1f;
    private volatile float phoneCall = 1f; // our share of the volume while the phone rings or is used
    private volatile long quietUntil;      // the headphones are out: nothing from the loudspeaker until Node has decided
    private volatile OutputStream reports;
    private volatile Player player;
    private final AudioManager audio;
    private final PowerManager power;

    private NativePlayback(Context context, File socketFile) {
        this.socketFile = socketFile;
        audio = context.getSystemService(AudioManager.class);
        power = context.getSystemService(PowerManager.class);
        watchHeadphones(context);
    }

    static void start(Context context, File home) {
        NativePlayback self = new NativePlayback(context.getApplicationContext(), new File(home, "playback.sock"));
        Thread thread = new Thread(self::connectLoop, "ots3-playback-socket");
        thread.setDaemon(true);
        thread.start();
    }

    private void watchHeadphones(Context context) {
        Handler main = new Handler(Looper.getMainLooper());
        context.registerReceiver(new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent intent) {
                if (player == null) return;
                quietUntil = SystemClock.elapsedRealtime() + 800;
                report("unplugged");
            }
        }, new IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY), null, main);
        audio.registerAudioDeviceCallback(new AudioDeviceCallback() {
            private boolean first = true; // the first call lists what is there already

            @Override
            public void onAudioDevicesAdded(AudioDeviceInfo[] added) {
                if (first) { first = false; return; }
                for (AudioDeviceInfo device : added) if (device.isSink() && isHeadphone(device.getType())) { report("plugged"); return; }
            }
        }, main);
    }

    private static boolean isHeadphone(int type) {
        switch (type) {
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES:
            case AudioDeviceInfo.TYPE_WIRED_HEADSET:
            case AudioDeviceInfo.TYPE_USB_HEADSET:
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
            case 26: // TYPE_BLE_HEADSET, Android 12
                return true;
            default:
                return false;
        }
    }

    /** Tells Node; not on the main thread, which must not wait for a socket. */
    private void report(String event) {
        new Thread(() -> send("{\"event\":\"" + event + "\"}\n"), "ots3-playback-event").start();
    }

    private void send(String line) {
        OutputStream out = reports;
        if (out == null) return;
        try {
            synchronized (out) { out.write(line.getBytes(StandardCharsets.UTF_8)); }
        } catch (IOException e) {
            // The reading side notices and connects again.
        }
    }

    private void connectLoop() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO);
        while (true) {
            try (LocalSocket socket = new LocalSocket()) {
                socket.connect(new LocalSocketAddress(socketFile.getAbsolutePath(),
                        LocalSocketAddress.Namespace.FILESYSTEM));
                Log.i(TAG, "native playback connected");
                serve(socket);
            } catch (IOException e) {
                // Node is not listening yet, or it closed the connection.
            } catch (RuntimeException e) {
                Log.w(TAG, "native playback failed", e);
            }
            reports = null;
            stopPlayer();
            SystemClock.sleep(500);
        }
    }

    private void serve(LocalSocket socket) throws IOException {
        DataInputStream in = new DataInputStream(new BufferedInputStream(socket.getInputStream(), 16384));
        reports = socket.getOutputStream();
        long lastStats = 0;
        while (true) {
            int type = in.readUnsignedByte();
            int length = in.readInt();
            if (length < 0 || length > 65536) throw new IOException("bad message length " + length);
            byte[] data = new byte[length];
            in.readFully(data);
            switch (type) {
                case 1: push(data); break;
                case 2: flush(); break;
                case 3:
                    stopPlayer();
                    startPlayer(length > 0 && data[0] == 1);
                    break;
                case 4: stopPlayer(); break;
                case 5: if (length > 0) volume = (data[0] & 0xff) / 100f; break;
                case 6: synchronized (ring) { over = true; } break;
                default: break; // a newer backend
            }
            long now = SystemClock.elapsedRealtime();
            if (now - lastStats >= 1000) {
                lastStats = now;
                send(stats());
            }
        }
    }

    private String stats() {
        boolean screen = power == null || power.isInteractive(); // not while holding the ring
        Player p = player;
        synchronized (ring) {
            long level = levelCount == 0 ? -1 : levelSum / levelCount * 1000L / CHANNELS / RATE;
            levelSum = 0;
            levelCount = 0;
            return "{\"bufferedMs\":" + (size * 1000L / CHANNELS / RATE)
                    + ",\"levelMs\":" + level
                    + ",\"front\":" + (Notices.isInFront() ? 1 : 0)
                    + ",\"screen\":" + (screen ? 1 : 0)
                    + ",\"wantedMs\":" + (prebuffer * 1000L / CHANNELS / RATE)
                    + ",\"underruns\":" + underruns
                    + ",\"overflowDrops\":" + overflowDrops
                    + ",\"deviceUnderruns\":" + (p == null ? 0 : p.deviceUnderruns)
                    + ",\"latencyMs\":" + (p == null ? 0 : p.latencyMs) + "}\n";
        }
    }

    private void push(byte[] data) {
        int count = data.length / 2;
        synchronized (ring) {
            over = false;
            if (emptiedAt != 0) {
                // Resumed right after running dry: late delivery, not a pause in speech.
                long missing = SystemClock.elapsedRealtime() - emptiedAt;
                if (missing < 100) {
                    underruns++;
                    prebuffer = Math.min(MAX_PREBUFFER, prebuffer + FRAME * (1 + (int) (missing / 20)));
                    calmEnough = Math.min(LONGEST_CALM, calmEnough * 4);
                    newStretch();
                }
                emptiedAt = 0;
            }
            while (size > 0 && size + count > prebuffer + FRAME * 8) {
                int drop = Math.min(FRAME, size);
                read = (read + drop) % ring.length;
                size -= drop;
                overflowDrops++;
            }
            if (size + count > ring.length) return;
            int w = (read + size) % ring.length;
            for (int i = 0; i < count; i++) {
                ring[w] = (short) ((data[i * 2] & 0xff) | (data[i * 2 + 1] << 8));
                w = w + 1 == ring.length ? 0 : w + 1;
            }
            size += count;
        }
    }

    private void flush() {
        synchronized (ring) {
            size = 0;
            running = false;
            emptiedAt = 0;
        }
    }

    private void newStretch() {
        calm = 0;
        lowest = Integer.MAX_VALUE;
    }

    /** With the ring's lock: what is left after a pull. Less has to wait when there was always more than enough. */
    private void learn() {
        lowest = Math.min(lowest, size);
        if (++calm < calmEnough) return;
        if (lowest >= SPARE && prebuffer > MIN_PREBUFFER) prebuffer -= FRAME / 2;
        newStretch();
    }

    /** Fill one chunk; returns how many samples are real audio (the rest is zero). */
    private int pull(short[] out) {
        synchronized (ring) {
            if (!running && (size >= prebuffer || (over && size > 0))) running = true;
            if (running) {
                levelSum += size;
                levelCount++;
            }
            int n = running ? Math.min(size, out.length) : 0;
            for (int i = 0; i < n; i++) {
                out[i] = ring[read];
                read = read + 1 == ring.length ? 0 : read + 1;
            }
            size -= n;
            if (running && n < out.length) {
                running = false;
                emptiedAt = over ? 0 : SystemClock.elapsedRealtime(); // over: nothing was missing
            } else if (running && !over) learn();
            for (int i = n; i < out.length; i++) out[i] = 0;
            return n;
        }
    }

    private void startPlayer(boolean callAudio) {
        flush();
        Player p = new Player(callAudio);
        player = p;
        p.start();
    }

    private void stopPlayer() {
        Player p = player;
        player = null;
        if (p == null) return;
        p.stopped = true;
        try {
            p.join(1000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private final class Player extends Thread {
        private final boolean callAudio;
        volatile boolean stopped;
        volatile int deviceUnderruns;
        volatile int latencyMs;

        Player(boolean callAudio) {
            super("ots3-playback");
            this.callAudio = callAudio;
        }

        /** Silent in a phone call, low while it rings. Asking takes a moment, so not on the audio thread. */
        private void watchCalls() {
            while (!stopped) {
                int mode = audio.getMode();
                phoneCall = mode == AudioManager.MODE_IN_CALL ? 0f : mode == AudioManager.MODE_RINGTONE ? 0.2f : 1f;
                SystemClock.sleep(500);
            }
            phoneCall = 1f;
        }

        private AudioTrack open() {
            int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT);
            int bytes = Math.max(min * 2, FRAME * 2 * 3); // at least 60 ms
            AudioTrack track = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder()
                            .setUsage(callAudio ? AudioAttributes.USAGE_VOICE_COMMUNICATION : AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build())
                    .setAudioFormat(new AudioFormat.Builder()
                            .setSampleRate(RATE)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO)
                            .build())
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .setBufferSizeInBytes(bytes)
                    .build();
            // Room for `bytes`, but begin with what the phone asks for at least.
            resize(track, Math.max(min / 2 / CHANNELS, RATE / 25));
            deviceUnderruns = 0;
            track.play();
            return track;
        }

        private void resize(AudioTrack track, int frames) {
            int now = track.setBufferSizeInFrames(frames);
            if (now <= 0) now = track.getBufferSizeInFrames();
            latencyMs = now * 1000 / RATE;
        }

        @Override
        public void run() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
            short[] chunk = new short[CHUNK];
            float gain = 0;
            short lastLeft = 0;
            short lastRight = 0;
            float heard = volume; // follows the volume without a step
            AudioTrack track = null;
            Thread calls = new Thread(this::watchCalls, "ots3-playback-calls");
            calls.setDaemon(true);
            calls.start();
            try {
                track = open();
                while (!stopped) {
                    int n = pull(chunk);
                    float target = SystemClock.elapsedRealtime() < quietUntil ? 0f : volume * phoneCall;
                    // Fade in after a gap; after the last real sample, fade the held value out.
                    for (int i = 0; i < CHUNK; i += CHANNELS) {
                        if (i < n) {
                            gain = Math.min(1f, gain + 1f / RAMP);
                            lastLeft = chunk[i];
                            lastRight = chunk[i + 1];
                        } else {
                            gain = Math.max(0f, gain - 1f / RAMP);
                        }
                        heard += (target - heard) * 0.004f; // most of the way in 10 ms
                        chunk[i] = (short) (lastLeft * gain * heard);
                        chunk[i + 1] = (short) (lastRight * gain * heard);
                    }
                    int written = track.write(chunk, 0, CHUNK); // blocks at the device's pace
                    if (written < 0) {
                        // e.g. ERROR_DEAD_OBJECT after a headset change or audio server restart
                        Log.w(TAG, "AudioTrack.write returned " + written + ", reopening");
                        track.release();
                        track = null;
                        SystemClock.sleep(100);
                        track = open();
                    }
                    int gaps = track.getUnderrunCount();
                    if (gaps > deviceUnderruns) resize(track, track.getBufferSizeInFrames() + RATE / 100);
                    deviceUnderruns = gaps;
                }
            } catch (RuntimeException e) {
                Log.e(TAG, "native playback thread failed", e);
            } finally {
                if (track != null) track.release();
            }
        }
    }
}
