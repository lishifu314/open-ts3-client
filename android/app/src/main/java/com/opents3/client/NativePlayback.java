package com.opents3.client;

import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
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
 */
final class NativePlayback {
    private static final String TAG = "OTS3";
    private static final int RATE = 48000;
    private static final int CHANNELS = 2;
    private static final int CHUNK = RATE / 100 * CHANNELS; // 10 ms of samples
    private static final int FRAME = RATE / 50 * CHANNELS;  // 20 ms of samples
    private static final int MAX_PREBUFFER = FRAME * 8;     // 160 ms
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

    private volatile float volume = 1f;
    private volatile Player player;

    private NativePlayback(File socketFile) {
        this.socketFile = socketFile;
    }

    static void start(File home) {
        NativePlayback self = new NativePlayback(new File(home, "playback.sock"));
        Thread thread = new Thread(self::connectLoop, "ots3-playback-socket");
        thread.setDaemon(true);
        thread.start();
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
            stopPlayer();
            SystemClock.sleep(500);
        }
    }

    private void serve(LocalSocket socket) throws IOException {
        DataInputStream in = new DataInputStream(new BufferedInputStream(socket.getInputStream(), 16384));
        OutputStream out = socket.getOutputStream();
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
                default: break; // a newer backend
            }
            long now = SystemClock.elapsedRealtime();
            if (now - lastStats >= 1000) {
                lastStats = now;
                out.write(stats().getBytes(StandardCharsets.UTF_8));
            }
        }
    }

    private String stats() {
        Player p = player;
        synchronized (ring) {
            return "{\"bufferedMs\":" + (size * 1000L / CHANNELS / RATE)
                    + ",\"underruns\":" + underruns
                    + ",\"overflowDrops\":" + overflowDrops
                    + ",\"deviceUnderruns\":" + (p == null ? 0 : p.deviceUnderruns)
                    + ",\"latencyMs\":" + (p == null ? 0 : p.latencyMs) + "}\n";
        }
    }

    private void push(byte[] data) {
        int count = data.length / 2;
        synchronized (ring) {
            if (emptiedAt != 0) {
                // Resumed right after running dry: late delivery, not a pause in speech.
                if (SystemClock.elapsedRealtime() - emptiedAt < 100) {
                    underruns++;
                    prebuffer = Math.min(MAX_PREBUFFER, prebuffer + FRAME);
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

    /** Fill one chunk; returns how many samples are real audio (the rest is zero). */
    private int pull(short[] out) {
        synchronized (ring) {
            if (!running && size >= prebuffer) running = true;
            int n = running ? Math.min(size, out.length) : 0;
            for (int i = 0; i < n; i++) {
                out[i] = ring[read];
                read = read + 1 == ring.length ? 0 : read + 1;
            }
            size -= n;
            if (running && n < out.length) {
                running = false;
                emptiedAt = SystemClock.elapsedRealtime();
            }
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

        private AudioTrack open() {
            int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT);
            int bytes = Math.max(min * 2, FRAME * 2 * 3); // at least 60 ms
            latencyMs = bytes / 2 / CHANNELS * 1000 / RATE;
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
            track.play();
            return track;
        }

        @Override
        public void run() {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
            short[] chunk = new short[CHUNK];
            float gain = 0;
            short lastLeft = 0;
            short lastRight = 0;
            AudioTrack track = null;
            try {
                track = open();
                while (!stopped) {
                    int n = pull(chunk);
                    float target = volume;
                    // Fade in after a gap; after the last real sample, fade the held value out.
                    for (int i = 0; i < CHUNK; i += CHANNELS) {
                        if (i < n) {
                            gain = Math.min(1f, gain + 1f / RAMP);
                            lastLeft = chunk[i];
                            lastRight = chunk[i + 1];
                        } else {
                            gain = Math.max(0f, gain - 1f / RAMP);
                        }
                        chunk[i] = (short) (lastLeft * gain * target);
                        chunk[i + 1] = (short) (lastRight * gain * target);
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
                    deviceUnderruns = track.getUnderrunCount();
                }
            } catch (RuntimeException e) {
                Log.e(TAG, "native playback thread failed", e);
            } finally {
                if (track != null) track.release();
            }
        }
    }
}
