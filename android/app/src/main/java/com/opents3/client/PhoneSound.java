package com.opents3.client;

import android.annotation.TargetApi;
import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.projection.MediaProjection;
import android.os.Process;
import android.util.Log;

import org.webrtc.audio.JavaAudioDeviceModule;

import java.lang.reflect.Field;

/**
 * What the phone plays (games, videos) for a shared screen. The WebRTC library
 * can only record the microphone; but it opens its AudioRecord first, tells us
 * from the thread that reads it, and only then begins to read. At that moment
 * the recording of the phone's own sound is put in its place, so nothing from
 * the microphone ever gets into the picture's sound. If that does not work, the
 * library is told to send silence.
 *
 * Our own app is left out: the viewers are in the channel and hear it anyway.
 * Other apps can forbid it, then their sound is missing.
 */
@TargetApi(29)
final class PhoneSound implements JavaAudioDeviceModule.AudioRecordStateCallback {
    private static final String TAG = "OTS3-SHARE";
    private static final int RATE = 48_000;

    private final MediaProjection projection;
    final JavaAudioDeviceModule module;

    PhoneSound(Context context, MediaProjection projection) {
        this.projection = projection;
        module = JavaAudioDeviceModule.builder(context)
                .setInputSampleRate(RATE)
                .setUseStereoInput(true)
                .setAudioSource(MediaRecorder.AudioSource.MIC) // not the one for calls: it would change how everything sounds
                .setUseHardwareAcousticEchoCanceler(false)
                .setUseHardwareNoiseSuppressor(false)
                .setAudioRecordStateCallback(this)
                .createAudioDeviceModule();
    }

    @Override
    public void onWebRtcAudioRecordStart() {
        AudioRecord ours = null;
        try {
            ours = open();
            ours.startRecording();
            Field input = JavaAudioDeviceModule.class.getDeclaredField("audioInput");
            input.setAccessible(true);
            Object recorder = input.get(module);
            Field record = recorder.getClass().getDeclaredField("audioRecord");
            record.setAccessible(true);
            AudioRecord microphone = (AudioRecord) record.get(recorder);
            record.set(recorder, ours); // the library stops and releases it
            if (microphone != null) {
                microphone.stop();
                microphone.release();
            }
        } catch (Exception e) {
            Log.w(TAG, "the phone's sound: " + e);
            module.setMicrophoneMute(true);
            if (ours != null) ours.release();
        }
    }

    @Override
    public void onWebRtcAudioRecordStop() { }

    private AudioRecord open() {
        AudioPlaybackCaptureConfiguration what = new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUsage(AudioAttributes.USAGE_GAME)
                .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
                .excludeUid(Process.myUid())
                .build();
        AudioFormat format = new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build();
        int bytes = Math.max(AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT) * 2, RATE * 4 / 5);
        return new AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(bytes).setAudioPlaybackCaptureConfig(what).build();
    }
}
