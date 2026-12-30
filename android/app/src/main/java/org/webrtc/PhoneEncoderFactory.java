package org.webrtc;

import android.media.MediaCodecInfo;
import android.media.MediaCodecList;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * H.264 from whatever hardware encoder the phone has, VP8 and VP9 in software.
 * The library's own factory only knows encoders named "OMX.qcom." and
 * "OMX.Exynos."; other makers' chips and today's names ("c2.…") would all end up
 * with software. In this package because the encoder class is not public.
 */
public final class PhoneEncoderFactory implements VideoEncoderFactory {
    private static final int KEY_FRAME_INTERVAL_S = 20; // as the library does; a viewer who needs one asks

    private final EglBase.Context shared;
    private final SoftwareVideoEncoderFactory software = new SoftwareVideoEncoderFactory();
    private final MediaCodecInfo h264;

    public PhoneEncoderFactory(EglBase.Context shared) {
        this.shared = shared;
        this.h264 = findH264();
    }

    private static MediaCodecInfo findH264() {
        try {
            for (MediaCodecInfo info : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
                if (info.isEncoder()
                        && MediaCodecUtils.codecSupportsType(info, VideoCodecMimeType.H264)
                        && MediaCodecUtils.isHardwareAccelerated(info)
                        && surfaceFormat(info) != null) return info;
            }
        } catch (RuntimeException e) {
            Logging.e("OTS3", "no list of encoders", e);
        }
        return null;
    }

    private static MediaCodecInfo.CodecCapabilities capabilities(MediaCodecInfo info) {
        return info.getCapabilitiesForType(VideoCodecMimeType.H264.mimeType());
    }

    private static Integer surfaceFormat(MediaCodecInfo info) {
        return MediaCodecUtils.selectColorFormat(
                new int[] {MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface}, capabilities(info));
    }

    private VideoEncoder hardware() {
        if (h264 == null || !(shared instanceof EglBase14.Context)) return null;
        Integer yuv = MediaCodecUtils.selectColorFormat(MediaCodecUtils.ENCODER_COLOR_FORMATS, capabilities(h264));
        return new HardwareVideoEncoder(new MediaCodecWrapperFactoryImpl(), h264.getName(), VideoCodecMimeType.H264,
                surfaceFormat(h264), yuv != null ? yuv : MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar,
                MediaCodecUtils.getCodecProperties(VideoCodecMimeType.H264, false),
                KEY_FRAME_INTERVAL_S, 0, adjuster(), (EglBase14.Context) shared);
    }

    /**
     * Only Samsung's chips miss the wanted bitrate by much. Correcting others would
     * do harm: a still screen needs few bits, and the correction would take that
     * for an encoder that has to be pushed.
     */
    private BitrateAdjuster adjuster() {
        return h264.getName().toLowerCase(java.util.Locale.ROOT).contains("exynos") ? new DynamicBitrateAdjuster() : new BaseBitrateAdjuster();
    }

    @Override
    public VideoEncoder createEncoder(VideoCodecInfo info) {
        if (VideoCodecMimeType.H264.name().equalsIgnoreCase(info.name)) return hardware();
        return software.createEncoder(info);
    }

    @Override
    public VideoCodecInfo[] getSupportedCodecs() {
        List<VideoCodecInfo> list = new ArrayList<>();
        if (h264 != null && shared instanceof EglBase14.Context) {
            list.add(new VideoCodecInfo(VideoCodecMimeType.H264.name(),
                    MediaCodecUtils.getCodecProperties(VideoCodecMimeType.H264, false)));
        }
        list.addAll(Arrays.asList(software.getSupportedCodecs()));
        return list.toArray(new VideoCodecInfo[0]);
    }
}
