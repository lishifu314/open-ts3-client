package com.opents3.client;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.DataChannel;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.PhoneEncoderFactory;
import org.webrtc.RtpParameters;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpSender;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SoftwareVideoDecoderFactory;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Shares the phone's screen. A WebView cannot capture it, so the video and the
 * connections to the viewers live here; gui/ui/phone-share.js steers them and
 * carries their messages to the server. A call from the page is one JSON object
 * with "do"; everything goes back as window.OTS3Share({ type, … }).
 */
final class ScreenShare {
    private static final String TAG = "OTS3-SHARE";
    private static ScreenShare current;

    private final Activity activity;
    private final WebView gui;
    private final int requestCode;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<Integer, Peer> peers = new HashMap<>();
    private JSONObject wanted; // between the page's request and Android's question
    private EglBase egl;
    private PeerConnectionFactory factory;
    private MediaProjection projection;
    private ScreenSource screen;
    private VideoSource source;
    private VideoTrack track;
    private PhoneSound sound; // null: only the picture
    private AudioSource audioSource;
    private AudioTrack audioTrack;
    private boolean announced; // the service says that the screen is shared

    ScreenShare(Activity activity, WebView gui, int requestCode) {
        this.activity = activity;
        this.gui = gui;
        this.requestCode = requestCode;
        current = this;
    }

    /** From the notification. */
    static void stopCurrent() {
        if (current != null) current.end("stopped");
    }

    /* ---------------- the page ---------------- */

    /** Called on a WebView thread. */
    void call(String json) {
        main.post(() -> {
            JSONObject m;
            try {
                m = new JSONObject(json);
            } catch (JSONException e) {
                return;
            }
            try {
                run(m);
            } catch (Throwable e) { // also a library that does not load
                Log.w(TAG, m.optString("do") + ": " + e);
                failed(m, e.getMessage() == null ? e.toString() : e.getMessage());
            }
        });
    }

    private void run(JSONObject m) throws JSONException {
        int id = m.optInt("id");
        switch (m.optString("do")) {
            case "start": ask(m); break;
            case "stop": release(); break;
            case "offer": peers.put(id, new Peer(id, m)); peers.get(id).offer(m); break;
            case "local": peer(id).local(m); break;
            case "remote": peer(id).remote(m); break;
            case "candidate": peer(id).candidate(m); break;
            case "close": close(id); break;
            default: break;
        }
    }

    private Peer peer(int id) {
        Peer peer = peers.get(id);
        if (peer == null) throw new IllegalStateException("连接已经关了");
        return peer;
    }

    private void close(int id) {
        Peer peer = peers.remove(id);
        if (peer != null) peer.pc.dispose();
    }

    private void emit(JSONObject m) {
        main.post(() -> gui.evaluateJavascript("window.OTS3Share&&window.OTS3Share(" + m + ")", null));
    }

    private static JSONObject message(String type) {
        try {
            return new JSONObject().put("type", type);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The answer to a call: the same "call" number, with a result or an error. */
    private void answer(JSONObject to, String key, Object value) {
        try {
            emit(message("answer").put("call", to.optInt("call")).put(key, value));
        } catch (JSONException e) {
            Log.w(TAG, "answer: " + e);
        }
    }

    private void failed(JSONObject to, String why) {
        answer(to, "error", why);
    }

    /* ---------------- Android's question, and the picture ---------------- */

    private void ask(JSONObject m) {
        if (projection != null || wanted != null) throw new IllegalStateException("已经在共享了");
        MediaProjectionManager manager = (MediaProjectionManager) activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        wanted = m;
        try {
            activity.startActivityForResult(manager.createScreenCaptureIntent(), requestCode);
        } catch (RuntimeException e) {
            wanted = null;
            throw new IllegalStateException("这台手机不让共享屏幕", e);
        }
    }

    void onResult(int resultCode, Intent data) {
        JSONObject m = wanted;
        wanted = null;
        if (m == null) return;
        if (resultCode != Activity.RESULT_OK || data == null) {
            answer(m, "result", "cancelled");
            return;
        }
        // Since Android 14 the service must already say that it shares before the picture is asked for.
        announced = true;
        VoiceService.setSharing(activity, true, () -> {
            try {
                begin(m, resultCode, data);
                answer(m, "result", sound == null ? "started" : "with-sound");
            } catch (Throwable e) {
                Log.w(TAG, "start: " + e);
                release();
                failed(m, "画面没抓到：" + (e.getMessage() == null ? e : e.getMessage()));
            }
        });
    }

    private void begin(JSONObject m, int resultCode, Intent data) {
        Context app = activity.getApplicationContext();
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(app).createInitializationOptions());
        egl = EglBase.create();
        MediaProjectionManager manager = (MediaProjectionManager) activity.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        projection = manager.getMediaProjection(resultCode, data);
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                end("system"); // stopped in the status bar, or by locking the phone
            }

            // Android 14 and later, when one app is shared.
            public void onCapturedContentResize(int width, int height) {
                if (screen != null) screen.onWindowSize(width, height);
            }

            public void onCapturedContentVisibilityChanged(boolean visible) { }
        }, main);
        PeerConnectionFactory.Builder builder = PeerConnectionFactory.builder()
                .setVideoEncoderFactory(new PhoneEncoderFactory(egl.getEglBaseContext()))
                .setVideoDecoderFactory(new SoftwareVideoDecoderFactory());
        if (m.optBoolean("sound") && Build.VERSION.SDK_INT >= 29
                && activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            sound = new PhoneSound(app, projection);
            builder.setAudioDeviceModule(sound.module);
        }
        factory = builder.createPeerConnectionFactory();
        source = factory.createVideoSource(m.optBoolean("still"));
        track = factory.createVideoTrack("screen", source);
        if (sound != null) {
            MediaConstraints plain = new MediaConstraints(); // it is music as often as not: leave it as it is
            for (String filter : new String[] { "googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter" }) {
                plain.mandatory.add(new MediaConstraints.KeyValuePair(filter, "false"));
            }
            audioSource = factory.createAudioSource(plain);
            audioTrack = factory.createAudioTrack("sound", audioSource);
        }
        screen = new ScreenSource(app, egl.getEglBaseContext(), projection, source.getCapturerObserver(),
                m.optInt("width", 1280), m.optInt("height", 720), Math.max(5, Math.min(60, m.optInt("fps", 30))));
        screen.start();
    }

    /** Over without the page having asked for it. */
    private void end(String cause) {
        if (projection == null) return;
        release();
        try {
            emit(message("ended").put("cause", cause));
        } catch (JSONException e) {
            Log.w(TAG, "end: " + e);
        }
    }

    void release() {
        for (Integer id : new ArrayList<>(peers.keySet())) close(id);
        if (screen != null) screen.stop();
        screen = null;
        MediaProjection old = projection;
        projection = null; // before stop(): its callback must not count as an end
        if (old != null) old.stop();
        if (track != null) track.dispose();
        track = null;
        if (source != null) source.dispose();
        source = null;
        if (audioTrack != null) audioTrack.dispose();
        audioTrack = null;
        if (audioSource != null) audioSource.dispose();
        audioSource = null;
        if (factory != null) factory.dispose();
        factory = null;
        if (sound != null) sound.module.release();
        sound = null;
        if (egl != null) egl.release();
        egl = null;
        if (announced) VoiceService.setSharing(activity, false, null);
        announced = false;
    }

    /* ---------------- one viewer ---------------- */

    private final class Peer implements PeerConnection.Observer {
        private final int id;
        private final PeerConnection pc;

        Peer(int id, JSONObject m) throws JSONException {
            if (factory == null || track == null) throw new IllegalStateException("没有在共享");
            this.id = id;
            close(id);
            PeerConnection.RTCConfiguration config = new PeerConnection.RTCConfiguration(servers(m.optJSONArray("iceServers")));
            config.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN;
            config.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
            config.tcpCandidatePolicy = PeerConnection.TcpCandidatePolicy.DISABLED;
            pc = factory.createPeerConnection(config, this);
            if (pc == null) throw new IllegalStateException("连接创建失败");
            RtpTransceiver.RtpTransceiverInit send = new RtpTransceiver.RtpTransceiverInit(
                    RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, Collections.singletonList("screen"));
            RtpSender sender = pc.addTransceiver(track, send).getSender();
            RtpParameters parameters = sender.getParameters();
            for (RtpParameters.Encoding encoding : parameters.encodings) {
                encoding.maxBitrateBps = m.optInt("bitrate", 2_500_000);
                encoding.maxFramerate = m.optInt("fps", 30);
            }
            // Text must stay readable, a game must stay smooth.
            parameters.degradationPreference = m.optBoolean("still")
                    ? RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION : RtpParameters.DegradationPreference.MAINTAIN_FRAMERATE;
            sender.setParameters(parameters);
            // The TeamSpeak client does not answer an offer without sound.
            RtpTransceiver.RtpTransceiverInit heard = new RtpTransceiver.RtpTransceiverInit(
                    RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, Collections.singletonList("screen"));
            if (audioTrack != null) pc.addTransceiver(audioTrack, heard);
            else pc.addTransceiver(MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO, heard);
        }

        void offer(JSONObject call) {
            pc.createOffer(new Sdp(call) {
                @Override
                public void onCreateSuccess(SessionDescription made) {
                    answer(call, "sdp", made.description);
                }
            }, new MediaConstraints());
        }

        void local(JSONObject call) {
            pc.setLocalDescription(new Sdp(call), new SessionDescription(SessionDescription.Type.OFFER, call.optString("sdp")));
        }

        void remote(JSONObject call) {
            pc.setRemoteDescription(new Sdp(call), new SessionDescription(SessionDescription.Type.ANSWER, call.optString("sdp")));
        }

        void candidate(JSONObject call) {
            pc.addIceCandidate(new IceCandidate(call.isNull("sdpMid") ? "" : call.optString("sdpMid"), call.optInt("sdpMLineIndex"), call.optString("candidate")));
            answer(call, "result", "added");
        }

        private void tell(String type, String key, Object value) {
            main.post(() -> {
                if (peers.get(id) != this) return;
                try {
                    JSONObject m = message(type).put("id", id).put(key, value);
                    // With the addresses found so far in it.
                    SessionDescription now = pc.getLocalDescription();
                    if (now != null) m.put("sdp", now.description);
                    emit(m);
                } catch (JSONException e) {
                    Log.w(TAG, type + ": " + e);
                }
            });
        }

        @Override
        public void onIceCandidate(IceCandidate c) {
            try {
                tell("candidate", "candidate", new JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex));
            } catch (JSONException e) {
                Log.w(TAG, "candidate: " + e);
            }
        }

        @Override
        public void onIceGatheringChange(PeerConnection.IceGatheringState state) {
            tell("gathering", "state", state.name().toLowerCase(Locale.ROOT));
        }

        @Override
        public void onConnectionChange(PeerConnection.PeerConnectionState state) {
            tell("connection", "state", state.name().toLowerCase(Locale.ROOT));
        }

        @Override public void onSignalingChange(PeerConnection.SignalingState state) { }
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState state) { }
        @Override public void onIceConnectionReceivingChange(boolean receiving) { }
        @Override public void onIceCandidatesRemoved(IceCandidate[] candidates) { }
        @Override public void onAddStream(MediaStream stream) { }
        @Override public void onRemoveStream(MediaStream stream) { }
        @Override public void onDataChannel(DataChannel channel) { }
        @Override public void onRenegotiationNeeded() { }
        @Override public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) { }
    }

    /** Answers a call once its description is made or set. */
    private class Sdp implements SdpObserver {
        private final JSONObject call;

        Sdp(JSONObject call) {
            this.call = call;
        }

        @Override public void onCreateSuccess(SessionDescription made) { }
        @Override public void onSetSuccess() { answer(call, "result", "set"); }
        @Override public void onCreateFailure(String why) { failed(call, why); }
        @Override public void onSetFailure(String why) { failed(call, why); }
    }

    private static List<PeerConnection.IceServer> servers(JSONArray list) throws JSONException {
        List<PeerConnection.IceServer> out = new ArrayList<>();
        for (int i = 0; list != null && i < list.length(); i += 1) {
            JSONObject server = list.getJSONObject(i);
            List<String> urls = new ArrayList<>();
            JSONArray given = server.getJSONArray("urls");
            for (int k = 0; k < given.length(); k += 1) urls.add(given.getString(k));
            PeerConnection.IceServer.Builder builder = PeerConnection.IceServer.builder(urls);
            if (server.has("username")) builder.setUsername(server.getString("username")).setPassword(server.optString("credential"));
            out.add(builder.createIceServer());
        }
        return out;
    }
}
