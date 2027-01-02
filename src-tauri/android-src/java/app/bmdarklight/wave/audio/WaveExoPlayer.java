package app.bmdarklight.wave.audio;

import android.content.Context;
import android.media.audiofx.Equalizer;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.audio.TeeAudioProcessor;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Lightweight ExoPlayer holder for Wave.
 *
 * Owns decode/output only. MediaSession notifications stay with
 * tauri-plugin-media-session + MediaNativeBridge.
 *
 * Play/pause/stop/uri load run on the main looper and block the JNI caller
 * briefly so transport state is consistent when Rust returns. Position is
 * cached from player listeners and a 250ms ticker while playing, with the
 * time it was read, so callers on other threads can carry it forward. Each
 * media item carries the path Rust gave for it as its media id, which tells
 * Rust whose position the cache holds.
 *
 * Crossfade uses a second ExoPlayer instance: the incoming track starts
 * during the fade window while the outgoing track ramps down.
 *
 * EQ uses {@link Equalizer} attached to each player's audio session,
 * mapping Wave's fixed 10-band gains onto the device band layout.
 */
public final class WaveExoPlayer {
    private static final String TAG = "WaveExoPlayer";
    /** Allow slower main-thread work during library sync / WebView load. */
    private static final long BLOCKING_TIMEOUT_MS = 1500L;
    private static final long POSITION_TICK_MS = 250L;
    /** Wave desktop EQ centre frequencies (Hz) — must match `dsp.rs`. */
    private static final float[] WAVE_EQ_HZ = {
            31f, 62f, 125f, 250f, 500f, 1000f, 2000f, 4000f, 8000f, 16000f
    };

    private static volatile WaveExoPlayer INSTANCE;
    /** The loopback server's base URL that wave-remote:// tracks stream from. */
    private static volatile String remoteStreamBase;

    private final Context appContext;
    private final Handler mainHandler;
    private ExoPlayer player;
    private ExoPlayer crossfadePlayer;
    private Equalizer playerEq;
    private Equalizer crossfadeEq;
    private int playerEqSessionId = C.AUDIO_SESSION_ID_UNSET;
    private int crossfadeEqSessionId = C.AUDIO_SESSION_ID_UNSET;
    private volatile boolean ended;
    private volatile boolean playingCached;
    private volatile boolean bufferingCached;
    private volatile long positionMsCached;
    private volatile long durationMsCached;
    /** Media id (the path Rust passed in) of the item the cache describes. */
    private volatile String mediaIdCached;
    /** {@link SystemClock#elapsedRealtime()} when the position was cached. */
    private volatile long positionCachedAtMs;
    private volatile float crossfadeDurationSec = 0f;
    private volatile String upcomingUri = null;
    private volatile boolean crossfadeActive = false;
    private volatile long crossfadeOutEndMs = 0L;
    private volatile long crossfadeMediaWindowMs = 0L;
    private volatile String pendingHandoffUri = null;
    private volatile boolean gaplessEnabled = true;
    private volatile int pendingMediaIndexChange = -1;
    private volatile int lastReportedMediaIndex = -1;
    private float userVolume = 1f;
    /** RMS of the audio being played, 0.0-1.0, for the live waveform. */
    private volatile float level = 0f;
    private final LevelSink levelSink = new LevelSink();
    private volatile float playbackSpeed = 1f;
    private volatile float trackNormalizationGain = 1f;
    private volatile float incomingNormalizationGain = 1f;
    private volatile boolean eqEnabled = false;
    private final float[] eqBandsDb = new float[WAVE_EQ_HZ.length];

    private final Runnable positionTicker = new Runnable() {
        @Override
        public void run() {
            if (player == null) {
                return;
            }
            if (player.isPlaying() || crossfadeActive) {
                refreshCacheFromPlayer();
                maybeAdvanceCrossfade();
                mainHandler.postDelayed(this, POSITION_TICK_MS);
            }
        }
    };

    private WaveExoPlayer(Context context) {
        this.appContext = context.getApplicationContext();
        this.mainHandler = new Handler(Looper.getMainLooper());
        runOnMainBlocking(this::initPlayer);
    }

    public static WaveExoPlayer getOrCreate(Context context) {
        WaveExoPlayer existing = INSTANCE;
        if (existing != null) {
            return existing;
        }
        synchronized (WaveExoPlayer.class) {
            if (INSTANCE == null) {
                INSTANCE = new WaveExoPlayer(context);
            }
            return INSTANCE;
        }
    }

    /** Used by the media-session FGS to decide whether to stay alive after close. */
    public static boolean isPlayingActive() {
        WaveExoPlayer inst = INSTANCE;
        return inst != null && inst.isPlaying();
    }

    // Device IDs only last for the current connection. Never restore a stale
    // ID after a reconnect or change Android's global communication route.
    private volatile AudioDeviceInfo preferredOutput;
    private long lastOutputRetry = -1;
    private final AudioDeviceCallback outputListener = new AudioDeviceCallback() {
        @Override
        public void onAudioDevicesRemoved(AudioDeviceInfo[] removed) {
            for (AudioDeviceInfo device : removed) {
                if (preferredOutput != null && device.getId() == preferredOutput.getId()) {
                    boolean wasPlaying = player.getPlayWhenReady();
                    player.pause();
                    if (crossfadePlayer != null) crossfadePlayer.pause();
                    applyOutput(null);
                    if (wasPlaying) app.bmdarklight.wave.MediaNativeBridge.dispatch("pause");
                    return;
                }
            }
        }
    };

    private static boolean isBluetooth(AudioDeviceInfo device) {
        switch (device.getType()) {
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP:
            case AudioDeviceInfo.TYPE_BLE_HEADSET:
            case AudioDeviceInfo.TYPE_BLE_SPEAKER:
            case AudioDeviceInfo.TYPE_HEARING_AID:
                return true;
            default:
                return false;
        }
    }

    private AudioManager audioManager() {
        return (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
    }

    private void applyOutput(AudioDeviceInfo device) {
        player.setPreferredAudioDevice(device);
        if (crossfadePlayer != null) crossfadePlayer.setPreferredAudioDevice(device);
        preferredOutput = device;
        lastOutputRetry = -1;
    }

    public boolean selectOutput(int id) {
        final boolean[] applied = {false};
        runOnMainBlocking(() -> {
            if (id == 0) {
                applyOutput(null);
                applied[0] = true;
                return;
            }
            for (AudioDeviceInfo device : audioManager().getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
                if (device.getId() == id && isBluetooth(device)) {
                    applyOutput(device);
                    applied[0] = true;
                    return;
                }
            }
        });
        return applied[0];
    }

    @SuppressWarnings("deprecation")
    public boolean bluetoothOutput() {
        if (preferredOutput != null) return true;
        if (android.os.Build.VERSION.SDK_INT >= 33) {
            for (AudioDeviceInfo device : audioManager().getAudioDevicesForAttributes(mediaAttributes())) {
                if (isBluetooth(device)) return true;
            }
            return false;
        }
        return audioManager().isBluetoothA2dpOn();
    }

    private static android.media.AudioAttributes mediaAttributes() {
        return new android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
    }

    // The WebView may be on a different route from ExoPlayer. Use the same
    // media attributes and preferred device for the calibration signal.
    public void calibrationClick() {
        short[] samples = new short[1200];
        for (int i = 0; i < samples.length; i++) {
            samples[i] = (short) (5000 * Math.sin(2 * Math.PI * 1000 * i / 48000) * Math.exp(-i / 260.0));
        }
        android.media.AudioTrack click = new android.media.AudioTrack.Builder()
                .setAudioAttributes(mediaAttributes())
                .setAudioFormat(new android.media.AudioFormat.Builder()
                        .setSampleRate(48000)
                        .setEncoding(android.media.AudioFormat.ENCODING_PCM_16BIT)
                        .setChannelMask(android.media.AudioFormat.CHANNEL_OUT_MONO).build())
                .setBufferSizeInBytes(samples.length * 2)
                .setTransferMode(android.media.AudioTrack.MODE_STATIC).build();
        try {
            click.setPreferredDevice(preferredOutput);
            if (click.write(samples, 0, samples.length) != samples.length) {
                throw new IllegalStateException("Could not write the calibration click");
            }
            click.play();
        } finally {
            mainHandler.postDelayed(click::release, 850);
        }
    }

    public String outputRoutes() {
        org.json.JSONArray devices = new org.json.JSONArray();
        for (AudioDeviceInfo device : audioManager().getDevices(AudioManager.GET_DEVICES_OUTPUTS)) {
            if (isBluetooth(device)) {
                devices.put(new org.json.JSONArray().put(device.getId()).put(device.getProductName().toString()));
            }
        }
        AudioDeviceInfo output = preferredOutput;
        return new org.json.JSONArray().put(output == null ? 0 : output.getId()).put(devices).toString();
    }

    private AudioAttributes buildAudioAttributes() {
        return new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .build();
    }

    private void initPlayer() {
        if (player != null) {
            return;
        }
        player = buildPlayer(/* primary= */ true);
        audioManager().registerAudioDeviceCallback(outputListener, mainHandler);
        attachEqualizerForPlayer(player, /* crossfade= */ false);
    }

    /**
     * The primary player owns audio focus and the becoming-noisy pause. The
     * crossfade player only ever plays the incoming track during a fade; the
     * two swap roles when a fade completes (see {@link #completeCrossfade}).
     */
    private ExoPlayer buildPlayer(boolean primary) {
        ExoPlayer built = new ExoPlayer.Builder(appContext, meteredRenderers())
                .setAudioAttributes(buildAudioAttributes(), /* handleAudioFocus= */ primary)
                .setHandleAudioBecomingNoisy(primary)
                // Keep the CPU up while decoding with the screen off.
                .setWakeMode(C.WAKE_MODE_LOCAL)
                .build();
        if (preferredOutput != null) built.setPreferredAudioDevice(preferredOutput);
        built.setPlaybackParameters(new PlaybackParameters(playbackSpeed));
        built.addListener(new PlayerEvents(built));
        return built;
    }

    /**
     * Listens to one player instance. Callbacks only act while that instance
     * holds the role they care about, since the players swap on crossfade.
     */
    private final class PlayerEvents implements Player.Listener {
        private final ExoPlayer self;

        PlayerEvents(ExoPlayer self) {
            this.self = self;
        }

        @Override
        public void onPlaybackStateChanged(int playbackState) {
            if (self != player) {
                return;
            }
            if (!crossfadeActive) {
                ended = playbackState == Player.STATE_ENDED;
            }
            refreshCacheFromPlayer();
            syncPositionTicker();
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            if (self != player) {
                return;
            }
            playingCached = isPlaying || (crossfadePlayer != null && crossfadePlayer.isPlaying());
            refreshCacheFromPlayer();
            syncPositionTicker();
        }

        @Override
        public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
            if (self != player) {
                return;
            }
            // Any change of intent (the user or the system playing or
            // pausing) ends a transient hold.
            setTransientPause(false);
            if (playWhenReady) {
                return;
            }
            // ExoPlayer paused on its own: another app took audio focus for
            // good, or headphones were unplugged. Route it through the engine
            // so its transport clock, the UI and the media session all follow.
            if (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS
                    || reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) {
                if (crossfadePlayer != null) {
                    crossfadePlayer.pause();
                }
                app.bmdarklight.wave.MediaNativeBridge.dispatch("pause");
            }
        }

        @Override
        public void onPlaybackSuppressionReasonChanged(int reason) {
            if (self != player) {
                return;
            }
            // Transient focus loss (a call, a navigation prompt): ExoPlayer
            // holds playback and resumes by itself afterwards. The engine only
            // needs to stop its clock in the meantime. Flag the hold to the
            // media session first, so it keeps the foreground service through
            // the call: the resume afterwards comes with no user action, and
            // Android would refuse to start the service again then.
            boolean held = reason != Player.PLAYBACK_SUPPRESSION_REASON_NONE && self.getPlayWhenReady();
            if (crossfadeActive && crossfadePlayer != null) {
                crossfadePlayer.setPlayWhenReady(!held && self.getPlayWhenReady());
            }
            setTransientPause(held);
            app.bmdarklight.wave.MediaNativeBridge.dispatch(held ? "suspend" : "unsuspend");
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            if (self != player) {
                return;
            }
            Log.e(TAG, "Playback error: " + error.getMessage());
            // A Bluetooth profile switch can invalidate the AudioTrack. Reopen
            // the sink once, retaining the playlist, position and pause intent.
            if (error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED
                    || error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_WRITE_FAILED
                    || error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_INIT_FAILED
                    || error.errorCode == PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_WRITE_FAILED) {
                cancelCrossfadeInternal();
                ended = false;
                long now = SystemClock.elapsedRealtime();
                if (lastOutputRetry < 0 || now - lastOutputRetry > 10000) {
                    lastOutputRetry = now;
                    mainHandler.postDelayed(() -> {
                        if (player == self && self.getPlayerError() == error && self.getPlayWhenReady()) {
                            self.prepare();
                        }
                    }, 350);
                } else {
                    self.pause();
                    app.bmdarklight.wave.MediaNativeBridge.dispatch("pause");
                }
                return;
            }
            ended = true;
            playingCached = false;
            cancelCrossfadeInternal();
            stopPositionTicker();
        }

        @Override
        public void onMediaItemTransition(MediaItem mediaItem, int reason) {
            if (self != player) {
                return;
            }
            attachEqualizerForPlayer(player, /* crossfade= */ false);
            // The ticker can be most of a tick away. Until it runs, the cache
            // would pair the new item with the old one's position and length.
            refreshCacheFromPlayer();
            if (!gaplessEnabled || crossfadeActive) {
                return;
            }
            int index = player.getCurrentMediaItemIndex();
            if (index != lastReportedMediaIndex) {
                lastReportedMediaIndex = index;
                pendingMediaIndexChange = index;
            }
        }

        @Override
        public void onAudioSessionIdChanged(int audioSessionId) {
            attachEqualizerForPlayer(self, /* crossfade= */ self == crossfadePlayer);
        }
    }

    private static void setTransientPause(boolean held) {
        try {
            app.tauri.mediasession.MediaSessionBridge.setTransientPause(held);
        } catch (Throwable t) {
            Log.w(TAG, "transient pause update failed: " + t.getMessage());
        }
    }

    private ExoPlayer ensureCrossfadePlayer() {
        if (crossfadePlayer == null) {
            crossfadePlayer = buildPlayer(/* primary= */ false);
        }
        attachEqualizerForPlayer(crossfadePlayer, /* crossfade= */ true);
        return crossfadePlayer;
    }

    /** Apply Wave's 10-band gains (dB) to the platform equalizer. */
    public void setEqBands(float[] bandsDb) {
        if (bandsDb == null) {
            return;
        }
        int n = Math.min(eqBandsDb.length, bandsDb.length);
        for (int i = 0; i < n; i++) {
            eqBandsDb[i] = clampEqGainDb(bandsDb[i]);
        }
        runOnMainAsync(() -> {
            applyEqToInstance(playerEq);
            applyEqToInstance(crossfadeEq);
        });
    }

    public void setEqEnabled(boolean enabled) {
        eqEnabled = enabled;
        runOnMainAsync(() -> {
            setEqInstanceEnabled(playerEq, enabled);
            setEqInstanceEnabled(crossfadeEq, enabled);
        });
    }

    private static float clampEqGainDb(float gainDb) {
        if (gainDb > 12f) {
            return 12f;
        }
        if (gainDb < -12f) {
            return -12f;
        }
        return gainDb;
    }

    private void attachEqualizerForPlayer(ExoPlayer target, boolean crossfade) {
        if (target == null) {
            return;
        }
        int sessionId = target.getAudioSessionId();
        if (sessionId == C.AUDIO_SESSION_ID_UNSET || sessionId == 0) {
            return;
        }
        int boundSession = crossfade ? crossfadeEqSessionId : playerEqSessionId;
        Equalizer existing = crossfade ? crossfadeEq : playerEq;
        if (existing != null && boundSession == sessionId) {
            applyEqToInstance(existing);
            setEqInstanceEnabled(existing, eqEnabled);
            return;
        }
        if (existing != null) {
            releaseEqualizer(existing);
            if (crossfade) {
                crossfadeEq = null;
                crossfadeEqSessionId = C.AUDIO_SESSION_ID_UNSET;
            } else {
                playerEq = null;
                playerEqSessionId = C.AUDIO_SESSION_ID_UNSET;
            }
        }
        try {
            Equalizer eq = new Equalizer(0, sessionId);
            applyEqToInstance(eq);
            setEqInstanceEnabled(eq, eqEnabled);
            if (crossfade) {
                crossfadeEq = eq;
                crossfadeEqSessionId = sessionId;
            } else {
                playerEq = eq;
                playerEqSessionId = sessionId;
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "Equalizer unavailable: " + e.getMessage());
        }
    }

    private void applyEqToInstance(Equalizer eq) {
        if (eq == null) {
            return;
        }
        try {
            short bands = eq.getNumberOfBands();
            if (bands <= 0) {
                return;
            }
            short[] range = eq.getBandLevelRange();
            short minLevel = range[0];
            short maxLevel = range[1];
            for (short band = 0; band < bands; band++) {
                float centerHz = eq.getCenterFreq(band) / 1000f;
                float gainDb = interpolateWaveGainDb(centerHz);
                short levelMb = (short) Math.round(gainDb * 100f);
                if (levelMb < minLevel) {
                    levelMb = minLevel;
                } else if (levelMb > maxLevel) {
                    levelMb = maxLevel;
                }
                eq.setBandLevel(band, levelMb);
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "Failed to apply EQ bands: " + e.getMessage());
        }
    }

    private float interpolateWaveGainDb(float centerHz) {
        if (centerHz <= WAVE_EQ_HZ[0]) {
            return eqBandsDb[0];
        }
        int last = WAVE_EQ_HZ.length - 1;
        if (centerHz >= WAVE_EQ_HZ[last]) {
            return eqBandsDb[last];
        }
        for (int i = 0; i < last; i++) {
            float lo = WAVE_EQ_HZ[i];
            float hi = WAVE_EQ_HZ[i + 1];
            if (centerHz >= lo && centerHz <= hi) {
                float t = (centerHz - lo) / (hi - lo);
                return eqBandsDb[i] + (eqBandsDb[i + 1] - eqBandsDb[i]) * t;
            }
        }
        return 0f;
    }

    private static void setEqInstanceEnabled(Equalizer eq, boolean enabled) {
        if (eq == null) {
            return;
        }
        try {
            eq.setEnabled(enabled);
        } catch (RuntimeException e) {
            Log.w(TAG, "Failed to toggle EQ: " + e.getMessage());
        }
    }

    private static void releaseEqualizer(Equalizer eq) {
        if (eq == null) {
            return;
        }
        try {
            eq.setEnabled(false);
            eq.release();
        } catch (RuntimeException e) {
            Log.w(TAG, "Failed to release EQ: " + e.getMessage());
        }
    }

    public void setGaplessEnabled(boolean enabled) {
        gaplessEnabled = enabled;
    }

    /** Returns and clears a pending playlist index change (gapless queue advance). */
    public int consumeMediaIndexChange() {
        int index = pendingMediaIndexChange;
        pendingMediaIndexChange = -1;
        return index;
    }

    public boolean hasNextMediaItem() {
        if (player == null) {
            return false;
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return player.hasNextMediaItem();
        }
        final boolean[] result = new boolean[1];
        runOnMainBlocking(() -> result[0] = player != null && player.hasNextMediaItem());
        return result[0];
    }

    public boolean seekToNextMediaItem() {
        final boolean[] result = new boolean[1];
        runOnMainBlocking(() -> {
            if (player != null && player.hasNextMediaItem()) {
                cancelCrossfadeInternal();
                ended = false;
                player.seekToNextMediaItem();
                lastReportedMediaIndex = player.getCurrentMediaItemIndex();
                pendingMediaIndexChange = lastReportedMediaIndex;
                refreshCacheFromPlayer();
                syncPositionTicker();
                result[0] = true;
            }
        });
        return result[0];
    }

    public int getCurrentMediaIndex() {
        if (player == null) {
            return 0;
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return player.getCurrentMediaItemIndex();
        }
        final int[] result = new int[1];
        runOnMainBlocking(() -> result[0] = player != null ? player.getCurrentMediaItemIndex() : 0);
        return result[0];
    }

    public void playMediaItems(String[] uriStrings, int startIndex) {
        if (uriStrings == null || uriStrings.length == 0) {
            throw new IllegalArgumentException("uris is empty");
        }
        runOnMainBlocking(() -> {
            initPlayer();
            cancelCrossfadeInternal();
            ended = false;
            java.util.ArrayList<MediaItem> items = new java.util.ArrayList<>();
            for (String uriString : uriStrings) {
                if (uriString != null && !uriString.isEmpty()) {
                    items.add(mediaItemFor(uriString));
                }
            }
            if (items.isEmpty()) {
                throw new IllegalArgumentException("uris is empty");
            }
            int idx = Math.max(0, Math.min(startIndex, items.size() - 1));
            player.stop();
            player.clearMediaItems();
            player.setMediaItems(items, idx, 0L);
            player.setVolume(effectiveVolume(trackNormalizationGain));
            player.prepare();
            player.play();
            lastReportedMediaIndex = idx;
            pendingMediaIndexChange = -1;
            playingCached = true;
            attachEqualizerForPlayer(player, /* crossfade= */ false);
            refreshCacheFromPlayer();
            syncPositionTicker();
        });
    }

    /**
     * Swap every item after the playing one for {@code uriStrings}, leaving the
     * current track untouched. Returns the playing item's index, or -1 when
     * there is no playlist to change.
     */
    public int replaceUpcomingMediaItems(String[] uriStrings) {
        final int[] result = {-1};
        runOnMainBlocking(() -> {
            if (player == null || player.getMediaItemCount() == 0) {
                return;
            }
            int current = player.getCurrentMediaItemIndex();
            int count = player.getMediaItemCount();
            if (current + 1 < count) {
                player.removeMediaItems(current + 1, count);
            }
            java.util.ArrayList<MediaItem> items = new java.util.ArrayList<>();
            if (uriStrings != null) {
                for (String uriString : uriStrings) {
                    if (uriString != null && !uriString.isEmpty()) {
                        items.add(mediaItemFor(uriString));
                    }
                }
            }
            player.addMediaItems(items);
            result[0] = current;
        });
        return result[0];
    }

    public void setCrossfadeDuration(float seconds) {
        crossfadeDurationSec = Math.max(0f, Math.min(8f, seconds));
    }

    public void setUpcomingUri(String uriString) {
        if (uriString == null || uriString.isEmpty()) {
            upcomingUri = null;
        } else {
            upcomingUri = uriString;
        }
    }

    /** Returns and clears a pending logical track handoff (fade start). */
    public String consumeCrossfadeHandoff() {
        String uri = pendingHandoffUri;
        pendingHandoffUri = null;
        return uri;
    }

    private void refreshCacheFromPlayer() {
        if (player == null) {
            return;
        }
        ExoPlayer source = crossfadeActive && crossfadePlayer != null && crossfadePlayer.isPlaying()
                ? crossfadePlayer
                : player;
        // Id first: a reader that sees the new id with the old position
        // only gets a position that is a tick stale, never another track's.
        MediaItem item = source.getCurrentMediaItem();
        mediaIdCached = item != null ? item.mediaId : null;
        playingCached = source == crossfadePlayer || player.isPlaying();
        bufferingCached = player.getPlaybackState() == Player.STATE_BUFFERING;
        positionMsCached = source.getCurrentPosition();
        positionCachedAtMs = SystemClock.elapsedRealtime();
        long d = source.getDuration();
        durationMsCached = d == C.TIME_UNSET ? 0L : d;
    }

    private void syncPositionTicker() {
        stopPositionTicker();
        if (player != null && (player.isPlaying() || crossfadeActive)) {
            mainHandler.postDelayed(positionTicker, POSITION_TICK_MS);
        }
    }

    private void stopPositionTicker() {
        mainHandler.removeCallbacks(positionTicker);
    }

    private void cancelCrossfadeInternal() {
        crossfadeActive = false;
        crossfadeOutEndMs = 0L;
        crossfadeMediaWindowMs = 0L;
        pendingHandoffUri = null;
        if (crossfadePlayer != null) {
            crossfadePlayer.stop();
            crossfadePlayer.clearMediaItems();
            crossfadePlayer.setVolume(0f);
        }
        if (player != null) {
            player.setVolume(effectiveVolume(trackNormalizationGain));
        }
    }

    private void maybeAdvanceCrossfade() {
        if (crossfadeActive) {
            updateCrossfadeVolumes();
            return;
        }
        if (crossfadeDurationSec <= 0f || upcomingUri == null || player == null || !player.isPlaying()) {
            return;
        }
        long duration = durationMsCached;
        long position = positionMsCached;
        if (duration <= 0L) {
            return;
        }
        long windowMs = (long) (crossfadeDurationSec * 1000f);
        if (windowMs <= 0L) {
            return;
        }
        if (position + 50L < duration - windowMs) {
            return;
        }
        startCrossfade();
    }

    private void startCrossfade() {
        if (upcomingUri == null || crossfadeActive) {
            return;
        }
        String nextUri = upcomingUri;
        upcomingUri = null;
        crossfadeActive = true;
        // Both are media time, so the fade tracks the outgoing track at any speed.
        crossfadeOutEndMs = durationMsCached;
        long remaining = Math.max(250L, durationMsCached - positionMsCached);
        crossfadeMediaWindowMs = Math.max(1L,
                Math.min((long) (crossfadeDurationSec * 1000f), remaining));
        pendingHandoffUri = nextUri;

        ExoPlayer incoming = ensureCrossfadePlayer();
        incoming.stop();
        incoming.clearMediaItems();
        incoming.setMediaItem(mediaItemFor(nextUri));
        incoming.prepare();
        incoming.setVolume(0f);
        incoming.play();
        attachEqualizerForPlayer(incoming, /* crossfade= */ true);
        updateCrossfadeVolumes();
        ended = false;
    }

    private void updateCrossfadeVolumes() {
        if (!crossfadeActive || crossfadePlayer == null || player == null) {
            return;
        }
        // The outgoing player is `player`; positionMsCached follows the incoming one.
        long outgoingLeftMs = crossfadeOutEndMs - player.getCurrentPosition();
        float progress = 1f - Math.max(0f, Math.min(1f,
                (float) outgoingLeftMs / (float) crossfadeMediaWindowMs));
        float outVol = effectiveVolume(trackNormalizationGain) * (1f - progress);
        float inVol = effectiveVolume(incomingNormalizationGain) * progress;
        player.setVolume(outVol);
        crossfadePlayer.setVolume(inVol);
        // A stream can end short of its reported duration, so its end also
        // finishes the fade.
        if (progress >= 1f || player.getPlaybackState() == Player.STATE_ENDED) {
            completeCrossfade();
        }
    }

    private void completeCrossfade() {
        if (!crossfadeActive || crossfadePlayer == null || player == null) {
            cancelCrossfadeInternal();
            return;
        }
        ExoPlayer outgoing = player;
        Equalizer outgoingEq = playerEq;
        int outgoingEqSession = playerEqSessionId;
        player = crossfadePlayer;
        playerEq = crossfadeEq;
        playerEqSessionId = crossfadeEqSessionId;
        crossfadePlayer = outgoing;
        crossfadeEq = outgoingEq;
        crossfadeEqSessionId = outgoingEqSession;

        trackNormalizationGain = incomingNormalizationGain;
        incomingNormalizationGain = 1f;
        player.setVolume(effectiveVolume(trackNormalizationGain));
        crossfadePlayer.stop();
        crossfadePlayer.clearMediaItems();
        crossfadePlayer.setVolume(0f);
        // Hand audio focus and the noisy pause to the new primary. The old
        // one is already stopped, so it cannot react to losing focus.
        crossfadePlayer.setAudioAttributes(buildAudioAttributes(), /* handleAudioFocus= */ false);
        crossfadePlayer.setHandleAudioBecomingNoisy(false);
        player.setAudioAttributes(buildAudioAttributes(), /* handleAudioFocus= */ true);
        player.setHandleAudioBecomingNoisy(true);
        releaseEqualizer(crossfadeEq);
        crossfadeEq = null;
        crossfadeEqSessionId = C.AUDIO_SESSION_ID_UNSET;
        attachEqualizerForPlayer(player, /* crossfade= */ false);

        crossfadeActive = false;
        crossfadeOutEndMs = 0L;
        crossfadeMediaWindowMs = 0L;
        ended = false;
        playingCached = player.isPlaying();
        refreshCacheFromPlayer();
        syncPositionTicker();
    }

    public void playUri(String uriString) {
        if (uriString == null || uriString.isEmpty()) {
            throw new IllegalArgumentException("uri is empty");
        }
        runOnMainBlocking(() -> {
            initPlayer();
            cancelCrossfadeInternal();
            ended = false;
            player.stop();
            player.clearMediaItems();
            player.setMediaItem(mediaItemFor(uriString));
            player.setVolume(effectiveVolume(trackNormalizationGain));
            player.prepare();
            player.play();
            lastReportedMediaIndex = 0;
            pendingMediaIndexChange = -1;
            playingCached = true;
            attachEqualizerForPlayer(player, /* crossfade= */ false);
            refreshCacheFromPlayer();
            syncPositionTicker();
        });
    }

    /** Prepare a URI and seek without starting playback (session restore). */
    public void prepareUriAt(String uriString, long positionMs) {
        if (uriString == null || uriString.isEmpty()) {
            throw new IllegalArgumentException("uri is empty");
        }
        runOnMainBlocking(() -> {
            initPlayer();
            cancelCrossfadeInternal();
            ended = false;
            player.stop();
            player.clearMediaItems();
            player.setMediaItem(mediaItemFor(uriString));
            player.setVolume(effectiveVolume(trackNormalizationGain));
            player.prepare();
            long clamped = Math.max(0L, positionMs);
            player.seekTo(clamped);
            player.pause();
            playingCached = false;
            positionMsCached = clamped;
            attachEqualizerForPlayer(player, /* crossfade= */ false);
            refreshCacheFromPlayer();
            stopPositionTicker();
        });
    }

    public void play() {
        runOnMainBlocking(() -> {
            if (player != null) {
                ended = false;
                if (player.getPlaybackState() == Player.STATE_IDLE && player.getCurrentMediaItem() != null) {
                    player.prepare();
                }
                player.play();
                if (crossfadePlayer != null && crossfadeActive) {
                    crossfadePlayer.play();
                }
                playingCached = true;
                refreshCacheFromPlayer();
                syncPositionTicker();
            }
        });
    }

    public void pause() {
        runOnMainBlocking(() -> {
            if (player != null) {
                refreshCacheFromPlayer();
                player.pause();
                if (crossfadePlayer != null) {
                    crossfadePlayer.pause();
                }
                playingCached = false;
                stopPositionTicker();
            }
        });
    }

    public void stop() {
        runOnMainBlocking(() -> {
            cancelCrossfadeInternal();
            if (player != null) {
                stopPositionTicker();
                player.stop();
                player.clearMediaItems();
                ended = false;
                playingCached = false;
                positionMsCached = 0L;
                durationMsCached = 0L;
                mediaIdCached = null;
            }
        });
    }

    public void seekTo(long positionMs) {
        runOnMainBlocking(() -> {
            cancelCrossfadeInternal();
            if (player != null) {
                ended = false;
                long clamped = Math.max(0L, positionMs);
                player.seekTo(clamped);
                refreshCacheFromPlayer();
            }
        });
    }

    public void setVolume(float volume) {
        userVolume = Math.max(0f, Math.min(1f, volume));
        runOnMainAsync(() -> {
            if (player != null && !crossfadeActive) {
                player.setVolume(effectiveVolume(trackNormalizationGain));
            }
        });
    }

    public void setSpeed(float speed) {
        playbackSpeed = Math.max(0.5f, Math.min(2f, speed));
        runOnMainAsync(() -> {
            PlaybackParameters params = new PlaybackParameters(playbackSpeed);
            if (player != null) {
                player.setPlaybackParameters(params);
            }
            if (crossfadePlayer != null) {
                crossfadePlayer.setPlaybackParameters(params);
            }
        });
    }

    public void setTrackNormalizationGain(float gain) {
        trackNormalizationGain = clampNormalizationGain(gain);
        runOnMainAsync(() -> {
            if (player != null && !crossfadeActive) {
                player.setVolume(effectiveVolume(trackNormalizationGain));
            }
        });
    }

    public void setIncomingNormalizationGain(float gain) {
        incomingNormalizationGain = clampNormalizationGain(gain);
    }

    public static float[] analyzeLevels(Context context, String uriString) {
        return PeakAnalyzer.analyzeLevels(context, uriString);
    }

    public static float[] analyzeWaveform(Context context, String uriString) {
        return PeakAnalyzer.analyzeWaveform(context, uriString);
    }

    public float getLevel() {
        return level;
    }

    /** Renderers whose audio passes through {@link #levelSink} on its way out. */
    private DefaultRenderersFactory meteredRenderers() {
        return new DefaultRenderersFactory(appContext) {
            @Override
            protected AudioSink buildAudioSink(
                    Context context,
                    boolean enableFloatOutput,
                    boolean enableAudioTrackPlaybackParams) {
                return new DefaultAudioSink.Builder(context)
                        .setEnableFloatOutput(enableFloatOutput)
                        .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                        .setAudioProcessors(new AudioProcessor[] {new TeeAudioProcessor(levelSink)})
                        .build();
            }
        };
    }

    /** Measures the RMS of each buffer ExoPlayer is about to play. */
    private final class LevelSink implements TeeAudioProcessor.AudioBufferSink {
        private volatile int encoding = C.ENCODING_PCM_16BIT;

        @Override
        public void flush(int sampleRateHz, int channelCount, int encoding) {
            this.encoding = encoding;
            level = 0f;
        }

        @Override
        public void handleBuffer(ByteBuffer buffer) {
            // The sink must not move the buffer's position.
            ByteBuffer data = buffer.duplicate().order(ByteOrder.LITTLE_ENDIAN);
            double sumSquares = 0.0;
            int count = 0;
            if (encoding == C.ENCODING_PCM_FLOAT) {
                while (data.remaining() >= 4) {
                    float sample = data.getFloat();
                    sumSquares += sample * sample;
                    count++;
                }
            } else if (encoding == C.ENCODING_PCM_16BIT) {
                while (data.remaining() >= 2) {
                    float sample = data.getShort() / 32768f;
                    sumSquares += sample * sample;
                    count++;
                }
            } else {
                return;
            }
            if (count > 0) {
                level = (float) Math.min(1.0, Math.sqrt(sumSquares / count));
            }
        }
    }

    private static float clampNormalizationGain(float gain) {
        if (gain < 0f) {
            return 0f;
        }
        if (gain > 4f) {
            return 4f;
        }
        return gain;
    }

    private float effectiveVolume(float normalizationGain) {
        return userVolume * normalizationGain;
    }

    public long getCurrentPosition() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            refreshCacheFromPlayer();
        }
        return positionMsCached;
    }

    public long getDuration() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            refreshCacheFromPlayer();
        }
        return durationMsCached;
    }

    public boolean isPlaying() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            refreshCacheFromPlayer();
        }
        return playingCached;
    }

    public boolean isEnded() {
        return ended && !crossfadeActive;
    }

    /** True while the player waits for data, such as a remote track streaming in. */
    public boolean isBuffering() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            refreshCacheFromPlayer();
        }
        return player != null && bufferingCached;
    }

    public static void setRemoteStreamBase(String base) {
        remoteStreamBase = base;
    }

    /**
     * Playback position in ms of the item Rust knows as {@code mediaId}, or
     * -1 when the cache describes another item (a gapless or crossfade
     * handoff Rust has not picked up yet, or nothing loaded). While playing,
     * the cached position is carried forward by the time since it was read,
     * so it keeps moving even when the main looper is too busy to tick, and
     * stops while ExoPlayer buffers or is held for a call.
     */
    public long positionFor(String mediaId) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            refreshCacheFromPlayer();
        }
        String id = mediaIdCached;
        if (mediaId == null || id == null || !id.equals(mediaId)) {
            return -1L;
        }
        long position = positionMsCached;
        if (playingCached) {
            long since = Math.max(0L, SystemClock.elapsedRealtime() - positionCachedAtMs);
            position += (long) (since * playbackSpeed);
        }
        long duration = durationMsCached;
        if (duration > 0L && position > duration) {
            position = duration;
        }
        return Math.max(0L, position);
    }

    /** Duration in ms of the item Rust knows as {@code mediaId}, or -1 when unknown. */
    public long durationFor(String mediaId) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            refreshCacheFromPlayer();
        }
        String id = mediaIdCached;
        long duration = durationMsCached;
        if (mediaId == null || id == null || !id.equals(mediaId) || duration <= 0L) {
            return -1L;
        }
        return duration;
    }

    /** A media item whose id is the path exactly as Rust passed it. */
    private static MediaItem mediaItemFor(String uriString) {
        return new MediaItem.Builder()
                .setUri(Uri.parse(normalizeUri(uriString)))
                .setMediaId(uriString)
                .build();
    }

    private static String normalizeUri(String uriString) {
        if (uriString.startsWith("content://")
                || uriString.startsWith("file://")
                || uriString.startsWith("http://")
                || uriString.startsWith("https://")) {
            return uriString;
        }
        // The media id keeps the wave-remote:// path; only the fetch goes
        // through the loopback server.
        if (uriString.startsWith("wave-remote://")) {
            String base = remoteStreamBase;
            return base != null ? base + Uri.encode(uriString) : uriString;
        }
        if (uriString.startsWith("/")) {
            return Uri.fromFile(new java.io.File(uriString)).toString();
        }
        return uriString;
    }

    private void runOnMainAsync(Runnable action) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action.run();
            return;
        }
        mainHandler.post(action);
    }

    private void runOnMainBlocking(Runnable action) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action.run();
            return;
        }
        final Object lock = new Object();
        final Throwable[] error = new Throwable[1];
        final boolean[] done = new boolean[1];
        // Set when the caller stops waiting before the action started. The
        // caller has already reported a failure and moved on (to the next
        // track, say), so running the action late would undo that.
        final boolean[] abandoned = new boolean[1];
        synchronized (lock) {
            mainHandler.post(() -> {
                synchronized (lock) {
                    if (abandoned[0]) {
                        return;
                    }
                }
                try {
                    action.run();
                } catch (Throwable t) {
                    error[0] = t;
                } finally {
                    synchronized (lock) {
                        done[0] = true;
                        lock.notifyAll();
                    }
                }
            });
            try {
                long deadline = System.currentTimeMillis() + BLOCKING_TIMEOUT_MS;
                while (!done[0]) {
                    long remaining = deadline - System.currentTimeMillis();
                    if (remaining <= 0) {
                        abandoned[0] = true;
                        throw new RuntimeException("Timed out waiting for ExoPlayer main-thread work");
                    }
                    lock.wait(remaining);
                }
            } catch (InterruptedException e) {
                abandoned[0] = true;
                Thread.currentThread().interrupt();
                throw new RuntimeException("Interrupted waiting for ExoPlayer main-thread work", e);
            }
        }
        if (error[0] != null) {
            if (error[0] instanceof RuntimeException) {
                throw (RuntimeException) error[0];
            }
            throw new RuntimeException(error[0]);
        }
    }
}
