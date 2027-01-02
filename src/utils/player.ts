/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

// Use dynamic imports to handle cases where Tauri API might not be available
let invokeFn: typeof import("@tauri-apps/api/core").invoke;
let openFn: typeof import("@tauri-apps/plugin-dialog").open;

const TAURI_UNAVAILABLE =
  "Tauri API is not available. Open Wave through the Tauri app (desktop or Android), not a plain browser tab.";

const initTauri = async () => {
  try {
    if (!("__TAURI_INTERNALS__" in window)) {
      console.warn(TAURI_UNAVAILABLE);
      return false;
    }

    const core = await import("@tauri-apps/api/core");
    const dialog = await import("@tauri-apps/plugin-dialog");
    invokeFn = core.invoke;
    openFn = dialog.open;
    console.log("Tauri APIs initialized");
    return true;
  } catch (error) {
    console.error("Failed to initialize Tauri APIs:", error);
    return false;
  }
};

const tauriInitialized = initTauri();

// Callers without an explicit <T> rely on `any` being assignable to their
// declared Promise<void>/Promise<SomeType> return types; `unknown` would
// break every such call site's return-type inference.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const safeInvoke = async <T = any>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> => {
  await tauriInitialized;

  if (!invokeFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }

  return await invokeFn<T>(cmd, args);
};

/** Subscribe to a backend event; resolves to the unsubscribe function. */
export const listenTo = async <T>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<T>(event, (e) => handler(e.payload));
  return () => {
    unlisten();
  };
};

export const safeInvokeHostOs = (): Promise<string> =>
  safeInvoke<string>("host_os");

/** Last Android native crash / soft-failure report (no adb needed). */
export const takeAndroidCrashReport = (): Promise<string | null> =>
  safeInvoke<string | null>("take_android_crash_report");

export const clearAndroidCrashReport = (): Promise<void> =>
  safeInvoke<void>("clear_android_crash_report");

/** Exit the Wave process (used by Android double-back-to-exit). */
export const exitApp = (): Promise<void> => safeInvoke<void>("exit_app");

export interface ImportAudioResult {
  paths: string[];
  errors: string[];
}

export const importAudioSources = (
  paths: string[],
): Promise<ImportAudioResult> => {
  return safeInvoke<ImportAudioResult>("import_audio_sources", { paths });
};

export interface PlaybackState {
  is_playing: boolean;
  is_paused: boolean;
  current_path: string | null;
  position_seconds: number;
  duration_seconds: number | null;
  volume: number;
  output_device_name: string;
  sleep_timer: SleepTimerStatus;
  speed: number;
  /** Playing silence while a remote track catches up with the network. */
  is_buffering?: boolean;
  /** The paired Wave playing in place of this device's output. */
  cast_device?: { id: string; name: string } | null;
  /** The paired Wave playing to this one, by name. */
  playing_from?: string | null;
}

export interface SleepTimerStatus {
  mode: "off" | "countdown" | "end_of_track";
  /** Seconds left on a countdown; absent otherwise. */
  remaining_seconds?: number;
}

export type SleepRequest =
  | { mode: "off" }
  | { mode: "countdown"; seconds: number }
  | { mode: "end_of_track" };

/** Same choices as the tray menus. */
export const SLEEP_CHOICES: { label: string; request: SleepRequest }[] = [
  { label: "15 minutes", request: { mode: "countdown", seconds: 15 * 60 } },
  { label: "30 minutes", request: { mode: "countdown", seconds: 30 * 60 } },
  { label: "45 minutes", request: { mode: "countdown", seconds: 45 * 60 } },
  { label: "1 hour", request: { mode: "countdown", seconds: 60 * 60 } },
  { label: "90 minutes", request: { mode: "countdown", seconds: 90 * 60 } },
  { label: "End of track", request: { mode: "end_of_track" } },
];

export interface Track {
  id: string;
  path: string;
  name: string;
  title: string;
  artist: string;
  album: string;
  album_artist: string | null;
  genre: string | null;
  year: number | null;
  track_number: number | null;
  disc_number: number | null;
  format: string;
  duration_seconds: number | null;
  sample_rate: number | null;
  channels: number | null;
  bit_depth: number | null;
  lyrics: string | null;
  lyrics_source: string | null;
  /** Lyrics are synced to the music. Set even in list rows, which leave the
   * lyrics text out. */
  has_synced_lyrics?: boolean;
  /** Absolute thumb path, data URL, or https URL. */
  cover_art_data_url: string | null;
  cover_art_mime: string | null;
  cover_art_source: string | null;
  album_art_id?: string | null;
  /** Remote provider this track came from; null for local files. */
  source_provider?: string | null;
  /** null local, "cached" streamed only, "downloaded" kept, "remote" lives
   * on a server such as Plex. */
  source_state?: string | null;
  /** The remote source a "remote" track belongs to. */
  remote_source_id?: string | null;
  /** How much of a remote track is in the cache. */
  cache_state?: "partial" | "complete" | null;
  /** The server no longer lists this remote track. */
  remote_missing?: boolean;
  fingerprint_sha256: string | null;
  acoustid_fingerprint: string | null;
  musicbrainz_recording_id: string | null;
  file_size: number;
  modified_at: number;
  indexed_at: number;
  is_saf_uri?: boolean;
}

export interface QueueState {
  tracks: string[];
  current_index: number | null;
  is_shuffled: boolean;
  /** The queue mixes several albums or playlists. */
  is_mashup: boolean;
}

export interface PlaybackMode {
  repeat: "off" | "one" | "all";
  shuffle: boolean;
}

export interface PlaylistInfo {
  picture?: string | null;
  covers?: string[];
  id: string;
  profile_id: string;
  name: string;
  track_count: number;
  created_at: number;
  updated_at: number;
  /** Folder path/URI this playlist is media-synced with, if any. */
  sync_folder?: string | null;
  /** Set on a paired Wave's playlist: that Wave's remote source id. */
  peer_source_id?: string | null;
}

export interface QueueTrackState {
  tracks: Track[];
  current_index: number | null;
  is_shuffled: boolean;
  /** The queue mixes several albums or playlists. */
  is_mashup: boolean;
}

export interface ImportResult {
  playlist_id: string;
  playlist_name: string;
  track_count: number;
}

export interface LyricsImportResult {
  imported: number;
  skipped: number;
  missing: number;
}

/** Summary of a distinct album in the library (grouped by album + album artist). */
export interface AlbumSummary {
  name: string;
  album_artist: string | null; // resolved: tag album_artist, else track artist
  artist: string; // representative track artist
  track_count: number;
  year: number | null;
  cover_art_data_url: string | null; // thumb path for list/grid fallback
  cover_art_mime: string | null;
  /** Track path used to extract a full-resolution embedded cover. */
  cover_track_path: string | null;
}

/** Summary of a distinct artist in the library, with aggregate counts. */
export interface ArtistSummary {
  name: string;
  track_count: number;
  album_count: number;
}

export const playTrack = (path: string): Promise<void> => {
  return safeInvoke("play_track", { path });
};

/** Replace the queue with `paths` and start playback at `index`. */
export const playTracks = (paths: string[], index: number): Promise<void> => {
  return safeInvoke("play_tracks", { paths, index });
};

/** Shuffle `paths` into one queue marked as a mashup and play it. */
export const playMashup = (paths: string[]): Promise<void> => {
  return safeInvoke("play_mashup", { paths });
};

/** Shuffle the mashup that is playing again, keeping the current track. */
export const reshuffleMashup = (): Promise<void> => {
  return safeInvoke("reshuffle_mashup");
};

export const pauseTrack = (): Promise<void> => {
  return safeInvoke("pause_track");
};

export const resumeTrack = (): Promise<void> => {
  return safeInvoke("resume_track");
};

export const stopTrack = (): Promise<void> => {
  return safeInvoke("stop_track");
};

export const seekTrack = (seconds: number): Promise<void> => {
  return safeInvoke("seek_track", { seconds });
};

export const setPlayerVolume = (volume: number): Promise<void> => {
  return safeInvoke("set_volume", { volume });
};

export const getPlaybackState = (): Promise<PlaybackState> => {
  return safeInvoke<PlaybackState>("get_playback_state");
};

export const setSleepTimer = (
  request: SleepRequest,
): Promise<SleepTimerStatus> => {
  return safeInvoke<SleepTimerStatus>("set_sleep_timer", { request });
};

export const MIN_SPEED = 0.5;
export const MAX_SPEED = 2;

/** "1.25x", "1.5x", "2x": the same form the CLI prints. */
export const formatSpeed = (speed: number): string =>
  `${Number(speed.toFixed(2))}x`;

/**
 * The seek bar waveform for a track: 400 values, 0-255. `null` while it is
 * being computed (a `waveform-ready` event follows) or when the track cannot
 * be analysed, such as a stream.
 */
export const getWaveform = (path: string): Promise<number[] | null> => {
  return safeInvoke<number[] | null>("get_waveform", { path });
};

/** Calls `onReady` with a track's path each time its waveform is computed. */
export const listenToWaveformReady = async (
  onReady: (path: string) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  return listen<string>("waveform-ready", (e) => onReady(e.payload));
};

/** Loudness of what is playing right now, 0 to 1. */
export const getPlaybackLevel = (): Promise<number> => {
  return safeInvoke<number>("get_playback_level");
};

export const setPlaybackSpeed = (speed: number): Promise<number> => {
  return safeInvoke<number>("set_playback_speed", { speed });
};

export const selectAudioFile = async (
  multiple: boolean = false,
): Promise<string[] | null> => {
  await tauriInitialized;

  if ((await safeInvokeHostOs()) === "ios") {
    return safeInvoke<string[]>("pick_ios_audio", { multiple, folder: false });
  }
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }

  // Android ignores file extensions and expects MIME types in `extensions`.
  // Opening with only `.mp3`-style filters can show an empty/broken picker.
  const { isAndroid } = await import("./platform");
  const android = await isAndroid();

  const selected = await openFn({
    multiple,
    directory: false,
    filters: android
      ? [
          {
            name: "Audio",
            extensions: [
              "audio/*",
              "audio/mpeg",
              "audio/mp4",
              "audio/aac",
              "audio/flac",
              "audio/ogg",
              "audio/wav",
              "audio/x-wav",
              "audio/opus",
              "application/ogg",
            ],
          },
        ]
      : [
          {
            name: "Audio",
            extensions: [
              "aac",
              "aiff",
              "alac",
              "caf",
              "flac",
              "m4a",
              "m4b",
              "m4p",
              "mka",
              "mkv",
              "mp1",
              "mp2",
              "mp3",
              "mp4",
              "oga",
              "ogg",
              "opus",
              "wav",
              "wave",
              "weba",
            ],
          },
        ],
    title: multiple ? "Select Audio Files" : "Select Audio File",
  });

  if (selected === null) return null;
  if (Array.isArray(selected)) return selected;
  if (typeof selected === "string") return [selected];
  return null;
};

export const selectAudioFolder = async (): Promise<string | null> => {
  await tauriInitialized;

  if ((await safeInvokeHostOs()) === "ios") {
    return (
      (
        await safeInvoke<string[]>("pick_ios_audio", {
          multiple: false,
          folder: true,
        })
      )[0] ?? null
    );
  }
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }

  const selected = await openFn({
    directory: true,
    title: "Select Music Folder",
  });

  if (selected === null) return null;
  if (typeof selected === "string") return selected;
  return null;
};

function invokeErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    for (const key of ["message", "error", "data"] as const) {
      const value = obj[key];
      if (typeof value === "string" && value.trim()) return value;
      if (
        value &&
        typeof value === "object" &&
        "message" in (value as object)
      ) {
        const nested = (value as { message?: unknown }).message;
        if (typeof nested === "string" && nested.trim()) return nested;
      }
    }
  }
  return fallback;
}

export const selectMediaFolder = async (): Promise<{
  uri: string;
  displayName?: string;
} | null> => {
  await tauriInitialized;

  if (!invokeFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }

  try {
    const result = await invokeFn<{ uri: string; display_name?: string }>(
      "pick_media_folder",
    );
    return { uri: result.uri, displayName: result.display_name };
  } catch (err) {
    const message = invokeErrorMessage(err, "Failed to pick media folder");
    // Cancel is not a failure — return null so callers can no-op quietly.
    if (/cancel/i.test(message)) {
      return null;
    }
    console.error("Failed to pick media folder:", err);
    throw new Error(message, { cause: err });
  }
};

export const getFileName = (path: string | null): string => {
  if (!path) return "No track selected";
  // content://.../document/primary%3AMusic%2Fsong.mp3 or plain paths. The
  // document id hides its folders behind %2F, so decode before splitting.
  const cleaned = path.split("?")[0] ?? path;
  let decoded = cleaned;
  try {
    decoded = decodeURIComponent(cleaned);
  } catch {
    /* not percent-encoded */
  }
  const parts = decoded.split(/[/\\:]/);
  return parts[parts.length - 1] || "Unknown";
};

export const addTrackToPlaylist = (path: string): Promise<Track> => {
  return safeInvoke<Track>("add_track_to_playlist", { path });
};

export const removeTrackFromPlaylist = (path: string): Promise<void> => {
  return safeInvoke("remove_track_from_playlist", { path });
};

export const getPlaylist = (): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_playlist");
};

export const clearPlaylist = (): Promise<void> => {
  return safeInvoke("clear_playlist");
};

// ── Favorites ─────────────────────────────────────────────────────────────────
// "Favorites" is a special seeded playlist that appears in list_playlists and
// cannot be deleted or renamed. Use these helpers to manage it.

export const addTrackToFavorites = (path: string): Promise<Track> => {
  return safeInvoke<Track>("add_track_to_favorites", { path });
};

export const removeTrackFromFavorites = (path: string): Promise<void> => {
  return safeInvoke("remove_track_from_favorites", { path });
};

export const getFavorites = (): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_favorites");
};

export const isTrackInFavorites = (path: string): Promise<boolean> => {
  return safeInvoke<boolean>("is_track_in_favorites", { path });
};

export const isTrackInPlaylist = (path: string): Promise<boolean> => {
  return safeInvoke<boolean>("is_track_in_playlist", { path });
};

/** Toggle the favorite state of a track. Returns the new state (true = favorited). */
export const toggleFavorite = (path: string): Promise<boolean> => {
  return safeInvoke<boolean>("toggle_favorite", { path });
};

export const clearFavorites = (): Promise<void> => {
  return safeInvoke("clear_favorites");
};

export const playTrackFromPlaylist = (index: number): Promise<void> => {
  return safeInvoke("play_track_from_playlist", { index });
};

export const scanDirectory = (directory: string): Promise<string[]> => {
  return safeInvoke<string[]>("scan_directory", { directory });
};

export const listPlaylists = (profileId?: string): Promise<PlaylistInfo[]> => {
  return safeInvoke<PlaylistInfo[]>("list_playlists", { profileId });
};

export const getLibraryDatabasePath = (): Promise<string> => {
  return safeInvoke<string>("get_library_database_path");
};

export const getSupportedAudioExtensions = (): Promise<string[]> => {
  return safeInvoke<string[]>("get_supported_audio_extensions");
};

// ── Playlist CRUD ────────────────────────────────────────────────────────────

export const createPlaylist = (
  name: string,
  syncFolder?: string | null,
): Promise<PlaylistInfo> => {
  return safeInvoke<PlaylistInfo>("create_playlist", {
    name,
    syncFolder: syncFolder ?? null,
  });
};

export const setPlaylistSyncFolder = (
  id: string,
  syncFolder?: string | null,
): Promise<PlaylistInfo> => {
  return safeInvoke<PlaylistInfo>("set_playlist_sync_folder", {
    id,
    syncFolder: syncFolder ?? null,
  });
};

export const deletePlaylist = (id: string): Promise<void> => {
  return safeInvoke("delete_playlist", { id });
};

export const renamePlaylist = (id: string, name: string): Promise<void> => {
  return safeInvoke("rename_playlist", { id, name });
};

export const getPlaylistTracksById = (id: string): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_playlist_tracks_by_id", { id });
};

export const searchLibraryTracks = (
  query: string,
  limit?: number,
): Promise<Track[]> => {
  return safeInvoke<Track[]>("search_library_tracks", {
    query,
    limit: limit ?? null,
  });
};

export type SearchMatchField = "title" | "artist" | "album" | "name" | "lyrics";

export interface SearchHit {
  track: Track;
  matched_fields: SearchMatchField[];
  lyrics_snippet: string | null;
}

/** A single timed word inside a lyric line. */
export interface LyricsWord {
  time: number;
  end: number;
  text: string;
}

export interface LyricsLine {
  time: number;
  end: number | null;
  text: string;
  /** Empty for line-level sources such as LRCLIB. */
  words: LyricsWord[];
  /** TTML voice id (`v1`, `v2`) — lets a duet render two sides. */
  agent: string | null;
  /** TTML background vocals, usually rendered smaller. */
  background: boolean;
}

/**
 * `plain` = no timings, `line` = highlight the active line,
 * `word` = karaoke wipe is possible.
 */
export type LyricsKind = "plain" | "line" | "word";

export interface LyricsSheet {
  kind: LyricsKind;
  lines: LyricsLine[];
  plain: string;
}

/** Parse lyrics text (plain, LRC, Enhanced LRC, or TTML) into a sheet. */
export const parseLyricsSheet = (text: string): Promise<LyricsSheet> =>
  safeInvoke<LyricsSheet>("parse_lyrics_sheet", { text });

/** Realtime search across title, artist, album, filename, and lyrics. */
export const searchLibrary = (
  query: string,
  limit?: number,
): Promise<SearchHit[]> => {
  return safeInvoke<SearchHit[]>("search_library", {
    query,
    limit: limit ?? null,
  });
};

/** Album and artist matches for a query, shown above the track hits. */
export interface SearchCollections {
  albums: AlbumSummary[];
  artists: ArtistSummary[];
}

/** Search albums and artists, grouped the same way the browse views group them. */
export const searchLibraryCollections = (
  query: string,
  limit?: number,
): Promise<SearchCollections> => {
  return safeInvoke<SearchCollections>("search_library_collections", {
    query,
    limit: limit ?? null,
  });
};

// ── Tier 3: remote sources ──────────────────────────────────────────────────

/** One remote search result. */
export interface SourceTrack {
  provider: string;
  id: string;
  title: string;
  artist: string;
  album: string | null;
  duration_seconds: number | null;
  artwork_url: string | null;
  audio_url: string | null;
  /** False for Deezer and iTunes, which only expose 30-second previews. */
  is_full_length: boolean;
  /** False when the provider's terms don't allow keeping a copy. */
  downloadable: boolean;
  /** Licence line to show alongside the result. */
  attribution: string | null;
  /** Local path when the user already owns this track. */
  already_in_library: string | null;
  /** The provider's artist id, for providers with artist pages (Deezer). */
  artist_ref?: string | null;
  /** The provider's album id, for providers with album pages (Deezer). */
  album_ref?: string | null;
}

/** How far finding an Online play song has got. */
export type StreamStage = "searching" | "checking" | "found";

/** Follow how finding Online play songs goes, keyed like `sourceTrackKey`. */
export const listenSourceStreamProgress = async (
  onStage: (key: string, stage: StreamStage) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<{ key: string; stage: StreamStage }>(
    "source-stream-progress",
    (e) => onStage(e.payload.key, e.payload.stage),
  );
  return () => {
    unlisten();
  };
};

/** One of an artist's albums on an online catalog. */
export interface OnlineAlbumSummary {
  id: string;
  title: string;
  cover_url: string | null;
  year: string | null;
  /** "album", "single", "ep" or "compile". */
  record_type: string | null;
}

/** An artist's page fetched from an online catalog. */
export interface OnlineArtistPage {
  id: string;
  name: string;
  picture_url: string | null;
  fans: number | null;
  top_tracks: SourceTrack[];
  albums: OnlineAlbumSummary[];
}

/** An album's page fetched from an online catalog. */
export interface OnlineAlbumPage {
  id: string;
  title: string;
  artist: string;
  artist_ref: string | null;
  cover_url: string | null;
  year: string | null;
  tracks: SourceTrack[];
}

export const getOnlineArtist = (
  provider: string,
  id: string,
): Promise<OnlineArtistPage> =>
  safeInvoke<OnlineArtistPage>("online_artist", { provider, id });

/** Where an Online play song's artist and album pages are. */
export interface OnlineRefs {
  provider: string;
  artist_ref: string | null;
  album_ref: string | null;
}

/** The online artist and album of a song streamed from a catalog, or null
 * for anything else. */
export const getOnlineTrackRefs = (path: string): Promise<OnlineRefs | null> =>
  safeInvoke<OnlineRefs | null>("online_track_refs", { path });

export const getOnlineAlbum = (
  provider: string,
  id: string,
): Promise<OnlineAlbumPage> =>
  safeInvoke<OnlineAlbumPage>("online_album", { provider, id });

/**
 * One provider's slice of a source search. `error` set with an empty `tracks`
 * is the normal degraded case — that section renders as unavailable while the
 * others still show results.
 */
export interface ProviderResults {
  provider: string;
  display_name: string;
  tracks: SourceTrack[];
  error: string | null;
}

/**
 * Tier 3 search. Only ever called when the user explicitly asks for it — this
 * hits the network, unlike the scope and library tiers.
 */
export const searchSources = (
  query: string,
  limit?: number,
): Promise<ProviderResults[]> => {
  return safeInvoke<ProviderResults[]>("search_sources", {
    query,
    limit: limit ?? null,
  });
};

/**
 * Fetch a remote track into the local cache and return it as a playable
 * library row. Safe to call repeatedly — an already-cached track is reused.
 */
export const streamSourceTrack = (track: SourceTrack): Promise<Track> => {
  return safeInvoke<Track>("stream_source_track", { track });
};

/**
 * Fires when a download couldn't go to the intended folder and landed in
 * Wave's own downloads folder instead — on Android that means the music
 * folder's grant is read-only. The user needs to know where the file went.
 */
export const listenToDownloadFallback = async (
  onFallback: (reason: string) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen("source-download-fallback", (e) => {
    onFallback(String(e.payload ?? ""));
  });
  return () => {
    unlisten();
  };
};

/** Settings for the remote-source tier. */
export interface SourceSettings {
  /** Master switch. When off, no provider is contacted and tier 3 is hidden. */
  outside_sourcing_enabled: boolean;
  /**
   * Play catalog results in full with audio found on YouTube through yt-dlp.
   * Desktop only; the backend keeps it off until yt-dlp and Deno are installed.
   */
  online_play_enabled: boolean;
  /** What Online play keeps in the library once a song has played. */
  online_play_save: "off" | "song" | "album" | "artist";
  /** "Outside Sourcing": music from the user's own servers, such as Plex. */
  remote_sources_enabled: boolean;
  /** Android only: let remote music use mobile data. */
  remote_cellular_enabled: boolean;
  /** Size cap of the shared audio cache. */
  cache_limit_mb: number;
  /** The name other Waves see; "" for "Wave on <device>". */
  share_name: string;
  /** Stay reachable for other Waves after the window is closed. */
  share_in_background: boolean;
  /** Outside Sourcing was offered on first run. */
  sourcing_chosen: boolean;
}

export const getSourceSettings = (): Promise<SourceSettings> =>
  safeInvoke<SourceSettings>("get_source_settings");

export const setSourceSettings = (settings: SourceSettings): Promise<void> =>
  safeInvoke("set_source_settings", { settings });

/** Whether Online play's programs, yt-dlp and Deno, are installed. */
export interface OnlinePlayStatus {
  /** False on Android and on machines the programs have no build for. */
  supported: boolean;
  installed: boolean;
  /** Turning Online play on downloads programs first. False on Android. */
  needs_install: boolean;
  ytdlp_version: string | null;
  deno_version: string | null;
}

/** Download progress for one of the two programs. */
export interface OnlinePlayInstallProgress {
  tool: "yt-dlp" | "deno";
  received: number;
  total: number;
}

export const getOnlinePlayStatus = (): Promise<OnlinePlayStatus> =>
  safeInvoke<OnlinePlayStatus>("online_play_status");

/** Download yt-dlp and Deno. Only call this once the user agreed. */
export const installOnlinePlay = (): Promise<OnlinePlayStatus> =>
  safeInvoke<OnlinePlayStatus>("online_play_install");

export const removeOnlinePlay = (): Promise<OnlinePlayStatus> =>
  safeInvoke<OnlinePlayStatus>("online_play_remove");

/** A newer release of an installed Online play program. */
export interface OnlinePlayUpdate {
  tool: "yt-dlp" | "deno";
  installed: string;
  latest: string;
}

export const checkOnlinePlayUpdates = (): Promise<OnlinePlayUpdate[]> =>
  safeInvoke<OnlinePlayUpdate[]>("online_play_check_updates");

/** Bring yt-dlp and Deno up to date, reporting download progress. */
export const updateOnlinePlay = (): Promise<OnlinePlayStatus> =>
  safeInvoke<OnlinePlayStatus>("online_play_update");

export const listenOnlinePlayUpdates = async (
  onUpdates: (updates: OnlinePlayUpdate[]) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<OnlinePlayUpdate[]>(
    "online-play-update-available",
    (e) => onUpdates(e.payload),
  );
  return () => {
    unlisten();
  };
};

export const listenOnlinePlayInstallProgress = async (
  onProgress: (progress: OnlinePlayInstallProgress) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<OnlinePlayInstallProgress>(
    "online-play-install-progress",
    (e) => onProgress(e.payload),
  );
  return () => {
    unlisten();
  };
};

/** Keep a streamed track: copy it to the download folder and index it. */
export const downloadSourceTrack = (track: SourceTrack): Promise<Track> => {
  return safeInvoke<Track>("download_source_track", { track });
};

export const addTrackToPlaylistById = (
  id: string,
  path: string,
): Promise<Track> => {
  return safeInvoke<Track>("add_track_to_playlist_by_id", { id, path });
};

/** Add songs in the order given; returns how many the playlist did not
 * already hold. */
export const addTracksToPlaylistById = (
  id: string,
  paths: string[],
): Promise<number> => {
  return safeInvoke<number>("add_tracks_to_playlist_by_id", { id, paths });
};

export const clearAudioImports = (): Promise<number> => {
  return safeInvoke<number>("clear_audio_imports");
};

export type ResetAppResult = {
  tracks_removed: number;
  playlists_deleted: number;
};

/** Wipe library DB, media folder prefs, and cover caches. Keeps empty Library + Favorites. */
export const resetApp = (): Promise<ResetAppResult> => {
  return safeInvoke<ResetAppResult>("reset_app");
};

export const removeTrackFromPlaylistById = (
  id: string,
  path: string,
): Promise<void> => {
  return safeInvoke("remove_track_from_playlist_by_id", { id, path });
};

export const removeTrackFromLibrary = (path: string): Promise<void> => {
  return safeInvoke("remove_track_from_library", { path });
};

export const fetchLyricsForTrack = (path: string): Promise<Track | null> => {
  return safeInvoke<Track>("fetch_lyrics_for_track", { path }).catch(
    () => null,
  );
};

/** Full track row including lyrics (list queries omit lyrics). */
export const getTrackDetails = (path: string): Promise<Track | null> => {
  return safeInvoke<Track | null>("get_track_details", { path }).catch(
    () => null,
  );
};

/**
 * A change to one or more tracks' tags.
 *
 * Only the fields present here are written; everything else keeps whatever the
 * file already had. An empty string clears a tag, which is how the dialog wipes
 * a genre or a year. Numbers travel as text so that clearing and setting work
 * the same way.
 */
export interface TagEdit {
  title?: string;
  artist?: string;
  album?: string;
  album_artist?: string;
  genre?: string;
  year?: string;
  track_number?: string;
  disc_number?: string;
  cover?: { action: "replace"; path: string } | { action: "remove" };
}

export interface MetadataEditFailure {
  path: string;
  reason: string;
}

export interface MetadataEditResult {
  updated: number;
  failed: MetadataEditFailure[];
}

/** Write tag changes to the files and to the library. */
export const updateTrackMetadata = (
  paths: string[],
  edit: TagEdit,
): Promise<MetadataEditResult> => {
  return safeInvoke<MetadataEditResult>("update_track_metadata", {
    paths,
    edit,
  });
};

/** Data URL for a picked image, for the editor to show before saving. */
export const readCoverPreview = (path: string): Promise<string | null> => {
  return safeInvoke<string>("read_cover_preview", { path }).catch(() => null);
};

/**
 * Whether these tracks can be written back to.
 *
 * Only Android answers anything but true: a folder added under the picker's
 * read-only fallback cannot be retagged. Treat a failed check as writable, so a
 * provider that refuses the probe for its own reasons never blocks an edit that
 * would have worked.
 */
export const checkMetadataWriteAccess = (paths: string[]): Promise<boolean> => {
  return safeInvoke<boolean>("check_metadata_write_access", { paths })
    .then((ok) => ok ?? true)
    .catch(() => true);
};

export const setPlaylistPicture = (id: string, path: string | null) =>
  safeInvoke<void>("set_playlist_picture", { id, path });

export const selectCoverImage = async (): Promise<string | null> => {
  await tauriInitialized;
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }
  const selected = await openFn({
    multiple: false,
    filters: [
      {
        name: "Images",
        extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"],
      },
    ],
    title: "Choose Cover Art",
  });
  if (selected === null) return null;
  if (typeof selected === "string") return selected;
  return Array.isArray(selected) ? (selected[0] ?? null) : null;
};

/** Full embedded cover as a one-shot data URL (not stored). */
export const getTrackFullCover = (path: string): Promise<string | null> => {
  return safeInvoke<string | null>("get_track_full_cover", { path }).catch(
    () => null,
  );
};

/** Resolve cover URL for <img src>. Absolute paths go through convertFileSrc. */
export const resolveCoverSrc = async (
  cover: string | null | undefined,
): Promise<string | null> => {
  if (!cover) return null;
  if (
    cover.startsWith("data:") ||
    cover.startsWith("http://") ||
    cover.startsWith("https://") ||
    cover.startsWith("asset:") ||
    cover.startsWith("blob:")
  ) {
    return cover;
  }

  // Strip file:// so convertFileSrc gets a real filesystem path.
  let path = cover;
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(path.replace(/^file:\/\//, ""));
    } catch {
      path = path.replace(/^file:\/\//, "");
    }
  }

  try {
    await tauriInitialized;
    const core = await import("@tauri-apps/api/core");
    return core.convertFileSrc(path);
  } catch {
    // Never return a bare path / file:// — WebView CSP will break the <img>.
    return null;
  }
};

export const clearPlaylistById = (id: string): Promise<void> => {
  return safeInvoke("clear_playlist_by_id", { id });
};

export const playTrackFromSpecificPlaylist = (
  playlistId: string,
  index: number,
  orderedPaths?: string[],
): Promise<void> => {
  return safeInvoke("play_track_from_specific_playlist", {
    playlistId,
    index,
    orderedPaths: orderedPaths ?? null,
  });
};

// ── Albums & artists (browse / query) ─────────────────────────────────────────

/** Create a playlist from every track matching an album name. */
export const createAlbumPlaylist = (
  album: string,
  name?: string,
): Promise<PlaylistInfo> => {
  return safeInvoke<PlaylistInfo>("create_album_playlist", { album, name });
};

/** Create a playlist from every track matching an artist name (a discography). */
export const createArtistPlaylist = (
  artist: string,
  name?: string,
): Promise<PlaylistInfo> => {
  return safeInvoke<PlaylistInfo>("create_artist_playlist", { artist, name });
};

/**
 * List every distinct album in the library, grouped by (album, album_artist).
 * Use for a Spotify-like album grid. `album_artist` is the resolved value
 * (tag `album_artist`, falling back to `artist`) — pass it back to
 * `getAlbumTracks` for a precise "go to album" result.
 */
export const listAlbums = (): Promise<AlbumSummary[]> => {
  return safeInvoke<AlbumSummary[]>("list_albums");
};

/** List every distinct artist with track and album counts. */
export const listArtists = (): Promise<ArtistSummary[]> => {
  return safeInvoke<ArtistSummary[]>("list_artists");
};

/**
 * Return every track in an album. Pass `albumArtist` (from an `AlbumSummary`
 * or a clicked `Track`'s `album_artist ?? artist`) to keep same-named albums by
 * different artists apart; omit it to match the album name only.
 */
export const getAlbumTracks = (
  album: string,
  albumArtist?: string | null,
): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_album_tracks", { album, albumArtist });
};

/** Return every track by an artist (a discography), ordered by album/disc/track. */
export const getArtistTracks = (artist: string): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_artist_tracks", { artist });
};

/** Return distinct albums by an artist with aggregate info. */
export const getArtistAlbums = (artist: string): Promise<AlbumSummary[]> => {
  return safeInvoke<AlbumSummary[]>("get_artist_albums", { artist });
};

// ── Listen stats / recommendations ───────────────────────────────────────────

export interface DiscoveryArtist {
  name: string;
  similar_to: string;
  cover_url: string | null;
}

export interface HomeSuggestions {
  featured: Track | null;
  mix: Track[];
  more: Track[];
  albums: AlbumSummary[];
  favorite_track: Track | null;
  favorite_album: AlbumSummary | null;
  favorite_artist: ArtistSummary | null;
  curated: boolean;
  discovery: DiscoveryArtist[];
}

export const getRecentlyPlayed = (limit = 100): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_recently_played", { limit });
};

export const getMostPlayed = (limit = 100): Promise<Track[]> => {
  return safeInvoke<Track[]>("get_most_played", { limit });
};

export const getFavoriteTrack = (): Promise<Track | null> => {
  return safeInvoke<Track | null>("get_favorite_track");
};

export const getFavoriteAlbum = (): Promise<AlbumSummary | null> => {
  return safeInvoke<AlbumSummary | null>("get_favorite_album");
};

export const getFavoriteArtist = (): Promise<ArtistSummary | null> => {
  return safeInvoke<ArtistSummary | null>("get_favorite_artist");
};

export const getHomeSuggestions = (): Promise<HomeSuggestions> => {
  return safeInvoke<HomeSuggestions>("get_home_suggestions");
};

export interface ListenRank {
  name: string;
  listen_seconds: number;
  play_count: number;
}

export interface ListeningStats {
  total_listen_seconds: number;
  total_plays: number;
  tracks_played: number;
  top_tracks: Track[];
  top_artists: ListenRank[];
  top_albums: ListenRank[];
  top_genres: ListenRank[];
  /** Songs skipped before they ended, over all plays. */
  total_skips: number;
  /** Songs in the library, played or not. */
  library_tracks: number;
  /** Songs played in the last seven days. */
  played_this_week: number;
}

export const getListeningStats = (limit = 5): Promise<ListeningStats> => {
  return safeInvoke<ListeningStats>("get_listening_stats", { limit });
};

/** Format listen seconds as a short human string (e.g. `2h 14m`). */
export const formatListenDuration = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds));
  if (total < 60) return `${total}s`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours <= 0) return `${minutes}m`;
  if (minutes <= 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
};

// ── Queue manipulation ──────────────────────────────────────────────────────

export const addToQueue = (path: string): Promise<void> => {
  return safeInvoke("add_to_queue", { path });
};

export const queueInsertNext = (path: string): Promise<void> => {
  return safeInvoke("queue_insert_next", { path });
};

export const removeFromQueue = (index: number): Promise<string | null> => {
  return safeInvoke<string | null>("remove_from_queue", { index });
};

export const moveQueueTrack = (from: number, to: number): Promise<void> => {
  return safeInvoke("move_queue_track", { from, to });
};

export const clearQueue = (): Promise<void> => {
  return safeInvoke("clear_queue");
};

/** The queue followed a change to the playlist it plays. */
export const listenToQueueChanged = (onChange: () => void) =>
  listenTo<unknown>("queue-changed", () => onChange());

export const getQueueTracks = (): Promise<QueueTrackState> => {
  return safeInvoke<QueueTrackState>("get_queue_tracks");
};

export const playTrackFromQueue = (index: number): Promise<void> => {
  return safeInvoke("play_track_from_queue", { index });
};

// ── Playlist export / import ─────────────────────────────────────────────────

export const exportPlaylist = (
  playlistId: string,
  path: string,
  exportFormat: string,
): Promise<void> => {
  return safeInvoke("export_playlist", { playlistId, path, exportFormat });
};

export const importPlaylist = (
  path: string,
  name?: string,
): Promise<ImportResult> => {
  return safeInvoke<ImportResult>("import_playlist", { path, name });
};

export const exportLyrics = (path: string): Promise<number> => {
  return safeInvoke<number>("export_lyrics", { path });
};

export const importLyrics = (path: string): Promise<LyricsImportResult> => {
  return safeInvoke<LyricsImportResult>("import_lyrics", { path });
};

// ── Dialog helpers for export / import ───────────────────────────────────────

export const savePlaylistDialog = async (
  defaultName?: string,
): Promise<string | null> => {
  await tauriInitialized;
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({
    title: "Export Playlist",
    defaultPath: defaultName,
    filters: [
      { name: "M3U Playlist", extensions: ["m3u"] },
      { name: "Wave Playlist (JSON)", extensions: ["json"] },
    ],
  });
};

export const openPlaylistDialog = async (): Promise<string | null> => {
  await tauriInitialized;
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }
  const selected = await openFn({
    multiple: false,
    filters: [{ name: "Playlists", extensions: ["m3u", "m3u8", "json"] }],
    title: "Import Playlist",
  });
  if (selected === null) return null;
  if (typeof selected === "string") return selected;
  return Array.isArray(selected) ? (selected[0] ?? null) : null;
};

export const saveLyricsDialog = async (): Promise<string | null> => {
  await tauriInitialized;
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }
  const { save } = await import("@tauri-apps/plugin-dialog");
  return save({
    title: "Export Lyrics",
    defaultPath: "wave-lyrics.json",
    filters: [{ name: "Wave Lyrics (JSON)", extensions: ["json"] }],
  });
};

export const openLyricsDialog = async (): Promise<string | null> => {
  await tauriInitialized;
  if (!openFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }
  const selected = await openFn({
    multiple: false,
    filters: [{ name: "Wave Lyrics (JSON)", extensions: ["json"] }],
    title: "Import Lyrics",
  });
  if (selected === null) return null;
  if (typeof selected === "string") return selected;
  return Array.isArray(selected) ? (selected[0] ?? null) : null;
};

// ── Queue / Playback Mode commands ────────────────────────────────────────────

export const getQueue = (): Promise<QueueState> => {
  return safeInvoke<QueueState>("get_queue");
};

export const playNext = (): Promise<string | null> => {
  return safeInvoke<string | null>("play_next");
};

export const playPrevious = (): Promise<string | null> => {
  return safeInvoke<string | null>("play_previous");
};

export const setShuffle = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_shuffle", { enabled });
};

export const setRepeat = (mode: "off" | "one" | "all"): Promise<void> => {
  return safeInvoke("set_repeat", { mode });
};

export const getPlaybackMode = (): Promise<PlaybackMode> => {
  return safeInvoke<PlaybackMode>("get_playback_mode");
};

// ── Equalizer ─────────────────────────────────────────────────────────────────

export interface EqSettings {
  bands: number[];
  enabled: boolean;
}

export const EQ_BAND_LABELS = [
  "31",
  "62",
  "125",
  "250",
  "500",
  "1k",
  "2k",
  "4k",
  "8k",
  "16k",
] as const;

export const EQ_PRESETS: { id: string; label: string; bands: number[] }[] = [
  { id: "flat", label: "Flat", bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  {
    id: "bass-boost",
    label: "Bass boost",
    bands: [4, 4, 2, 0, 0, 0, 0, 0, 0, 0],
  },
  {
    id: "bass-cut",
    label: "Bass cut",
    bands: [-4, -4, -2, 0, 0, 0, 0, 0, 0, 0],
  },
  { id: "rock", label: "Rock", bands: [3, 2, 0, -1, -1, 0, 1, 2, 3, 2] },
  { id: "pop", label: "Pop", bands: [1, 1, 2, 3, 3, 2, 1, 1, 1, 1] },
  { id: "jazz", label: "Jazz", bands: [2, 2, 1, 1, 0, 0, 0, 1, 1, 1] },
  {
    id: "classical",
    label: "Classical",
    bands: [0, 0, 0, 0, 0, 0, 0, 1, 2, 2],
  },
  { id: "vocal", label: "Vocal", bands: [-2, -2, -1, 1, 3, 4, 3, 1, -1, -2] },
  { id: "loudness", label: "Loudness", bands: [5, 4, 2, 0, -1, 0, 1, 2, 3, 4] },
  {
    id: "headphones",
    label: "Headphones",
    bands: [0, 0, 0, 1, 1, 0, -1, -1, 0, 0],
  },
];

export const getEqSettings = (): Promise<EqSettings> => {
  return safeInvoke<EqSettings>("get_eq_settings");
};

export const setEqBands = (bands: number[]): Promise<void> => {
  return safeInvoke("set_eq_bands", { bands });
};

export const setEqEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_eq_enabled", { enabled });
};

export const getCrossfadeDuration = (): Promise<number> => {
  return safeInvoke<number>("get_crossfade_duration");
};

export const setCrossfadeDuration = (duration: number): Promise<void> => {
  return safeInvoke("set_crossfade_duration", { duration });
};

export const getGaplessEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_gapless_enabled");
};

export const setGaplessEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_gapless_enabled", { enabled });
};

export const getVolumeNormalizationEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_volume_normalization_enabled");
};

export const setVolumeNormalizationEnabled = (
  enabled: boolean,
): Promise<void> => {
  return safeInvoke("set_volume_normalization_enabled", { enabled });
};

export const getAutoLyricsDownload = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_auto_lyrics_download");
};

export const setAutoLyricsDownload = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_auto_lyrics_download", { enabled });
};

export const getLibraryOrganizerEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_library_organizer_enabled");
};

export const setLibraryOrganizerEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_library_organizer_enabled", { enabled });
};

export const getWaveformSeekEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_waveform_seek_enabled");
};

export const setWaveformSeekEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_waveform_seek_enabled", { enabled });
};

/** Two songs, by path, that always play back to back: first, then second. */
export interface SongCouple {
  first: string;
  second: string;
  first_title: string;
  second_title: string;
}

export interface SongCoupling {
  enabled: boolean;
  couples: SongCouple[];
}

export const getPlaylistMashingEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_playlist_mashing_enabled");
};

export const setPlaylistMashingEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_playlist_mashing_enabled", { enabled });
};

export const getSongCoupling = (): Promise<SongCoupling> => {
  return safeInvoke<SongCoupling>("get_song_coupling");
};

export const setSongCouplingEnabled = (
  enabled: boolean,
): Promise<SongCoupling> => {
  return safeInvoke<SongCoupling>("set_song_coupling_enabled", { enabled });
};

export const coupleSongs = (
  first: string,
  second: string,
): Promise<SongCoupling> => {
  return safeInvoke<SongCoupling>("couple_songs", { first, second });
};

export const uncoupleSong = (path: string): Promise<SongCoupling> => {
  return safeInvoke<SongCoupling>("uncouple_song", { path });
};

export const getGlassEffectsEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_glass_effects_enabled");
};

export const setGlassEffectsEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_glass_effects_enabled", { enabled });
};

export const getAnimationsEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_animations_enabled");
};

export const setAnimationsEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_animations_enabled", { enabled });
};

export const getReduceMotionEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_reduce_motion_enabled");
};

export const setReduceMotionEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_reduce_motion_enabled", { enabled });
};

export type ThemeMode = "system" | "light" | "dark";
export type Theme = "light" | "dark";

export const getThemeMode = (): Promise<ThemeMode> => {
  return safeInvoke<ThemeMode>("get_theme_mode");
};

export const setThemeMode = (mode: ThemeMode): Promise<void> => {
  return safeInvoke("set_theme_mode", { mode });
};

/** Dark status and navigation bar icons on a light page. Android only. */
export const setSystemBarTheme = (theme: Theme): Promise<void> => {
  return safeInvoke("set_system_bar_theme", { theme });
};

/**
 * Calls `onChange` with the system's light or dark setting now and each time
 * it changes. Desktop windows report it themselves. On Android the WebView
 * is not told when the phone switches, so the engine asks the phone and
 * passes the switch on.
 */
export const watchSystemTheme = async (
  onChange: (theme: Theme) => void,
): Promise<() => void> => {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const fromMedia = () => onChange(media.matches ? "dark" : "light");

  if (!(await tauriInitialized)) {
    fromMedia();
    media.addEventListener("change", fromMedia);
    return () => media.removeEventListener("change", fromMedia);
  }

  if ((await safeInvokeHostOs()) === "android") {
    const read = () => {
      safeInvoke<Theme | null>("get_system_theme")
        .then((theme) => (theme ? onChange(theme) : fromMedia()))
        .catch(fromMedia);
    };
    // The phone can switch while the app is in the background.
    const onVisible = () => {
      if (document.visibilityState === "visible") read();
    };
    read();
    document.addEventListener("visibilitychange", onVisible);
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen("system-theme-changed", read);
    return () => {
      unlisten();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }

  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  win
    .theme()
    .then((theme) => (theme ? onChange(theme) : fromMedia()))
    .catch(fromMedia);
  return win.onThemeChanged(({ payload }) => onChange(payload));
};

// ── Updates ───────────────────────────────────────────────────────────────────

/** What a look for a newer Wave release found. */
export interface UpdateCheck {
  current_version: string;
  /** Set only when the release is newer than this build. */
  latest_version: string | null;
  release_url: string;
  /** Bytes to download, when the release says. */
  download_size: number | null;
  /**
   * Wave can download and install this release itself: the APK for this
   * phone on Android, the signed package on desktop.
   */
  downloadable: boolean;
  /** The download is done and ready to install. */
  downloaded: boolean;
  /**
   * Desktop: a package manager looks after this copy, and this says how to
   * update it there.
   */
  update_hint: string | null;
  /**
   * Android only: notifications are off, so the toast announces the update
   * even in the phone layout.
   */
  notifications_blocked: boolean;
}

export interface UpdateProgress {
  received: number;
  total: number;
}

export const getAppVersion = async (): Promise<string | null> => {
  if (!(await tauriInitialized)) return null;
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
};

export const getAutoUpdateEnabled = (): Promise<boolean> => {
  return safeInvoke<boolean>("get_auto_update_enabled");
};

export const setAutoUpdateEnabled = (enabled: boolean): Promise<void> => {
  return safeInvoke("set_auto_update_enabled", { enabled });
};

export const checkForUpdate = (): Promise<UpdateCheck> => {
  return safeInvoke<UpdateCheck>("check_for_update");
};

/** Resolves once the update is downloaded and checked. */
export const downloadUpdate = (): Promise<void> => {
  return safeInvoke("download_update");
};

/**
 * Android opens the system installer, which asks to confirm. Desktop
 * installs the update and restarts Wave, so this does not resolve there.
 */
export const installUpdate = (): Promise<void> => {
  return safeInvoke("install_update");
};

export const openReleasePage = (): Promise<void> => {
  return safeInvoke("open_release_page");
};

export const openRepository = (): Promise<void> => {
  return safeInvoke("open_repository");
};

/** Opens a new GitHub issue filled in with a crash report, for the user to submit. */
export const openCrashIssue = (report: string): Promise<void> => {
  return safeInvoke("open_crash_issue", { report });
};

export const onUpdateProgress = async (
  handler: (progress: UpdateProgress) => void,
): Promise<() => void> => {
  if (!(await tauriInitialized)) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<UpdateProgress>("update-download-progress", ({ payload }) =>
    handler(payload),
  );
};

// ── Audio Output Devices ──────────────────────────────────────────────────────

export const listOutputDevices = (): Promise<string[]> => {
  return safeInvoke<string[]>("list_output_devices");
};

export const setOutputDevice = (deviceName: string): Promise<void> => {
  return safeInvoke("set_output_device", { deviceName });
};

// ── OS Media Controls ─────────────────────────────────────────────────────────

export interface MediaMetadata {
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  duration_seconds?: number | null;
  cover_url?: string | null;
}

/**
 * Push track metadata to the OS media interface (macOS Control Center,
 * Windows SMTC, Linux MPRIS, Android MediaSession notification).
 * Call this whenever the playing track changes.
 */
export const updateMediaMetadata = (metadata: MediaMetadata): Promise<void> => {
  return safeInvoke("update_media_metadata", { metadata });
};

/**
 * Push a playback-position tick to the OS media interface so the system
 * overlay / Control Center / MPRIS shows an accurate, moving progress bar.
 * Call this periodically (e.g. every 500 ms) while the track is playing.
 */
export const updateMediaPosition = (
  position_seconds: number,
  is_playing: boolean,
): Promise<void> => {
  // Tauri matches command arguments by their camelCase names.
  return safeInvoke("update_media_position", {
    positionSeconds: position_seconds,
    isPlaying: is_playing,
  });
};

/** Clear the OS media session when no track is loaded. */
export const clearMediaSession = (): Promise<void> => {
  return safeInvoke("clear_media_session");
};

/**
 * Calls `onRequest` when Wave is opened from the Android media notification
 * or the lock screen, including a tap that arrived before this page loaded.
 */
export const listenToOpenNowPlaying = async (
  onRequest: () => void,
): Promise<() => void> => {
  const take = () => {
    safeInvoke<boolean>("take_open_now_playing")
      .then((requested) => {
        if (requested) onRequest();
      })
      .catch(() => {});
  };
  const unlisten = await listenTo("open-now-playing", take);
  take();
  return unlisten;
};

/**
 * Listen for OS media control events (play, pause, next, previous, seek).
 * Returns an unlisten function — call it when your component unmounts.
 *
 * Usage:
 *   const unlisten = await listenToMediaControls({ onPlay, onPause, onNext, ... });
 *   // later:
 *   unlisten();
 */
export interface MediaControlHandlers {
  onPlay?: () => void;
  onPause?: () => void;
  onToggle?: () => void;
  onNext?: () => void;
  onPrevious?: () => void;
  onStop?: () => void;
  onSeekRelative?: (direction: "forward" | "backward") => void;
  onSeekBy?: (seconds: number) => void;
  onSetPosition?: (seconds: number) => void;
  /** Android notification "shuffle" button tapped. */
  onShuffle?: () => void;
  /** Android notification "repeat" button tapped. */
  onRepeat?: () => void;
}

export const listenToSyncProgress = async (
  onProgress: (payload: {
    playlist_id?: string;
    phase?: string;
    scanned?: number;
    to_add?: number;
    to_remove?: number;
    processed?: number;
    extracted?: number;
    added?: number;
    removed?: number;
  }) => void,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen("sync-progress", (e) => {
    onProgress(
      (e.payload ?? {}) as {
        playlist_id?: string;
        phase?: string;
        scanned?: number;
        to_add?: number;
        to_remove?: number;
        processed?: number;
        extracted?: number;
        added?: number;
        removed?: number;
      },
    );
  });
  return () => {
    unlisten();
  };
};

export const listenToMediaControls = async (
  handlers: MediaControlHandlers,
): Promise<() => void> => {
  await tauriInitialized;
  const { listen } = await import("@tauri-apps/api/event");

  const unlisteners = await Promise.all([
    handlers.onPlay && listen("media-control-play", () => handlers.onPlay!()),
    handlers.onPause &&
      listen("media-control-pause", () => handlers.onPause!()),
    handlers.onToggle &&
      listen("media-control-toggle", () => handlers.onToggle!()),
    handlers.onNext && listen("media-control-next", () => handlers.onNext!()),
    handlers.onPrevious &&
      listen("media-control-previous", () => handlers.onPrevious!()),
    handlers.onStop && listen("media-control-stop", () => handlers.onStop!()),
    handlers.onSeekRelative &&
      listen<string>("media-control-seek-relative", (e) =>
        handlers.onSeekRelative!(e.payload as "forward" | "backward"),
      ),
    handlers.onSeekBy &&
      listen<number>("media-control-seek-by", (e) =>
        handlers.onSeekBy!(e.payload),
      ),
    handlers.onSetPosition &&
      listen<number>("media-control-set-position", (e) =>
        handlers.onSetPosition!(e.payload),
      ),
  ]);

  // Android MediaSession / Bluetooth / notification buttons arrive via the
  // media-session plugin rather than the desktop `media-control-*` events.
  let unregisterPlugin: (() => void) | null = null;
  try {
    const { isMobileHost } = await import("./platform");
    if (await isMobileHost()) {
      const { onMediaSessionAction } = await import("./mediaSessionPlugin");
      const listener = await onMediaSessionAction((event) => {
        switch (event.action) {
          case "play":
            handlers.onPlay?.();
            break;
          case "pause":
            handlers.onPause?.();
            break;
          case "stop":
            handlers.onStop?.();
            break;
          case "next":
            handlers.onNext?.();
            break;
          case "previous":
            handlers.onPrevious?.();
            break;
          case "seek":
            if (typeof event.seekPosition === "number") {
              handlers.onSetPosition?.(event.seekPosition);
            }
            break;
          case "shuffle":
            handlers.onShuffle?.();
            break;
          case "repeat":
            handlers.onRepeat?.();
            break;
        }
      });
      if (listener) {
        unregisterPlugin = () => {
          void listener.unregister();
        };
      }
    }
  } catch (error) {
    console.warn("Failed to attach mobile media-session listener:", error);
  }

  return () => {
    unlisteners.forEach((u) => u && u());
    unregisterPlugin?.();
  };
};

/** What the window close button does. */
export type CloseAction = "quit" | "minimize" | "hide_window";

export const getCloseAction = (): Promise<CloseAction> =>
  safeInvoke<CloseAction>("get_close_action");

export const setCloseAction = (action: CloseAction): Promise<CloseAction> =>
  safeInvoke<CloseAction>("set_close_action", { action });

export const toggleCloseAction = (): Promise<CloseAction> =>
  safeInvoke<CloseAction>("toggle_close_action");

// ── Media folders ─────────────────────────────────────────────────────────────

export const listMediaFolders = (): Promise<string[]> =>
  safeInvoke<string[]>("list_media_folders");

export const saveMediaFolder = (path: string): Promise<void> =>
  safeInvoke("save_media_folder", { path });

export const removeMediaFolder = (path: string): Promise<void> =>
  safeInvoke("remove_media_folder", { path });

export const scanMediaFolder = (folder: string): Promise<string[]> =>
  safeInvoke<string[]>("scan_media_folder", { folder });

export interface ScanImportResult {
  imported: number;
  errors: string[];
}

export const importScannedAudio = (
  paths: string[],
  playlistId: string,
): Promise<ScanImportResult> =>
  safeInvoke<ScanImportResult>("import_scanned_audio", { paths, playlistId });

export interface SyncPlaylistResult {
  added: number;
  removed: number;
  errors: string[];
}

/** Reconcile a synced playlist with folder contents (add missing, remove gone). */
export const syncPlaylistFolder = (
  playlistId: string,
  scannedPaths?: string[] | null,
): Promise<SyncPlaylistResult> =>
  safeInvoke<SyncPlaylistResult>("sync_playlist_folder", {
    playlistId,
    scannedPaths: scannedPaths ?? null,
  });

export const isFolderSetupDismissed = (): Promise<boolean> =>
  safeInvoke<boolean>("is_folder_setup_dismissed");

export const dismissFolderSetup = (): Promise<void> =>
  safeInvoke("dismiss_folder_setup");

/** Recursively scan a directory URI for audio files.
 *  - Android SAF `content://…/tree/…` → native DocumentsContract walk
 *    (`tauri-plugin-fs` readDir cannot list content:// trees).
 *  - Filesystem paths → the Rust `scan_directory` walker, which applies the
 *    same supported-extension filter used during indexing. Walking the
 *    filesystem in Rust keeps the webview from needing `fs:scope` access to
 *    arbitrary user directories. */
export const scanDirectoryRecursive = async (
  dirUri: string,
): Promise<string[]> => {
  const trimmed = dirUri.trim();
  if (!trimmed.startsWith("content://")) {
    return scanDirectory(trimmed);
  }

  await tauriInitialized;
  if (!invokeFn) {
    throw new Error(TAURI_UNAVAILABLE);
  }
  try {
    return await invokeFn<string[]>("scan_saf_folder", { uri: trimmed });
  } catch (err) {
    throw new Error(
      invokeErrorMessage(err, "Failed to scan the selected folder"),
      { cause: err },
    );
  }
};

// ── Desktop windows ───────────────────────────────────────────────────────────

/** Desktop only. Swaps the full window for the mini player. */
export const showMiniPlayer = (): Promise<void> => {
  return safeInvoke("show_mini_player");
};

/** Desktop only. Brings back the full window and puts the mini player away. */
export const expandMiniPlayer = (): Promise<void> => {
  return safeInvoke("expand_mini_player");
};

/**
 * Desktop only. Hides the mini player, or, when it is the only window, does
 * what closing the main window does.
 */
export const closeMiniPlayer = (): Promise<void> => {
  return safeInvoke("close_mini_player");
};

export interface Dropped {
  /** Audio files that started playing. */
  played: number;
  /** Folders in the drop, to become playlists. */
  folders: string[];
}

/** Desktop only. Plays the audio files among dropped `paths`. */
export const openDropped = (paths: string[]): Promise<Dropped> => {
  return safeInvoke<Dropped>("open_dropped", { paths });
};
