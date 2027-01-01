// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

use crate::audio::waveform::WAVEFORM_VERSION;
use crate::dto::{
    AlbumSummaryDto, ArtistSummaryDto, DiscoveryArtistDto, HomeSuggestionsDto, ListenRankDto,
    ListeningStatsDto, SearchHitDto,
};
use crate::metadata::{extract_track, extract_track_for_bulk, is_supported_audio_file, Track};
use crate::tag_edit::{Change, ResolvedEdit};
use parking_lot::{RwLock, RwLockReadGuard, RwLockWriteGuard};
use rusqlite::types::Value;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;
use walkdir::WalkDir;

/// Lean list/playlist select: no lyrics / acoustid blobs; cover is album_art thumb path.
/// Lyrics are left out, but whether they are synced is kept for the list icon.
pub(crate) const TRACK_SELECT_COLUMNS: &str = "t.id, t.path, t.name, t.title, t.artist, t.album, t.album_artist, t.genre,
                        t.year, t.track_number, t.disc_number, t.format, t.duration_seconds,
                        t.sample_rate, t.channels, t.bit_depth,
                        NULL AS lyrics, NULL AS lyrics_source,
                        aa.thumb_path, COALESCE(aa.mime, t.cover_art_mime), t.cover_art_source,
                        t.fingerprint_sha256, NULL AS acoustid_fingerprint, t.musicbrainz_recording_id,
                        t.file_size, t.modified_at, t.indexed_at, t.is_saf_uri, t.album_art_id,
                        t.source_provider, t.source_state,
                        t.lyrics_synced AS has_synced_lyrics,
                        t.remote_source_id, t.cache_state, t.remote_missing";

/// Full track row including lyrics (lyrics panel / detail).
pub(crate) const TRACK_DETAIL_COLUMNS: &str =
    "t.id, t.path, t.name, t.title, t.artist, t.album, t.album_artist, t.genre,
                        t.year, t.track_number, t.disc_number, t.format, t.duration_seconds,
                        t.sample_rate, t.channels, t.bit_depth, t.lyrics, t.lyrics_source,
                        aa.thumb_path, COALESCE(aa.mime, t.cover_art_mime), t.cover_art_source,
                        t.fingerprint_sha256, t.acoustid_fingerprint, t.musicbrainz_recording_id,
                        t.file_size, t.modified_at, t.indexed_at, t.is_saf_uri, t.album_art_id,
                        t.source_provider, t.source_state,
                        t.lyrics_synced AS has_synced_lyrics,
                        t.remote_source_id, t.cache_state, t.remote_missing";

/// Whether a track's lyrics are synced: an LRC `[mm:ss` tag or a TTML
/// `begin=`, as `hasTimestamps` checks in the UI. Kept in `lyrics_synced` by
/// triggers, since working it out in every list query scanned all the lyrics
/// in the library each time.
const LYRICS_SYNCED_SQL: &str = "(lyrics GLOB '*[[][0-9]:[0-9][0-9]*'
     OR lyrics GLOB '*[[][0-9][0-9]:[0-9][0-9]*'
     OR lyrics GLOB '*[[][0-9][0-9][0-9]:[0-9][0-9]*'
     OR lyrics LIKE '%begin=%') IS 1";

pub(crate) const TRACK_FROM: &str = "tracks t LEFT JOIN album_art aa ON aa.id = t.album_art_id";

/// Browse/aggregate FROM clause. Reads the `library_tracks` view so
/// stream-only rows stay out of album, artist, and count surfaces. Use
/// [`TRACK_FROM`] for lookups by id or path; playback must still be able
/// to resolve a cached track.
pub(crate) const LIBRARY_TRACK_FROM: &str =
    "library_tracks t LEFT JOIN album_art aa ON aa.id = t.album_art_id";

/// Browse/aggregate FROM clause for files and synced server catalogs. Paired Waves' songs
/// remain in `library_tracks` (and in their device playlists) so they can be
/// played and searched, but must not create artist/album pages for music that
/// isn't on this machine. Kept downloads have a local path and do count.
pub(crate) const LOCAL_LIBRARY_TRACK_FROM: &str =
    "local_library_tracks t LEFT JOIN album_art aa ON aa.id = t.album_art_id";

/// Cached artist enrichment (genre tags / similar artists) is reused for this
/// long before a background refresh is queued again.
const ARTIST_ENRICHMENT_TTL_SECS: i64 = 30 * 24 * 60 * 60;

/// Bump this whenever `save_artist_enrichment` starts capturing something a
/// prior version didn't (e.g. cover art). Rows saved under an older version
/// always need a refresh, regardless of TTL.
const ARTIST_ENRICHMENT_PROFILE_VERSION: i64 = 2;

/// How many tracks by a single artist may appear in one Home suggestions
/// response. Stops 4 Metallica plays becoming a wall of Metallica.
const MAX_TRACKS_PER_ARTIST_IN_SUGGESTIONS: usize = 3;

/// How many of your top artists seed the similar-artist / genre lookups.
const DIVERSITY_SEED_ARTIST_LIMIT: usize = 5;

/// Default virtual playlist that mirrors the full track table.
pub const LIBRARY_PLAYLIST_NAME: &str = "Library";
const LEGACY_LIBRARY_PLAYLIST_NAME: &str = "All Local Files";

/// Files a folder import reads and commits per transaction.
const INDEX_BATCH_SIZE: usize = 200;

fn is_library_playlist_name(name: &str) -> bool {
    name == LIBRARY_PLAYLIST_NAME || name == LEGACY_LIBRARY_PLAYLIST_NAME
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistInfo {
    pub id: String,
    pub profile_id: String,
    pub name: String,
    pub track_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// Optional folder path/URI this playlist stays synced with.
    /// Desktop: filesystem path. Android: SAF `content://…/tree/…` URI.
    pub sync_folder: Option<String>,
    /// The paired Wave this playlist lists the shared songs of (its remote
    /// source id). Deleting the playlist forgets the device.
    #[serde(default)]
    pub peer_source_id: Option<String>,
}

#[derive(Serialize)]
pub struct PlaylistPreview {
    #[serde(flatten)]
    pub playlist: PlaylistInfo,
    pub picture: Option<String>,
    pub covers: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct PlaylistExportJson {
    format: String,
    version: u32,
    name: String,
    exported_at: i64,
    tracks: Vec<TrackExportJson>,
}

#[derive(Debug, Serialize, Deserialize)]
struct TrackExportJson {
    path: String,
    title: String,
    artist: String,
    album: String,
    duration_seconds: Option<f64>,
}

#[derive(Debug, Serialize, Deserialize)]
struct LyricsExportJson {
    format: String,
    version: u32,
    exported_at: i64,
    tracks: Vec<LyricsTrackExportJson>,
}

/// Minimal track identity for lyrics backup.
///
/// Matches the metadata LRCLib uses (`artist` / `title` / `album` / `duration`)
/// plus Wave's file fingerprint for rematching after a re-import. Paths and
/// library IDs are intentionally omitted.
#[derive(Debug, Serialize, Deserialize)]
struct LyricsTrackExportJson {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fingerprint_sha256: Option<String>,
    title: String,
    artist: String,
    album: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    duration_seconds: Option<f64>,
    lyrics: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lyrics_source: Option<String>,
    /// Legacy v1 field. Accepted on import only.
    #[serde(default, skip_serializing)]
    path: Option<String>,
    /// Legacy v1 field. Accepted on import only.
    #[serde(default, skip_serializing)]
    id: Option<String>,
}

/// Cached ID for the default Library playlist, so we don't need to hit the
/// database on every single read operation.
pub struct Library {
    db_path: PathBuf,
    connection: RwLock<Connection>,
    cover_root: PathBuf,
    default_playlist_id_cache: OnceLock<String>,
    favorites_playlist_id_cache: OnceLock<String>,
    app_handle: Option<tauri::AppHandle>,
}

impl Library {
    pub fn new(app_handle: &tauri::AppHandle) -> Result<Self, String> {
        let app_dir = crate::app_paths::app_data_dir(app_handle)
            .map_err(|error| format!("Failed to resolve application data directory: {error}"))?;
        std::fs::create_dir_all(&app_dir)
            .map_err(|error| format!("Failed to create application data directory: {error}"))?;

        let db_path = app_dir.join("wave-library.sqlite");
        let cover_root = app_dir.join("cover_art");
        std::fs::create_dir_all(cover_root.join("thumbs"))
            .map_err(|error| format!("Failed to create cover art directory: {error}"))?;
        let connection = Connection::open(&db_path)
            .map_err(|error| format!("Failed to open library database: {error}"))?;
        let library = Self {
            db_path,
            connection: RwLock::new(connection),
            cover_root,
            default_playlist_id_cache: OnceLock::new(),
            favorites_playlist_id_cache: OnceLock::new(),
            app_handle: Some(app_handle.clone()),
        };
        library.initialize()?;
        Ok(library)
    }

    /// Create a library from a direct database path (for CLI, no Tauri dependency).
    pub fn new_with_path(db_path: &std::path::Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create database directory: {e}"))?;
        }
        let cover_root = db_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join("cover_art");
        let _ = std::fs::create_dir_all(cover_root.join("thumbs"));
        let connection = Connection::open(db_path)
            .map_err(|e| format!("Failed to open library database: {e}"))?;
        let library = Self {
            db_path: db_path.to_path_buf(),
            connection: RwLock::new(connection),
            cover_root,
            default_playlist_id_cache: OnceLock::new(),
            favorites_playlist_id_cache: OnceLock::new(),
            app_handle: None,
        };
        library.initialize()?;
        Ok(library)
    }

    pub fn db_path(&self) -> String {
        self.db_path.to_string_lossy().to_string()
    }

    pub fn cover_root(&self) -> &Path {
        &self.cover_root
    }

    pub(crate) fn read_connection(&self) -> RwLockReadGuard<'_, Connection> {
        self.connection.read()
    }

    pub(crate) fn write_connection(&self) -> RwLockWriteGuard<'_, Connection> {
        self.connection.write()
    }

    /// Write lock (mutates). Prefer [`read_connection`] for SELECT-only paths.
    pub(crate) fn lock_connection(&self) -> Result<RwLockWriteGuard<'_, Connection>, String> {
        Ok(self.write_connection())
    }

    /// Bring the schema up to date and run the startup repairs, one process
    /// at a time. Every process that opens the library runs these steps, and
    /// several CLI commands are often started at once; unserialized, two of
    /// them could both find a column missing and both try to add it.
    fn initialize(&self) -> Result<(), String> {
        let _exclusive = self.lock_for_initialize()?;
        self.initialize_schema()
    }

    /// An exclusive lock on a file beside the database, held until dropped.
    /// An in-memory database belongs to one process and needs none.
    fn lock_for_initialize(&self) -> Result<Option<std::fs::File>, String> {
        use fs4::fs_std::FileExt;
        if self.db_path == Path::new(":memory:") {
            return Ok(None);
        }
        let mut lock_path = self.db_path.clone().into_os_string();
        lock_path.push(".init-lock");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(&lock_path)
            .map_err(|e| format!("Failed to open library init lock: {e}"))?;
        file.lock_exclusive()
            .map_err(|e| format!("Failed to lock library for setup: {e}"))?;
        Ok(Some(file))
    }

    fn initialize_schema(&self) -> Result<(), String> {
        let connection = self.lock_connection()?;
        connection
            .execute_batch(
                "
                PRAGMA journal_mode = WAL;
                PRAGMA foreign_keys = ON;
                PRAGMA synchronous = NORMAL;

                CREATE TABLE IF NOT EXISTS profiles (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS tracks (
                    id TEXT PRIMARY KEY,
                    path TEXT NOT NULL UNIQUE,
                    name TEXT NOT NULL,
                    title TEXT NOT NULL,
                    artist TEXT NOT NULL,
                    album TEXT NOT NULL,
                    album_artist TEXT,
                    genre TEXT,
                    year INTEGER,
                    track_number INTEGER,
                    disc_number INTEGER,
                    format TEXT NOT NULL,
                    duration_seconds REAL,
                    sample_rate INTEGER,
                    channels INTEGER,
                    bit_depth INTEGER,
                    lyrics TEXT,
                    lyrics_source TEXT,
                    cover_art_data_url TEXT,
                    cover_art_mime TEXT,
                    cover_art_source TEXT,
                    fingerprint_sha256 TEXT,
                    acoustid_fingerprint TEXT,
                    musicbrainz_recording_id TEXT,
                    file_size INTEGER NOT NULL,
                    modified_at INTEGER NOT NULL,
                    indexed_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS playlists (
                    id TEXT PRIMARY KEY,
                    profile_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(profile_id, name),
                    FOREIGN KEY(profile_id) REFERENCES profiles(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS playlist_tracks (
                    playlist_id TEXT NOT NULL,
                    track_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    added_at INTEGER NOT NULL,
                    PRIMARY KEY(playlist_id, track_id),
                    UNIQUE(playlist_id, position),
                    FOREIGN KEY(playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
                    FOREIGN KEY(track_id) REFERENCES tracks(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_tracks_artist_album ON tracks(artist, album);
                CREATE INDEX IF NOT EXISTS idx_tracks_title ON tracks(title);
                CREATE INDEX IF NOT EXISTS idx_playlist_tracks_position
                    ON playlist_tracks(playlist_id, position);

                CREATE TABLE IF NOT EXISTS album_art (
                    id TEXT PRIMARY KEY,
                    thumb_path TEXT NOT NULL,
                    mime TEXT NOT NULL,
                    byte_size INTEGER NOT NULL DEFAULT 0,
                    created_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS listen_stats (
                    track_id TEXT PRIMARY KEY,
                    play_count INTEGER NOT NULL DEFAULT 0,
                    skip_count INTEGER NOT NULL DEFAULT 0,
                    listen_seconds REAL NOT NULL DEFAULT 0,
                    last_played_at INTEGER NOT NULL DEFAULT 0,
                    FOREIGN KEY(track_id) REFERENCES tracks(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS track_transitions (
                    from_track_id TEXT NOT NULL,
                    to_track_id TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    count INTEGER NOT NULL DEFAULT 0,
                    last_at INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(from_track_id, to_track_id, kind),
                    FOREIGN KEY(from_track_id) REFERENCES tracks(id) ON DELETE CASCADE,
                    FOREIGN KEY(to_track_id) REFERENCES tracks(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_listen_stats_last_played
                    ON listen_stats(last_played_at DESC);
                CREATE INDEX IF NOT EXISTS idx_listen_stats_play_count
                    ON listen_stats(play_count DESC, listen_seconds DESC);
                CREATE INDEX IF NOT EXISTS idx_track_transitions_from
                    ON track_transitions(from_track_id, kind, count DESC);
                -- Expression indexes so the case-insensitive genre/artist
                -- lookups used by Home suggestion diversity (below) stay
                -- index-backed instead of scanning the whole tracks table.
                CREATE INDEX IF NOT EXISTS idx_tracks_genre_lower ON tracks(LOWER(TRIM(genre)));
                CREATE INDEX IF NOT EXISTS idx_tracks_artist_lower ON tracks(LOWER(TRIM(artist)));

                -- Cached external genre/similar-artist enrichment (see
                -- `enrichment.rs`). Populated lazily by a background thread,
                -- never fetched inline on a suggestions request.
                CREATE TABLE IF NOT EXISTS artist_enrichment (
                    artist_key TEXT PRIMARY KEY,
                    artist_name TEXT NOT NULL,
                    mbid TEXT,
                    tags TEXT,
                    status TEXT NOT NULL DEFAULT 'ok',
                    fetched_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS artist_similar (
                    artist_key TEXT NOT NULL,
                    similar_name TEXT NOT NULL,
                    score REAL NOT NULL DEFAULT 0,
                    fetched_at INTEGER NOT NULL,
                    PRIMARY KEY(artist_key, similar_name)
                );
                CREATE INDEX IF NOT EXISTS idx_artist_similar_key
                    ON artist_similar(artist_key, score DESC);

                CREATE TABLE IF NOT EXISTS waveforms (
                    track_id TEXT PRIMARY KEY,
                    bins BLOB NOT NULL,
                    file_size INTEGER NOT NULL,
                    modified_at INTEGER NOT NULL,
                    FOREIGN KEY(track_id) REFERENCES tracks(id) ON DELETE CASCADE
                );
                ",
            )
            .map_err(|error| format!("Failed to initialize library database: {error}"))?;

        ensure_track_column(&connection, "lyrics", "TEXT")?;
        ensure_track_column(&connection, "lyrics_source", "TEXT")?;
        ensure_track_column(&connection, "cover_art_data_url", "TEXT")?;
        ensure_track_column(&connection, "cover_art_mime", "TEXT")?;
        ensure_track_column(&connection, "cover_art_source", "TEXT")?;
        ensure_track_column(&connection, "fingerprint_sha256", "TEXT")?;
        ensure_track_column(&connection, "acoustid_fingerprint", "TEXT")?;
        ensure_track_column(&connection, "musicbrainz_recording_id", "TEXT")?;
        ensure_track_column(&connection, "is_saf_uri", "INTEGER NOT NULL DEFAULT 0")?;
        ensure_track_column(&connection, "album_art_id", "TEXT")?;
        // Remote-source provenance. NULL on every locally indexed file, so
        // existing libraries migrate to "all local" with no backfill.
        ensure_track_column(&connection, "source_provider", "TEXT")?;
        ensure_track_column(&connection, "source_id", "TEXT")?;
        ensure_track_column(&connection, "source_url", "TEXT")?;
        ensure_track_column(&connection, "source_state", "TEXT")?;
        ensure_track_column(&connection, "source_fetched_at", "INTEGER")?;
        // Remote-library rows. `source_provider` / `source_id` hold the backend
        // kind and the id on that server; `remote_source_id` names which
        // configured server, so two servers may reuse one id.
        ensure_track_column(&connection, "remote_source_id", "TEXT")?;
        // For each field edited in Wave keep the last server value, including
        // explicit nulls. Absent keys continue to follow the server.
        ensure_track_column(&connection, "remote_tag_originals", "TEXT")?;
        ensure_track_column(&connection, "remote_visible", "INTEGER NOT NULL DEFAULT 0")?;
        ensure_track_column(&connection, "remote_missing", "INTEGER NOT NULL DEFAULT 0")?;
        ensure_track_column(&connection, "cache_state", "TEXT")?;
        ensure_track_column(&connection, "remote_updated_at", "INTEGER")?;
        ensure_track_column(&connection, "remote_art_ref", "TEXT")?;
        // Tag-independent audio fingerprint (see `fingerprint`), and the file
        // size it was taken at, so a changed file gets a new one.
        ensure_track_column(&connection, "audio_fingerprint", "TEXT")?;
        ensure_track_column(&connection, "audio_fingerprint_key", "TEXT")?;
        ensure_lyrics_synced_column(&connection)?;
        ensure_library_revision(&connection)?;
        // Which analysis made a saved waveform. Rows from before the column
        // existed are version 1 and get recomputed.
        ensure_table_column(
            &connection,
            "waveforms",
            "version",
            "INTEGER NOT NULL DEFAULT 1",
        )?;

        // `library_tracks` is the browse-visible subset: local files plus
        // downloads the user chose to keep. Rows that exist only because
        // something was streamed (`source_state = 'cached'`) are playable and
        // queueable but must never surface in browse, counts, or search. See
        // `LIBRARY_TRACK_FROM`.
        connection
            .execute_batch(
                "
                DROP INDEX IF EXISTS idx_tracks_source;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_tracks_source_v2
                    ON tracks(source_provider, source_id)
                    WHERE source_provider IS NOT NULL AND remote_source_id IS NULL;
                CREATE UNIQUE INDEX IF NOT EXISTS idx_tracks_remote
                    ON tracks(remote_source_id, source_id)
                    WHERE remote_source_id IS NOT NULL;
                CREATE TABLE IF NOT EXISTS remote_sources (
                    id TEXT PRIMARY KEY,
                    kind TEXT NOT NULL,
                    display_name TEXT NOT NULL,
                    config_json TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    last_sync_at INTEGER,
                    last_sync_error TEXT
                );
                CREATE INDEX IF NOT EXISTS idx_tracks_source_state
                    ON tracks(source_state, source_fetched_at);
                ",
            )
            .map_err(|error| format!("Failed to initialize source schema: {error}"))?;
        ensure_library_tracks_view(&connection)
            .map_err(|error| format!("Failed to initialize source schema: {error}"))?;
        ensure_local_library_tracks_view(&connection)
            .map_err(|error| format!("Failed to initialize source schema: {error}"))?;
        ensure_playlist_column(&connection, "sync_folder", "TEXT")?;
        ensure_playlist_column(&connection, "picture", "TEXT")?;
        ensure_playlist_column(&connection, "peer_source_id", "TEXT")?;
        ensure_table_column(&connection, "artist_similar", "similar_mbid", "TEXT")?;
        ensure_table_column(
            &connection,
            "artist_similar",
            "cover_release_group_mbid",
            "TEXT",
        )?;
        ensure_table_column(
            &connection,
            "artist_enrichment",
            "profile_version",
            "INTEGER NOT NULL DEFAULT 1",
        )?;

        // Previews stopped being library content: they are session-scoped clips
        // held in memory, never rows. Sweep up rows left by the earlier build
        // that treated them like cached tracks. Deezer is preview-only by
        // definition: its API exposes nothing but 30-second clips.
        if let Ok(removed) = connection.execute(
            "DELETE FROM tracks WHERE source_provider = 'deezer' AND source_state = 'cached'",
            [],
        ) {
            if removed > 0 {
                tracing::info!("Removed {removed} legacy preview rows from the library");
            }
        }

        if let Err(error) = ensure_tracks_fts(&connection) {
            tracing::warn!("Failed to initialize FTS search index: {error}");
        }

        // Seed the default profile and playlist. We do this once at startup.
        let profile_id = ensure_profile_with_connection(&connection, "default", "Default")?;
        // Migrate legacy default playlist name before ensuring the current one.
        let _ = connection.execute(
            "UPDATE playlists SET name = ?1 WHERE name = ?2",
            params![LIBRARY_PLAYLIST_NAME, LEGACY_LIBRARY_PLAYLIST_NAME],
        );
        let playlist_id =
            ensure_playlist_with_connection(&connection, &profile_id, LIBRARY_PLAYLIST_NAME)?;
        let favorites_id = ensure_playlist_with_connection(&connection, &profile_id, "Favorites")?;

        // Warm the caches.
        let _ = self.default_playlist_id_cache.set(playlist_id.clone());
        let _ = self.favorites_playlist_id_cache.set(favorites_id);

        if let Err(error) = repair_all_playlist_positions(&connection) {
            tracing::warn!("Failed to repair playlist positions on startup: {error}");
        }

        // Remove duplicate tracks (same artist + album + title), keeping the
        // earliest indexed copy.
        if let Err(error) = deduplicate_tracks(&connection) {
            tracing::warn!("Failed to deduplicate tracks on startup: {error}");
        }

        drop(connection);
        if let Err(error) = self.migrate_cover_art_blobs() {
            tracing::warn!("Cover art migration: {error}");
        }

        Ok(())
    }

    /// Returns the cached default playlist id, seeding if necessary.
    pub fn default_playlist_id(&self) -> Result<String, String> {
        if let Some(id) = self.default_playlist_id_cache.get() {
            return Ok(id.clone());
        }
        let connection = self.lock_connection()?;
        let profile_id = ensure_profile_with_connection(&connection, "default", "Default")?;
        let playlist_id =
            ensure_playlist_with_connection(&connection, &profile_id, LIBRARY_PLAYLIST_NAME)?;
        let _ = self.default_playlist_id_cache.set(playlist_id.clone());
        Ok(playlist_id)
    }

    /// Migrate legacy per-track `cover_art_data_url` blobs into shared `album_art` thumbs.
    fn migrate_cover_art_blobs(&self) -> Result<(), String> {
        let connection = self.write_connection();
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM tracks
                 WHERE cover_art_data_url IS NOT NULL
                   AND length(cover_art_data_url) > 0
                   AND album_art_id IS NULL",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);
        if count == 0 {
            // Still share album_art_id among siblings that already migrated.
            drop(connection);
            self.share_album_art_among_siblings()?;
            return Ok(());
        }

        tracing::info!("Migrating {count} track cover blobs to shared album art thumbs");
        let rows: Vec<(String, String, Option<String>)> = {
            let mut stmt = connection
                .prepare(
                    "SELECT id, cover_art_data_url, cover_art_mime FROM tracks
                     WHERE cover_art_data_url IS NOT NULL
                       AND length(cover_art_data_url) > 0
                       AND album_art_id IS NULL",
                )
                .map_err(|e| format!("Failed to prepare cover migration: {e}"))?;
            let mapped = stmt
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, Option<String>>(2)?,
                    ))
                })
                .map_err(|e| format!("Failed to query cover migration: {e}"))?;
            mapped
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("Failed to read cover migration rows: {e}"))?
        };

        let now = now_timestamp();
        for (track_id, data_url, mime) in rows {
            let saved =
                match crate::cover_art::migrate_data_url_to_thumb(&self.cover_root, &data_url) {
                    Ok(s) => s,
                    Err(e) => {
                        tracing::debug!("Skip cover migrate for {track_id}: {e}");
                        let _ = connection.execute(
                            "UPDATE tracks SET cover_art_data_url = NULL WHERE id = ?1",
                            params![track_id],
                        );
                        continue;
                    }
                };
            let mime = mime.unwrap_or_else(|| saved.mime.clone());
            connection
                .execute(
                    "INSERT OR IGNORE INTO album_art (id, thumb_path, mime, byte_size, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![saved.id, saved.relative_path, mime, saved.byte_size, now],
                )
                .map_err(|e| format!("Failed to insert album_art: {e}"))?;
            connection
                .execute(
                    "UPDATE tracks SET album_art_id = ?1, cover_art_mime = ?2,
                            cover_art_data_url = NULL WHERE id = ?3",
                    params![saved.id, mime, track_id],
                )
                .map_err(|e| format!("Failed to link album_art: {e}"))?;
        }

        drop(connection);
        self.share_album_art_among_siblings()?;

        // Best-effort VACUUM to reclaim blob space.
        {
            let connection = self.write_connection();
            if let Err(e) = connection.execute_batch("VACUUM;") {
                tracing::warn!("VACUUM after cover migration skipped: {e}");
            }
        }

        if let Some(app) = &self.app_handle {
            crate::cover_art::cleanup_legacy_track_covers(app);
        }
        Ok(())
    }

    /// Copy album_art_id to sibling tracks that share (album_artist, album).
    fn share_album_art_among_siblings(&self) -> Result<(), String> {
        let connection = self.write_connection();
        connection
            .execute_batch(
                "
                UPDATE tracks
                SET album_art_id = (
                    SELECT t2.album_art_id FROM tracks t2
                    WHERE t2.album_art_id IS NOT NULL
                      AND t2.album = tracks.album
                      AND COALESCE(NULLIF(t2.album_artist, ''), t2.artist)
                          = COALESCE(NULLIF(tracks.album_artist, ''), tracks.artist)
                    LIMIT 1
                )
                WHERE album_art_id IS NULL
                  AND album IS NOT NULL
                  AND length(album) > 0
                  AND EXISTS (
                    SELECT 1 FROM tracks t2
                    WHERE t2.album_art_id IS NOT NULL
                      AND t2.album = tracks.album
                      AND COALESCE(NULLIF(t2.album_artist, ''), t2.artist)
                          = COALESCE(NULLIF(tracks.album_artist, ''), tracks.artist)
                  );
                ",
            )
            .map_err(|e| format!("Failed to share album art among siblings: {e}"))?;
        Ok(())
    }

    /// Returns the cached favorites playlist id, seeding if necessary.
    pub fn favorites_playlist_id(&self) -> Result<String, String> {
        if let Some(id) = self.favorites_playlist_id_cache.get() {
            return Ok(id.clone());
        }
        let connection = self.lock_connection()?;
        let profile_id = ensure_profile_with_connection(&connection, "default", "Default")?;
        let playlist_id = ensure_playlist_with_connection(&connection, &profile_id, "Favorites")?;
        let _ = self.favorites_playlist_id_cache.set(playlist_id.clone());
        Ok(playlist_id)
    }

    pub fn add_track_to_default_playlist(&self, path: String) -> Result<Track, String> {
        let playlist_id = self.default_playlist_id()?;
        self.add_track_to_playlist(&playlist_id, path)
    }

    pub fn add_track_to_playlist(&self, playlist_id: &str, path: String) -> Result<Track, String> {
        let is_default = self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id);

        let existing = {
            let connection = self.lock_connection()?;
            connection
                .query_row(
                    &format!(
                        "SELECT {TRACK_SELECT_COLUMNS}
                         FROM {TRACK_FROM}
                         WHERE t.path = ?1"
                    ),
                    params![path],
                    |row| row_to_track(row, &self.cover_root),
                )
                .optional()
                .map_err(|error| format!("Failed to look up track: {error}"))?
        };

        let mut track = match existing {
            Some(track) => track,
            None => extract_track(self.app_handle.as_ref(), &path)?,
        };

        // "Library" is virtual, so just ensure the track exists in the
        // tracks table. No playlist_tracks entry is needed.
        if is_default {
            let mut connection = self.lock_connection()?;
            let tx = connection
                .transaction()
                .map_err(|e| format!("Failed to begin transaction: {e}"))?;
            let track_id = upsert_or_reuse_duplicate(&tx, &track)?;
            track.id = track_id;
            tx.commit()
                .map_err(|e| format!("Failed to commit transaction: {e}"))?;
            return Ok(track);
        }

        let now = now_timestamp();
        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        let track_id = upsert_or_reuse_duplicate(&tx, &track)?;
        track.id = track_id.clone();

        let already_in_playlist = tx
            .query_row(
                "SELECT 1 FROM playlist_tracks
                 WHERE playlist_id = ?1 AND track_id = ?2",
                params![playlist_id, track_id],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("Failed to check playlist membership: {error}"))?
            .is_some();
        if already_in_playlist {
            return Err("Track is already in the playlist".to_string());
        }

        let position = next_playlist_position(&tx, playlist_id)?;
        tx.execute(
            "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![playlist_id, track_id, position, now],
        )
        .map_err(|error| format!("Failed to add track to playlist: {error}"))?;

        tx.commit()
            .map_err(|e| format!("Failed to commit transaction: {e}"))?;

        Ok(track)
    }

    pub fn remove_track_from_playlist_by_path(
        &self,
        playlist_id: &str,
        path: &str,
    ) -> Result<(), String> {
        let is_default = self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id);

        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        if is_default {
            // Library is virtual, so remove the track entirely
            return Self::delete_track_by_path_in_tx(&tx, path).and_then(|_| {
                tx.commit()
                    .map_err(|e| format!("Failed to commit transaction: {e}"))
            });
        }

        let deleted = tx
            .execute(
                "DELETE FROM playlist_tracks
                 WHERE playlist_id = ?1
                   AND track_id = (SELECT id FROM tracks WHERE path = ?2)",
                params![playlist_id, path],
            )
            .map_err(|error| format!("Failed to remove playlist track: {error}"))?;
        if deleted == 0 {
            return Err("Track is not in the playlist".to_string());
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit transaction: {e}"))?;

        Ok(())
    }

    /// Remove a track from the library (and every playlist). Desktop and Android.
    /// A remote track is only hidden: it reappears on the next sync, and its
    /// playlists and listening history are kept.
    pub fn remove_track_from_library(&self, path: &str) -> Result<(), String> {
        if crate::remote::uri::is_remote(path) && self.tombstone_remote_track(path)? {
            return Ok(());
        }
        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;
        Self::delete_track_by_path_in_tx(&tx, path)?;
        tx.commit()
            .map_err(|e| format!("Failed to commit transaction: {e}"))?;
        Ok(())
    }

    fn delete_track_by_path_in_tx(tx: &Transaction<'_>, path: &str) -> Result<(), String> {
        let track_id: Option<String> = tx
            .query_row(
                "SELECT id FROM tracks WHERE path = ?1",
                params![path],
                |row| row.get(0),
            )
            .ok();

        let track_id = match track_id {
            Some(id) => id,
            None => return Err("Track not found".to_string()),
        };

        tx.execute(
            "DELETE FROM playlist_tracks WHERE track_id = ?1",
            params![track_id],
        )
        .map_err(|e| format!("Failed to remove from playlist_tracks: {e}"))?;

        let _ = tx.execute(
            "DELETE FROM tracks_fts WHERE track_id = ?1",
            params![track_id],
        );

        tx.execute("DELETE FROM tracks WHERE id = ?1", params![track_id])
            .map_err(|e| format!("Failed to remove track: {e}"))?;
        Ok(())
    }

    pub fn get_default_playlist_tracks(&self) -> Result<Vec<Track>, String> {
        let playlist_id = self.default_playlist_id()?;
        self.get_playlist_tracks(&playlist_id)
    }

    /// Goes up whenever a song joins or leaves the library or a playlist,
    /// from this process or another one.
    pub fn revision(&self) -> Result<i64, String> {
        self.read_connection()
            .query_row(
                "SELECT value FROM library_revision WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to read the library revision: {e}"))
    }

    /// The paths of a playlist's songs in the order `get_playlist_tracks`
    /// lists them, remote songs included, for a queue playing that playlist.
    pub fn queue_source_paths(&self, playlist_id: &str) -> Result<Vec<String>, String> {
        let connection = self.read_connection();
        let is_library = self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id);
        let read = |row: &rusqlite::Row| row.get::<_, String>(0);
        let paths = if is_library {
            connection
                .prepare("SELECT t.path FROM library_tracks t ORDER BY t.name")
                .and_then(|mut statement| statement.query_map([], read)?.collect())
        } else {
            connection
                .prepare(
                    "SELECT t.path FROM playlist_tracks pt
                     JOIN tracks t ON t.id = pt.track_id
                     WHERE pt.playlist_id = ?1
                     ORDER BY pt.position",
                )
                .and_then(|mut statement| {
                    statement.query_map(params![playlist_id], read)?.collect()
                })
        };
        paths.map_err(|e| format!("Failed to read the playlist's songs: {e}"))
    }

    pub fn get_playlist_tracks(&self, playlist_id: &str) -> Result<Vec<Track>, String> {
        let connection = self.read_connection();

        // Library returns every track in the library
        if self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id)
        {
            let mut statement = connection
                .prepare(&format!(
                    "SELECT {TRACK_SELECT_COLUMNS}
                     FROM {LIBRARY_TRACK_FROM}
                     ORDER BY t.name"
                ))
                .map_err(|error| format!("Failed to prepare all-local-files query: {error}"))?;

            let tracks = statement
                .query_map([], |row| row_to_track(row, &self.cover_root))
                .map_err(|error| format!("Failed to query all-local-files: {error}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("Failed to read all-local-files track: {error}"))?;
            return Ok(tracks);
        }

        let mut statement = connection
            .prepare(&format!(
                "SELECT {TRACK_SELECT_COLUMNS}
                 FROM playlist_tracks pt
                 JOIN tracks t ON t.id = pt.track_id
                 LEFT JOIN album_art aa ON aa.id = t.album_art_id
                 WHERE pt.playlist_id = ?1
                 ORDER BY pt.position"
            ))
            .map_err(|error| format!("Failed to prepare playlist query: {error}"))?;

        let tracks = statement
            .query_map(params![playlist_id], |row| {
                row_to_track(row, &self.cover_root)
            })
            .map_err(|error| format!("Failed to query playlist: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read playlist track: {error}"))?;
        Ok(tracks)
    }

    pub fn clear_default_playlist(&self) -> Result<(), String> {
        let playlist_id = self.default_playlist_id()?;
        let connection = self.lock_connection()?;
        connection
            .execute(
                "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
            )
            .map_err(|error| format!("Failed to clear playlist: {error}"))?;
        Ok(())
    }

    // ── Favorites ────────────────────────────────────────────────────────────

    /// Add a track to the Favorites playlist. Extracts metadata and upserts the
    /// track into the library first (so favorites work for any file, not just
    /// already-indexed ones).
    pub fn add_track_to_favorites(&self, path: String) -> Result<Track, String> {
        let playlist_id = self.favorites_playlist_id()?;
        self.add_track_to_playlist(&playlist_id, path)
    }

    /// Remove a track from the Favorites playlist by file path.
    pub fn remove_track_from_favorites(&self, path: &str) -> Result<(), String> {
        let playlist_id = self.favorites_playlist_id()?;
        self.remove_track_from_playlist_by_path(&playlist_id, path)
    }

    /// List every track in the Favorites playlist, ordered by position.
    pub fn get_favorites(&self) -> Result<Vec<Track>, String> {
        let playlist_id = self.favorites_playlist_id()?;
        self.get_playlist_tracks(&playlist_id)
    }

    /// Whether a track (by file path) is in the Favorites playlist.
    pub fn is_track_in_favorites(&self, path: &str) -> Result<bool, String> {
        let playlist_id = self.favorites_playlist_id()?;
        let connection = self.lock_connection()?;
        let in_favorites = connection
            .query_row(
                "SELECT 1 FROM playlist_tracks
                 WHERE playlist_id = ?1
                   AND track_id = (SELECT id FROM tracks WHERE path = ?2)",
                params![playlist_id, path],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("Failed to check favorites: {error}"))?
            .is_some();
        Ok(in_favorites)
    }

    /// Whether a track is registered in the library and belongs to at least one playlist.
    pub fn is_track_in_any_playlist(&self, path: &str) -> Result<bool, String> {
        let connection = self.lock_connection()?;
        let in_playlist = connection
            .query_row(
                "SELECT 1
                 FROM tracks t
                 INNER JOIN playlist_tracks pt ON pt.track_id = t.id
                 WHERE t.path = ?1
                 LIMIT 1",
                params![path],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("Failed to check playlist membership: {error}"))?
            .is_some();
        Ok(in_playlist)
    }

    /// Toggle the favorite state of a track. Returns the new state
    /// (`true` = now favorited, `false` = now unfavorited).
    pub fn toggle_favorite(&self, path: &str) -> Result<bool, String> {
        if self.is_track_in_favorites(path)? {
            self.remove_track_from_favorites(path)?;
            Ok(false)
        } else {
            self.add_track_to_favorites(path.to_string())?;
            Ok(true)
        }
    }

    /// Remove every track from the Favorites playlist.
    pub fn clear_favorites(&self) -> Result<(), String> {
        let playlist_id = self.favorites_playlist_id()?;
        let connection = self.lock_connection()?;
        connection
            .execute(
                "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
            )
            .map_err(|error| format!("Failed to clear favorites: {error}"))?;
        Ok(())
    }

    /// Index a directory, calling `progress(done, total, path)` before each
    /// file, and hand back the files that could not be indexed alongside the
    /// ones that were, each failure as "path: reason".
    pub fn index_directory_with_progress(
        &self,
        profile_id: Option<String>,
        playlist_name: Option<String>,
        directory: String,
        progress: &mut dyn FnMut(usize, usize, &str),
    ) -> Result<(Vec<Track>, Vec<String>), String> {
        let profile_id_str = profile_id.unwrap_or_else(|| "default".to_string());
        let playlist_name_str = playlist_name.unwrap_or_else(|| LIBRARY_PLAYLIST_NAME.to_string());
        // Library membership is the tracks table. Writing playlist_tracks for
        // it made the first CLI import count files the GUI had already indexed.
        let library_playlist = is_library_playlist_name(&playlist_name_str);

        // Resolve / create the profile and playlist outside the connection lock.
        let playlist_id = {
            let connection = self.lock_connection()?;
            ensure_profile_with_connection(&connection, &profile_id_str, &profile_id_str)?;
            ensure_playlist_with_connection(&connection, &profile_id_str, &playlist_name_str)?
        };

        let directory_path = Path::new(&directory);
        if !directory_path.is_dir() {
            return Err("Library path is not a directory".to_string());
        }

        // Collect all audio file paths first so the WalkDir iterator isn't
        // held across the DB lock acquisition.
        let (audio_paths, mut failed) = audio_files_under(directory_path);
        let mut tracks = Vec::with_capacity(audio_paths.len());

        // Tags are read before each batch takes the write lock, and each batch
        // commits on its own. One transaction over the whole folder kept the
        // daemon from recording listens for the length of the import, and
        // Ctrl-C threw away everything already read. The bulk reader skips
        // the full-file hash, which is what made a re-import read every byte.
        let now = now_timestamp();
        let mut done = 0;
        for chunk in audio_paths.chunks(INDEX_BATCH_SIZE) {
            let batch: Vec<(&String, Result<Track, String>)> = chunk
                .iter()
                .map(|path| {
                    done += 1;
                    progress(done, audio_paths.len(), path);
                    (path, extract_track_for_bulk(self.app_handle.as_ref(), path))
                })
                .collect();

            let mut connection = self.lock_connection()?;
            let tx = connection
                .transaction()
                .map_err(|e| format!("Failed to begin transaction: {e}"))?;
            for (path, extracted) in batch {
                match extracted {
                    Ok(mut track) => {
                        let already_indexed = match tx
                            .query_row(
                                "SELECT 1 FROM tracks WHERE path = ?1",
                                params![track.path],
                                |_| Ok(()),
                            )
                            .optional()
                        {
                            Ok(row) => row.is_some(),
                            Err(e) => {
                                failed.push(format!("{path}: {e}"));
                                continue;
                            }
                        };
                        // The startup dedupe removes a second row with the same
                        // artist, album and title, so inserting one here would
                        // count a track as imported that is gone on next launch.
                        let duplicate = if already_indexed {
                            None
                        } else {
                            match tag_duplicate_of(&tx, &track) {
                                Ok(found) => found,
                                Err(e) => {
                                    failed.push(format!("{path}: {e}"));
                                    continue;
                                }
                            }
                        };
                        let track_id = match duplicate {
                            Some((_, existing)) if library_playlist => {
                                failed.push(format!(
                                    "{path}: same artist, album and title as {existing}"
                                ));
                                continue;
                            }
                            Some((id, _)) => id,
                            None => match upsert_track(&tx, &track) {
                                Ok(id) => id,
                                Err(e) => {
                                    failed.push(format!("{path}: {e}"));
                                    continue;
                                }
                            },
                        };
                        track.id = track_id.clone();
                        if library_playlist {
                            if !already_indexed {
                                tracks.push(track);
                            }
                            continue;
                        }
                        let position = match next_playlist_position(&tx, &playlist_id) {
                            Ok(p) => p,
                            Err(e) => {
                                failed.push(format!("{path}: {e}"));
                                continue;
                            }
                        };
                        match tx.execute(
                            "INSERT OR IGNORE INTO playlist_tracks
                         (playlist_id, track_id, position, added_at)
                         VALUES (?1, ?2, ?3, ?4)",
                            params![playlist_id, track_id, position, now],
                        ) {
                            Ok(0) => {}
                            Ok(_) => tracks.push(track),
                            Err(e) => failed.push(format!("{path}: {e}")),
                        }
                    }
                    Err(e) => {
                        failed.push(format!("{path}: {e}"));
                    }
                }
            }
            tx.commit()
                .map_err(|e| format!("Failed to commit import transaction: {e}"))?;
        }

        if !failed.is_empty() {
            tracing::warn!(
                "Skipped {} file(s) during library scan:\n{}",
                failed.len(),
                failed.join("\n")
            );
        }

        Ok((tracks, failed))
    }

    pub fn list_playlists(&self, profile_id: Option<String>) -> Result<Vec<PlaylistInfo>, String> {
        let connection = self.read_connection();

        // For the default Library playlist, count what it lists, since it's
        // virtual and doesn't rely on playlist_tracks. Stream-only cache rows
        // and hidden remote rows are in `tracks` but not in the Library.
        let default_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
            .unwrap_or(0);

        let default_id = self.default_playlist_id_cache.get().cloned();

        let mut sql = "
            SELECT p.id, p.profile_id, p.name, COUNT(pt.track_id), p.created_at, p.updated_at,
                   p.sync_folder, p.peer_source_id
            FROM playlists p
            LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
        "
        .to_string();

        if profile_id.is_some() {
            sql.push_str(" WHERE p.profile_id = ?1");
        }

        sql.push_str(" GROUP BY p.id ORDER BY p.updated_at DESC, p.name");

        let mut statement = connection
            .prepare(&sql)
            .map_err(|error| format!("Failed to prepare playlists query: {error}"))?;

        let rows: Vec<PlaylistInfo> = if let Some(profile_id) = profile_id {
            statement.query_map(params![profile_id], row_to_playlist)
        } else {
            statement.query_map([], row_to_playlist)
        }
        .map_err(|error| format!("Failed to query playlists: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read playlists: {error}"))?;

        // Patch the default playlist count
        let rows = rows
            .into_iter()
            .map(|mut p| {
                if Some(&p.id) == default_id.as_ref() {
                    p.track_count = default_count;
                }
                p
            })
            .collect();

        Ok(rows)
    }

    /// Artwork belongs to the UI listing only. The CLI and exported playlists
    /// never carry the user's local picture or cache paths.
    pub fn playlist_previews(
        &self,
        profile_id: Option<String>,
    ) -> Result<Vec<PlaylistPreview>, String> {
        let playlists = self.list_playlists(profile_id)?;
        let db = self.read_connection();
        let mut art = db
            .prepare(
                "SELECT DISTINCT aa.thumb_path FROM playlist_tracks pt
             JOIN tracks t ON t.id = pt.track_id
             JOIN album_art aa ON aa.id = t.album_art_id
             WHERE pt.playlist_id = ?1 ORDER BY pt.position LIMIT 4",
            )
            .map_err(|err| err.to_string())?;
        let mut picture = db
            .prepare("SELECT picture FROM playlists WHERE id = ?1")
            .map_err(|err| err.to_string())?;
        let mut result = Vec::with_capacity(playlists.len());
        for playlist in playlists {
            let picture: Option<String> = picture
                .query_row([&playlist.id], |row| row.get(0))
                .map_err(|err| err.to_string())?;
            let mut covers = Vec::new();
            if picture.is_none()
                && playlist.track_count > 0
                && !is_library_playlist_name(&playlist.name)
                && playlist.name != "Favorites"
            {
                let paths = art
                    .query_map([&playlist.id], |row| row.get::<_, String>(0))
                    .map_err(|err| err.to_string())?;
                for path in paths.flatten() {
                    if let Some(path) =
                        resolve_cover_display_path(&self.cover_root, Some(&path), None)
                    {
                        covers.push(path);
                    }
                }
            }
            result.push(PlaylistPreview {
                playlist,
                picture,
                covers,
            });
        }
        Ok(result)
    }

    pub fn set_playlist_picture(&self, id: &str, picture: Option<&str>) -> Result<(), String> {
        let changed = self
            .write_connection()
            .execute(
                "UPDATE playlists SET picture=?1 WHERE id=?2 AND name NOT IN (?3, ?4, 'Favorites')",
                params![
                    picture,
                    id,
                    LIBRARY_PLAYLIST_NAME,
                    LEGACY_LIBRARY_PLAYLIST_NAME
                ],
            )
            .map_err(|err| err.to_string())?;
        if changed == 0 {
            return Err("Choose a user playlist to change its picture".into());
        }
        Ok(())
    }

    // ── Playlist CRUD ────────────────────────────────────────────────────────

    pub fn create_playlist(
        &self,
        name: &str,
        sync_folder: Option<&str>,
    ) -> Result<PlaylistInfo, String> {
        self.insert_playlist(name, false, sync_folder)
    }

    /// Create a playlist for import flows, auto-suffixing duplicate names.
    pub fn create_playlist_for_import(&self, name: &str) -> Result<PlaylistInfo, String> {
        self.insert_playlist(name, true, None)
    }

    fn insert_playlist(
        &self,
        name: &str,
        allow_duplicate_suffix: bool,
        sync_folder: Option<&str>,
    ) -> Result<PlaylistInfo, String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("Playlist name cannot be empty".to_string());
        }

        let sync_folder = sync_folder
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let connection = self.lock_connection()?;
        let profile_id = ensure_profile_with_connection(&connection, "default", "Default")?;
        let final_name = if allow_duplicate_suffix {
            self.resolve_unique_playlist_name(&connection, &profile_id, name)?
        } else if self.playlist_name_exists(&connection, &profile_id, name)? {
            return Err(format!("A playlist named \"{name}\" already exists"));
        } else {
            name.to_string()
        };

        let id = Uuid::new_v4().to_string();
        let now = now_timestamp();
        connection
            .execute(
                "INSERT INTO playlists (id, profile_id, name, created_at, updated_at, sync_folder)
                 VALUES (?1, ?2, ?3, ?4, ?4, ?5)",
                params![id, profile_id, final_name, now, sync_folder],
            )
            .map_err(|error| format!("Failed to create playlist: {error}"))?;

        self.playlist_info(&connection, &id)?
            .ok_or_else(|| "Playlist vanished immediately after creation".to_string())
    }

    /// Bind (or clear) the folder a playlist stays synced with.
    pub fn set_playlist_sync_folder(
        &self,
        playlist_id: &str,
        sync_folder: Option<&str>,
    ) -> Result<PlaylistInfo, String> {
        let sync_folder = sync_folder
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let connection = self.lock_connection()?;
        let now = now_timestamp();
        let updated = connection
            .execute(
                "UPDATE playlists SET sync_folder = ?1, updated_at = ?2 WHERE id = ?3",
                params![sync_folder, now, playlist_id],
            )
            .map_err(|error| format!("Failed to update playlist sync folder: {error}"))?;
        if updated == 0 {
            return Err("Playlist not found".to_string());
        }
        self.playlist_info(&connection, playlist_id)?
            .ok_or_else(|| "Playlist not found".to_string())
    }

    fn playlist_name_exists(
        &self,
        connection: &Connection,
        profile_id: &str,
        name: &str,
    ) -> Result<bool, String> {
        connection
            .query_row(
                "SELECT 1 FROM playlists WHERE profile_id = ?1 AND name = ?2",
                params![profile_id, name],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("Failed to check playlist name: {error}"))
            .map(|row| row.is_some())
    }

    fn resolve_unique_playlist_name(
        &self,
        connection: &Connection,
        profile_id: &str,
        base: &str,
    ) -> Result<String, String> {
        if !self.playlist_name_exists(connection, profile_id, base)? {
            return Ok(base.to_string());
        }

        for index in 2..1000 {
            let candidate = format!("{base} ({index})");
            if !self.playlist_name_exists(connection, profile_id, &candidate)? {
                return Ok(candidate);
            }
        }

        Err(format!(
            "Could not find a unique name for playlist \"{base}\""
        ))
    }

    pub fn delete_playlist(&self, playlist_id: &str) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let name: Option<String> = connection
            .query_row(
                "SELECT name FROM playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Failed to look up playlist: {error}"))?;

        match name {
            None => return Err("Playlist not found".to_string()),
            Some(name) if is_library_playlist_name(&name) => {
                return Err("The default Library playlist cannot be deleted".to_string());
            }
            Some(name) if name == "Favorites" => {
                return Err("The \"Favorites\" playlist cannot be deleted".to_string());
            }
            Some(_) => {}
        }

        let deleted = connection
            .execute("DELETE FROM playlists WHERE id = ?1", params![playlist_id])
            .map_err(|error| format!("Failed to delete playlist: {error}"))?;
        if deleted == 0 {
            return Err("Playlist not found".to_string());
        }
        Ok(())
    }

    pub fn rename_playlist(&self, playlist_id: &str, name: &str) -> Result<(), String> {
        let name = name.trim();
        if name.is_empty() {
            return Err("Playlist name cannot be empty".to_string());
        }

        let connection = self.lock_connection()?;
        let (current_name, profile_id): (String, String) = connection
            .query_row(
                "SELECT name, profile_id FROM playlists WHERE id = ?1",
                params![playlist_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("Failed to look up playlist: {error}"))?
            .ok_or_else(|| "Playlist not found".to_string())?;

        if is_library_playlist_name(&current_name) {
            return Err("The default Library playlist cannot be renamed".to_string());
        }

        if current_name == "Favorites" {
            return Err("The \"Favorites\" playlist cannot be renamed".to_string());
        }

        if name != current_name && self.playlist_name_exists(&connection, &profile_id, name)? {
            return Err(format!("A playlist named \"{name}\" already exists"));
        }

        let now = now_timestamp();
        connection
            .execute(
                "UPDATE playlists SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now, playlist_id],
            )
            .map_err(|error| format!("Failed to rename playlist: {error}"))?;
        Ok(())
    }

    pub fn clear_playlist(&self, playlist_id: &str) -> Result<(), String> {
        let is_default = self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id);
        let favorites_id = self.favorites_playlist_id()?;
        if favorites_id == playlist_id {
            return Err("Favorites cannot be cleared with clear playlist".to_string());
        }

        let mut connection = self.lock_connection()?;

        let sync_folder: Option<String> = connection
            .query_row(
                "SELECT sync_folder FROM playlists WHERE id = ?1",
                params![playlist_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .map_err(|e| format!("Failed to look up playlist: {e}"))?;
        if sync_folder.as_deref().is_some_and(|s| !s.trim().is_empty()) {
            return Err(
                "Synced playlists cannot be cleared. Unlink the sync folder first.".to_string(),
            );
        }

        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        if is_default {
            tx.execute("DELETE FROM playlist_tracks", [])
                .map_err(|e| format!("Failed to clear playlist_tracks: {e}"))?;
            let _ = tx.execute("DELETE FROM tracks_fts", []);
            tx.execute("DELETE FROM tracks", [])
                .map_err(|e| format!("Failed to clear tracks: {e}"))?;
        } else {
            tx.execute(
                "DELETE FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
            )
            .map_err(|error| format!("Failed to clear playlist: {error}"))?;
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit transaction: {e}"))?;
        Ok(())
    }

    /// Wipe every track and delete all user playlists. Keeps Library and Favorites
    /// (both empty). Also clears Library's sync folder link.
    pub fn reset_library(&self) -> Result<(u32, u32), String> {
        let library_id = self.default_playlist_id()?;
        let favorites_id = self.favorites_playlist_id()?;
        let playlists = self.list_playlists(None)?;

        let mut deleted_playlists = 0u32;
        for pl in &playlists {
            if pl.id == library_id || pl.id == favorites_id {
                continue;
            }
            self.delete_playlist(&pl.id)?;
            deleted_playlists += 1;
        }

        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin reset transaction: {e}"))?;

        let track_count: i64 = tx
            .query_row("SELECT COUNT(*) FROM tracks", [], |row| row.get(0))
            .map_err(|e| format!("Failed to count tracks: {e}"))?;

        tx.execute("DELETE FROM playlist_tracks", [])
            .map_err(|e| format!("Failed to clear playlist membership: {e}"))?;
        let _ = tx.execute("DELETE FROM tracks_fts", []);
        let _ = tx.execute("DELETE FROM track_transitions", []);
        let _ = tx.execute("DELETE FROM listen_stats", []);
        tx.execute("DELETE FROM tracks", [])
            .map_err(|e| format!("Failed to clear tracks: {e}"))?;
        // Drop cached album art rows; files on disk are cleaned by reset_app.
        let _ = tx.execute("DELETE FROM album_art", []);
        tx.execute(
            "UPDATE playlists SET sync_folder = NULL, updated_at = ?1 WHERE id = ?2",
            params![now_timestamp(), library_id],
        )
        .map_err(|e| format!("Failed to clear Library sync folder: {e}"))?;
        tx.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now_timestamp(), favorites_id],
        )
        .map_err(|e| format!("Failed to bump Favorites updated_at: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Failed to commit reset: {e}"))?;

        Ok((track_count as u32, deleted_playlists))
    }

    /// Make playlist membership match `desired_paths` exactly.
    ///
    /// Optimized for launch sync: only loads paths (not full track rows), uses
    /// one DB transaction, and only probes metadata for brand-new files.
    pub fn sync_playlist_to_paths(
        &self,
        playlist_id: &str,
        desired_paths: &[String],
    ) -> Result<(u32, u32), String> {
        let (to_remove, to_add) = self.diff_playlist_paths(playlist_id, desired_paths)?;
        if to_remove.is_empty() && to_add.is_empty() {
            return Ok((0, 0));
        }

        let existing_ids = self.track_ids_by_paths(&to_add)?;
        let mut extracted = Vec::new();
        for path in &to_add {
            if existing_ids.contains_key(&normalize_path_key(path)) {
                continue;
            }
            match extract_track(self.app_handle.as_ref(), path) {
                Ok(track) => extracted.push(track),
                Err(e) => tracing::warn!("Sync skip (metadata): {path}: {e}"),
            }
        }

        let link_ids: Vec<String> = to_add
            .iter()
            .filter_map(|path| existing_ids.get(&normalize_path_key(path)).cloned())
            .collect();

        self.apply_playlist_sync(playlist_id, &to_remove, &extracted, &link_ids)
    }

    /// Diff current playlist paths against `desired_paths` (normalized).
    pub fn diff_playlist_paths(
        &self,
        playlist_id: &str,
        desired_paths: &[String],
    ) -> Result<(Vec<String>, Vec<String>), String> {
        use std::collections::{HashMap, HashSet};

        let current_raw = self.playlist_track_paths(playlist_id)?;
        let mut current_by_key: HashMap<String, String> = HashMap::new();
        for path in current_raw {
            current_by_key
                .entry(normalize_path_key(&path))
                .or_insert(path);
        }

        let mut desired_set: HashSet<String> = HashSet::new();
        let mut desired_ordered: Vec<String> = Vec::new();
        for path in desired_paths {
            let key = normalize_path_key(path);
            if desired_set.insert(key) {
                desired_ordered.push(path.clone());
            }
        }

        let to_remove: Vec<String> = current_by_key
            .iter()
            .filter(|(key, _)| !desired_set.contains(key.as_str()))
            .map(|(_, raw)| raw.clone())
            .collect();
        let to_add: Vec<String> = desired_ordered
            .into_iter()
            .filter(|path| !current_by_key.contains_key(&normalize_path_key(path)))
            .collect();

        Ok((to_remove, to_add))
    }

    /// Apply a precomputed sync diff in a single write transaction.
    pub fn apply_playlist_sync(
        &self,
        playlist_id: &str,
        to_remove: &[String],
        extracted: &[Track],
        link_track_ids: &[String],
    ) -> Result<(u32, u32), String> {
        if to_remove.is_empty() && extracted.is_empty() && link_track_ids.is_empty() {
            return Ok((0, 0));
        }

        let is_default = self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id);

        let now = now_timestamp();
        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin sync transaction: {e}"))?;

        // Upsert/link first so path rewrites land before removals. Otherwise a
        // path-normalization mismatch deletes the real row, then inserts a dupe.
        let mut kept_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let mut added = 0u32;
        let mut position = next_playlist_position(&tx, playlist_id)?;
        let gone: std::collections::HashSet<String> =
            to_remove.iter().map(|p| normalize_path_key(p)).collect();

        for track in extracted {
            let track_id = upsert_track_deduped(&tx, track, &gone)?;
            kept_ids.insert(track_id.clone());
            if is_default {
                added += 1;
                continue;
            }
            let inserted = tx
                .execute(
                    "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![playlist_id, track_id, position, now],
                )
                .map_err(|e| format!("Failed to add track to playlist: {e}"))?;
            if inserted > 0 {
                added += 1;
                position += 1;
            }
        }

        if !is_default {
            for track_id in link_track_ids {
                kept_ids.insert(track_id.clone());
                let inserted = tx
                    .execute(
                        "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
                         VALUES (?1, ?2, ?3, ?4)",
                        params![playlist_id, track_id, position, now],
                    )
                    .map_err(|e| format!("Failed to link track to playlist: {e}"))?;
                if inserted > 0 {
                    added += 1;
                    position += 1;
                }
            }
        } else {
            for track_id in link_track_ids {
                kept_ids.insert(track_id.clone());
            }
        }

        let mut removed = 0u32;
        if is_default {
            for path in to_remove {
                let track_id = resolve_track_id_by_path(&tx, path)?;
                let Some(track_id) = track_id else {
                    continue;
                };
                if kept_ids.contains(&track_id) {
                    continue;
                }
                let _ = tx.execute(
                    "DELETE FROM playlist_tracks WHERE track_id = ?1",
                    params![track_id],
                );
                if tx
                    .execute("DELETE FROM tracks WHERE id = ?1", params![track_id])
                    .map_err(|e| format!("Failed to remove track: {e}"))?
                    > 0
                {
                    removed += 1;
                }
            }
        } else {
            for path in to_remove {
                let track_id = resolve_track_id_by_path(&tx, path)?;
                let Some(track_id) = track_id else {
                    continue;
                };
                if kept_ids.contains(&track_id) {
                    continue;
                }
                let deleted = tx
                    .execute(
                        "DELETE FROM playlist_tracks
                         WHERE playlist_id = ?1 AND track_id = ?2",
                        params![playlist_id, track_id],
                    )
                    .map_err(|e| format!("Failed to remove playlist track: {e}"))?;
                if deleted > 0 {
                    removed += 1;
                }
            }
        }

        tx.execute(
            "UPDATE playlists SET updated_at = ?1 WHERE id = ?2",
            params![now, playlist_id],
        )
        .map_err(|e| format!("Failed to bump playlist updated_at: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Failed to commit sync transaction: {e}"))?;
        drop(connection);

        // Collapse any artist/album/title duplicates left over from path mismatches.
        {
            let connection = self.lock_connection()?;
            if let Err(e) = deduplicate_tracks(&connection) {
                tracing::warn!("Post-sync dedupe failed: {e}");
            }
        }

        Ok((added, removed))
    }

    /// Paths only. Avoids loading cover art / full rows during sync.
    pub fn playlist_track_paths(&self, playlist_id: &str) -> Result<Vec<String>, String> {
        let connection = self.lock_connection()?;
        if self
            .default_playlist_id_cache
            .get()
            .is_some_and(|id| id == playlist_id)
        {
            let mut statement = connection
                .prepare("SELECT path FROM tracks WHERE remote_source_id IS NULL ORDER BY path")
                .map_err(|e| format!("Failed to prepare path query: {e}"))?;
            let paths = statement
                .query_map([], |row| row.get(0))
                .map_err(|e| format!("Failed to query paths: {e}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| format!("Failed to read paths: {e}"))?;
            return Ok(paths);
        }

        let mut statement = connection
            .prepare(
                "SELECT t.path FROM playlist_tracks pt
                 JOIN tracks t ON t.id = pt.track_id
                 WHERE pt.playlist_id = ?1 AND t.remote_source_id IS NULL
                 ORDER BY pt.position",
            )
            .map_err(|e| format!("Failed to prepare playlist path query: {e}"))?;
        let paths = statement
            .query_map(params![playlist_id], |row| row.get(0))
            .map_err(|e| format!("Failed to query playlist paths: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read playlist paths: {e}"))?;
        Ok(paths)
    }

    pub fn track_ids_by_paths(
        &self,
        paths: &[String],
    ) -> Result<std::collections::HashMap<String, String>, String> {
        use std::collections::{HashMap, HashSet};
        let mut map = HashMap::new();
        if paths.is_empty() {
            return Ok(map);
        }
        let wanted: HashSet<String> = paths.iter().map(|p| normalize_path_key(p)).collect();
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare("SELECT id, path FROM tracks")
            .map_err(|e| format!("Failed to prepare track lookup: {e}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| format!("Failed to query tracks: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read tracks: {e}"))?;
        for (id, stored) in rows {
            let key = normalize_path_key(&stored);
            if wanted.contains(&key) {
                map.insert(key, id);
            }
        }
        Ok(map)
    }

    /// Create a playlist from all tracks matching the given album name.
    /// Uses the album name as the playlist name unless `playlist_name` is provided.
    /// Returns an error if no tracks are found for the given album.
    pub fn create_album_playlist(
        &self,
        album: &str,
        playlist_name: Option<&str>,
    ) -> Result<PlaylistInfo, String> {
        let album = album.trim();
        if album.is_empty() {
            return Err("Album name cannot be empty".to_string());
        }

        let mut connection = self.lock_connection()?;
        let tracks = Self::get_tracks_by_column(&connection, &self.cover_root, "album", album)?;
        if tracks.is_empty() {
            return Err(format!("No tracks found for album \"{album}\""));
        }

        let name = playlist_name.unwrap_or(album);
        let playlist_name_str = name.to_string();

        // Resolve profile and create the playlist outside the transaction.
        let profile_id = ensure_profile_with_connection(&connection, "default", "Default")?;
        // Allow duplicate suffixes for auto-generated playlists.
        let final_name =
            self.resolve_unique_playlist_name(&connection, &profile_id, &playlist_name_str)?;

        let playlist_id = Uuid::new_v4().to_string();
        let now = now_timestamp();
        connection
            .execute(
                "INSERT INTO playlists (id, profile_id, name, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                params![playlist_id, profile_id, final_name, now],
            )
            .map_err(|error| format!("Failed to create playlist: {error}"))?;

        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        for (index, track) in tracks.iter().enumerate() {
            tx.execute(
                "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![playlist_id, track.id, index as i64, now],
            )
            .map_err(|error| format!("Failed to add track to album playlist: {error}"))?;
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit album playlist transaction: {e}"))?;

        self.playlist_info(&connection, &playlist_id)?
            .ok_or_else(|| "Playlist vanished immediately after creation".to_string())
    }

    /// Create a playlist from all tracks matching the given artist name.
    /// Uses the artist name as the playlist name unless `playlist_name` is provided.
    /// Returns an error if no tracks are found for the given artist.
    pub fn create_artist_playlist(
        &self,
        artist: &str,
        playlist_name: Option<&str>,
    ) -> Result<PlaylistInfo, String> {
        let artist = artist.trim();
        if artist.is_empty() {
            return Err("Artist name cannot be empty".to_string());
        }

        let mut connection = self.lock_connection()?;
        let tracks = Self::get_tracks_by_column(&connection, &self.cover_root, "artist", artist)?;
        if tracks.is_empty() {
            return Err(format!("No tracks found for artist \"{artist}\""));
        }

        let name = playlist_name.unwrap_or(artist);
        let playlist_name_str = name.to_string();

        let profile_id = ensure_profile_with_connection(&connection, "default", "Default")?;
        let final_name =
            self.resolve_unique_playlist_name(&connection, &profile_id, &playlist_name_str)?;

        let playlist_id = Uuid::new_v4().to_string();
        let now = now_timestamp();
        connection
            .execute(
                "INSERT INTO playlists (id, profile_id, name, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)",
                params![playlist_id, profile_id, final_name, now],
            )
            .map_err(|error| format!("Failed to create playlist: {error}"))?;

        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin transaction: {e}"))?;

        for (index, track) in tracks.iter().enumerate() {
            tx.execute(
                "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![playlist_id, track.id, index as i64, now],
            )
            .map_err(|error| format!("Failed to add track to artist playlist: {error}"))?;
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit artist playlist transaction: {e}"))?;

        self.playlist_info(&connection, &playlist_id)?
            .ok_or_else(|| "Playlist vanished immediately after creation".to_string())
    }

    /// Query tracks where a given column equals a value, ordered by
    /// album → disc_number → track_number for sensible ordering.
    fn get_tracks_by_column(
        connection: &Connection,
        cover_root: &Path,
        column: &str,
        value: &str,
    ) -> Result<Vec<Track>, String> {
        let sql = format!(
            "SELECT {TRACK_SELECT_COLUMNS}
             FROM {LOCAL_LIBRARY_TRACK_FROM}
             WHERE t.{column} = ?1
             ORDER BY t.album, COALESCE(t.disc_number, 1), COALESCE(t.track_number, 0)"
        );
        let mut statement = connection
            .prepare(&sql)
            .map_err(|error| format!("Failed to prepare query by {column}: {error}"))?;
        let tracks = statement
            .query_map(params![value], |row| row_to_track(row, cover_root))
            .map_err(|error| format!("Failed to query by {column}: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read tracks by {column}: {error}"))?;
        Ok(tracks)
    }

    // ── Album / artist browsing & querying ───────────────────────────────────

    /// List every distinct album in the library grouped by
    /// `(album, COALESCE(album_artist, artist))`, ordered by album artist then
    /// album name. Each entry carries aggregate info (track count, year,
    /// representative cover art) suitable for a browse grid.
    pub fn list_albums(&self) -> Result<Vec<AlbumSummaryDto>, String> {
        let connection = self.read_connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT
                    t.album,
                    COALESCE(NULLIF(t.album_artist, ''), t.artist) AS album_artist,
                    MIN(t.artist) AS artist,
                    COUNT(*) AS track_count,
                    MIN(t.year) AS year,
                    MIN(aa.thumb_path) AS cover_art_data_url,
                    MIN(COALESCE(aa.mime, t.cover_art_mime)) AS cover_art_mime,
                    MIN(t.path) AS cover_track_path
                 FROM {LOCAL_LIBRARY_TRACK_FROM}
                 GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist)
                 ORDER BY album_artist, t.album"
            ))
            .map_err(|error| format!("Failed to prepare albums query: {error}"))?;
        let albums = statement
            .query_map([], |row| row_to_album_summary(row, &self.cover_root))
            .map_err(|error| format!("Failed to query albums: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read albums: {error}"))?;
        Ok(albums)
    }

    /// List every distinct artist in the library (by the track `artist` tag),
    /// with aggregate track and album counts, ordered by artist name.
    pub fn list_artists(&self) -> Result<Vec<ArtistSummaryDto>, String> {
        let connection = self.read_connection();
        let mut statement = connection
            .prepare(
                "SELECT
                    t.artist,
                    COUNT(*) AS track_count,
                    COUNT(DISTINCT t.album) AS album_count
                 FROM local_library_tracks t
                 GROUP BY t.artist
                 ORDER BY t.artist",
            )
            .map_err(|error| format!("Failed to prepare artists query: {error}"))?;
        let artists = statement
            .query_map([], row_to_artist_summary)
            .map_err(|error| format!("Failed to query artists: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read artists: {error}"))?;
        Ok(artists)
    }

    /// Search albums by album name or album artist.
    ///
    /// Grouped exactly like [`Library::list_albums`] so a hit opens the same
    /// album page a browse grid would. Multi-word queries are matched
    /// token-wise across name and artist ("floyd dark" finds *The Dark Side of
    /// the Moon*), then ranked name-prefix first, name-substring next, and
    /// artist-only matches last.
    pub fn search_albums(
        &self,
        query: &str,
        limit: Option<u32>,
    ) -> Result<Vec<AlbumSummaryDto>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.unwrap_or(12).min(50) as i64;
        const RESOLVED_ARTIST: &str = "COALESCE(NULLIF(t.album_artist, ''), t.artist)";

        let tokens = search_tokens(query);
        let mut clauses = Vec::with_capacity(tokens.len());
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        for token in &tokens {
            let idx = args.len() + 1;
            clauses.push(format!(
                "(t.album LIKE ?{idx} ESCAPE '\\' COLLATE NOCASE
                  OR {RESOLVED_ARTIST} LIKE ?{idx} ESCAPE '\\' COLLATE NOCASE)"
            ));
            args.push(Box::new(contains_pattern(token)));
        }
        let contains_idx = args.len() + 1;
        args.push(Box::new(contains_pattern(query)));
        let prefix_idx = args.len() + 1;
        args.push(Box::new(prefix_pattern(query)));
        args.push(Box::new(limit));

        let connection = self.read_connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT
                    t.album,
                    {RESOLVED_ARTIST} AS album_artist,
                    MIN(t.artist) AS artist,
                    COUNT(*) AS track_count,
                    MIN(t.year) AS year,
                    MIN(aa.thumb_path) AS cover_art_data_url,
                    MIN(COALESCE(aa.mime, t.cover_art_mime)) AS cover_art_mime,
                    MIN(t.path) AS cover_track_path
                 FROM {LOCAL_LIBRARY_TRACK_FROM}
                 WHERE TRIM(IFNULL(t.album, '')) <> '' AND {}
                 GROUP BY t.album, {RESOLVED_ARTIST}
                 ORDER BY
                    CASE
                      WHEN t.album LIKE ?{prefix_idx} ESCAPE '\\' COLLATE NOCASE THEN 0
                      WHEN t.album LIKE ?{contains_idx} ESCAPE '\\' COLLATE NOCASE THEN 1
                      ELSE 2
                    END,
                    track_count DESC,
                    album_artist, t.album
                 LIMIT ?{}",
                clauses.join(" AND "),
                args.len()
            ))
            .map_err(|error| format!("Failed to prepare album search: {error}"))?;
        let albums = statement
            .query_map(rusqlite::params_from_iter(args.iter()), |row| {
                row_to_album_summary(row, &self.cover_root)
            })
            .map_err(|error| format!("Failed to execute album search: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read album search results: {error}"))?;
        Ok(albums)
    }

    /// Search artists by name, grouped and counted like
    /// [`Library::list_artists`]. Name-prefix matches rank first, then the
    /// artists with the most tracks in the library.
    pub fn search_artists(
        &self,
        query: &str,
        limit: Option<u32>,
    ) -> Result<Vec<ArtistSummaryDto>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.unwrap_or(12).min(50) as i64;

        let tokens = search_tokens(query);
        let mut clauses = Vec::with_capacity(tokens.len());
        let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        for token in &tokens {
            let idx = args.len() + 1;
            clauses.push(format!("t.artist LIKE ?{idx} ESCAPE '\\' COLLATE NOCASE"));
            args.push(Box::new(contains_pattern(token)));
        }
        let prefix_idx = args.len() + 1;
        args.push(Box::new(prefix_pattern(query)));
        args.push(Box::new(limit));

        let connection = self.read_connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT
                    t.artist,
                    COUNT(*) AS track_count,
                    COUNT(DISTINCT t.album) AS album_count
                 FROM local_library_tracks t
                 WHERE TRIM(IFNULL(t.artist, '')) <> '' AND {}
                 GROUP BY t.artist
                 ORDER BY
                    CASE
                      WHEN t.artist LIKE ?{prefix_idx} ESCAPE '\\' COLLATE NOCASE THEN 0
                      ELSE 1
                    END,
                    track_count DESC,
                    t.artist
                 LIMIT ?{}",
                clauses.join(" AND "),
                args.len()
            ))
            .map_err(|error| format!("Failed to prepare artist search: {error}"))?;
        let artists = statement
            .query_map(
                rusqlite::params_from_iter(args.iter()),
                row_to_artist_summary,
            )
            .map_err(|error| format!("Failed to execute artist search: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read artist search results: {error}"))?;
        Ok(artists)
    }

    /// Return every track belonging to an album.
    ///
    /// When `album_artist` is provided, tracks are matched on both `album` and
    /// the resolved album artist (`COALESCE(album_artist, artist)`). This keeps
    /// same-named albums by different artists apart. Pass the value from an
    /// [`AlbumSummaryDto`] (or a clicked `Track`'s `album_artist` falling back to
    /// `artist`) for a precise, Spotify-style "go to album" result.
    ///
    /// When `album_artist` is `None`, only the `album` name is matched (which may
    /// merge same-named albums across artists).
    ///
    /// Tracks are ordered by disc number then track number.
    pub fn get_tracks_by_album(
        &self,
        album: &str,
        album_artist: Option<&str>,
    ) -> Result<Vec<Track>, String> {
        let album = album.trim();
        if album.is_empty() {
            return Err("Album name cannot be empty".to_string());
        }
        let album_artist = album_artist.map(str::trim).filter(|a| !a.is_empty());

        let connection = self.lock_connection()?;
        let sql = if album_artist.is_some() {
            format!(
                "SELECT {TRACK_SELECT_COLUMNS}
                 FROM {LOCAL_LIBRARY_TRACK_FROM}
                 WHERE t.album = ?1
                   AND COALESCE(NULLIF(t.album_artist, ''), t.artist) = ?2
                 ORDER BY COALESCE(t.disc_number, 1), COALESCE(t.track_number, 0)"
            )
        } else {
            format!(
                "SELECT {TRACK_SELECT_COLUMNS}
                 FROM {LOCAL_LIBRARY_TRACK_FROM}
                 WHERE t.album = ?1
                 ORDER BY COALESCE(t.disc_number, 1), COALESCE(t.track_number, 0)"
            )
        };

        let mut statement = connection
            .prepare(&sql)
            .map_err(|error| format!("Failed to prepare album tracks query: {error}"))?;

        let rows = if let Some(album_artist) = album_artist {
            statement
                .query_map(params![album, album_artist], |row| {
                    row_to_track(row, &self.cover_root)
                })
                .map_err(|error| format!("Failed to query album tracks: {error}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("Failed to read album tracks: {error}"))?
        } else {
            statement
                .query_map(params![album], |row| row_to_track(row, &self.cover_root))
                .map_err(|error| format!("Failed to query album tracks: {error}"))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| format!("Failed to read album tracks: {error}"))?
        };

        Ok(rows)
    }

    /// Return every track by an artist (a discography), ordered by album then
    /// disc number then track number. Matches the track `artist` tag.
    pub fn get_tracks_by_artist(&self, artist: &str) -> Result<Vec<Track>, String> {
        let artist = artist.trim();
        if artist.is_empty() {
            return Err("Artist name cannot be empty".to_string());
        }
        let connection = self.lock_connection()?;
        Self::get_tracks_by_column(&connection, &self.cover_root, "artist", artist)
    }

    /// Return distinct albums by an artist, with aggregate info suitable for
    /// an artist page (album grid / discography list).
    pub fn get_artist_albums(&self, artist: &str) -> Result<Vec<AlbumSummaryDto>, String> {
        let artist = artist.trim();
        if artist.is_empty() {
            return Err("Artist name cannot be empty".to_string());
        }
        let connection = self.read_connection();
        let mut statement = connection
            .prepare(&format!(
                "SELECT
                    t.album,
                    COALESCE(NULLIF(t.album_artist, ''), t.artist) AS album_artist,
                    MIN(t.artist) AS artist,
                    COUNT(*) AS track_count,
                    MIN(t.year) AS year,
                    MIN(aa.thumb_path) AS cover_art_data_url,
                    MIN(COALESCE(aa.mime, t.cover_art_mime)) AS cover_art_mime,
                    MIN(t.path) AS cover_track_path
                 FROM {LOCAL_LIBRARY_TRACK_FROM}
                 WHERE t.artist = ?1
                 GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist)
                 ORDER BY MIN(COALESCE(t.year, 9999)), t.album"
            ))
            .map_err(|error| format!("Failed to prepare artist albums query: {error}"))?;
        let albums = statement
            .query_map(params![artist], |row| {
                row_to_album_summary(row, &self.cover_root)
            })
            .map_err(|error| format!("Failed to query artist albums: {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Failed to read artist albums: {error}"))?;
        Ok(albums)
    }

    pub fn get_playlist_info(&self, playlist_id: &str) -> Result<Option<PlaylistInfo>, String> {
        let connection = self.lock_connection()?;
        self.playlist_info(&connection, playlist_id)
    }

    fn playlist_info(
        &self,
        connection: &Connection,
        playlist_id: &str,
    ) -> Result<Option<PlaylistInfo>, String> {
        let mut info = connection
            .query_row(
                "SELECT p.id, p.profile_id, p.name, COUNT(pt.track_id), p.created_at, p.updated_at,
                        p.sync_folder, p.peer_source_id
                 FROM playlists p
                 LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
                 WHERE p.id = ?1
                 GROUP BY p.id",
                params![playlist_id],
                row_to_playlist,
            )
            .optional()
            .map_err(|error| format!("Failed to query playlist: {error}"))?;
        // Library has no playlist_tracks rows; count it as list_playlists does.
        if let Some(info) = info.as_mut().filter(|info| {
            self.default_playlist_id_cache
                .get()
                .is_some_and(|id| *id == info.id)
        }) {
            info.track_count = connection
                .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
                .map_err(|error| format!("Failed to count tracks: {error}"))?;
        }
        Ok(info)
    }

    /// Look up full `Track` records for a list of file paths (used by the queue).
    /// Returns `Some(track)` for found tracks and `None` for paths not in the
    /// library, preserving the input order.
    /// Look up a single track by its UUID.
    pub fn get_track_by_id(&self, track_id: &str) -> Result<Option<Track>, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row(
                &format!("SELECT {TRACK_SELECT_COLUMNS} FROM {TRACK_FROM} WHERE t.id = ?1"),
                params![track_id],
                |row| row_to_track(row, &self.cover_root),
            )
            .optional()
            .map_err(|e| format!("Failed to query track by id: {e}"))
    }

    /// How many tracks are in the library, for places where loading them all
    /// just to count them would be waste. Stream-only cache rows are not
    /// library tracks, so this reads the `library_tracks` view.
    pub fn count_tracks(&self) -> Result<i64, String> {
        let connection = self.lock_connection()?;
        connection
            .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
            .map_err(|e| format!("Failed to count tracks: {e}"))
    }

    /// Tracks whose id starts with `prefix`, capped so a short prefix cannot
    /// pull a whole library into memory on the error path.
    ///
    /// `_` and `%` are LIKE wildcards, so they are escaped: a user typing
    /// either should match nothing rather than everything.
    pub fn find_tracks_by_id_prefix(&self, prefix: &str) -> Result<Vec<Track>, String> {
        let connection = self.lock_connection()?;
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TRACK_SELECT_COLUMNS} FROM {TRACK_FROM} \
                 WHERE t.id LIKE ?1 ESCAPE '\\' ORDER BY t.id LIMIT 10"
            ))
            .map_err(|e| format!("Failed to prepare id prefix query: {e}"))?;

        let escaped = prefix
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let rows = statement
            .query_map(params![format!("{escaped}%")], |row| {
                row_to_track(row, &self.cover_root)
            })
            .map_err(|e| format!("Failed to run id prefix query: {e}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read id prefix results: {e}"))
    }

    /// Search tracks by a query string matching title, artist, or album.
    pub fn search_tracks(&self, query: &str) -> Result<Vec<Track>, String> {
        self.search_tracks_limited(query, None)
    }

    /// Search tracks with an optional result limit.
    pub fn search_tracks_limited(
        &self,
        query: &str,
        limit: Option<u32>,
    ) -> Result<Vec<Track>, String> {
        Ok(self
            .search_tracks_rich(query, limit)?
            .into_iter()
            .map(|hit| hit.track)
            .collect())
    }

    /// Fast realtime search across title, artist, album, filename, and lyrics.
    /// Uses FTS5 when available, with a LIKE fallback.
    pub fn search_tracks_rich(
        &self,
        query: &str,
        limit: Option<u32>,
    ) -> Result<Vec<SearchHitDto>, String> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let limit = limit.unwrap_or(80).min(200) as i64;
        let connection = self.read_connection();

        let fts_hits = search_tracks_fts(&connection, &self.cover_root, query, limit);
        match fts_hits {
            Ok(hits) if !hits.is_empty() || fts_table_ready(&connection) => Ok(hits),
            Ok(_) | Err(_) => search_tracks_like(&connection, &self.cover_root, query, limit),
        }
    }

    /// Search playlists by name.
    pub fn search_playlists(&self, query: &str) -> Result<Vec<PlaylistInfo>, String> {
        let pattern = format!("%{}%", escape_like_pattern(query));
        let connection = self.lock_connection()?;
        let mut stmt = connection
            .prepare(
                "SELECT p.id, p.profile_id, p.name, COUNT(pt.track_id), p.created_at, p.updated_at,
                        p.sync_folder, p.peer_source_id
                 FROM playlists p
                 LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
                 WHERE p.name LIKE ?1 ESCAPE '\\'
                 GROUP BY p.id ORDER BY p.updated_at DESC",
            )
            .map_err(|e| format!("Failed to prepare playlist search query: {e}"))?;
        let rows = stmt
            .query_map(params![pattern], row_to_playlist)
            .map_err(|e| format!("Failed to execute playlist search: {e}"))?;
        let mut rows = rows
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read search results: {e}"))?;
        // Library has no playlist_tracks rows, so its count comes from the
        // library_tracks view, the same way list_playlists reports it.
        if let Some(default_id) = self.default_playlist_id_cache.get() {
            if let Some(library) = rows.iter_mut().find(|p| &p.id == default_id) {
                library.track_count = connection
                    .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
                    .unwrap_or(0);
            }
        }
        Ok(rows)
    }

    /// Update a track's cover art from raw image bytes (stored as shared thumb).
    pub fn set_track_cover(&self, track_id: &str, image_data: &[u8]) -> Result<(), String> {
        // Written through `cover_root` rather than an app handle, so this also
        // works from the CLI and the playback daemon.
        let saved = crate::cover_art::save_album_art_thumb_in(&self.cover_root, image_data)?;
        let connection = self.write_connection();
        let now = now_timestamp();
        connection
            .execute(
                "INSERT OR IGNORE INTO album_art (id, thumb_path, mime, byte_size, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    saved.id,
                    saved.relative_path,
                    saved.mime,
                    saved.byte_size,
                    now
                ],
            )
            .map_err(|e| format!("Failed to upsert album_art: {e}"))?;
        connection
            .execute(
                "UPDATE tracks SET album_art_id = ?1, cover_art_mime = ?2,
                        cover_art_source = 'user', cover_art_data_url = NULL
                 WHERE id = ?3",
                params![saved.id, saved.mime, track_id],
            )
            .map_err(|e| format!("Failed to update track cover: {e}"))?;
        Ok(())
    }

    /// Forget a track's artwork. The shared thumb files stay where they are;
    /// other tracks may still point at them.
    pub fn clear_track_cover(&self, track_id: &str) -> Result<(), String> {
        let connection = self.write_connection();
        connection
            .execute(
                "UPDATE tracks SET album_art_id = NULL, cover_art_mime = NULL,
                        cover_art_source = NULL, cover_art_data_url = NULL
                 WHERE id = ?1",
                params![track_id],
            )
            .map_err(|e| format!("Failed to clear track cover: {e}"))?;
        Ok(())
    }

    /// Bring a track's row in line with tags that were just written to its
    /// file, then refresh the search index.
    ///
    /// Only the columns the edit names are touched, so lyrics, listen stats
    /// and artwork all survive a change of title.
    pub fn update_track_tags(&self, path: &str, edit: &ResolvedEdit) -> Result<Track, String> {
        crate::remote::ensure_editable(path)?;
        self.apply_tag_changes(path, edit, false)
    }

    /// Wave-only overrides for catalog tracks. Never pass a URI to the file tagger.
    pub(crate) fn edit_remote_tags(
        &self,
        path: &str,
        edit: &ResolvedEdit,
    ) -> Result<Track, String> {
        let uri = crate::remote::uri::RemoteUri::parse(path).ok_or("Invalid remote path")?;
        if uri.source_id == crate::remote::search::SEARCH_SOURCE || edit.cover.is_some() {
            return Err("Only text tags on synced library songs can be overridden".into());
        }
        self.apply_tag_changes(path, edit, true)
    }

    fn apply_tag_changes(
        &self,
        path: &str,
        edit: &ResolvedEdit,
        remote: bool,
    ) -> Result<Track, String> {
        let mut assignments: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        let mut originals = Vec::new();

        {
            let mut set = |column: &str, value: Value| {
                if remote {
                    originals.push(format!("'$.{column}', {column}"));
                }
                values.push(value);
                assignments.push(format!("{column} = ?{}", values.len()));
            };

            if let Some(title) = &edit.title {
                set("title", Value::Text(title.clone()));
            }
            if let Some(artist) = &edit.artist {
                set("artist", Value::Text(artist.clone()));
            }
            if let Some(album) = &edit.album {
                set("album", Value::Text(album.clone()));
            }
            if let Some(change) = &edit.album_artist {
                set("album_artist", text_value(change));
            }
            if let Some(change) = &edit.genre {
                set("genre", text_value(change));
            }
            if let Some(change) = &edit.year {
                set("year", number_value(change));
            }
            if let Some(change) = &edit.track_number {
                set("track_number", number_value(change));
            }
            if let Some(change) = &edit.disc_number {
                set("disc_number", number_value(change));
            }

            // Writing tags changes the file's size and timestamp. Record them
            // now so a later folder sync doesn't read the edit as someone
            // rewriting the file behind Wave's back.
            if let Some(file) = (!remote).then(|| std::fs::metadata(path).ok()).flatten() {
                set("file_size", Value::Integer(file.len() as i64));
                let modified = file
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                    .map(|since| since.as_secs() as i64)
                    .unwrap_or_else(now_timestamp);
                set("modified_at", Value::Integer(modified));
            }
        }

        let connection = self.write_connection();
        if !assignments.is_empty() {
            if remote {
                assignments.push(format!(
                    "remote_tag_originals = json_insert(coalesce(remote_tag_originals, '{{}}'), {})",
                    originals.join(", ")
                ));
            }
            values.push(Value::Text(path.to_string()));
            let mut sql = format!(
                "UPDATE tracks SET {} WHERE path = ?{}",
                assignments.join(", "),
                values.len()
            );
            if remote {
                sql.push_str(" AND source_state = 'remote' AND remote_visible = 1 AND remote_missing = 0 AND remote_source_id IS NOT 'search'");
            }
            let changed = connection
                .execute(&sql, rusqlite::params_from_iter(values.iter()))
                .map_err(|e| format!("Failed to update track tags: {e}"))?;
            if changed == 0 {
                return Err("Track is no longer available in the library".into());
            }
        }

        let track = connection
            .query_row(
                &format!("SELECT {TRACK_DETAIL_COLUMNS} FROM {TRACK_FROM} WHERE t.path = ?1"),
                params![path],
                |row| row_to_track(row, &self.cover_root),
            )
            .optional()
            .map_err(|e| format!("Failed to reload edited track: {e}"))?
            .ok_or_else(|| format!("Track is not in the library: {path}"))?;
        let _ = sync_track_fts(&connection, &track);
        Ok(track)
    }

    /// Persist album_art_id / mime after deferred online enrich (no full re-upsert).
    pub fn apply_track_art_update(&self, track: &Track) -> Result<(), String> {
        let Some(ref art_id) = track.album_art_id else {
            return Ok(());
        };
        let connection = self.write_connection();
        let rel = format!("thumbs/{art_id}.jpg");
        let mime = track
            .cover_art_mime
            .clone()
            .unwrap_or_else(|| "image/jpeg".into());
        connection
            .execute(
                "INSERT OR IGNORE INTO album_art (id, thumb_path, mime, byte_size, created_at)
                 VALUES (?1, ?2, ?3, 0, ?4)",
                params![art_id, rel, mime, now_timestamp()],
            )
            .map_err(|e| format!("Failed to insert album_art: {e}"))?;
        connection
            .execute(
                "UPDATE tracks SET album_art_id = ?1, cover_art_mime = ?2,
                        cover_art_source = COALESCE(?3, cover_art_source),
                        cover_art_data_url = NULL
                 WHERE path = ?4",
                params![art_id, mime, track.cover_art_source, track.path],
            )
            .map_err(|e| format!("Failed to update track art: {e}"))?;
        Ok(())
    }

    /// Full track detail including lyrics (for lyrics panel).
    pub fn get_track_details(&self, path: &str) -> Result<Option<Track>, String> {
        let connection = self.read_connection();
        connection
            .query_row(
                &format!(
                    "SELECT {TRACK_DETAIL_COLUMNS}
                     FROM {TRACK_FROM}
                     WHERE t.path = ?1"
                ),
                params![path],
                |row| row_to_track(row, &self.cover_root),
            )
            .optional()
            .map_err(|error| format!("Failed to query track details: {error}"))
    }

    pub fn set_track_lyrics(
        &self,
        track_id: &str,
        lyrics: &str,
        source: &str,
    ) -> Result<(), String> {
        let connection = self.write_connection();
        connection
            .execute(
                "UPDATE tracks SET lyrics = ?1, lyrics_source = ?2 WHERE id = ?3",
                params![lyrics, source, track_id],
            )
            .map_err(|e| format!("Failed to update track lyrics: {e}"))?;
        // Refresh FTS row for lyrics search.
        if let Ok(Some(track)) = connection
            .query_row(
                &format!("SELECT {TRACK_DETAIL_COLUMNS} FROM {TRACK_FROM} WHERE t.id = ?1"),
                params![track_id],
                |row| row_to_track(row, &self.cover_root),
            )
            .optional()
        {
            let _ = sync_track_fts(&connection, &track);
        }
        Ok(())
    }

    pub fn get_tracks_by_paths(&self, paths: &[String]) -> Result<Vec<Option<Track>>, String> {
        if paths.is_empty() {
            return Ok(Vec::new());
        }
        let connection = self.lock_connection()?;
        let mut tracks = Vec::with_capacity(paths.len());
        for path in paths {
            let track = connection
                .query_row(
                    &format!(
                        "SELECT {TRACK_SELECT_COLUMNS}
                         FROM {TRACK_FROM}
                         WHERE t.path = ?1"
                    ),
                    params![path],
                    |row| row_to_track(row, &self.cover_root),
                )
                .optional()
                .map_err(|error| format!("Failed to query track by path: {error}"))?;
            let track = match track {
                Some(track) => Some(track),
                None => self.track_for_same_document(&connection, path)?,
            };
            tracks.push(track);
        }
        Ok(tracks)
    }

    /// The row for the document `uri` names, stored under another folder
    /// grant. Picking the same folder again, or a folder inside it, builds
    /// new URIs for the same files, and a queue saved before that still holds
    /// the old ones.
    fn track_for_same_document(
        &self,
        connection: &Connection,
        uri: &str,
    ) -> Result<Option<Track>, String> {
        let Some(key) = content_document_key(uri) else {
            return Ok(None);
        };
        let pattern = format!(
            "content://{}/%document/{}",
            escape_like_pattern(key.0),
            escape_like_pattern(key.1)
        );
        let mut statement = connection
            .prepare(&format!(
                "SELECT {TRACK_SELECT_COLUMNS}
                 FROM {TRACK_FROM}
                 WHERE t.path LIKE ?1 ESCAPE '\\'
                 LIMIT 8"
            ))
            .map_err(|error| format!("Failed to look up document: {error}"))?;
        let rows = statement
            .query_map(params![pattern], |row| row_to_track(row, &self.cover_root))
            .map_err(|error| format!("Failed to look up document: {error}"))?;
        for row in rows {
            let track = row.map_err(|error| format!("Failed to read track: {error}"))?;
            if content_document_key(&track.path) == Some(key) {
                return Ok(Some(track));
            }
        }
        Ok(None)
    }

    // ── Export / Import ──────────────────────────────────────────────────────

    /// Export a playlist as an M3U8 file (a plain-text list of file paths).
    pub fn export_playlist_m3u(&self, playlist_id: &str, output_path: &str) -> Result<(), String> {
        let tracks = self.get_playlist_tracks(playlist_id)?;
        let mut content = String::from("#EXTM3U\n");
        for track in &tracks {
            let duration = track.duration_seconds.map(|d| d as i64).unwrap_or(-1);
            content.push_str(&format!(
                "#EXTINF:{},{} - {}\n",
                duration, track.artist, track.title
            ));
            content.push_str(&track.path);
            content.push('\n');
        }
        std::fs::write(output_path, content)
            .map_err(|error| format!("Failed to write M3U file: {error}"))?;
        Ok(())
    }

    /// Import a playlist file (M3U, M3U8 or Wave JSON) as a new playlist, in
    /// one go. Returns the playlist id and how many tracks it ended up with.
    ///
    /// The app does the same steps itself so that reading tags, the slow
    /// part, can run without holding the library: see `commands::import_playlist`.
    pub fn import_playlist_file(
        &self,
        path: &str,
        playlist_name: Option<&str>,
    ) -> Result<(String, usize), String> {
        let file = read_playlist_file(path)?;
        let playlist = self.create_playlist_for_import(playlist_name.unwrap_or(&file.name))?;
        let known = self.track_ids_by_paths(&file.paths)?;
        let entries = import_entries(self.app_handle.as_ref(), &file.paths, &known);
        let added = self.append_import_entries(&playlist.id, &entries)?;
        Ok((playlist.id, added))
    }

    /// Append imported entries to a playlist in the order given, in one
    /// transaction. New files are stored first, reusing a track the library
    /// already holds under the same tags. Returns how many entries were added;
    /// one the playlist already holds is not added twice.
    pub fn append_import_entries(
        &self,
        playlist_id: &str,
        entries: &[ImportEntry],
    ) -> Result<usize, String> {
        let now = now_timestamp();
        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin import transaction: {e}"))?;
        let mut position = next_playlist_position(&tx, playlist_id)?;
        let mut added = 0;
        for entry in entries {
            let track_id = match entry {
                ImportEntry::Known(id) => id.clone(),
                ImportEntry::New(track) => upsert_or_reuse_duplicate(&tx, track)?,
            };
            let inserted = tx
                .execute(
                    "INSERT OR IGNORE INTO playlist_tracks (playlist_id, track_id, position, added_at)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![playlist_id, track_id, position, now],
                )
                .map_err(|e| format!("Failed to add imported track: {e}"))?;
            if inserted > 0 {
                added += 1;
                position += 1;
            }
        }
        tx.commit()
            .map_err(|e| format!("Failed to commit import transaction: {e}"))?;
        Ok(added)
    }

    /// Export a playlist as a Wave JSON file (paths + metadata).
    pub fn export_playlist_json(&self, playlist_id: &str, output_path: &str) -> Result<(), String> {
        let tracks = self.get_playlist_tracks(playlist_id)?;
        let info = self
            .get_playlist_info(playlist_id)?
            .ok_or("Playlist not found")?;

        let export = PlaylistExportJson {
            format: "wave-playlist".to_string(),
            version: 1,
            name: info.name,
            exported_at: now_timestamp(),
            tracks: tracks
                .iter()
                .map(|t| TrackExportJson {
                    path: t.path.clone(),
                    title: t.title.clone(),
                    artist: t.artist.clone(),
                    album: t.album.clone(),
                    duration_seconds: t.duration_seconds,
                })
                .collect(),
        };

        let json = serde_json::to_string_pretty(&export)
            .map_err(|error| format!("Failed to serialize playlist JSON: {error}"))?;
        std::fs::write(output_path, json)
            .map_err(|error| format!("Failed to write JSON file: {error}"))?;
        Ok(())
    }

    /// Export all saved track lyrics as a Wave JSON backup.
    pub fn export_lyrics_json(&self, output_path: &str) -> Result<usize, String> {
        let connection = self.read_connection();
        let mut stmt = connection
            .prepare(
                "SELECT fingerprint_sha256, title, artist, album, duration_seconds,
                        lyrics, lyrics_source
                 FROM tracks
                 WHERE lyrics IS NOT NULL AND TRIM(lyrics) != ''
                 ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, title COLLATE NOCASE",
            )
            .map_err(|e| format!("Failed to prepare lyrics export: {e}"))?;
        let tracks = stmt
            .query_map([], |row| {
                let fingerprint: Option<String> = row.get(0)?;
                Ok(LyricsTrackExportJson {
                    fingerprint_sha256: fingerprint.filter(|fp| !fp.is_empty()),
                    title: row.get(1)?,
                    artist: row.get(2)?,
                    album: row.get(3)?,
                    duration_seconds: row.get(4)?,
                    lyrics: row.get(5)?,
                    lyrics_source: row.get(6)?,
                    path: None,
                    id: None,
                })
            })
            .map_err(|e| format!("Failed to query lyrics: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read lyrics rows: {e}"))?;

        let count = tracks.len();
        let export = LyricsExportJson {
            format: "wave-lyrics".to_string(),
            version: 2,
            exported_at: now_timestamp(),
            tracks,
        };
        let json = serde_json::to_string_pretty(&export)
            .map_err(|e| format!("Failed to serialize lyrics JSON: {e}"))?;
        std::fs::write(output_path, json)
            .map_err(|e| format!("Failed to write lyrics file: {e}"))?;
        Ok(count)
    }

    /// Import lyrics from a Wave JSON backup into matching library tracks.
    ///
    /// Match order: fingerprint → artist/album/title (+ duration) → legacy path/id.
    pub fn import_lyrics_json(&self, json_path: &str) -> Result<(usize, usize, usize), String> {
        let content = std::fs::read_to_string(json_path)
            .map_err(|e| format!("Failed to read lyrics file: {e}"))?;
        let export: LyricsExportJson = serde_json::from_str(&content)
            .map_err(|e| format!("Failed to parse lyrics JSON: {e}"))?;
        if export.format != "wave-lyrics" {
            return Err(format!(
                "Unsupported lyrics format: {} (expected wave-lyrics)",
                export.format
            ));
        }
        if export.version != 1 && export.version != 2 {
            return Err(format!(
                "Unsupported lyrics export version: {} (expected 1 or 2)",
                export.version
            ));
        }
        if export.tracks.len() > 50_000 {
            return Err(format!(
                "Lyrics file has too many tracks ({}; max 50000)",
                export.tracks.len()
            ));
        }

        let mut imported = 0usize;
        let mut skipped = 0usize;
        let mut missing = 0usize;

        for entry in &export.tracks {
            let lyrics = entry.lyrics.trim();
            if lyrics.is_empty() {
                skipped += 1;
                continue;
            }
            let Some(track_id) = self.resolve_lyrics_import_track(entry)? else {
                missing += 1;
                continue;
            };
            let source = entry
                .lyrics_source
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("imported");
            self.set_track_lyrics(&track_id, lyrics, source)?;
            imported += 1;
        }

        Ok((imported, skipped, missing))
    }

    fn resolve_lyrics_import_track(
        &self,
        entry: &LyricsTrackExportJson,
    ) -> Result<Option<String>, String> {
        let connection = self.read_connection();

        if let Some(ref fp) = entry.fingerprint_sha256 {
            if !fp.is_empty() {
                if let Some(id) = connection
                    .query_row(
                        "SELECT id FROM tracks WHERE fingerprint_sha256 = ?1 LIMIT 1",
                        params![fp],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|e| format!("Failed to look up track by fingerprint: {e}"))?
                {
                    return Ok(Some(id));
                }
            }
        }

        if !entry.title.is_empty() && entry.title != "Unknown" {
            if let Some(duration) = entry.duration_seconds.filter(|d| d.is_finite() && *d > 0.0) {
                // Prefer a tag match whose duration is within ~2s (same hint LRCLib uses).
                if let Some(id) = connection
                    .query_row(
                        "SELECT id FROM tracks
                         WHERE lower(artist) = lower(?1)
                           AND lower(album) = lower(?2)
                           AND lower(title) = lower(?3)
                           AND duration_seconds IS NOT NULL
                           AND ABS(duration_seconds - ?4) <= 2.0
                         LIMIT 1",
                        params![entry.artist, entry.album, entry.title, duration],
                        |row| row.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|e| format!("Failed to look up track by tags+duration: {e}"))?
                {
                    return Ok(Some(id));
                }
            }
            if let Some(id) = connection
                .query_row(
                    "SELECT id FROM tracks
                     WHERE lower(artist) = lower(?1)
                       AND lower(album) = lower(?2)
                       AND lower(title) = lower(?3)
                     LIMIT 1",
                    params![entry.artist, entry.album, entry.title],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| format!("Failed to look up track by tags: {e}"))?
            {
                return Ok(Some(id));
            }
        }

        // Legacy wave-lyrics v1 backups may still carry path / id.
        if let Some(ref path) = entry.path {
            if !path.is_empty() {
                if let Some(id) = resolve_track_id_by_path(&connection, path)? {
                    return Ok(Some(id));
                }
            }
        }
        if let Some(ref id) = entry.id {
            if !id.is_empty() {
                let exists: Option<String> = connection
                    .query_row("SELECT id FROM tracks WHERE id = ?1", params![id], |row| {
                        row.get(0)
                    })
                    .optional()
                    .map_err(|e| format!("Failed to look up track by id: {e}"))?;
                if exists.is_some() {
                    return Ok(Some(id.clone()));
                }
            }
        }

        Ok(None)
    }

    // ── Listen stats / recommendations ────────────────────────────────────────

    /// Persist a finished listen session for a track path.
    pub fn record_listen(
        &self,
        path: &str,
        seconds: f64,
        completed: bool,
        skipped: bool,
        from_path: Option<&str>,
    ) -> Result<(), String> {
        if seconds < 1.0 && !completed && !skipped {
            return Ok(());
        }
        let connection = self.write_connection();
        let track_id = match resolve_track_id_by_path(&connection, path)? {
            Some(id) => id,
            None => return Ok(()),
        };
        let now = now_timestamp();
        let play_inc: i64 = if completed { 1 } else { 0 };
        let skip_inc: i64 = if skipped { 1 } else { 0 };
        let secs = seconds.max(0.0);

        connection
            .execute(
                "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(track_id) DO UPDATE SET
                   play_count = play_count + excluded.play_count,
                   skip_count = skip_count + excluded.skip_count,
                   listen_seconds = listen_seconds + excluded.listen_seconds,
                   last_played_at = excluded.last_played_at",
                params![track_id, play_inc, skip_inc, secs, now],
            )
            .map_err(|e| format!("Failed to update listen stats: {e}"))?;

        // Transitions are recorded when the *next* track starts (see touch), or
        // here when closing a session that knows its predecessor.
        if let Some(from) = from_path.filter(|p| !p.is_empty() && *p != path) {
            if let Some(from_id) = resolve_track_id_by_path(&connection, from)? {
                if from_id != track_id {
                    let kind = if skipped { "skip" } else { "complete" };
                    connection
                        .execute(
                            "INSERT INTO track_transitions (from_track_id, to_track_id, kind, count, last_at)
                             VALUES (?1, ?2, ?3, 1, ?4)
                             ON CONFLICT(from_track_id, to_track_id, kind) DO UPDATE SET
                               count = count + 1,
                               last_at = excluded.last_at",
                            params![from_id, track_id, kind, now],
                        )
                        .map_err(|e| format!("Failed to update track transition: {e}"))?;
                }
            }
        }
        Ok(())
    }

    /// Mark a track as recently played immediately when playback starts.
    /// Does not bump play_count / listen_seconds.
    pub fn touch_last_played(&self, path: &str) -> Result<(), String> {
        let connection = self.write_connection();
        let track_id = match resolve_track_id_by_path(&connection, path)? {
            Some(id) => id,
            None => return Ok(()),
        };
        let now = now_timestamp();
        connection
            .execute(
                "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                 VALUES (?1, 0, 0, 0, ?2)
                 ON CONFLICT(track_id) DO UPDATE SET
                   last_played_at = excluded.last_played_at",
                params![track_id, now],
            )
            .map_err(|e| format!("Failed to touch last played: {e}"))?;
        Ok(())
    }

    /// The saved waveform for `path`, unless the file has changed size or
    /// modified time since it was computed, or it came from an older analysis.
    pub fn get_waveform(&self, path: &str) -> Result<Option<Vec<u8>>, String> {
        let connection = self.read_connection();
        connection
            .query_row(
                "SELECT w.bins FROM waveforms w
                 JOIN tracks t ON t.id = w.track_id
                 WHERE t.path = ?1
                   AND w.file_size = t.file_size
                   AND w.modified_at = t.modified_at
                   AND w.version = ?2",
                params![path, WAVEFORM_VERSION],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to read waveform: {e}"))
    }

    /// Save the waveform for `path`, stamped with the track's current size and
    /// modified time. A path that is not a library track is ignored.
    pub fn save_waveform(&self, path: &str, bins: &[u8]) -> Result<(), String> {
        let connection = self.write_connection();
        connection
            .execute(
                "INSERT INTO waveforms (track_id, bins, file_size, modified_at, version)
                 SELECT id, ?2, file_size, modified_at, ?3 FROM tracks WHERE path = ?1
                 ON CONFLICT(track_id) DO UPDATE SET
                   bins = excluded.bins,
                   file_size = excluded.file_size,
                   modified_at = excluded.modified_at,
                   version = excluded.version",
                params![path, bins, WAVEFORM_VERSION],
            )
            .map_err(|e| format!("Failed to save waveform: {e}"))?;
        Ok(())
    }

    /// Top recently played tracks (by `last_played_at`).
    pub fn get_recently_played(&self, limit: u32) -> Result<Vec<Track>, String> {
        let limit = limit.clamp(1, 200) as i64;
        let connection = self.read_connection();
        let mut stmt = connection
            .prepare(&format!(
                "SELECT {TRACK_SELECT_COLUMNS}
                 FROM {TRACK_FROM}
                 INNER JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE ls.last_played_at > 0
                 ORDER BY ls.last_played_at DESC
                 LIMIT ?1"
            ))
            .map_err(|e| format!("Failed to prepare recently played query: {e}"))?;
        let tracks = stmt
            .query_map(params![limit], |row| row_to_track(row, &self.cover_root))
            .map_err(|e| format!("Failed to query recently played: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read recently played: {e}"))?;
        Ok(tracks)
    }

    /// Top most-played tracks (by play_count, then listen_seconds).
    pub fn get_most_played(&self, limit: u32) -> Result<Vec<Track>, String> {
        let limit = limit.clamp(1, 200) as i64;
        let connection = self.read_connection();
        let mut stmt = connection
            .prepare(&format!(
                "SELECT {TRACK_SELECT_COLUMNS}
                 FROM {TRACK_FROM}
                 INNER JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE ls.play_count > 0 OR ls.listen_seconds >= 30
                 ORDER BY ls.play_count DESC, ls.listen_seconds DESC, ls.last_played_at DESC
                 LIMIT ?1"
            ))
            .map_err(|e| format!("Failed to prepare most played query: {e}"))?;
        let tracks = stmt
            .query_map(params![limit], |row| row_to_track(row, &self.cover_root))
            .map_err(|e| format!("Failed to query most played: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read most played: {e}"))?;
        Ok(tracks)
    }

    /// Favorite song: highest play_count, then listen time.
    pub fn get_favorite_track(&self) -> Result<Option<Track>, String> {
        Ok(self.get_most_played(1)?.into_iter().next())
    }

    /// Favorite album by aggregated listen seconds across its tracks.
    pub fn get_favorite_album(&self) -> Result<Option<AlbumSummaryDto>, String> {
        let connection = self.read_connection();
        connection
            .query_row(
                &format!(
                    "SELECT
                        t.album,
                        COALESCE(NULLIF(t.album_artist, ''), t.artist) AS album_artist,
                        MIN(t.artist) AS artist,
                        COUNT(*) AS track_count,
                        MIN(t.year) AS year,
                        MIN(aa.thumb_path) AS cover_art_data_url,
                        MIN(COALESCE(aa.mime, t.cover_art_mime)) AS cover_art_mime,
                        MIN(t.path) AS cover_track_path
                     FROM {LOCAL_LIBRARY_TRACK_FROM}
                     INNER JOIN listen_stats ls ON ls.track_id = t.id
                     WHERE t.album IS NOT NULL AND TRIM(t.album) != ''
                       AND LOWER(TRIM(t.album)) NOT IN ('unknown album', 'unknown', 'untitled')
                     GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist)
                     ORDER BY SUM(ls.listen_seconds) DESC, SUM(ls.play_count) DESC
                     LIMIT 1"
                ),
                [],
                |row| row_to_album_summary(row, &self.cover_root),
            )
            .optional()
            .map_err(|e| format!("Failed to query favorite album: {e}"))
    }

    /// Favorite artist by aggregated listen seconds.
    pub fn get_favorite_artist(&self) -> Result<Option<ArtistSummaryDto>, String> {
        let connection = self.read_connection();
        connection
            .query_row(
                "SELECT
                    t.artist,
                    COUNT(*) AS track_count,
                    COUNT(DISTINCT t.album) AS album_count
                 FROM tracks t
                 INNER JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE t.artist IS NOT NULL AND TRIM(t.artist) != ''
                   AND LOWER(TRIM(t.artist)) NOT IN ('unknown artist', 'unknown', 'various', 'various artists')
                 GROUP BY t.artist
                 ORDER BY SUM(ls.listen_seconds) DESC, SUM(ls.play_count) DESC
                 LIMIT 1",
                [],
                row_to_artist_summary,
            )
            .optional()
            .map_err(|e| format!("Failed to query favorite artist: {e}"))
    }

    /// Compact listening overview for Settings.
    pub fn get_listening_stats(&self, limit: u32) -> Result<ListeningStatsDto, String> {
        let limit = limit.clamp(1, 20) as i64;
        let top_tracks = self.get_most_played(limit as u32)?;
        let connection = self.read_connection();

        let week_ago = now_timestamp() - 7 * 24 * 60 * 60;
        let (total_listen_seconds, total_plays, tracks_played, total_skips, played_this_week): (
            f64,
            i64,
            i64,
            i64,
            i64,
        ) = connection
            .query_row(
                "SELECT
                    COALESCE(SUM(listen_seconds), 0),
                    COALESCE(SUM(play_count), 0),
                    COUNT(*),
                    COALESCE(SUM(skip_count), 0),
                    COALESCE(SUM(last_played_at >= ?1), 0)
                 FROM listen_stats
                 WHERE last_played_at > 0 OR listen_seconds > 0 OR play_count > 0",
                params![week_ago],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .map_err(|e| format!("Failed to query listen totals: {e}"))?;
        let library_tracks: i64 = connection
            .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
            .map_err(|e| format!("Failed to count the library: {e}"))?;

        let mut artist_stmt = connection
            .prepare(
                "SELECT
                    t.artist AS name,
                    COALESCE(SUM(ls.listen_seconds), 0) AS listen_seconds,
                    COALESCE(SUM(ls.play_count), 0) AS play_count
                 FROM tracks t
                 INNER JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE t.artist IS NOT NULL AND TRIM(t.artist) != ''
                   AND LOWER(TRIM(t.artist)) NOT IN ('unknown artist', 'unknown', 'various', 'various artists')
                 GROUP BY t.artist
                 ORDER BY listen_seconds DESC, play_count DESC
                 LIMIT ?1",
            )
            .map_err(|e| format!("Failed to prepare top artists: {e}"))?;
        let top_artists = artist_stmt
            .query_map(params![limit], row_to_listen_rank)
            .map_err(|e| format!("Failed to query top artists: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read top artists: {e}"))?;

        let mut album_stmt = connection
            .prepare(
                "SELECT
                    t.album AS name,
                    COALESCE(SUM(ls.listen_seconds), 0) AS listen_seconds,
                    COALESCE(SUM(ls.play_count), 0) AS play_count
                 FROM tracks t
                 INNER JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE t.album IS NOT NULL AND TRIM(t.album) != ''
                   AND LOWER(TRIM(t.album)) NOT IN ('unknown album', 'unknown', 'untitled')
                 GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist)
                 ORDER BY listen_seconds DESC, play_count DESC
                 LIMIT ?1",
            )
            .map_err(|e| format!("Failed to prepare top albums: {e}"))?;
        let top_albums = album_stmt
            .query_map(params![limit], row_to_listen_rank)
            .map_err(|e| format!("Failed to query top albums: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read top albums: {e}"))?;

        let mut genre_stmt = connection
            .prepare(
                "SELECT
                    TRIM(t.genre) AS name,
                    COALESCE(SUM(ls.listen_seconds), 0) AS listen_seconds,
                    COALESCE(SUM(ls.play_count), 0) AS play_count
                 FROM tracks t
                 INNER JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE t.genre IS NOT NULL AND TRIM(t.genre) != ''
                   AND LOWER(TRIM(t.genre)) NOT IN ('unknown', 'unknown genre')
                 GROUP BY LOWER(TRIM(t.genre))
                 ORDER BY listen_seconds DESC, play_count DESC
                 LIMIT ?1",
            )
            .map_err(|e| format!("Failed to prepare top genres: {e}"))?;
        let top_genres = genre_stmt
            .query_map(params![limit], row_to_listen_rank)
            .map_err(|e| format!("Failed to query top genres: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read top genres: {e}"))?;

        Ok(ListeningStatsDto {
            total_listen_seconds,
            total_plays,
            tracks_played,
            top_tracks,
            top_artists,
            top_albums,
            top_genres,
            total_skips,
            library_tracks,
            played_this_week,
        })
    }

    /// Build Home suggestions using listen history and track-to-track edges.
    pub fn get_home_suggestions(
        &self,
        seed_path: Option<&str>,
    ) -> Result<HomeSuggestionsDto, String> {
        let favorite_track = self.get_favorite_track()?;
        let favorite_album = self.get_favorite_album()?;
        let favorite_artist = self.get_favorite_artist()?;
        let recent = self.get_recently_played(40)?;
        let most = self.get_most_played(40)?;
        let curated = !recent.is_empty() || !most.is_empty();

        let connection = self.read_connection();
        let mut candidates: Vec<Track> = Vec::new();
        let mut seen = std::collections::HashSet::<String>::new();

        let push_track = |track: Track,
                          candidates: &mut Vec<Track>,
                          seen: &mut std::collections::HashSet<String>| {
            if seen.insert(track.path.clone()) {
                candidates.push(track);
            }
        };

        // Transition neighbors from seed / current / favorite.
        let seed_ids: Vec<String> = {
            let mut ids = Vec::new();
            for path in seed_path
                .into_iter()
                .chain(favorite_track.as_ref().map(|t| t.path.as_str()))
                .chain(recent.first().map(|t| t.path.as_str()))
            {
                if let Ok(Some(id)) = resolve_track_id_by_path(&connection, path) {
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
            }
            ids
        };

        for seed_id in &seed_ids {
            let mut stmt = connection
                .prepare(&format!(
                    "SELECT {TRACK_SELECT_COLUMNS}
                     FROM {TRACK_FROM}
                     INNER JOIN track_transitions tr ON tr.to_track_id = t.id
                     WHERE tr.from_track_id = ?1 AND tr.kind = 'complete'
                     ORDER BY tr.count DESC, tr.last_at DESC
                     LIMIT 24"
                ))
                .map_err(|e| format!("Failed to prepare transition query: {e}"))?;
            let rows = stmt
                .query_map(params![seed_id], |row| row_to_track(row, &self.cover_root))
                .map_err(|e| format!("Failed to query transitions: {e}"))?;
            for row in rows {
                push_track(
                    row.map_err(|e| format!("Failed to read transition: {e}"))?,
                    &mut candidates,
                    &mut seen,
                );
            }
        }
        drop(connection);

        for track in most.iter().chain(recent.iter()) {
            push_track(track.clone(), &mut candidates, &mut seen);
        }

        // Same-artist / same-album enrichment from top listens.
        if let Some(fav) = favorite_track.as_ref() {
            if !fav.artist.trim().is_empty() {
                for track in self.get_tracks_by_artist(&fav.artist)?.into_iter().take(20) {
                    push_track(track, &mut candidates, &mut seen);
                }
            }
            if !fav.album.trim().is_empty() {
                let aa = fav
                    .album_artist
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .or(Some(fav.artist.as_str()));
                for track in self
                    .get_tracks_by_album(&fav.album, aa)?
                    .into_iter()
                    .take(16)
                {
                    push_track(track, &mut candidates, &mut seen);
                }
            }
        }

        // Same-genre enrichment: local diversification, no network. Other
        // artists you own that share your favorite track's genre tag.
        if let Some(fav) = favorite_track.as_ref() {
            if let Some(genre) = fav
                .genre
                .as_deref()
                .map(str::trim)
                .filter(|g| !g.is_empty())
            {
                let connection = self.read_connection();
                let mut stmt = connection
                    .prepare(&format!(
                        "SELECT {TRACK_SELECT_COLUMNS}
                         FROM {LOCAL_LIBRARY_TRACK_FROM}
                         WHERE LOWER(TRIM(t.genre)) = LOWER(TRIM(?1))
                           AND LOWER(TRIM(t.artist)) != LOWER(TRIM(?2))
                         LIMIT 16"
                    ))
                    .map_err(|e| format!("Failed to prepare genre affinity query: {e}"))?;
                let rows = stmt
                    .query_map(params![genre, fav.artist], |row| {
                        row_to_track(row, &self.cover_root)
                    })
                    .map_err(|e| format!("Failed to query genre affinity: {e}"))?;
                for row in rows {
                    push_track(
                        row.map_err(|e| format!("Failed to read genre affinity track: {e}"))?,
                        &mut candidates,
                        &mut seen,
                    );
                }
            }
        }

        // Similar-artist enrichment from cached enrichment data (see
        // `enrichment.rs`): owned tracks by artists similar to your top
        // artists become candidates; non-owned similar artists become
        // "you might also like" discovery hints. Both are best-effort: the
        // table is empty until a background job populates it, so a cold
        // cache yields nothing here.
        let seed_artists = diversity_seed_artists_from(favorite_artist.as_ref(), &recent);
        // Discovery hints collected per seed artist, merged round-robin below
        // so one heavily-cached seed can't crowd out the others.
        let mut discovery_by_seed: Vec<Vec<DiscoveryArtistDto>> = Vec::new();
        let mut discovery_seen = std::collections::HashSet::<String>::new();
        {
            let connection = self.read_connection();
            let mut similar_stmt = connection
                .prepare(
                    "SELECT similar_name, cover_release_group_mbid FROM artist_similar
                     WHERE artist_key = ?1
                     ORDER BY score DESC
                     LIMIT 8",
                )
                .map_err(|e| format!("Failed to prepare similar-artist query: {e}"))?;
            let mut owned_stmt = connection
                .prepare(&format!(
                    "SELECT {TRACK_SELECT_COLUMNS}
                     FROM {LOCAL_LIBRARY_TRACK_FROM}
                     WHERE LOWER(TRIM(t.artist)) = LOWER(TRIM(?1))
                     LIMIT 3"
                ))
                .map_err(|e| format!("Failed to prepare owned-similar-artist query: {e}"))?;

            for seed in &seed_artists {
                let key = normalize_artist_key(seed);
                let similar_rows: Vec<(String, Option<String>)> = similar_stmt
                    .query_map(params![key], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
                    })
                    .map_err(|e| format!("Failed to query similar artists: {e}"))?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|e| format!("Failed to read similar artists: {e}"))?;

                let mut this_seed_discovery = Vec::new();
                for (similar_name, cover_release_group_mbid) in similar_rows {
                    let owned: Vec<Track> = owned_stmt
                        .query_map(params![similar_name], |row| {
                            row_to_track(row, &self.cover_root)
                        })
                        .map_err(|e| format!("Failed to query owned similar artist: {e}"))?
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(|e| format!("Failed to read owned similar artist: {e}"))?;

                    if owned.is_empty() {
                        if discovery_seen.insert(normalize_artist_key(&similar_name)) {
                            this_seed_discovery.push(DiscoveryArtistDto {
                                name: similar_name,
                                similar_to: seed.clone(),
                                cover_url: cover_release_group_mbid
                                    .as_deref()
                                    .map(crate::enrichment::cover_art_url),
                            });
                        }
                    } else {
                        for track in owned {
                            push_track(track, &mut candidates, &mut seen);
                        }
                    }
                }
                discovery_by_seed.push(this_seed_discovery);
            }
        }

        // Merge round-robin (one from each seed, then a second from each,
        // …) so a seed with many cached similar artists can't crowd out the
        // others before they get a turn.
        let mut discovery: Vec<DiscoveryArtistDto> = Vec::new();
        let max_per_seed = discovery_by_seed.iter().map(Vec::len).max().unwrap_or(0);
        'merge: for round in 0..max_per_seed {
            for seed_discovery in &discovery_by_seed {
                if let Some(entry) = seed_discovery.get(round) {
                    discovery.push(entry.clone());
                    if discovery.len() >= 8 {
                        break 'merge;
                    }
                }
            }
        }

        // Cold-start / fill from library.
        if candidates.len() < 40 {
            let connection = self.read_connection();
            let mut stmt = connection
                .prepare(&format!(
                    "SELECT {TRACK_SELECT_COLUMNS}
                     FROM {LOCAL_LIBRARY_TRACK_FROM}
                     ORDER BY t.indexed_at DESC
                     LIMIT 200"
                ))
                .map_err(|e| format!("Failed to prepare library fill: {e}"))?;
            let rows = stmt
                .query_map([], |row| row_to_track(row, &self.cover_root))
                .map_err(|e| format!("Failed to fill suggestions: {e}"))?;
            for row in rows {
                push_track(
                    row.map_err(|e| format!("Failed to read fill track: {e}"))?,
                    &mut candidates,
                    &mut seen,
                );
                if candidates.len() >= 120 {
                    break;
                }
            }
        }

        shuffle_tracks(&mut candidates);
        let candidates = cap_tracks_per_artist(candidates, MAX_TRACKS_PER_ARTIST_IN_SUGGESTIONS);

        let featured = candidates
            .first()
            .cloned()
            .or_else(|| favorite_track.clone());
        let mix: Vec<Track> = candidates.iter().skip(1).take(8).cloned().collect();
        let more: Vec<Track> = candidates
            .iter()
            .skip(1 + mix.len())
            .take(10)
            .cloned()
            .collect();

        let albums = self.suggest_albums(8, favorite_album.as_ref())?;

        Ok(HomeSuggestionsDto {
            featured,
            mix,
            more,
            albums,
            favorite_track,
            favorite_album,
            favorite_artist,
            curated,
            discovery,
        })
    }

    /// Artists whose taste should seed genre/similar-artist diversity right
    /// now. Same selection [`get_home_suggestions`] uses internally.
    /// Exposed so the background enrichment job can decide what to fetch
    /// without duplicating the query.
    pub fn diversity_seed_artists(&self) -> Result<Vec<String>, String> {
        let favorite_artist = self.get_favorite_artist()?;
        let recent = self.get_recently_played(40)?;
        Ok(diversity_seed_artists_from(
            favorite_artist.as_ref(),
            &recent,
        ))
    }

    /// Which of `artist_names` have no cached enrichment (see
    /// `artist_enrichment`), whose cache is older than
    /// [`ARTIST_ENRICHMENT_TTL_SECS`], or whose cache predates
    /// [`ARTIST_ENRICHMENT_PROFILE_VERSION`], so a new field (e.g. cover art)
    /// doesn't sit unused behind a month-old TTL. Used to decide what a
    /// background enrichment pass should fetch next. DB-only; never touches
    /// the network itself.
    pub fn artists_needing_enrichment(
        &self,
        artist_names: &[String],
    ) -> Result<Vec<String>, String> {
        let connection = self.read_connection();
        let now = now_timestamp();
        let mut needing = Vec::new();
        for name in artist_names {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                continue;
            }
            let key = normalize_artist_key(trimmed);
            let cached: Option<(i64, i64)> = connection
                .query_row(
                    "SELECT fetched_at, profile_version FROM artist_enrichment WHERE artist_key = ?1",
                    params![key],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| format!("Failed to check artist enrichment cache: {e}"))?;
            let stale = match cached {
                Some((fetched_at, profile_version)) => {
                    now - fetched_at > ARTIST_ENRICHMENT_TTL_SECS
                        || profile_version < ARTIST_ENRICHMENT_PROFILE_VERSION
                }
                None => true,
            };
            if stale {
                needing.push(trimmed.to_string());
            }
        }
        Ok(needing)
    }

    /// Persist a background enrichment result for one artist. Replaces the
    /// artist's similar-artist set (rather than accumulating it) so a stale
    /// similarity from an old model doesn't linger forever.
    pub fn save_artist_enrichment(
        &self,
        artist_name: &str,
        mbid: Option<&str>,
        tags: &[String],
        similar: &[crate::enrichment::SimilarArtistEntry],
        status: &str,
    ) -> Result<(), String> {
        let key = normalize_artist_key(artist_name);
        let now = now_timestamp();
        let tags_joined = if tags.is_empty() {
            None
        } else {
            Some(tags.join(", "))
        };

        let mut connection = self.lock_connection()?;
        let tx = connection
            .transaction()
            .map_err(|e| format!("Failed to begin enrichment transaction: {e}"))?;

        tx.execute(
            "INSERT INTO artist_enrichment (artist_key, artist_name, mbid, tags, status, fetched_at, profile_version)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(artist_key) DO UPDATE SET
               artist_name = excluded.artist_name,
               mbid = excluded.mbid,
               tags = excluded.tags,
               status = excluded.status,
               fetched_at = excluded.fetched_at,
               profile_version = excluded.profile_version",
            params![key, artist_name, mbid, tags_joined, status, now, ARTIST_ENRICHMENT_PROFILE_VERSION],
        )
        .map_err(|e| format!("Failed to save artist enrichment: {e}"))?;

        tx.execute(
            "DELETE FROM artist_similar WHERE artist_key = ?1",
            params![key],
        )
        .map_err(|e| format!("Failed to clear stale similar artists: {e}"))?;
        for entry in similar {
            tx.execute(
                "INSERT INTO artist_similar (artist_key, similar_name, similar_mbid, cover_release_group_mbid, score, fetched_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![key, entry.name, entry.mbid, entry.cover_release_group_mbid, entry.score, now],
            )
            .map_err(|e| format!("Failed to save similar artist: {e}"))?;
        }

        tx.commit()
            .map_err(|e| format!("Failed to commit artist enrichment: {e}"))?;
        Ok(())
    }

    fn suggest_albums(
        &self,
        limit: usize,
        favorite: Option<&AlbumSummaryDto>,
    ) -> Result<Vec<AlbumSummaryDto>, String> {
        let connection = self.read_connection();
        let mut stmt = connection
            .prepare(&format!(
                "SELECT
                    t.album,
                    COALESCE(NULLIF(t.album_artist, ''), t.artist) AS album_artist,
                    MIN(t.artist) AS artist,
                    COUNT(*) AS track_count,
                    MIN(t.year) AS year,
                    MIN(aa.thumb_path) AS cover_art_data_url,
                    MIN(COALESCE(aa.mime, t.cover_art_mime)) AS cover_art_mime,
                    MIN(t.path) AS cover_track_path,
                    COALESCE(SUM(ls.listen_seconds), 0) AS listen_score
                 FROM {LOCAL_LIBRARY_TRACK_FROM}
                 LEFT JOIN listen_stats ls ON ls.track_id = t.id
                 WHERE t.album IS NOT NULL AND TRIM(t.album) != ''
                 GROUP BY t.album, COALESCE(NULLIF(t.album_artist, ''), t.artist)
                 ORDER BY listen_score DESC, track_count DESC
                 LIMIT 40"
            ))
            .map_err(|e| format!("Failed to prepare album suggestions: {e}"))?;

        let mut albums = stmt
            .query_map([], |row| {
                let summary = row_to_album_summary(row, &self.cover_root)?;
                let score: f64 = row.get(8)?;
                Ok((summary, score))
            })
            .map_err(|e| format!("Failed to query album suggestions: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read album suggestions: {e}"))?;

        // Light shuffle among the top tier so refresh still feels alive.
        let top_tier: Vec<_> = albums
            .iter()
            .filter(|(_, score)| *score > 0.0)
            .cloned()
            .collect();
        let rest: Vec<_> = albums
            .iter()
            .filter(|(_, score)| *score <= 0.0)
            .cloned()
            .collect();
        let mut ranked = top_tier;
        shuffle_pairs(&mut ranked);
        let mut cold = rest;
        shuffle_pairs(&mut cold);
        ranked.extend(cold);
        albums = ranked;

        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::<String>::new();
        if let Some(fav) = favorite {
            let key = format!(
                "{}::{}",
                fav.name,
                fav.album_artist.clone().unwrap_or_default()
            );
            seen.insert(key);
            out.push(fav.clone());
        }
        for (album, _) in albums {
            let key = format!(
                "{}::{}",
                album.name,
                album.album_artist.clone().unwrap_or_default()
            );
            if seen.insert(key) {
                out.push(album);
            }
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
    }
}

/// Case/whitespace-insensitive key used to match an artist name against
/// cached enrichment rows and against other tracks in the library.
fn normalize_artist_key(artist_name: &str) -> String {
    artist_name.trim().to_lowercase()
}

/// Keep at most `cap` tracks per artist (case-insensitive), preserving the
/// input order. Used right after shuffling the Home suggestion candidates so
/// one heavily-played artist can't fill every slot.
fn cap_tracks_per_artist(tracks: Vec<Track>, cap: usize) -> Vec<Track> {
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    tracks
        .into_iter()
        .filter(|track| {
            let key = normalize_artist_key(&track.artist);
            let count = counts.entry(key).or_insert(0);
            *count += 1;
            *count <= cap
        })
        .collect()
}

/// Same as [`pick_diversity_seed_artists`] but takes the already-resolved
/// favorite artist summary, for callers that fetched it anyway.
fn diversity_seed_artists_from(
    favorite_artist: Option<&ArtistSummaryDto>,
    recent: &[Track],
) -> Vec<String> {
    pick_diversity_seed_artists(
        favorite_artist.map(|a| a.name.as_str()),
        recent,
        DIVERSITY_SEED_ARTIST_LIMIT,
    )
}

/// Pick the artists whose taste should seed genre/similar-artist diversity:
/// your favorite artist first, then distinct artists from recently played
/// tracks, most recent first. Case-insensitively deduplicated.
fn pick_diversity_seed_artists(
    favorite_artist: Option<&str>,
    recent: &[Track],
    limit: usize,
) -> Vec<String> {
    let mut seeds = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for name in favorite_artist
        .into_iter()
        .chain(recent.iter().map(|t| t.artist.as_str()))
    {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(normalize_artist_key(trimmed)) {
            seeds.push(trimmed.to_string());
            if seeds.len() >= limit {
                break;
            }
        }
    }
    seeds
}

fn shuffle_tracks(items: &mut [Track]) {
    let mut seed =
        now_timestamp() as u64 ^ (items.len() as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    for i in (1..items.len()).rev() {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let j = (seed as usize) % (i + 1);
        items.swap(i, j);
    }
}

fn shuffle_pairs<T: Clone>(items: &mut [(T, f64)]) {
    let mut seed = now_timestamp() as u64 ^ (items.len() as u64);
    for i in (1..items.len()).rev() {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let j = (seed as usize) % (i + 1);
        items.swap(i, j);
    }
}

pub(crate) fn row_to_track(row: &rusqlite::Row<'_>, cover_root: &Path) -> rusqlite::Result<Track> {
    let thumb_rel: Option<String> = row.get(18)?;
    let album_art_id: Option<String> = row.get(28)?;
    let cover_art_data_url =
        resolve_cover_display_path(cover_root, thumb_rel.as_deref(), album_art_id.as_deref());
    Ok(Track {
        id: row.get(0)?,
        path: row.get(1)?,
        name: row.get(2)?,
        title: row.get(3)?,
        artist: row.get(4)?,
        album: row.get(5)?,
        album_artist: row.get(6)?,
        genre: row.get(7)?,
        year: row.get(8)?,
        track_number: row.get(9)?,
        disc_number: row.get(10)?,
        format: row.get(11)?,
        duration_seconds: row.get(12)?,
        sample_rate: row.get(13)?,
        channels: row.get(14)?,
        bit_depth: row.get(15)?,
        lyrics: row.get(16)?,
        lyrics_source: row.get(17)?,
        has_synced_lyrics: row.get(31)?,
        cover_art_data_url,
        cover_art_mime: row.get(19)?,
        cover_art_source: row.get(20)?,
        fingerprint_sha256: row.get(21)?,
        acoustid_fingerprint: row.get(22)?,
        musicbrainz_recording_id: row.get(23)?,
        file_size: row.get(24)?,
        modified_at: row.get(25)?,
        indexed_at: row.get(26)?,
        is_saf_uri: row.get(27)?,
        album_art_id,
        source_provider: row.get(29)?,
        source_state: row.get(30)?,
        remote_source_id: row.get(32)?,
        cache_state: row.get(33)?,
        remote_missing: row.get(34)?,
    })
}

fn resolve_cover_display_path(
    cover_root: &Path,
    thumb_rel: Option<&str>,
    album_art_id: Option<&str>,
) -> Option<String> {
    if let Some(rel) = thumb_rel.filter(|s| !s.is_empty()) {
        let abs = if Path::new(rel).is_absolute() {
            PathBuf::from(rel)
        } else {
            cover_root.join(rel)
        };
        if abs.is_file() {
            return Some(abs.to_string_lossy().into_owned());
        }
    }
    if let Some(id) = album_art_id.filter(|s| !s.is_empty()) {
        let abs = cover_root.join("thumbs").join(format!("{id}.jpg"));
        if abs.is_file() {
            return Some(abs.to_string_lossy().into_owned());
        }
    }
    None
}

fn row_to_playlist(row: &rusqlite::Row<'_>) -> rusqlite::Result<PlaylistInfo> {
    Ok(PlaylistInfo {
        id: row.get(0)?,
        profile_id: row.get(1)?,
        name: row.get(2)?,
        track_count: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        sync_folder: row.get(6)?,
        peer_source_id: row.get(7)?,
    })
}

fn row_to_album_summary(
    row: &rusqlite::Row<'_>,
    cover_root: &Path,
) -> rusqlite::Result<AlbumSummaryDto> {
    let thumb_rel: Option<String> = row.get(5)?;
    Ok(AlbumSummaryDto {
        name: row.get(0)?,
        album_artist: row.get(1)?,
        artist: row.get(2)?,
        track_count: row.get(3)?,
        year: row.get(4)?,
        cover_art_data_url: resolve_cover_display_path(cover_root, thumb_rel.as_deref(), None),
        cover_art_mime: row.get(6)?,
        cover_track_path: row.get(7)?,
    })
}

fn row_to_artist_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<ArtistSummaryDto> {
    Ok(ArtistSummaryDto {
        name: row.get(0)?,
        track_count: row.get(1)?,
        album_count: row.get(2)?,
    })
}

fn row_to_listen_rank(row: &rusqlite::Row<'_>) -> rusqlite::Result<ListenRankDto> {
    Ok(ListenRankDto {
        name: row.get(0)?,
        listen_seconds: row.get(1)?,
        play_count: row.get(2)?,
    })
}

/// A trait that abstracts over `Connection` and `Transaction` so that our
/// helpers can be called in both contexts without duplicating code.
pub(crate) trait Queryable {
    fn exec<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize>;
    fn query_opt<T, P, F>(&self, sql: &str, params: P, f: F) -> rusqlite::Result<Option<T>>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>;
    fn query_vec<T, F>(&self, sql: &str, f: F) -> rusqlite::Result<Vec<T>>
    where
        F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>;
}

impl Queryable for Connection {
    fn exec<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize> {
        self.execute(sql, params)
    }
    fn query_opt<T, P, F>(&self, sql: &str, params: P, f: F) -> rusqlite::Result<Option<T>>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        self.query_row(sql, params, f).optional()
    }
    fn query_vec<T, F>(&self, sql: &str, f: F) -> rusqlite::Result<Vec<T>>
    where
        F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        let mut statement = self.prepare(sql)?;
        let rows = statement.query_map([], f)?;
        rows.collect()
    }
}

impl Queryable for Transaction<'_> {
    fn exec<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize> {
        self.execute(sql, params)
    }
    fn query_opt<T, P, F>(&self, sql: &str, params: P, f: F) -> rusqlite::Result<Option<T>>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        self.query_row(sql, params, f).optional()
    }
    fn query_vec<T, F>(&self, sql: &str, f: F) -> rusqlite::Result<Vec<T>>
    where
        F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        let mut statement = self.prepare(sql)?;
        let rows = statement.query_map([], f)?;
        rows.collect()
    }
}

impl Queryable for RwLockWriteGuard<'_, Connection> {
    fn exec<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize> {
        self.execute(sql, params)
    }
    fn query_opt<T, P, F>(&self, sql: &str, params: P, f: F) -> rusqlite::Result<Option<T>>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        self.query_row(sql, params, f).optional()
    }
    fn query_vec<T, F>(&self, sql: &str, f: F) -> rusqlite::Result<Vec<T>>
    where
        F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        let mut statement = self.prepare(sql)?;
        let rows = statement.query_map([], f)?;
        rows.collect()
    }
}

impl Queryable for RwLockReadGuard<'_, Connection> {
    fn exec<P: rusqlite::Params>(&self, sql: &str, params: P) -> rusqlite::Result<usize> {
        self.execute(sql, params)
    }
    fn query_opt<T, P, F>(&self, sql: &str, params: P, f: F) -> rusqlite::Result<Option<T>>
    where
        P: rusqlite::Params,
        F: FnOnce(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        self.query_row(sql, params, f).optional()
    }
    fn query_vec<T, F>(&self, sql: &str, f: F) -> rusqlite::Result<Vec<T>>
    where
        F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
    {
        let mut statement = self.prepare(sql)?;
        let rows = statement.query_map([], f)?;
        rows.collect()
    }
}

fn ensure_profile_with_connection(
    conn: &impl Queryable,
    id: &str,
    name: &str,
) -> Result<String, String> {
    let now = now_timestamp();
    conn.exec(
        "INSERT INTO profiles (id, name, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at",
        params![id, name, now],
    )
    .map_err(|error| format!("Failed to ensure profile: {error}"))?;
    Ok(id.to_string())
}

fn ensure_playlist_with_connection(
    conn: &impl Queryable,
    profile_id: &str,
    name: &str,
) -> Result<String, String> {
    if let Some(id) = conn
        .query_opt(
            "SELECT id FROM playlists WHERE profile_id = ?1 AND name = ?2",
            params![profile_id, name],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| format!("Failed to find playlist: {error}"))?
    {
        return Ok(id);
    }

    let now = now_timestamp();
    let id = Uuid::new_v4().to_string();
    conn.exec(
        "INSERT INTO playlists (id, profile_id, name, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?4)",
        params![id, profile_id, name, now],
    )
    .map_err(|error| format!("Failed to create playlist: {error}"))?;
    Ok(id)
}

fn lookup_track_id(conn: &impl Queryable, path: &str) -> Result<String, String> {
    conn.query_opt(
        "SELECT id FROM tracks WHERE path = ?1",
        params![path],
        |row| row.get(0),
    )
    .map_err(|error| format!("Failed to look up track id: {error}"))?
    .ok_or_else(|| format!("Track not found in library: {path}"))
}

/// Resolve a track id from a stored or scanned path (exact, then normalized).
fn resolve_track_id_by_path(conn: &impl Queryable, path: &str) -> Result<Option<String>, String> {
    if let Some(id) = conn
        .query_opt(
            "SELECT id FROM tracks WHERE path = ?1",
            params![path],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to look up track by path: {e}"))?
    {
        return Ok(Some(id));
    }

    let canon = normalize_path_key(path);
    if canon != path {
        if let Some(id) = conn
            .query_opt(
                "SELECT id FROM tracks WHERE path = ?1",
                params![canon],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to look up track by canonical path: {e}"))?
        {
            return Ok(Some(id));
        }
    }

    let rows = conn
        .query_vec("SELECT id, path FROM tracks", |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| format!("Failed to scan tracks for path match: {e}"))?;
    for (id, stored) in rows {
        if normalize_path_key(&stored) == canon {
            return Ok(Some(id));
        }
    }
    Ok(None)
}

/// Definition of the `library_tracks` view, exactly as SQLite stores it.
const LIBRARY_TRACKS_VIEW_SQL: &str = "CREATE VIEW library_tracks AS \
     SELECT * FROM tracks WHERE source_state IS NULL OR source_state = 'downloaded' \
     OR (source_state = 'remote' AND remote_visible = 1)";

/// Create or update the `library_tracks` view, but only when it is missing or
/// out of date. Every process that opens the library runs this, and the CLI is
/// often started several times at once: dropping and recreating the view
/// unconditionally let two of them interleave and fail with "already exists",
/// and left a window in which other readers found no view at all.
fn ensure_library_tracks_view(connection: &Connection) -> rusqlite::Result<()> {
    let current = || {
        connection
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'library_tracks'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
    };
    if current()?.as_deref() == Some(LIBRARY_TRACKS_VIEW_SQL) {
        return Ok(());
    }
    // Check again under the write lock: another process may have just done it.
    connection.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| {
        if current()?.as_deref() != Some(LIBRARY_TRACKS_VIEW_SQL) {
            connection.execute_batch("DROP VIEW IF EXISTS library_tracks")?;
            connection.execute_batch(LIBRARY_TRACKS_VIEW_SQL)?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => connection.execute_batch("COMMIT"),
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// Definition of the `local_library_tracks` view, exactly as SQLite stores it.
/// Includes visible server catalogs. A row that still lives on a paired Wave stays out of
/// local artist/album browsing even while it is visible in the library list.
const LOCAL_LIBRARY_TRACKS_VIEW_SQL: &str = "CREATE VIEW local_library_tracks AS \
     SELECT * FROM library_tracks WHERE source_state IS NOT 'remote' OR source_provider IS NOT 'wave'";

/// Same guarded create/recreate as [`ensure_library_tracks_view`].
fn ensure_local_library_tracks_view(connection: &Connection) -> rusqlite::Result<()> {
    let current = || {
        connection
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'local_library_tracks'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
    };
    if current()?.as_deref() == Some(LOCAL_LIBRARY_TRACKS_VIEW_SQL) {
        return Ok(());
    }
    connection.execute_batch("BEGIN IMMEDIATE")?;
    let result = (|| {
        if current()?.as_deref() != Some(LOCAL_LIBRARY_TRACKS_VIEW_SQL) {
            connection.execute_batch("DROP VIEW IF EXISTS local_library_tracks")?;
            connection.execute_batch(LOCAL_LIBRARY_TRACKS_VIEW_SQL)?;
        }
        Ok(())
    })();
    match result {
        Ok(()) => connection.execute_batch("COMMIT"),
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

/// What makes two local rows the same song for `deduplicate_tracks`: artist,
/// album and title, compared the way SQLite's `lower()` does.
///
/// An album that is just the name of the folder the file sits in was most
/// likely guessed from that folder because the file has no tags, so the
/// folder itself joins the key. Otherwise untagged `01.mp3` files in two
/// unrelated `CD1` folders would read as one song, and one of them would be
/// deleted.
type DedupeKey = (String, String, String, Option<String>);

fn dedupe_key(path: &str, artist: &str, album: &str, title: &str) -> DedupeKey {
    // A content URI's folders are inside its encoded document id.
    let path = crate::metadata::content_uri_display_path(path)
        .unwrap_or_else(|| path.to_string())
        .replace('\\', "/");
    let folder_scope = path.rsplit_once('/').and_then(|(dir, _)| {
        let folder = dir.rsplit('/').next().unwrap_or(dir);
        folder
            .eq_ignore_ascii_case(album.trim())
            .then(|| dir.to_ascii_lowercase())
    });
    (
        artist.to_ascii_lowercase(),
        album.to_ascii_lowercase(),
        title.to_ascii_lowercase(),
        folder_scope,
    )
}

/// The local row `deduplicate_tracks` would keep in place of `track`, as its
/// id and path. Uses the same key so an import agrees with what the library
/// will hold after the next startup.
fn tag_duplicate_of(conn: &Connection, track: &Track) -> Result<Option<(String, String)>, String> {
    let title = track.title.trim();
    if title.is_empty() || title.eq_ignore_ascii_case("unknown") {
        return Ok(None);
    }
    let key = dedupe_key(&track.path, &track.artist, &track.album, &track.title);
    let mut statement = conn
        .prepare(
            "SELECT id, path, artist, album, title FROM tracks
             WHERE source_provider IS NULL
               AND lower(artist) = lower(?1)
               AND lower(album) = lower(?2)
               AND lower(title) = lower(?3)
             ORDER BY indexed_at ASC, id ASC",
        )
        .map_err(|e| format!("Failed to look up duplicate track: {e}"))?;
    let rows = statement
        .query_map(params![track.artist, track.album, track.title], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(|e| format!("Failed to look up duplicate track: {e}"))?;
    for row in rows {
        let (id, path, artist, album, title) =
            row.map_err(|e| format!("Failed to read duplicate track: {e}"))?;
        if dedupe_key(&path, &artist, &album, &title) == key {
            return Ok(Some((id, path)));
        }
    }
    Ok(None)
}

/// Store `track`, unless it is a new path that duplicates an existing row by
/// tags. The startup dedupe would delete such a row, and its playlist entries
/// with it, so the existing row is used in its place.
fn upsert_or_reuse_duplicate(conn: &Connection, track: &Track) -> Result<String, String> {
    let known_path = conn
        .query_opt(
            "SELECT 1 FROM tracks WHERE path = ?1",
            params![track.path],
            |_| Ok(()),
        )
        .map_err(|e| format!("Failed to look up track: {e}"))?
        .is_some();
    if !known_path {
        if let Some((id, _)) = tag_duplicate_of(conn, track)? {
            return Ok(id);
        }
    }
    upsert_track(conn, track)
}

/// Find an existing library row for this file: path → fingerprint → tags.
fn find_existing_track_id(conn: &Connection, track: &Track) -> Result<Option<String>, String> {
    if let Some(id) = resolve_track_id_by_path(conn, &track.path)? {
        return Ok(Some(id));
    }

    if let Some(ref fp) = track.fingerprint_sha256 {
        if !fp.is_empty() {
            if let Some(id) = conn
                .query_opt(
                    "SELECT id FROM tracks WHERE fingerprint_sha256 = ?1 LIMIT 1",
                    params![fp],
                    |row| row.get(0),
                )
                .map_err(|e| format!("Failed to look up track by fingerprint: {e}"))?
            {
                return Ok(Some(id));
            }
        }
    }

    // Tag match, by the same rule as the startup dedupe.
    Ok(tag_duplicate_of(conn, track)?.map(|(id, _)| id))
}

/// Upsert for sync: reuse fingerprint/tag matches and rewrite `path` to the
/// canonical scanned location so later syncs stop seeing false "new" files.
///
/// `gone` holds the path keys this sync is removing. A match by fingerprint
/// or tags is a different file with the same song in it. It only takes over
/// the row when the row's own file is gone (moved or renamed); while that
/// file is still there the copy just links to the row. Rewriting it anyway
/// handed the row back and forth between the two files on every sync, and
/// anything still holding the other path (the queue, a saved session) lost
/// its track.
fn upsert_track_deduped(
    conn: &Connection,
    track: &Track,
    gone: &std::collections::HashSet<String>,
) -> Result<String, String> {
    let mut track = track.clone();
    track.path = normalize_path_key(&track.path);

    if let Some(existing_id) = find_existing_track_id(conn, &track)? {
        // Point the existing row at the canonical path (ignore unique conflict
        // if another row already owns that path, then prefer that row).
        let path_owner: Option<String> = conn
            .query_opt(
                "SELECT id FROM tracks WHERE path = ?1",
                params![track.path],
                |row| row.get(0),
            )
            .map_err(|e| format!("Failed to check path owner: {e}"))?;

        let id = match path_owner {
            Some(owner_id) if owner_id != existing_id => owner_id,
            None if row_file_still_present(conn, &existing_id, &track.path, gone)? => {
                return Ok(existing_id);
            }
            _ => {
                conn.exec(
                    "UPDATE tracks SET
                        path = ?1,
                        name = ?2,
                        title = ?3,
                        artist = ?4,
                        album = ?5,
                        album_artist = ?6,
                        genre = ?7,
                        year = ?8,
                        track_number = ?9,
                        disc_number = ?10,
                        format = ?11,
                        duration_seconds = ?12,
                        sample_rate = ?13,
                        channels = ?14,
                        bit_depth = ?15,
                        fingerprint_sha256 = COALESCE(?16, fingerprint_sha256),
                        file_size = ?17,
                        modified_at = ?18,
                        indexed_at = ?19,
                        is_saf_uri = ?20,
                        album_art_id = COALESCE(?21, album_art_id),
                        cover_art_mime = COALESCE(?22, cover_art_mime),
                        cover_art_source = COALESCE(?23, cover_art_source)
                     WHERE id = ?24",
                    params![
                        track.path,
                        track.name,
                        track.title,
                        track.artist,
                        track.album,
                        track.album_artist,
                        track.genre,
                        track.year,
                        track.track_number,
                        track.disc_number,
                        track.format,
                        track.duration_seconds,
                        track.sample_rate,
                        track.channels,
                        track.bit_depth,
                        track.fingerprint_sha256,
                        track.file_size,
                        track.modified_at,
                        track.indexed_at,
                        track.is_saf_uri as i32,
                        track.album_art_id,
                        track.cover_art_mime,
                        track.cover_art_source,
                        existing_id,
                    ],
                )
                .map_err(|e| format!("Failed to update existing track: {e}"))?;
                existing_id
            }
        };
        track.id = id.clone();
        let _ = sync_track_fts(conn, &track);
        return Ok(id);
    }

    upsert_track(conn, &track)
}

fn upsert_track(conn: &impl Queryable, track: &Track) -> Result<String, String> {
    if let Some(ref art_id) = track.album_art_id {
        let rel = format!("thumbs/{art_id}.jpg");
        let mime = track
            .cover_art_mime
            .clone()
            .unwrap_or_else(|| "image/jpeg".into());
        let _ = conn.exec(
            "INSERT OR IGNORE INTO album_art (id, thumb_path, mime, byte_size, created_at)
             VALUES (?1, ?2, ?3, 0, ?4)",
            params![art_id, rel, mime, now_timestamp()],
        );
    }

    conn.exec(
        "INSERT INTO tracks (
            id, path, name, title, artist, album, album_artist, genre, year, track_number,
            disc_number, format, duration_seconds, sample_rate, channels, bit_depth,
            lyrics, lyrics_source, cover_art_data_url, cover_art_mime, cover_art_source,
            fingerprint_sha256, acoustid_fingerprint, musicbrainz_recording_id, file_size,
            modified_at, indexed_at, is_saf_uri, album_art_id
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
            ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, NULL, ?19,
            ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28
        )
        ON CONFLICT(path) DO UPDATE SET
            name = excluded.name,
            title = excluded.title,
            artist = excluded.artist,
            album = excluded.album,
            album_artist = excluded.album_artist,
            genre = excluded.genre,
            year = excluded.year,
            track_number = excluded.track_number,
            disc_number = excluded.disc_number,
            format = excluded.format,
            duration_seconds = excluded.duration_seconds,
            sample_rate = excluded.sample_rate,
            channels = excluded.channels,
            bit_depth = excluded.bit_depth,
            -- A row read back with the list columns has no lyrics or
            -- AcoustID, and a file without embedded lyrics says nothing
            -- about ones fetched online. Neither may wipe what is stored.
            lyrics_source = CASE WHEN excluded.lyrics IS NULL
                THEN tracks.lyrics_source ELSE excluded.lyrics_source END,
            lyrics = COALESCE(excluded.lyrics, tracks.lyrics),
            cover_art_data_url = NULL,
            cover_art_mime = COALESCE(excluded.cover_art_mime, tracks.cover_art_mime),
            cover_art_source = COALESCE(excluded.cover_art_source, tracks.cover_art_source),
            fingerprint_sha256 = COALESCE(excluded.fingerprint_sha256, tracks.fingerprint_sha256),
            acoustid_fingerprint = COALESCE(excluded.acoustid_fingerprint, tracks.acoustid_fingerprint),
            musicbrainz_recording_id = COALESCE(excluded.musicbrainz_recording_id, tracks.musicbrainz_recording_id),
            file_size = excluded.file_size,
            modified_at = excluded.modified_at,
            indexed_at = excluded.indexed_at,
            is_saf_uri = excluded.is_saf_uri,
            album_art_id = COALESCE(excluded.album_art_id, tracks.album_art_id)",
        params![
            track.id,
            track.path,
            track.name,
            track.title,
            track.artist,
            track.album,
            track.album_artist,
            track.genre,
            track.year,
            track.track_number,
            track.disc_number,
            track.format,
            track.duration_seconds,
            track.sample_rate,
            track.channels,
            track.bit_depth,
            track.lyrics,
            track.lyrics_source,
            track.cover_art_mime,
            track.cover_art_source,
            track.fingerprint_sha256,
            track.acoustid_fingerprint,
            track.musicbrainz_recording_id,
            track.file_size,
            track.modified_at,
            track.indexed_at,
            track.is_saf_uri as i32,
            track.album_art_id,
        ],
    )
    .map_err(|error| format!("Failed to upsert track: {error}"))?;
    let id = lookup_track_id(conn, &track.path)?;
    let mut synced = track.clone();
    synced.id = id.clone();
    let _ = sync_track_fts(conn, &synced);
    Ok(id)
}

// ── Remote-source tracks ──────────────────────────────────────────────────

impl Library {
    /// Look up the row for a provider's track, whether cached or downloaded.
    /// Reads `tracks`, not `library_tracks`, so a cached row stays findable
    /// and re-streaming reuses it instead of re-fetching.
    pub fn find_source_track(
        &self,
        provider: &str,
        source_id: &str,
    ) -> Result<Option<Track>, String> {
        let connection = self.read_connection();
        connection
            .query_row(
                &format!(
                    "SELECT {TRACK_DETAIL_COLUMNS} FROM {TRACK_FROM}
                     WHERE t.source_provider = ?1 AND t.source_id = ?2"
                ),
                params![provider, source_id],
                |row| row_to_track(row, &self.cover_root),
            )
            .optional()
            .map_err(|e| format!("Failed to look up source track: {e}"))
    }

    /// Insert or refresh a `cached` row, the kind a full-length search result
    /// got before results streamed through the remote cache. Libraries made
    /// back then still hold them, so tests create them to cover that.
    ///
    /// Cached rows are deliberately kept out of the FTS index: tier-2 search
    /// means "my library", and something you merely previewed is not that. The
    /// index entry is added later, if and when the track is downloaded.
    #[cfg(test)]
    pub fn upsert_cached_source_track(
        &self,
        track: &Track,
        provider: &str,
        source_id: &str,
        source_url: &str,
    ) -> Result<Track, String> {
        let connection = self.lock_connection()?;
        let id = upsert_track(&*connection, track)?;
        connection
            .execute(
                "UPDATE tracks
                 SET source_provider = ?2, source_id = ?3, source_url = ?4,
                     source_state = COALESCE(source_state, 'cached'),
                     source_fetched_at = ?5
                 WHERE id = ?1",
                params![id, provider, source_id, source_url, now_timestamp()],
            )
            .map_err(|e| format!("Failed to record source provenance: {e}"))?;

        // `upsert_track` indexes unconditionally; undo that for a cached row.
        let state: Option<String> = connection
            .query_row(
                "SELECT source_state FROM tracks WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to read source state: {e}"))?
            .flatten();
        if state.as_deref() == Some("cached") {
            let _ = connection.execute("DELETE FROM tracks_fts WHERE track_id = ?1", params![id]);
        }

        connection
            .query_row(
                &format!("SELECT {TRACK_DETAIL_COLUMNS} FROM {TRACK_FROM} WHERE t.id = ?1"),
                params![id],
                |row| row_to_track(row, &self.cover_root),
            )
            .map_err(|e| format!("Failed to reload source track: {e}"))
    }

    /// Insert or refresh the row behind a full-length search result that
    /// streams through the remote cache. `track.path` is its
    /// `wave-remote://search/...` path.
    ///
    /// The row is a remote row that is never visible, so it plays, caches and
    /// can be downloaded like a remote library track while staying out of
    /// browse, search and stats. A size already learned from the source is
    /// kept, and so is a download.
    pub fn upsert_streamed_source_track(
        &self,
        track: &Track,
        provider: &str,
        remote_id: &str,
        part_key: &str,
    ) -> Result<Track, String> {
        let connection = self.lock_connection()?;
        // `upsert_track` writes the given size over the stored one.
        let known_size: i64 = connection
            .query_row(
                "SELECT file_size FROM tracks WHERE path = ?1",
                params![track.path],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to read source track: {e}"))?
            .unwrap_or(0);
        let id = upsert_track(&*connection, track)?;
        connection
            .execute(
                "UPDATE tracks
                 SET source_provider = ?2, source_id = ?3, source_url = ?4,
                     remote_source_id = ?5, remote_visible = 0, remote_missing = 0,
                     source_state = CASE WHEN source_state = 'downloaded'
                                         THEN source_state ELSE 'remote' END,
                     file_size = CASE WHEN ?6 > 0 THEN ?6 ELSE ?7 END
                 WHERE id = ?1",
                params![
                    id,
                    provider,
                    remote_id,
                    part_key,
                    crate::remote::search::SEARCH_SOURCE,
                    track.file_size,
                    known_size
                ],
            )
            .map_err(|e| format!("Failed to record source provenance: {e}"))?;
        let state: Option<String> = connection
            .query_row(
                "SELECT source_state FROM tracks WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to read source state: {e}"))?
            .flatten();
        if state.as_deref() != Some("downloaded") {
            let _ = connection.execute("DELETE FROM tracks_fts WHERE track_id = ?1", params![id]);
        }
        connection
            .query_row(
                &format!("SELECT {TRACK_DETAIL_COLUMNS} FROM {TRACK_FROM} WHERE t.id = ?1"),
                params![id],
                |row| row_to_track(row, &self.cover_root),
            )
            .map_err(|e| format!("Failed to reload source track: {e}"))
    }

    /// Promote a cached row to a kept download at `new_path`, making it part of
    /// the library and searchable. Idempotent: promoting twice is a no-op.
    pub fn promote_source_track(&self, track_id: &str, new_path: &str) -> Result<Track, String> {
        let connection = self.lock_connection()?;
        let file_size = std::fs::metadata(new_path)
            .map(|m| m.len() as i64)
            .unwrap_or(0);
        connection
            .execute(
                "UPDATE tracks
                 SET path = ?2, source_state = 'downloaded', file_size = ?3, indexed_at = ?4
                 WHERE id = ?1",
                params![track_id, new_path, file_size, now_timestamp()],
            )
            .map_err(|e| format!("Failed to promote source track: {e}"))?;

        let track = connection
            .query_row(
                &format!("SELECT {TRACK_DETAIL_COLUMNS} FROM {TRACK_FROM} WHERE t.id = ?1"),
                params![track_id],
                |row| row_to_track(row, &self.cover_root),
            )
            .map_err(|e| format!("Failed to reload downloaded track: {e}"))?;
        // Now that it is library content, it belongs in tier-2 search.
        let _ = sync_track_fts(&*connection, &track);
        Ok(track)
    }

    /// Every stream-only row, oldest fetch first, for the eviction planner.
    pub fn cached_source_tracks(
        &self,
    ) -> Result<Vec<crate::sources::cache::EvictionCandidate>, String> {
        let connection = self.read_connection();
        let mut statement = connection
            .prepare(
                "SELECT id, path, COALESCE(source_fetched_at, 0)
                 FROM tracks WHERE source_state = 'cached'
                 ORDER BY COALESCE(source_fetched_at, 0) ASC",
            )
            .map_err(|e| format!("Failed to prepare cached track query: {e}"))?;
        let rows = statement
            .query_map([], |row| {
                Ok(crate::sources::cache::EvictionCandidate {
                    track_id: row.get(0)?,
                    path: row.get(1)?,
                    fetched_at: row.get(2)?,
                })
            })
            .map_err(|e| format!("Failed to query cached tracks: {e}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| format!("Failed to read cached tracks: {e}"))?;
        Ok(rows)
    }

    /// Drop a cached row and its file. Refuses to touch anything that is not
    /// stream-only, so a downloaded track can never be evicted by accident.
    pub fn forget_cached_source_track(&self, track_id: &str) -> Result<(), String> {
        let connection = self.lock_connection()?;
        let path: Option<String> = connection
            .query_row(
                "SELECT path FROM tracks WHERE id = ?1 AND source_state = 'cached'",
                params![track_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to look up cached track: {e}"))?;
        let Some(path) = path else {
            return Ok(());
        };
        connection
            .execute(
                "DELETE FROM tracks WHERE id = ?1 AND source_state = 'cached'",
                params![track_id],
            )
            .map_err(|e| format!("Failed to remove cached track: {e}"))?;
        let _ = connection.execute(
            "DELETE FROM tracks_fts WHERE track_id = ?1",
            params![track_id],
        );
        let _ = std::fs::remove_file(&path);
        Ok(())
    }

    /// Path of a library track matching this title/artist, if the user already
    /// owns it. Lets a remote result be marked "in your library" and play the
    /// local copy instead of re-fetching. Compares case- and
    /// whitespace-insensitively; tags in the wild are inconsistent.
    pub fn find_local_match(&self, title: &str, artist: &str) -> Result<Option<String>, String> {
        let connection = self.read_connection();
        connection
            .query_row(
                "SELECT path FROM library_tracks
                 WHERE LOWER(TRIM(title)) = LOWER(TRIM(?1))
                   AND LOWER(TRIM(artist)) = LOWER(TRIM(?2))
                 LIMIT 1",
                params![title, artist],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to match local track: {e}"))
    }
}

/// Every supported audio file under `dir`, and a failure line for each one
/// whose name is not valid UTF-8. Paths are stored as text, so those cannot
/// be added, but they are reported instead of left out without a word.
pub(crate) fn audio_files_under(dir: &Path) -> (Vec<String>, Vec<String>) {
    let mut paths = Vec::new();
    let mut unreadable = Vec::new();
    let entries = WalkDir::new(dir)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_file() && is_supported_audio_file(e.path()));
    for entry in entries {
        match entry.path().to_str() {
            Some(path) => paths.push(path.to_string()),
            None => unreadable.push(format!(
                "{}: the file name is not valid UTF-8",
                entry.path().to_string_lossy()
            )),
        }
    }
    (paths, unreadable)
}

/// A counter bumped whenever a song joins or leaves the library or a
/// playlist. The app polls it to notice changes made anywhere: a folder sync,
/// a remote source, an Android scan, or the CLI in another process.
fn ensure_library_revision(connection: &Connection) -> Result<(), String> {
    const BUMP: &str = "BEGIN UPDATE library_revision SET value = value + 1 WHERE id = 1; END;";
    connection
        .execute_batch(&format!(
            "CREATE TABLE IF NOT EXISTS library_revision (
                 id INTEGER PRIMARY KEY CHECK (id = 1),
                 value INTEGER NOT NULL
             );
             INSERT OR IGNORE INTO library_revision (id, value) VALUES (1, 0);
             CREATE TRIGGER IF NOT EXISTS library_revision_track_insert
                 AFTER INSERT ON tracks {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_track_delete
                 AFTER DELETE ON tracks {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_track_update
                 AFTER UPDATE OF path, source_state, remote_visible ON tracks
                 WHEN OLD.path IS NOT NEW.path
                     OR OLD.source_state IS NOT NEW.source_state
                     OR OLD.remote_visible IS NOT NEW.remote_visible
                 {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_entry_insert
                 AFTER INSERT ON playlist_tracks {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_entry_delete
                 AFTER DELETE ON playlist_tracks {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_entry_move
                 AFTER UPDATE OF position ON playlist_tracks
                 WHEN OLD.position IS NOT NEW.position
                 {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_playlist_insert
                 AFTER INSERT ON playlists {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_playlist_delete
                 AFTER DELETE ON playlists {BUMP}
             CREATE TRIGGER IF NOT EXISTS library_revision_playlist_rename
                 AFTER UPDATE OF name ON playlists
                 WHEN OLD.name IS NOT NEW.name
                 {BUMP}"
        ))
        .map_err(|e| format!("Failed to set up the library revision: {e}"))
}

/// Add `tracks.lyrics_synced`, fill it in once for existing rows, and keep it
/// current on every insert and lyrics change.
fn ensure_lyrics_synced_column(connection: &Connection) -> Result<(), String> {
    let existed = connection
        .prepare("SELECT lyrics_synced FROM tracks LIMIT 0")
        .is_ok();
    ensure_track_column(connection, "lyrics_synced", "INTEGER NOT NULL DEFAULT 0")?;
    if !existed {
        connection
            .execute(
                &format!("UPDATE tracks SET lyrics_synced = {LYRICS_SYNCED_SQL}"),
                [],
            )
            .map_err(|e| format!("Failed to mark synced lyrics: {e}"))?;
    }
    connection
        .execute_batch(&format!(
            "CREATE TRIGGER IF NOT EXISTS tracks_lyrics_synced_insert AFTER INSERT ON tracks
             BEGIN
                 UPDATE tracks SET lyrics_synced = {LYRICS_SYNCED_SQL} WHERE rowid = NEW.rowid;
             END;
             CREATE TRIGGER IF NOT EXISTS tracks_lyrics_synced_update AFTER UPDATE OF lyrics ON tracks
             BEGIN
                 UPDATE tracks SET lyrics_synced = {LYRICS_SYNCED_SQL} WHERE rowid = NEW.rowid;
             END;"
        ))
        .map_err(|e| format!("Failed to set up synced lyrics triggers: {e}"))
}

fn ensure_track_column(
    connection: &Connection,
    column_name: &str,
    column_type: &str,
) -> Result<(), String> {
    ensure_table_column(connection, "tracks", column_name, column_type)
}

fn ensure_playlist_column(
    connection: &Connection,
    column_name: &str,
    column_type: &str,
) -> Result<(), String> {
    ensure_table_column(connection, "playlists", column_name, column_type)
}

fn ensure_table_column(
    connection: &Connection,
    table_name: &str,
    column_name: &str,
    column_type: &str,
) -> Result<(), String> {
    let mut statement = connection
        .prepare(&format!("PRAGMA table_info({table_name})"))
        .map_err(|error| format!("Failed to inspect {table_name} schema: {error}"))?;
    let columns = statement
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|error| format!("Failed to inspect {table_name} columns: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read {table_name} columns: {error}"))?;

    if columns.iter().any(|column| column == column_name) {
        return Ok(());
    }

    connection
        .execute(
            &format!("ALTER TABLE {table_name} ADD COLUMN {column_name} {column_type}"),
            [],
        )
        .map_err(|error| format!("Failed to add {table_name}.{column_name}: {error}"))?;
    Ok(())
}

fn next_playlist_position(conn: &impl Queryable, playlist_id: &str) -> Result<i64, String> {
    conn.query_opt(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_tracks WHERE playlist_id = ?1",
        params![playlist_id],
        |row| row.get(0),
    )
    .map_err(|error| format!("Failed to calculate playlist position: {error}"))?
    .ok_or_else(|| "Failed to compute next playlist position".to_string())
}

/// Re-numbers all positions in a playlist so they are contiguous starting at 0.
/// Uses a two-phase update so UNIQUE(playlist_id, position) is never violated mid-flight.
fn repair_all_playlist_positions(connection: &Connection) -> Result<(), String> {
    let mut statement = connection
        .prepare("SELECT id FROM playlists")
        .map_err(|error| format!("Failed to prepare playlist repair query: {error}"))?;
    let playlist_ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| format!("Failed to query playlists for repair: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read playlist ids for repair: {error}"))?;

    for playlist_id in playlist_ids {
        let tx = connection
            .unchecked_transaction()
            .map_err(|error| format!("Failed to begin playlist repair transaction: {error}"))?;
        compact_playlist_positions(&tx, &playlist_id)?;
        tx.commit()
            .map_err(|error| format!("Failed to commit playlist repair transaction: {error}"))?;
    }

    Ok(())
}

/// Remove duplicate tracks that share the same artist, album, and title,
/// keeping the earliest indexed copy. Untitled / "Unknown" rows are left alone
/// so distinct untagged files are not collapsed together.
///
/// What pointed at a duplicate is moved onto the copy that stays: playlist
/// entries, listening stats and track-to-track transitions. Deleting the row
/// alone would cascade them away, so a track merged here would silently drop
/// out of every playlist it was in and lose its play counts.
fn deduplicate_tracks(connection: &Connection) -> Result<(), String> {
    let tx = connection
        .unchecked_transaction()
        .map_err(|e| format!("Failed to begin dedup transaction: {e}"))?;

    tx.execute_batch(
        "CREATE TEMPORARY TABLE IF NOT EXISTS _dedup_map (
             dupe_id TEXT PRIMARY KEY,
             keep_id TEXT NOT NULL
         );
         DELETE FROM _dedup_map;",
    )
    .map_err(|e| format!("Failed to map duplicate tracks: {e}"))?;

    // Sourced rows are keyed by (provider, id), not by tags. A streamed track
    // legitimately shares artist/album/title with a local file, so tag-based
    // dedup must never see them. Oldest first, so the earliest copy is kept.
    let candidates: Vec<(String, String, String, String, String)> = tx
        .query_vec(
            "SELECT id, path, artist, album, title FROM tracks
             WHERE source_provider IS NULL
               AND trim(title) != '' AND lower(trim(title)) != 'unknown'
             ORDER BY indexed_at ASC, id ASC",
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .map_err(|e| format!("Failed to read tracks for dedup: {e}"))?;
    let mut keepers: std::collections::HashMap<DedupeKey, String> =
        std::collections::HashMap::new();
    for (id, path, artist, album, title) in candidates {
        let key = dedupe_key(&path, &artist, &album, &title);
        match keepers.get(&key) {
            Some(keep_id) => {
                tx.execute(
                    "INSERT INTO _dedup_map (dupe_id, keep_id) VALUES (?1, ?2)",
                    params![id, keep_id],
                )
                .map_err(|e| format!("Failed to map duplicate track: {e}"))?;
            }
            None => {
                keepers.insert(key, id);
            }
        }
    }

    let duplicates: i64 = tx
        .query_row("SELECT COUNT(*) FROM _dedup_map", [], |row| row.get(0))
        .map_err(|e| format!("Failed to count duplicate tracks: {e}"))?;
    if duplicates == 0 {
        let _ = tx.execute_batch("DROP TABLE IF EXISTS _dedup_map");
        return tx
            .commit()
            .map_err(|e| format!("Failed to commit dedup transaction: {e}"));
    }

    tx.execute_batch(
        "-- A playlist that already holds the kept copy keeps that entry; the
         -- duplicate's entry is dropped rather than doubled.
         UPDATE OR IGNORE playlist_tracks
            SET track_id = (SELECT keep_id FROM _dedup_map WHERE dupe_id = track_id)
          WHERE track_id IN (SELECT dupe_id FROM _dedup_map);
         DELETE FROM playlist_tracks
          WHERE track_id IN (SELECT dupe_id FROM _dedup_map);

         INSERT INTO listen_stats
             (track_id, play_count, skip_count, listen_seconds, last_played_at)
         SELECT m.keep_id, SUM(s.play_count), SUM(s.skip_count),
                SUM(s.listen_seconds), MAX(s.last_played_at)
           FROM listen_stats s
           JOIN _dedup_map m ON m.dupe_id = s.track_id
          WHERE true
          GROUP BY m.keep_id
         ON CONFLICT(track_id) DO UPDATE SET
             play_count = play_count + excluded.play_count,
             skip_count = skip_count + excluded.skip_count,
             listen_seconds = listen_seconds + excluded.listen_seconds,
             last_played_at = MAX(last_played_at, excluded.last_played_at);
         DELETE FROM listen_stats
          WHERE track_id IN (SELECT dupe_id FROM _dedup_map);

         -- A transition between two copies of the same song is not a real
         -- transition, so it is not carried over.
         INSERT INTO track_transitions (from_track_id, to_track_id, kind, count, last_at)
         SELECT COALESCE(mf.keep_id, t.from_track_id) AS from_id,
                COALESCE(mt.keep_id, t.to_track_id) AS to_id,
                t.kind, SUM(t.count), MAX(t.last_at)
           FROM track_transitions t
           LEFT JOIN _dedup_map mf ON mf.dupe_id = t.from_track_id
           LEFT JOIN _dedup_map mt ON mt.dupe_id = t.to_track_id
          WHERE (mf.dupe_id IS NOT NULL OR mt.dupe_id IS NOT NULL)
            AND COALESCE(mf.keep_id, t.from_track_id) != COALESCE(mt.keep_id, t.to_track_id)
          GROUP BY from_id, to_id, t.kind
         ON CONFLICT(from_track_id, to_track_id, kind) DO UPDATE SET
             count = count + excluded.count,
             last_at = MAX(last_at, excluded.last_at);
         DELETE FROM track_transitions
          WHERE from_track_id IN (SELECT dupe_id FROM _dedup_map)
             OR to_track_id IN (SELECT dupe_id FROM _dedup_map);",
    )
    .map_err(|e| format!("Failed to move duplicate track references: {e}"))?;

    let removed = tx
        .execute(
            "DELETE FROM tracks WHERE id IN (SELECT dupe_id FROM _dedup_map)",
            [],
        )
        .map_err(|e| format!("Failed to remove duplicate tracks: {e}"))?;
    let _ = tx.execute(
        "DELETE FROM tracks_fts WHERE track_id IN (SELECT dupe_id FROM _dedup_map)",
        [],
    );

    tx.execute("DROP TABLE IF EXISTS _dedup_map", [])
        .map_err(|e| format!("Failed to drop dedup temp table: {e}"))?;
    tx.commit()
        .map_err(|e| format!("Failed to commit dedup transaction: {e}"))?;

    if removed > 0 {
        tracing::info!("Removed {removed} duplicate track(s) on startup");
    }
    Ok(())
}

fn compact_playlist_positions(tx: &Transaction<'_>, playlist_id: &str) -> Result<(), String> {
    let mut statement = tx
        .prepare(
            "SELECT track_id FROM playlist_tracks
             WHERE playlist_id = ?1
             ORDER BY position, added_at",
        )
        .map_err(|error| format!("Failed to prepare playlist compaction query: {error}"))?;

    let track_ids = statement
        .query_map(params![playlist_id], |row| row.get::<_, String>(0))
        .map_err(|error| format!("Failed to read playlist tracks for compaction: {error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("Failed to read playlist track ids: {error}"))?;

    for (index, track_id) in track_ids.iter().enumerate() {
        tx.execute(
            "UPDATE playlist_tracks
             SET position = ?1
             WHERE playlist_id = ?2 AND track_id = ?3",
            params![-(index as i64 + 1), playlist_id, track_id],
        )
        .map_err(|error| format!("Failed to stage playlist positions: {error}"))?;
    }

    for (index, track_id) in track_ids.iter().enumerate() {
        tx.execute(
            "UPDATE playlist_tracks
             SET position = ?1
             WHERE playlist_id = ?2 AND track_id = ?3",
            params![index as i64, playlist_id, track_id],
        )
        .map_err(|error| format!("Failed to compact playlist positions: {error}"))?;
    }

    Ok(())
}

/// Escape SQL LIKE metacharacters (`%`, `_`, and the escape char itself) so a
/// user's search term is matched literally. Pair with `LIKE ?N ESCAPE '\'` in
/// the query. Without the `ESCAPE` clause SQLite gives `\` no special
/// meaning and this escaping has no effect.
/// LIKE pattern matching `s` anywhere in a column.
fn contains_pattern(s: &str) -> String {
    format!("%{}%", escape_like_pattern(s.trim()))
}

/// LIKE pattern matching a column that starts with `s`.
fn prefix_pattern(s: &str) -> String {
    format!("{}%", escape_like_pattern(s.trim()))
}

/// Split a query into the whitespace tokens an album/artist search ANDs
/// together, so word order doesn't matter. Capped so a pathological query
/// can't build an unbounded WHERE clause; the whole query is still used for
/// ranking, so the cap only ever widens the candidate set.
fn search_tokens(query: &str) -> Vec<String> {
    const MAX_TOKENS: usize = 6;
    let tokens: Vec<String> = query
        .split_whitespace()
        .take(MAX_TOKENS)
        .map(|t| t.to_string())
        .collect();
    if tokens.is_empty() {
        vec![query.trim().to_string()]
    } else {
        tokens
    }
}

/// The provider and encoded document id of a document URI. Together they
/// name one file, whichever folder grant (`tree/…`) the URI was built under.
fn content_document_key(uri: &str) -> Option<(&str, &str)> {
    let rest = uri.strip_prefix("content://")?;
    let (authority, rest) = rest.split_once('/')?;
    let document = match rest.strip_prefix("document/") {
        Some(document) => document,
        None => &rest[rest.rfind("/document/")? + "/document/".len()..],
    };
    (!document.is_empty() && !document.contains('/')).then_some((authority, document))
}

fn escape_like_pattern(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// Whether the file a row points at is still there, so a different file that
/// matched it by fingerprint or tags must not take the row over. Content URIs
/// cannot be checked cheaply, so they count as present unless this sync is
/// removing them; a moved document is then picked up by the next sync, once
/// the old URI shows up as removed.
fn row_file_still_present(
    conn: &Connection,
    row_id: &str,
    new_path: &str,
    gone: &std::collections::HashSet<String>,
) -> Result<bool, String> {
    let Some(old_path) = conn
        .query_opt(
            "SELECT path FROM tracks WHERE id = ?1",
            params![row_id],
            |row| row.get::<_, String>(0),
        )
        .map_err(|e| format!("Failed to read track path: {e}"))?
    else {
        return Ok(false);
    };
    let old_key = normalize_path_key(&old_path);
    // The same file under another spelling (a symlink): keep the canonical one.
    if old_key == new_path || gone.contains(&old_key) {
        return Ok(false);
    }
    if old_path.starts_with("content://") {
        return Ok(true);
    }
    Ok(Path::new(&old_path).exists())
}

/// Stable path key for membership diffs (resolves symlinks when possible).
pub(crate) fn normalize_path_key(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.starts_with("content://") {
        return trimmed.to_string();
    }
    Path::new(trimmed)
        .canonicalize()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|_| trimmed.to_string())
}

fn text_value(change: &Change<String>) -> Value {
    match change {
        Change::Set(value) => Value::Text(value.clone()),
        Change::Clear => Value::Null,
    }
}

fn number_value(change: &Change<i32>) -> Value {
    match change {
        Change::Set(value) => Value::Integer(i64::from(*value)),
        Change::Clear => Value::Null,
    }
}

pub(crate) fn now_timestamp() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

fn ensure_tracks_fts(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
                title,
                artist,
                album,
                name,
                lyrics,
                track_id UNINDEXED,
                tokenize = 'unicode61 remove_diacritics 2'
            );",
        )
        .map_err(|e| format!("Failed to create tracks_fts: {e}"))?;

    let fts_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM tracks_fts", [], |row| row.get(0))
        .unwrap_or(0);
    let track_count: i64 = connection
        .query_row("SELECT COUNT(*) FROM library_tracks", [], |row| row.get(0))
        .unwrap_or(0);

    if fts_count != track_count {
        rebuild_tracks_fts(connection)?;
    }
    Ok(())
}

fn rebuild_tracks_fts(connection: &Connection) -> Result<(), String> {
    connection
        .execute("DELETE FROM tracks_fts", [])
        .map_err(|e| format!("Failed to clear tracks_fts: {e}"))?;
    connection
        .execute(
            "INSERT INTO tracks_fts(title, artist, album, name, lyrics, track_id)
             SELECT title, artist, album, name, COALESCE(lyrics, ''), id
             FROM library_tracks",
            [],
        )
        .map_err(|e| format!("Failed to rebuild tracks_fts: {e}"))?;
    Ok(())
}

fn fts_table_ready(connection: &Connection) -> bool {
    connection
        .prepare("SELECT 1 FROM tracks_fts LIMIT 1")
        .is_ok()
}

pub(crate) fn sync_track_fts(conn: &impl Queryable, track: &Track) -> Result<(), String> {
    let _ = conn.exec(
        "DELETE FROM tracks_fts WHERE track_id = ?1",
        params![track.id],
    );
    conn.exec(
        "INSERT INTO tracks_fts(title, artist, album, name, lyrics, track_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            track.title,
            track.artist,
            track.album,
            track.name,
            track.lyrics.clone().unwrap_or_default(),
            track.id,
        ],
    )
    .map_err(|e| format!("Failed to sync tracks_fts: {e}"))?;
    Ok(())
}

/// A playlist file read from disk: its own name and the tracks it lists.
pub struct PlaylistFile {
    pub name: String,
    pub paths: Vec<String>,
}

/// One track of an import, either already in the library or read fresh.
pub enum ImportEntry {
    Known(String),
    New(Box<Track>),
}

/// Read an M3U, M3U8 or Wave JSON playlist file. Touches no database, so it
/// can run without the library lock.
pub fn read_playlist_file(path: &str) -> Result<PlaylistFile, String> {
    let extension = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let stem = Path::new(path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Imported Playlist")
        .to_string();
    match extension.as_str() {
        "m3u" | "m3u8" => {
            let content = std::fs::read_to_string(path)
                .map_err(|error| format!("Failed to read M3U file: {error}"))?;
            let base = Path::new(path).parent();
            let paths = content
                .trim_start_matches('\u{feff}')
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty() && !line.starts_with('#'))
                .map(|line| m3u_entry_path(base, line))
                .collect();
            Ok(PlaylistFile { name: stem, paths })
        }
        "json" => {
            let content = std::fs::read_to_string(path)
                .map_err(|error| format!("Failed to read JSON file: {error}"))?;
            let export: PlaylistExportJson = serde_json::from_str(&content)
                .map_err(|error| format!("Failed to parse playlist JSON: {error}"))?;
            if export.format != "wave-playlist" {
                return Err(format!(
                    "Unsupported playlist format: {} (expected wave-playlist)",
                    export.format
                ));
            }
            if export.tracks.len() > 10_000 {
                return Err(format!(
                    "Playlist has too many tracks ({}; max 10000)",
                    export.tracks.len()
                ));
            }
            Ok(PlaylistFile {
                name: export.name,
                paths: export.tracks.into_iter().map(|t| t.path).collect(),
            })
        }
        other => Err(format!(
            "Unsupported playlist file format: .{other} (use .m3u, .m3u8, or .json)"
        )),
    }
}

/// Turn listed paths into import entries, reading tags for the files the
/// library does not know yet. `known` is `Library::track_ids_by_paths` for
/// the same paths. Slow for a long list of new files, and needs no lock.
/// A file that cannot be read is left out, with a warning.
pub fn import_entries(
    app: Option<&tauri::AppHandle>,
    paths: &[String],
    known: &std::collections::HashMap<String, String>,
) -> Vec<ImportEntry> {
    paths
        .iter()
        .filter_map(|path| {
            if let Some(id) = known.get(&normalize_path_key(path)) {
                return Some(ImportEntry::Known(id.clone()));
            }
            match extract_track(app, path) {
                Ok(track) => Some(ImportEntry::New(Box::new(track))),
                Err(error) => {
                    tracing::warn!("Skipped during playlist import ({path}): {error}");
                    None
                }
            }
        })
        .collect()
}

/// Where an M3U entry points. Other players usually write paths relative to
/// the playlist file, and some write `file://` URLs; both are turned into the
/// plain path the library stores. Other URLs, such as Android content URIs,
/// pass through untouched.
fn m3u_entry_path(base: Option<&Path>, entry: &str) -> String {
    if entry.starts_with("file://") {
        if let Some(path) = url::Url::parse(entry)
            .ok()
            .and_then(|url| url.to_file_path().ok())
        {
            return path.to_string_lossy().into_owned();
        }
        return entry.to_string();
    }
    if entry.contains("://") {
        return entry.to_string();
    }
    let path = Path::new(entry);
    match base {
        Some(base) if path.is_relative() => base.join(path).to_string_lossy().into_owned(),
        _ => entry.to_string(),
    }
}

/// Build an FTS5 MATCH query: each token becomes a prefix term (`foo*`).
fn build_fts_match_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-')
        .filter(|t| !t.is_empty())
        .map(|t| {
            let escaped = t.replace('"', "\"\"");
            format!("\"{escaped}\"*")
        })
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

fn field_contains(haystack: &str, needle: &str) -> bool {
    haystack.to_lowercase().contains(&needle.to_lowercase())
}

fn matched_fields_for(track: &Track, query: &str) -> Vec<String> {
    let q = query.trim();
    if q.is_empty() {
        return Vec::new();
    }
    let tokens: Vec<&str> = q.split_whitespace().filter(|t| !t.is_empty()).collect();
    let check = |value: &str| {
        if tokens.is_empty() {
            field_contains(value, q)
        } else {
            tokens.iter().any(|t| field_contains(value, t))
        }
    };

    let mut fields = Vec::new();
    if check(&track.title) {
        fields.push("title".into());
    }
    if check(&track.artist) {
        fields.push("artist".into());
    }
    if check(&track.album) {
        fields.push("album".into());
    }
    if check(&track.name) && !fields.iter().any(|f| f == "title") {
        fields.push("name".into());
    }
    if track.lyrics.as_deref().is_some_and(check) {
        fields.push("lyrics".into());
    }
    if fields.is_empty() {
        // FTS may stem/match differently, so still mark title as a soft hit.
        fields.push("title".into());
    }
    fields
}

/// Lower is better: title/name → artist → album → lyrics.
fn match_field_priority(fields: &[String]) -> u8 {
    if fields.iter().any(|f| f == "title" || f == "name") {
        0
    } else if fields.iter().any(|f| f == "artist") {
        1
    } else if fields.iter().any(|f| f == "album") {
        2
    } else if fields.iter().any(|f| f == "lyrics") {
        3
    } else {
        4
    }
}

fn sort_search_hits(hits: &mut [SearchHitDto]) {
    hits.sort_by(|a, b| {
        match_field_priority(&a.matched_fields)
            .cmp(&match_field_priority(&b.matched_fields))
            .then_with(|| {
                a.track
                    .artist
                    .to_lowercase()
                    .cmp(&b.track.artist.to_lowercase())
            })
            .then_with(|| {
                a.track
                    .album
                    .to_lowercase()
                    .cmp(&b.track.album.to_lowercase())
            })
            .then_with(|| {
                a.track
                    .title
                    .to_lowercase()
                    .cmp(&b.track.title.to_lowercase())
            })
    });
}

/// Nearest valid `str` char boundary at or before `idx`.
///
/// `str::floor_char_boundary` is nightly-only; this is the stable
/// equivalent. `idx` here is never more than a few UTF-8 code points from a
/// boundary (bounded loop), so a linear walk is fine.
fn floor_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    idx
}

/// Nearest valid `str` char boundary at or after `idx`. See [`floor_char_boundary`].
fn ceil_char_boundary(s: &str, mut idx: usize) -> usize {
    idx = idx.min(s.len());
    while idx < s.len() && !s.is_char_boundary(idx) {
        idx += 1;
    }
    idx
}

fn lyrics_snippet(lyrics: &str, query: &str) -> Option<String> {
    let lower = lyrics.to_lowercase();
    let needle = query
        .split_whitespace()
        .find(|t| !t.is_empty())
        .unwrap_or(query)
        .to_lowercase();
    if needle.is_empty() {
        return None;
    }
    // `idx` is a byte offset into `lower`, not `lyrics`; case folding can
    // change a character's UTF-8 length (e.g. Turkish İ → "i̇"), so it isn't
    // guaranteed to land on a char boundary, or even the right spot, in the
    // original string. Snapping to a boundary can't recover exact alignment,
    // but it's what keeps this from panicking on realistic non-ASCII lyrics;
    // the same snap covers the `±40`/`±60` fallback offsets below too, which
    // have the identical boundary risk on any multi-byte text.
    let idx = floor_char_boundary(lyrics, lower.find(&needle)?);
    let start = lyrics[..idx]
        .rfind('\n')
        .map(|i| i + 1)
        .unwrap_or_else(|| floor_char_boundary(lyrics, idx.saturating_sub(40)));
    let end = lyrics[idx..]
        .find('\n')
        .map(|i| idx + i)
        .unwrap_or_else(|| ceil_char_boundary(lyrics, (idx + needle.len() + 60).min(lyrics.len())));
    let mut snip = lyrics[start..end].trim().to_string();
    if start > 0 {
        snip = format!("…{snip}");
    }
    if end < lyrics.len() {
        snip.push('…');
    }
    Some(snip)
}

fn search_tracks_fts(
    connection: &Connection,
    cover_root: &Path,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHitDto>, String> {
    let match_query =
        build_fts_match_query(query).ok_or_else(|| "Empty search query".to_string())?;

    // Over-fetch then re-rank so title hits aren't truncated by bm25 alone.
    let fetch_limit = limit.saturating_mul(3).min(600);
    let mut stmt = connection
        .prepare(
            // Column weights: title, artist, album, name, lyrics (higher = more important).
            "SELECT f.track_id,
                    snippet(tracks_fts, 4, '', '', '…', 10) AS lyrics_snip
             FROM tracks_fts f
             WHERE tracks_fts MATCH ?1
             ORDER BY bm25(tracks_fts, 12.0, 6.0, 3.0, 10.0, 0.4)
             LIMIT ?2",
        )
        .map_err(|e| format!("Failed to prepare FTS search: {e}"))?;

    let rows = stmt
        .query_map(params![match_query, fetch_limit], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| format!("Failed to execute FTS search: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read FTS hits: {e}"))?;

    // One query for every hit rather than one per hit. The index can hold a
    // row that is no longer library content (a stream whose lyrics were saved
    // re-indexes it) or no longer exists. Search shows library tracks only,
    // so those come back missing and are passed over.
    let mut by_id: std::collections::HashMap<String, Track> =
        std::collections::HashMap::with_capacity(rows.len());
    if !rows.is_empty() {
        let marks = vec!["?"; rows.len()].join(",");
        let mut stmt = connection
            .prepare(&format!(
                "SELECT {TRACK_DETAIL_COLUMNS} FROM {LIBRARY_TRACK_FROM} WHERE t.id IN ({marks})"
            ))
            .map_err(|e| format!("Failed to prepare FTS hit lookup: {e}"))?;
        let found = stmt
            .query_map(
                rusqlite::params_from_iter(rows.iter().map(|(id, _)| id)),
                |row| row_to_track(row, cover_root),
            )
            .map_err(|e| format!("Failed to load FTS hit tracks: {e}"))?;
        for track in found {
            let track = track.map_err(|e| format!("Failed to load FTS hit track: {e}"))?;
            by_id.insert(track.id.clone(), track);
        }
    }

    let mut hits = Vec::with_capacity(by_id.len());
    for (track_id, fts_snip) in rows {
        let Some(track) = by_id.remove(&track_id) else {
            continue;
        };
        let matched_fields = matched_fields_for(&track, query);
        let lyrics_snippet = if matched_fields.iter().any(|f| f == "lyrics") {
            track
                .lyrics
                .as_deref()
                .and_then(|l| lyrics_snippet(l, query))
                .or(fts_snip.filter(|s| !s.trim().is_empty()))
        } else {
            None
        };
        hits.push(SearchHitDto {
            track,
            matched_fields,
            lyrics_snippet,
        });
    }
    sort_search_hits(&mut hits);
    hits.truncate(limit as usize);
    Ok(hits.into_iter().map(SearchHitDto::without_lyrics).collect())
}

fn search_tracks_like(
    connection: &Connection,
    cover_root: &Path,
    query: &str,
    limit: i64,
) -> Result<Vec<SearchHitDto>, String> {
    let pattern = format!("%{}%", escape_like_pattern(query.trim()));
    let mut stmt = connection
        .prepare(&format!(
            "SELECT {TRACK_DETAIL_COLUMNS} FROM {LIBRARY_TRACK_FROM}
             WHERE t.title LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR t.artist LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR t.album LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR t.name LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                OR IFNULL(t.lyrics, '') LIKE ?1 ESCAPE '\\' COLLATE NOCASE
             ORDER BY
                CASE
                  WHEN t.title LIKE ?1 ESCAPE '\\' COLLATE NOCASE
                    OR t.name LIKE ?1 ESCAPE '\\' COLLATE NOCASE THEN 0
                  WHEN t.artist LIKE ?1 ESCAPE '\\' COLLATE NOCASE THEN 1
                  WHEN t.album LIKE ?1 ESCAPE '\\' COLLATE NOCASE THEN 2
                  ELSE 3
                END,
                t.artist, t.album, t.track_number
             LIMIT ?2"
        ))
        .map_err(|e| format!("Failed to prepare LIKE search: {e}"))?;
    let tracks = stmt
        .query_map(params![pattern, limit], |row| row_to_track(row, cover_root))
        .map_err(|e| format!("Failed to execute LIKE search: {e}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read LIKE search results: {e}"))?;

    let mut hits: Vec<SearchHitDto> = tracks
        .into_iter()
        .map(|track| {
            let matched_fields = matched_fields_for(&track, query);
            let lyrics_snippet = if matched_fields.iter().any(|f| f == "lyrics") {
                track
                    .lyrics
                    .as_deref()
                    .and_then(|l| lyrics_snippet(l, query))
            } else {
                None
            };
            SearchHitDto {
                track,
                matched_fields,
                lyrics_snippet,
            }
        })
        .collect();
    sort_search_hits(&mut hits);
    Ok(hits.into_iter().map(SearchHitDto::without_lyrics).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn open_test_library() -> Result<Library, String> {
        let connection = Connection::open_in_memory()
            .map_err(|error| format!("Failed to open in-memory database: {error}"))?;
        let cover_root = std::env::temp_dir().join(format!("wave-test-covers-{}", Uuid::new_v4()));
        std::fs::create_dir_all(cover_root.join("thumbs"))
            .map_err(|e| format!("Failed to create test cover dir: {e}"))?;
        let library = Library {
            db_path: PathBuf::from(":memory:"),
            connection: RwLock::new(connection),
            cover_root,
            default_playlist_id_cache: OnceLock::new(),
            favorites_playlist_id_cache: OnceLock::new(),
            app_handle: None,
        };
        library.initialize()?;
        Ok(library)
    }

    #[test]
    fn listening_stats_count_skips_the_library_and_this_week() {
        let library = open_test_library().unwrap();
        {
            let connection = library.lock_connection().unwrap();
            for (id, path) in [("a", "/m/a.mp3"), ("b", "/m/b.mp3"), ("c", "/m/c.mp3")] {
                upsert_track(&*connection, &sample_track(id, path)).unwrap();
            }
        }
        library
            .record_listen("/m/a.mp3", 200.0, true, false, None)
            .unwrap();
        library
            .record_listen("/m/a.mp3", 200.0, true, false, None)
            .unwrap();
        library
            .record_listen("/m/b.mp3", 20.0, false, true, None)
            .unwrap();
        // Played long ago: counts in the totals, not in this week.
        library
            .write_connection()
            .execute(
                "UPDATE listen_stats SET last_played_at = 1000
                 WHERE track_id = (SELECT id FROM tracks WHERE path = '/m/b.mp3')",
                [],
            )
            .unwrap();

        let stats = library.get_listening_stats(5).unwrap();
        assert_eq!(stats.total_plays, 2);
        assert_eq!(stats.total_skips, 1);
        assert_eq!(stats.tracks_played, 2);
        assert_eq!(stats.played_this_week, 1);
        assert_eq!(stats.library_tracks, 3);
        assert_eq!(stats.total_listen_seconds, 420.0);
    }

    // ── Remote-source rows ────────────────────────────────────────────────

    fn source_track(path: &str, title: &str) -> Track {
        Track {
            title: title.to_string(),
            ..sample_track("ignored", path)
        }
    }

    #[test]
    fn streamed_search_results_are_hidden_remote_rows_until_downloaded() {
        use crate::remote::search::{part_key, remote_id, SEARCH_SOURCE};
        use crate::remote::uri::RemoteUri;

        let library = open_test_library().unwrap();
        let rid = remote_id("audius", "YmJWK");
        let uri = RemoteUri::new(SEARCH_SOURCE, &rid);
        let mut row = source_track(&uri.to_path(), "Late Night");
        row.file_size = 0;
        let key = part_key("audius", "https://api.audius.co/v1/tracks/YmJWK/stream");
        let stored = library
            .upsert_streamed_source_track(&row, "audius", &rid, &key)
            .unwrap();
        assert_eq!(stored.source_state.as_deref(), Some("remote"));

        // Shown nowhere, even after a visibility pass with remote music on.
        library.recompute_remote_visibility(true).unwrap();
        let count = |sql: &str| -> i64 {
            library
                .read_connection()
                .query_row(sql, [], |r| r.get(0))
                .unwrap()
        };
        assert_eq!(count("SELECT COUNT(*) FROM library_tracks"), 0);
        assert_eq!(count("SELECT COUNT(*) FROM tracks_fts"), 0);

        // The stream cache can find it, and a size it learns is kept when the
        // result is streamed again.
        let info = library.remote_stream_info(&uri).unwrap().unwrap();
        assert_eq!(info.part_key, key);
        library.set_remote_track_size(&uri, 4096).unwrap();
        library
            .upsert_streamed_source_track(&row, "audius", &rid, &key)
            .unwrap();
        assert_eq!(
            library.remote_stream_info(&uri).unwrap().unwrap().size,
            4096
        );

        // A second result streamed alongside it is a row of its own.
        let other_id = remote_id("ccmixter", "71291");
        let mut other = source_track(
            &RemoteUri::new(SEARCH_SOURCE, &other_id).to_path(),
            "The Light Between Us",
        );
        other.id = "second-row".into();
        library
            .upsert_streamed_source_track(&other, "ccmixter", &other_id, "ccmixter|https://x/a.mp3")
            .unwrap();
        assert_eq!(
            count("SELECT COUNT(*) FROM tracks WHERE remote_source_id = 'search'"),
            2
        );

        // Downloading makes it library content.
        let kept = library
            .promote_source_track(&stored.id, "/music/Late Night.mp3")
            .unwrap();
        assert_eq!(kept.source_state.as_deref(), Some("downloaded"));
        assert_eq!(count("SELECT COUNT(*) FROM library_tracks"), 1);
    }

    #[test]
    fn cached_rows_stay_out_of_the_library_view() {
        let library = open_test_library().unwrap();
        library
            .upsert_cached_source_track(
                &source_track("/cache/deezer/1.mp3", "Preview Only"),
                "deezer",
                "1",
                "https://example.com/1.mp3",
            )
            .unwrap();

        let connection = library.read_connection();
        let in_tracks: i64 = connection
            .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
            .unwrap();
        let in_view: i64 = connection
            .query_row("SELECT COUNT(*) FROM library_tracks", [], |r| r.get(0))
            .unwrap();

        // Playable and addressable, but not part of the library.
        assert_eq!(in_tracks, 1);
        assert_eq!(in_view, 0);
    }

    #[test]
    fn cached_rows_are_not_searchable_but_downloads_are() {
        let library = open_test_library().unwrap();
        let cached = library
            .upsert_cached_source_track(
                &source_track("/cache/jamendo/7.mp3", "Sunrise Over Everything"),
                "jamendo",
                "7",
                "https://example.com/7.mp3",
            )
            .unwrap();

        // Tier 2 means "my library", and a preview is not that.
        let hits = library.search_tracks_rich("Sunrise", Some(10)).unwrap();
        assert!(hits.is_empty());

        library
            .promote_source_track(&cached.id, "/music/Artist/Album/Sunrise.mp3")
            .unwrap();

        let hits = library.search_tracks_rich("Sunrise", Some(10)).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].track.path, "/music/Artist/Album/Sunrise.mp3");
    }

    #[test]
    fn promotion_moves_the_row_into_the_library() {
        let library = open_test_library().unwrap();
        let cached = library
            .upsert_cached_source_track(
                &source_track("/cache/jamendo/9.mp3", "Kept"),
                "jamendo",
                "9",
                "https://example.com/9.mp3",
            )
            .unwrap();
        assert_eq!(cached.source_state.as_deref(), Some("cached"));

        let kept = library
            .promote_source_track(&cached.id, "/music/kept.mp3")
            .unwrap();
        assert_eq!(kept.id, cached.id, "promotion must not create a second row");
        assert_eq!(kept.source_state.as_deref(), Some("downloaded"));
        assert_eq!(kept.source_provider.as_deref(), Some("jamendo"));
        assert_eq!(kept.path, "/music/kept.mp3");

        let visible: i64 = library
            .read_connection()
            .query_row("SELECT COUNT(*) FROM library_tracks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(visible, 1);
    }

    #[test]
    fn restreaming_reuses_the_existing_row() {
        let library = open_test_library().unwrap();
        let first = library
            .upsert_cached_source_track(
                &source_track("/cache/deezer/5.mp3", "Same"),
                "deezer",
                "5",
                "https://example.com/5.mp3",
            )
            .unwrap();
        let second = library
            .upsert_cached_source_track(
                &source_track("/cache/deezer/5.mp3", "Same"),
                "deezer",
                "5",
                "https://example.com/5.mp3",
            )
            .unwrap();
        assert_eq!(first.id, second.id);

        let count: i64 = library
            .read_connection()
            .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);

        let found = library.find_source_track("deezer", "5").unwrap();
        assert_eq!(found.map(|t| t.id), Some(first.id));
    }

    #[test]
    fn eviction_refuses_to_touch_a_downloaded_row() {
        let library = open_test_library().unwrap();
        let cached = library
            .upsert_cached_source_track(
                &source_track("/cache/jamendo/3.mp3", "Kept"),
                "jamendo",
                "3",
                "https://example.com/3.mp3",
            )
            .unwrap();
        library
            .promote_source_track(&cached.id, "/music/kept.mp3")
            .unwrap();

        // A downloaded track is library content and must survive eviction.
        library.forget_cached_source_track(&cached.id).unwrap();
        assert!(library.find_source_track("jamendo", "3").unwrap().is_some());
        assert!(library.cached_source_tracks().unwrap().is_empty());
    }

    #[test]
    fn dedup_never_collapses_a_stream_into_a_local_file() {
        let library = open_test_library().unwrap();
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track("local", "/music/song.mp3")).unwrap();
        }
        // Same artist/album/title as the local file, so tag-based dedup would
        // otherwise delete one of them.
        library
            .upsert_cached_source_track(
                &source_track("/cache/deezer/2.mp3", "Song"),
                "deezer",
                "2",
                "https://example.com/2.mp3",
            )
            .unwrap();

        {
            let connection = library.lock_connection().unwrap();
            deduplicate_tracks(&connection).unwrap();
        }

        let count: i64 = library
            .read_connection()
            .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 2, "local file and cached stream must both survive");
    }

    #[test]
    fn dedup_moves_playlists_and_stats_onto_the_copy_it_keeps() {
        let library = open_test_library().unwrap();
        let playlist = library.create_playlist("Road Trip", None).unwrap();
        let mut keep = sample_track("keep", "/music/song.flac");
        keep.indexed_at = 1;
        let mut dupe = sample_track("dupe", "/music/song.mp3");
        dupe.indexed_at = 2;
        let other = Track {
            title: "Other".into(),
            ..sample_track("other", "/music/other.mp3")
        };
        {
            let connection = library.lock_connection().unwrap();
            for track in [&keep, &dupe, &other] {
                upsert_track(&*connection, track).unwrap();
            }
            connection
                .execute_batch(&format!(
                    "INSERT INTO playlist_tracks VALUES ('{p}', 'dupe', 0, 0);
                     INSERT INTO playlist_tracks VALUES ('{p}', 'other', 1, 0);
                     INSERT INTO listen_stats VALUES ('keep', 2, 0, 100, 10);
                     INSERT INTO listen_stats VALUES ('dupe', 3, 1, 50, 20);
                     INSERT INTO track_transitions VALUES ('dupe', 'other', 'next', 4, 5);
                     INSERT INTO track_transitions VALUES ('keep', 'dupe', 'next', 1, 5);",
                    p = playlist.id
                ))
                .unwrap();
            deduplicate_tracks(&connection).unwrap();
        }

        let connection = library.read_connection();
        let in_playlist: Vec<String> = connection
            .prepare(
                "SELECT track_id FROM playlist_tracks WHERE playlist_id = ?1 ORDER BY position",
            )
            .unwrap()
            .query_map(params![playlist.id], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(in_playlist, vec!["keep", "other"]);

        let stats: (i64, i64, f64, i64) = connection
            .query_row(
                "SELECT play_count, skip_count, listen_seconds, last_played_at
                 FROM listen_stats WHERE track_id = 'keep'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(stats, (5, 1, 150.0, 20));

        let transitions: Vec<(String, String, i64)> = connection
            .prepare("SELECT from_track_id, to_track_id, count FROM track_transitions")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        // The keep -> dupe edge was between two copies of one song.
        assert_eq!(transitions, vec![("keep".into(), "other".into(), 4)]);

        let rows: i64 = connection
            .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 2);
    }

    #[test]
    fn dedup_keeps_untagged_files_from_different_folders_of_the_same_name() {
        let library = open_test_library().unwrap();
        // Untagged, so artist, album ("CD1") and title come from the path.
        let guessed = |id: &str, path: &str| Track {
            title: "01".into(),
            artist: "Unknown Artist".into(),
            album: "CD1".into(),
            ..sample_track(id, path)
        };
        let mut same_folder = guessed("c", "/music/Album A/CD1/01.flac");
        same_folder.indexed_at = 3;
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &guessed("a", "/music/Album A/CD1/01.mp3")).unwrap();
            upsert_track(&*connection, &guessed("b", "/music/Album B/CD1/01.mp3")).unwrap();
            upsert_track(&*connection, &same_folder).unwrap();
            deduplicate_tracks(&connection).unwrap();
        }
        let ids: Vec<String> = library
            .read_connection()
            .prepare("SELECT id FROM tracks ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        // Two folders, two songs; the second format in Album A is one song.
        assert_eq!(ids, vec!["a", "b"]);
    }

    #[test]
    fn dedup_still_merges_tagged_copies_in_different_folders() {
        assert_eq!(
            dedupe_key(
                "/music/Artist/Album/song.mp3",
                "Artist",
                "Some Album",
                "Song"
            ),
            dedupe_key("/downloads/song.flac", "ARTIST", "some album", "song"),
        );
        assert_ne!(
            dedupe_key("/a/CD1/01.mp3", "Unknown Artist", "CD1", "01"),
            dedupe_key("/b/CD1/01.mp3", "Unknown Artist", "CD1", "01"),
        );
        assert_eq!(
            dedupe_key("C:\\Music\\CD1\\01.mp3", "x", "CD1", "01"),
            dedupe_key("C:/Music/CD1/01.flac", "x", "cd1", "01"),
        );
    }

    #[test]
    fn find_local_match_ignores_case_and_padding() {
        let library = open_test_library().unwrap();
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track("local", "/music/song.mp3")).unwrap();
        }
        let hit = library.find_local_match("  song  ", "ARTIST").unwrap();
        assert_eq!(hit.as_deref(), Some("/music/song.mp3"));
        assert!(library
            .find_local_match("Song", "Someone Else")
            .unwrap()
            .is_none());
    }

    #[test]
    fn find_local_match_does_not_match_a_cached_stream() {
        let library = open_test_library().unwrap();
        library
            .upsert_cached_source_track(
                &source_track("/cache/deezer/4.mp3", "Song"),
                "deezer",
                "4",
                "https://example.com/4.mp3",
            )
            .unwrap();
        // Marking a remote hit as "already in your library" because you once
        // previewed it would be a lie.
        assert!(library
            .find_local_match("Song", "Artist")
            .unwrap()
            .is_none());
    }

    #[cfg(not(windows))]
    #[test]
    fn m3u_entries_resolve_against_the_playlist_folder() {
        let base = Some(Path::new("/music/lists"));
        assert_eq!(
            m3u_entry_path(base, "Album/01 Song.mp3"),
            "/music/lists/Album/01 Song.mp3"
        );
        assert_eq!(m3u_entry_path(base, "/abs/song.mp3"), "/abs/song.mp3");
        assert_eq!(
            m3u_entry_path(base, "file:///abs/My%20Song.mp3"),
            "/abs/My Song.mp3"
        );
        assert_eq!(
            m3u_entry_path(base, "content://media/audio/7"),
            "content://media/audio/7"
        );
    }

    fn sample_track(id: &str, path: &str) -> Track {
        Track {
            id: id.to_string(),
            path: path.to_string(),
            name: "song.mp3".to_string(),
            title: "Song".to_string(),
            artist: "Artist".to_string(),
            album: "Album".to_string(),
            album_artist: None,
            genre: None,
            year: None,
            track_number: None,
            disc_number: None,
            format: "MP3".to_string(),
            duration_seconds: Some(180.0),
            sample_rate: Some(44_100),
            channels: Some(2),
            bit_depth: None,
            lyrics: None,
            lyrics_source: None,
            has_synced_lyrics: false,
            cover_art_data_url: None,
            cover_art_mime: None,
            cover_art_source: None,
            album_art_id: None,
            fingerprint_sha256: None,
            acoustid_fingerprint: None,
            musicbrainz_recording_id: None,
            file_size: 1,
            modified_at: 1,
            indexed_at: 1,
            source_provider: None,
            source_state: None,
            remote_source_id: None,
            cache_state: None,
            remote_missing: false,
            is_saf_uri: false,
        }
    }

    #[test]
    fn a_saved_waveform_reads_back() {
        let library = open_test_library().unwrap();
        upsert_track(
            &*library.write_connection(),
            &sample_track("t1", "/music/a.mp3"),
        )
        .unwrap();
        assert_eq!(library.get_waveform("/music/a.mp3").unwrap(), None);
        library.save_waveform("/music/a.mp3", &[1, 2, 3]).unwrap();
        assert_eq!(
            library.get_waveform("/music/a.mp3").unwrap(),
            Some(vec![1, 2, 3])
        );
        library.save_waveform("/music/a.mp3", &[9]).unwrap();
        assert_eq!(library.get_waveform("/music/a.mp3").unwrap(), Some(vec![9]));
    }

    #[test]
    fn a_waveform_goes_stale_when_the_file_changes() {
        let library = open_test_library().unwrap();
        upsert_track(
            &*library.write_connection(),
            &sample_track("t1", "/music/a.mp3"),
        )
        .unwrap();
        library.save_waveform("/music/a.mp3", &[1, 2, 3]).unwrap();
        library
            .write_connection()
            .execute(
                "UPDATE tracks SET modified_at = 99 WHERE path = '/music/a.mp3'",
                [],
            )
            .unwrap();
        assert_eq!(library.get_waveform("/music/a.mp3").unwrap(), None);
    }

    #[test]
    fn waveforms_go_with_their_track() {
        let library = open_test_library().unwrap();
        upsert_track(
            &*library.write_connection(),
            &sample_track("t1", "/music/a.mp3"),
        )
        .unwrap();
        library.save_waveform("/music/a.mp3", &[1]).unwrap();
        library.remove_track_from_library("/music/a.mp3").unwrap();
        let left: i64 = library
            .read_connection()
            .query_row("SELECT COUNT(*) FROM waveforms", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn a_waveform_for_an_unknown_path_is_not_saved() {
        let library = open_test_library().unwrap();
        library.save_waveform("/nowhere.mp3", &[1]).unwrap();
        assert_eq!(library.get_waveform("/nowhere.mp3").unwrap(), None);
    }

    fn insert_playlist_track_with_connection(
        connection: &Connection,
        playlist_id: &str,
        track_id: &str,
        position: i64,
    ) -> Result<(), String> {
        connection
            .execute(
                "INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![playlist_id, track_id, position, now_timestamp()],
            )
            .map_err(|error| format!("Failed to insert playlist track: {error}"))?;
        Ok(())
    }

    #[test]
    fn upsert_track_preserves_existing_id_for_same_path() {
        let library = open_test_library().expect("library");
        let connection = library.lock_connection().expect("connection");
        let first = sample_track("stable-id", "/music/song.mp3");
        let first_id = upsert_track(&*connection, &first).expect("first upsert");
        assert_eq!(first_id, "stable-id");

        let second = sample_track("new-random-id", "/music/song.mp3");
        let second_id = upsert_track(&*connection, &second).expect("second upsert");
        assert_eq!(second_id, "stable-id");
    }

    #[test]
    fn adding_a_known_track_to_a_playlist_keeps_its_lyrics() {
        let library = open_test_library().expect("library");
        let path = "/music/sung.mp3";
        let id = {
            let connection = library.lock_connection().expect("connection");
            upsert_track(&*connection, &sample_track("sung-id", path)).expect("upsert")
        };
        library
            .set_track_lyrics(&id, "[00:01.00] hello", "lrclib")
            .expect("lyrics");

        let playlist = library.create_playlist("Mix", None).expect("playlist");
        library
            .add_track_to_playlist(&playlist.id, path.to_string())
            .expect("add to playlist");
        library
            .add_track_to_favorites(path.to_string())
            .expect("favorite");

        let track = library
            .get_track_details(path)
            .expect("details")
            .expect("track");
        assert_eq!(track.lyrics.as_deref(), Some("[00:01.00] hello"));
        assert_eq!(track.lyrics_source.as_deref(), Some("lrclib"));
    }

    #[test]
    fn tag_edit_touches_only_the_fields_it_names() {
        let library = open_test_library().expect("library");
        let path = "/music/retag.mp3";
        {
            let connection = library.lock_connection().expect("connection");
            let mut track = sample_track("retag-id", path);
            track.genre = Some("Pop".into());
            track.lyrics = Some("la la la".into());
            upsert_track(&*connection, &track).expect("upsert");
        }

        let edit = ResolvedEdit {
            title: Some("Renamed".into()),
            genre: Some(Change::Clear),
            year: Some(Change::Set(1994)),
            ..Default::default()
        };
        let updated = library.update_track_tags(path, &edit).expect("update");

        assert_eq!(updated.title, "Renamed");
        assert_eq!(updated.genre, None);
        assert_eq!(updated.year, Some(1994));
        // Fields the edit said nothing about are left alone.
        assert_eq!(updated.artist, "Artist");
        assert_eq!(updated.album, "Album");
        assert_eq!(updated.lyrics.as_deref(), Some("la la la"));
    }

    #[test]
    fn list_rows_say_which_tracks_have_synced_lyrics_without_carrying_them() {
        let library = open_test_library().expect("library");
        let rows = [
            ("lrc", Some("[00:12.30]la la la\n[00:15.00]la la")),
            ("long", Some("[123:04]a very long mix")),
            (
                "ttml",
                Some(r#"<tt><body><p begin="1.0s">la</p></body></tt>"#),
            ),
            ("plain", Some("la la la")),
            ("tagged", Some("[ar:Someone]\nla la la")),
            ("none", None),
        ];
        {
            let connection = library.lock_connection().expect("connection");
            for (name, lyrics) in rows {
                let mut track = sample_track(name, &format!("/music/{name}.mp3"));
                track.lyrics = lyrics.map(str::to_string);
                upsert_track(&*connection, &track).expect("upsert");
            }
        }

        let paths: Vec<String> = rows
            .iter()
            .map(|(name, _)| format!("/music/{name}.mp3"))
            .collect();
        let synced: Vec<bool> = library
            .get_tracks_by_paths(&paths)
            .expect("rows")
            .into_iter()
            .map(|t| t.unwrap().has_synced_lyrics)
            .collect();
        assert_eq!(synced, [true, true, true, false, false, false]);
        let lrc = library.get_tracks_by_paths(&paths[..1]).expect("row");
        assert_eq!(lrc[0].as_ref().unwrap().lyrics, None);
    }

    #[test]
    fn synced_lyrics_flag_follows_a_lyrics_change() {
        let library = open_test_library().expect("library");
        let path = "/music/song.mp3";
        let synced = || {
            library
                .get_tracks_by_paths(&[path.to_string()])
                .expect("row")[0]
                .as_ref()
                .unwrap()
                .has_synced_lyrics
        };
        {
            let connection = library.lock_connection().expect("connection");
            upsert_track(&*connection, &sample_track("song", path)).expect("upsert");
        }
        assert!(!synced());

        let set = |lyrics: Option<&str>| {
            library
                .lock_connection()
                .expect("connection")
                .execute(
                    "UPDATE tracks SET lyrics = ?1 WHERE path = ?2",
                    params![lyrics, path],
                )
                .expect("update");
        };
        set(Some("[00:01.00]hello"));
        assert!(synced());
        set(None);
        assert!(!synced());
    }

    #[test]
    fn tag_edit_reindexes_the_track_for_search() {
        let library = open_test_library().expect("library");
        let path = "/music/searchable.mp3";
        {
            let connection = library.lock_connection().expect("connection");
            upsert_track(&*connection, &sample_track("search-id", path)).expect("upsert");
        }

        let edit = ResolvedEdit {
            title: Some("Paranoid Android".into()),
            ..Default::default()
        };
        library.update_track_tags(path, &edit).expect("update");

        let hits = library.search_tracks("paranoid").expect("search");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].title, "Paranoid Android");
    }

    #[test]
    fn playlist_track_can_be_removed_and_readded_by_path() {
        let library = open_test_library().expect("library");
        let playlist_id = library.default_playlist_id().expect("playlist");
        let track_path = "/music/replay.mp3";

        let track = sample_track("track-a", track_path);
        {
            let connection = library.lock_connection().expect("connection");
            let track_id = upsert_track(&*connection, &track).expect("upsert");
            insert_playlist_track_with_connection(&connection, &playlist_id, &track_id, 0)
                .expect("insert");
        }

        library
            .remove_track_from_playlist_by_path(&playlist_id, track_path)
            .expect("remove");

        // After removing from Library, the track row is deleted entirely.
        // Re-upserting creates a new track with the new id.
        {
            let connection = library.lock_connection().expect("connection");
            let refreshed = sample_track("track-b", track_path);
            let canonical_id = upsert_track(&*connection, &refreshed).expect("re-upsert");
            insert_playlist_track_with_connection(&connection, &playlist_id, &canonical_id, 0)
                .expect("reinsert");
        }

        let tracks = library
            .get_playlist_tracks(&playlist_id)
            .expect("playlist tracks");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].id, "track-b");
        assert_eq!(tracks[0].path, track_path);
    }

    #[test]
    fn compact_playlist_positions_renumbers_without_unique_conflicts() {
        let library = open_test_library().expect("library");
        let playlist_id = library.default_playlist_id().expect("playlist");

        {
            let mut connection = library.lock_connection().expect("connection");
            let track_a = sample_track("a", "/music/a.mp3");
            let track_b = sample_track("b", "/music/b.mp3");
            let track_c = sample_track("c", "/music/c.mp3");
            let id_a = upsert_track(&*connection, &track_a).expect("upsert a");
            let id_b = upsert_track(&*connection, &track_b).expect("upsert b");
            let id_c = upsert_track(&*connection, &track_c).expect("upsert c");

            insert_playlist_track_with_connection(&connection, &playlist_id, &id_a, 0)
                .expect("insert a");
            insert_playlist_track_with_connection(&connection, &playlist_id, &id_b, 2)
                .expect("insert b");
            insert_playlist_track_with_connection(&connection, &playlist_id, &id_c, 4)
                .expect("insert c");

            let tx = connection.transaction().expect("transaction");
            compact_playlist_positions(&tx, &playlist_id).expect("compact");
            tx.commit().expect("commit");
        }

        let connection = library.lock_connection().expect("connection");
        let positions: Vec<i64> = connection
            .prepare(
                "SELECT position FROM playlist_tracks
                 WHERE playlist_id = ?1
                 ORDER BY position",
            )
            .expect("prepare")
            .query_map(params![playlist_id], |row| row.get(0))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("rows");

        assert_eq!(positions, vec![0, 1, 2]);
    }

    #[test]
    fn remove_track_by_path_fails_for_missing_entries() {
        let library = open_test_library().expect("library");
        let playlist_id = library.default_playlist_id().expect("playlist");

        let err = library
            .remove_track_from_playlist_by_path(&playlist_id, "/music/missing.mp3")
            .expect_err("missing track should fail");
        assert!(err.contains("Track not found"));
    }

    #[test]
    fn remove_track_leaves_position_gaps_without_error() {
        let library = open_test_library().expect("library");
        let playlist_id = library.default_playlist_id().expect("playlist");

        {
            let connection = library.lock_connection().expect("connection");
            let track_a = sample_track("a", "/music/a.mp3");
            let track_b = sample_track("b", "/music/b.mp3");
            let id_a = upsert_track(&*connection, &track_a).expect("upsert a");
            let id_b = upsert_track(&*connection, &track_b).expect("upsert b");
            insert_playlist_track_with_connection(&connection, &playlist_id, &id_a, 0)
                .expect("insert a");
            insert_playlist_track_with_connection(&connection, &playlist_id, &id_b, 1)
                .expect("insert b");
        }

        library
            .remove_track_from_playlist_by_path(&playlist_id, "/music/a.mp3")
            .expect("remove first track");

        let tracks = library
            .get_playlist_tracks(&playlist_id)
            .expect("playlist tracks");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].path, "/music/b.mp3");
    }

    // ── Album / artist browsing & querying ──────────────────────────────────

    /// Build a `Track` with customizable album/artist metadata for browse tests.
    #[allow(clippy::too_many_arguments)]
    fn track_with(
        id: &str,
        path: &str,
        artist: &str,
        album: &str,
        album_artist: Option<&str>,
        track_number: Option<i32>,
        disc_number: Option<i32>,
        year: Option<i32>,
        cover_art_id: Option<&str>,
    ) -> Track {
        let mut t = sample_track(id, path);
        t.artist = artist.to_string();
        t.album = album.to_string();
        t.album_artist = album_artist.map(String::from);
        t.track_number = track_number;
        t.disc_number = disc_number;
        t.year = year;
        if let Some(art_id) = cover_art_id {
            t.album_art_id = Some(art_id.to_string());
            t.cover_art_mime = Some("image/jpeg".to_string());
            t.cover_art_source = Some("test".to_string());
        }
        t
    }

    fn upsert_many(library: &Library, tracks: &[Track]) {
        let connection = library.lock_connection().expect("connection");
        for track in tracks {
            if let Some(ref art_id) = track.album_art_id {
                let thumb = library
                    .cover_root
                    .join("thumbs")
                    .join(format!("{art_id}.jpg"));
                if !thumb.exists() {
                    std::fs::write(&thumb, b"fake").expect("thumb");
                }
            }
            upsert_track(&*connection, track).expect("upsert");
        }
    }

    fn seed_library_for_browse_tests(library: &Library) {
        upsert_many(
            library,
            &[
                // "Abbey Road" by The Beatles (album_artist set, 3 tracks).
                track_with(
                    "b1",
                    "/m/abbey-1.flac",
                    "The Beatles",
                    "Abbey Road",
                    Some("The Beatles"),
                    Some(1),
                    Some(1),
                    Some(1969),
                    Some("art_abbey"),
                ),
                track_with(
                    "b2",
                    "/m/abbey-2.flac",
                    "The Beatles",
                    "Abbey Road",
                    Some("The Beatles"),
                    Some(2),
                    Some(1),
                    Some(1969),
                    Some("art_abbey"),
                ),
                track_with(
                    "b3",
                    "/m/abbey-3.flac",
                    "The Beatles",
                    "Abbey Road",
                    Some("The Beatles"),
                    Some(3),
                    Some(1),
                    Some(1969),
                    Some("art_abbey"),
                ),
                // A second Beatles album so album_count > 1.
                track_with(
                    "b4",
                    "/m/letitbe-1.flac",
                    "The Beatles",
                    "Let It Be",
                    Some("The Beatles"),
                    Some(1),
                    Some(1),
                    Some(1970),
                    Some("art_letitbe"),
                ),
                // "Greatest Hits" collision: Queen (2 tracks) vs ABBA (1 track, no cover).
                track_with(
                    "q1",
                    "/m/queen-1.flac",
                    "Queen",
                    "Greatest Hits",
                    Some("Queen"),
                    Some(1),
                    Some(1),
                    Some(1981),
                    Some("art_queen"),
                ),
                track_with(
                    "q2",
                    "/m/queen-2.flac",
                    "Queen",
                    "Greatest Hits",
                    Some("Queen"),
                    Some(2),
                    Some(1),
                    Some(1981),
                    Some("art_queen"),
                ),
                track_with(
                    "a1",
                    "/m/abba-1.flac",
                    "ABBA",
                    "Greatest Hits",
                    Some("ABBA"),
                    Some(1),
                    Some(1),
                    Some(1975),
                    None,
                ),
                // Album with no album_artist tag → resolved album_artist falls back to artist.
                track_with(
                    "s1",
                    "/m/solo-1.flac",
                    "Solo",
                    "No Album Artist",
                    None,
                    Some(1),
                    Some(1),
                    Some(2020),
                    None,
                ),
            ],
        );
    }

    #[test]
    fn list_albums_groups_by_album_and_resolved_album_artist() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        let albums = library.list_albums().expect("albums");

        // 5 distinct (album, album_artist) groups; "Greatest Hits" appears twice
        // and The Beatles have two separate albums.
        assert_eq!(albums.len(), 5);

        // Ordered by album_artist then album.
        let names: Vec<(&str, &str, i64)> = albums
            .iter()
            .map(|a| {
                (
                    a.name.as_str(),
                    a.album_artist.as_deref().unwrap_or(""),
                    a.track_count,
                )
            })
            .collect();
        assert_eq!(
            names,
            vec![
                ("Greatest Hits", "ABBA", 1),
                ("Greatest Hits", "Queen", 2),
                ("No Album Artist", "Solo", 1),
                ("Abbey Road", "The Beatles", 3),
                ("Let It Be", "The Beatles", 1),
            ]
        );

        let abbey = albums.iter().find(|a| a.name == "Abbey Road").unwrap();
        assert_eq!(abbey.artist, "The Beatles");
        assert_eq!(abbey.year, Some(1969));
        assert!(abbey
            .cover_art_data_url
            .as_ref()
            .is_some_and(|p| p.ends_with("art_abbey.jpg")));
        assert_eq!(abbey.cover_art_mime.as_deref(), Some("image/jpeg"));

        let abba = albums
            .iter()
            .find(|a| a.name == "Greatest Hits" && a.album_artist.as_deref() == Some("ABBA"))
            .unwrap();
        assert_eq!(abba.year, Some(1975));
        assert!(abba.cover_art_data_url.is_none());

        // An album with a NULL album_artist tag resolves to the track artist.
        let solo = albums.iter().find(|a| a.name == "No Album Artist").unwrap();
        assert_eq!(solo.album_artist.as_deref(), Some("Solo"));
    }

    #[test]
    fn list_artists_aggregates_track_and_album_counts() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        let artists = library.list_artists().expect("artists");

        // Ordered by artist name.
        let by_name: Vec<(&str, i64, i64)> = artists
            .iter()
            .map(|a| (a.name.as_str(), a.track_count, a.album_count))
            .collect();
        assert_eq!(
            by_name,
            vec![
                ("ABBA", 1, 1),
                ("Queen", 2, 1),
                ("Solo", 1, 1),
                ("The Beatles", 4, 2), // 4 tracks across 2 albums
            ]
        );
    }

    #[test]
    fn paired_wave_songs_stay_out_of_local_album_and_artist_pages() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);
        // Visible in the Library playlist, as a paired device's songs should be.
        insert_remote_row(&library, "wave-peer", "9", true).unwrap();

        let (all, local): (i64, i64) = {
            let connection = library.read_connection();
            connection
                .query_row(
                    "SELECT
                        (SELECT COUNT(*) FROM library_tracks),
                        (SELECT COUNT(*) FROM local_library_tracks)",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap()
        };
        assert_eq!(local, all - 1, "the remote row is only in library_tracks");

        // No phantom album/artist, and the remote song isn't in a local page
        // that happens to share the name (none do here, but check both ways).
        for album in library.list_albums().unwrap() {
            assert_ne!(album.name, "Remote Album");
        }
        for artist in library.list_artists().unwrap() {
            assert_ne!(artist.name, "Remote Artist");
        }
        assert!(library
            .get_tracks_by_album("Remote Album", None)
            .unwrap()
            .is_empty());
        assert!(library
            .get_tracks_by_artist("Remote Artist")
            .unwrap()
            .is_empty());

        // The neighbouring local pages are unaffected.
        assert_eq!(
            library
                .get_tracks_by_album("Abbey Road", Some("The Beatles"))
                .unwrap()
                .len(),
            3
        );
        assert_eq!(
            library.get_tracks_by_artist("The Beatles").unwrap().len(),
            4
        );
        assert_eq!(library.get_artist_albums("The Beatles").unwrap().len(), 2);
    }

    #[test]
    fn search_albums_matches_name_and_artist_and_ranks_prefix_first() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        // Album-name match.
        let abbey = library.search_albums("abbey", None).expect("abbey");
        assert_eq!(abbey.len(), 1);
        assert_eq!(abbey[0].name, "Abbey Road");
        assert_eq!(abbey[0].album_artist.as_deref(), Some("The Beatles"));
        assert_eq!(abbey[0].track_count, 3);

        // Artist match returns that artist's albums, biggest first.
        let beatles = library.search_albums("beatles", None).expect("beatles");
        assert_eq!(
            beatles.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(),
            vec!["Abbey Road", "Let It Be"]
        );

        // Tokens are ANDed across name and artist, so word order is irrelevant.
        let mixed = library.search_albums("hits queen", None).expect("mixed");
        assert_eq!(mixed.len(), 1);
        assert_eq!(mixed[0].album_artist.as_deref(), Some("Queen"));

        // A name-prefix hit outranks an artist-only hit for the same query.
        let hits = library.search_albums("greatest", None).expect("greatest");
        assert!(hits.iter().all(|a| a.name == "Greatest Hits"));

        assert!(library
            .search_albums("   ", None)
            .expect("blank")
            .is_empty());
        assert!(library
            .search_albums("nothing-here", None)
            .expect("miss")
            .is_empty());
    }

    #[test]
    fn search_artists_matches_name_and_keeps_aggregate_counts() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        let beatles = library.search_artists("beat", None).expect("beatles");
        assert_eq!(beatles.len(), 1);
        assert_eq!(beatles[0].name, "The Beatles");
        assert_eq!(beatles[0].track_count, 4);
        assert_eq!(beatles[0].album_count, 2);

        // Substring matches too, not just prefixes.
        let queen = library.search_artists("ueen", None).expect("queen");
        assert_eq!(queen.len(), 1);
        assert_eq!(queen[0].name, "Queen");

        let limited = library.search_artists("a", Some(1)).expect("limited");
        assert_eq!(limited.len(), 1);

        assert!(library.search_artists("", None).expect("blank").is_empty());
    }

    #[test]
    fn get_tracks_by_album_disambiguates_same_named_albums() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        // Precise match using album_artist keeps the two "Greatest Hits" apart.
        let queen = library
            .get_tracks_by_album("Greatest Hits", Some("Queen"))
            .expect("queen");
        assert_eq!(queen.len(), 2);
        assert!(queen.iter().all(|t| t.artist == "Queen"));
        // Ordered by track_number.
        assert_eq!(queen[0].track_number, Some(1));
        assert_eq!(queen[1].track_number, Some(2));

        let abba = library
            .get_tracks_by_album("Greatest Hits", Some("ABBA"))
            .expect("abba");
        assert_eq!(abba.len(), 1);

        // Without album_artist, both merge into one result set.
        let merged = library
            .get_tracks_by_album("Greatest Hits", None)
            .expect("merged");
        assert_eq!(merged.len(), 3);
    }

    #[test]
    fn get_tracks_by_album_matches_resolved_album_artist_when_tag_is_null() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        // "No Album Artist" has a NULL album_artist tag; resolved value is "Solo".
        let tracks = library
            .get_tracks_by_album("No Album Artist", Some("Solo"))
            .expect("tracks");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].artist, "Solo");
    }

    #[test]
    fn get_tracks_by_album_orders_by_disc_then_track() {
        let library = open_test_library().expect("library");
        upsert_many(
            &library,
            &[
                track_with(
                    "d1",
                    "/m/d1.flac",
                    "X",
                    "Double",
                    Some("X"),
                    Some(1),
                    Some(2),
                    None,
                    None,
                ),
                track_with(
                    "d2",
                    "/m/d2.flac",
                    "X",
                    "Double",
                    Some("X"),
                    Some(2),
                    Some(1),
                    None,
                    None,
                ),
                track_with(
                    "d3",
                    "/m/d3.flac",
                    "X",
                    "Double",
                    Some("X"),
                    Some(1),
                    Some(1),
                    None,
                    None,
                ),
            ],
        );

        let tracks = library
            .get_tracks_by_album("Double", Some("X"))
            .expect("tracks");
        let order: Vec<(Option<i32>, Option<i32>)> = tracks
            .iter()
            .map(|t| (t.disc_number, t.track_number))
            .collect();
        assert_eq!(
            order,
            vec![(Some(1), Some(1)), (Some(1), Some(2)), (Some(2), Some(1))]
        );
    }

    #[test]
    fn get_tracks_by_artist_returns_discography_ordered_by_album_disc_track() {
        let library = open_test_library().expect("library");
        seed_library_for_browse_tests(&library);

        let tracks = library.get_tracks_by_artist("The Beatles").expect("tracks");
        assert_eq!(tracks.len(), 4);
        // Ordered by album name: "Abbey Road" before "Let It Be".
        assert_eq!(tracks[0].album, "Abbey Road");
        assert_eq!(tracks[3].album, "Let It Be");
        // Within Abbey Road: disc 1, tracks 1..3.
        assert_eq!(tracks[0].track_number, Some(1));
        assert_eq!(tracks[1].track_number, Some(2));
        assert_eq!(tracks[2].track_number, Some(3));
    }

    #[test]
    fn get_tracks_by_album_rejects_empty_name() {
        let library = open_test_library().expect("library");
        let err = library
            .get_tracks_by_album("   ", None)
            .expect_err("empty album should fail");
        assert!(err.contains("cannot be empty"));
    }

    #[test]
    fn get_tracks_by_artist_rejects_empty_name() {
        let library = open_test_library().expect("library");
        let err = library
            .get_tracks_by_artist("")
            .expect_err("empty artist should fail");
        assert!(err.contains("cannot be empty"));
    }

    // ── Favorites ───────────────────────────────────────────────────────────

    #[test]
    fn playlist_picture_follows_rename_and_can_be_cleared() {
        let library = open_test_library().unwrap();
        let id = library.create_playlist("Road", None).unwrap().id;
        let preview = || {
            library
                .playlist_previews(None)
                .unwrap()
                .into_iter()
                .find(|p| p.playlist.id == id)
                .unwrap()
        };
        assert!(preview().picture.is_none());
        library.set_playlist_picture(&id, Some("thumb")).unwrap();
        library.rename_playlist(&id, "Long drive").unwrap();
        assert_eq!(preview().picture.as_deref(), Some("thumb"));
        library.set_playlist_picture(&id, None).unwrap();
        assert!(preview().picture.is_none());
        assert!(library
            .set_playlist_picture(&library.favorites_playlist_id().unwrap(), Some("thumb"))
            .is_err());
    }

    #[test]
    fn favorites_playlist_is_seeded_and_listed() {
        let library = open_test_library().expect("library");
        let playlists = library.list_playlists(None).expect("playlists");
        let names: Vec<&str> = playlists.iter().map(|p| p.name.as_str()).collect();
        assert!(names.contains(&"Favorites"));
        assert!(names.contains(&"Library"));
    }

    #[test]
    fn favorites_id_is_stable_across_calls() {
        let library = open_test_library().expect("library");
        let a = library.favorites_playlist_id().expect("id a");
        let b = library.favorites_playlist_id().expect("id b");
        assert_eq!(a, b);
    }

    #[test]
    fn is_track_in_favorites_reflects_membership() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let track_path = "/music/fav.mp3";

        assert!(!library.is_track_in_favorites(track_path).expect("absent"));

        {
            let connection = library.lock_connection().expect("connection");
            let track = sample_track("fav-1", track_path);
            let id = upsert_track(&*connection, &track).expect("upsert");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id, 0)
                .expect("insert");
        }

        assert!(library.is_track_in_favorites(track_path).expect("present"));

        library
            .remove_track_from_favorites(track_path)
            .expect("remove");

        assert!(!library.is_track_in_favorites(track_path).expect("removed"));
    }

    #[test]
    fn is_track_in_any_playlist_requires_registered_membership() {
        let library = open_test_library().expect("library");
        let playlist_id = library.default_playlist_id().expect("playlist");
        let track_path = "/music/registered.mp3";

        assert!(!library
            .is_track_in_any_playlist(track_path)
            .expect("absent before insert"));

        {
            let connection = library.lock_connection().expect("connection");
            let track = sample_track("reg-1", track_path);
            let id = upsert_track(&*connection, &track).expect("upsert");
            insert_playlist_track_with_connection(&connection, &playlist_id, &id, 0)
                .expect("insert");
        }

        assert!(library
            .is_track_in_any_playlist(track_path)
            .expect("present after insert"));

        library
            .remove_track_from_playlist_by_path(&playlist_id, track_path)
            .expect("remove");

        assert!(!library
            .is_track_in_any_playlist(track_path)
            .expect("absent after remove"));
    }

    #[test]
    fn toggle_favorite_removes_when_present() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let track_path = "/music/toggle.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let track = sample_track("tog-1", track_path);
            let id = upsert_track(&*connection, &track).expect("upsert");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id, 0)
                .expect("insert");
        }

        let now_favorited = library.toggle_favorite(track_path).expect("toggle off");
        assert!(!now_favorited);
        assert!(library.get_favorites().expect("favorites").is_empty());
    }

    #[test]
    fn get_favorites_returns_tracks_in_position_order() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");

        {
            let connection = library.lock_connection().expect("connection");
            let t1 = sample_track("f1", "/music/f1.mp3");
            let t2 = sample_track("f2", "/music/f2.mp3");
            let id1 = upsert_track(&*connection, &t1).expect("upsert 1");
            let id2 = upsert_track(&*connection, &t2).expect("upsert 2");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id1, 0)
                .expect("insert 1");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id2, 1)
                .expect("insert 2");
        }

        let favorites = library.get_favorites().expect("favorites");
        assert_eq!(favorites.len(), 2);
        assert_eq!(favorites[0].path, "/music/f1.mp3");
        assert_eq!(favorites[1].path, "/music/f2.mp3");
    }

    #[test]
    fn clear_favorites_removes_all() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");

        {
            let connection = library.lock_connection().expect("connection");
            let t = sample_track("cf-1", "/music/cf.mp3");
            let id = upsert_track(&*connection, &t).expect("upsert");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id, 0)
                .expect("insert");
        }

        assert_eq!(library.get_favorites().expect("favorites").len(), 1);
        library.clear_favorites().expect("clear");
        assert!(library.get_favorites().expect("favorites").is_empty());
    }

    #[test]
    fn delete_playlist_rejects_favorites() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let err = library
            .delete_playlist(&favorites_id)
            .expect_err("should not delete favorites");
        assert!(err.contains("cannot be deleted"));
    }

    #[test]
    fn rename_playlist_rejects_favorites() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let err = library
            .rename_playlist(&favorites_id, "My Songs")
            .expect_err("should not rename favorites");
        assert!(err.contains("cannot be renamed"));
    }

    #[test]
    fn add_track_to_playlist_reuses_existing_track_without_extraction() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let default_id = library.default_playlist_id().expect("default");
        let track_path = "/music/already-indexed.mp3";

        let original_track = sample_track("seeded-id", track_path);
        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &original_track).expect("upsert");
            assert_eq!(id, "seeded-id");
            // Add it to the default playlist first.
            insert_playlist_track_with_connection(&connection, &default_id, &id, 0)
                .expect("insert to default");
        }

        let added = library
            .add_track_to_playlist(&favorites_id, track_path.to_string())
            .expect("add existing track to favorites");

        assert_eq!(added.id, "seeded-id");
        assert_eq!(added.title, original_track.title);
        assert_eq!(added.artist, original_track.artist);

        let favorites = library.get_favorites().expect("favorites");
        assert_eq!(favorites.len(), 1);
        assert_eq!(favorites[0].path, track_path);
    }

    #[test]
    fn apply_playlist_sync_reuses_fingerprint_instead_of_duplicating() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");

        let mut first = sample_track("track-a", "/music/album/song.mp3");
        first.fingerprint_sha256 = Some("fp-same-file".to_string());
        first.title = "Real Title".to_string();

        library
            .apply_playlist_sync(&favorites_id, &[], &[first], &[])
            .expect("first sync");

        let mut second = sample_track("track-b", "/other/mount/song.mp3");
        second.fingerprint_sha256 = Some("fp-same-file".to_string());
        second.title = "Real Title".to_string();
        second.artist = "Artist".to_string();
        second.album = "Album".to_string();

        // Same file, new path string. Must update the existing row, not insert.
        library
            .apply_playlist_sync(
                &favorites_id,
                &["/music/album/song.mp3".to_string()],
                &[second],
                &[],
            )
            .expect("second sync");

        let favorites = library.get_playlist_tracks(&favorites_id).expect("tracks");
        assert_eq!(
            favorites.len(),
            1,
            "playlist must not grow on path-variant sync"
        );
        assert_eq!(favorites[0].id, "track-a");
        assert_eq!(favorites[0].path, "/other/mount/song.mp3");

        let connection = library.lock_connection().expect("connection");
        let track_count: i64 = connection
            .query_row("SELECT COUNT(*) FROM tracks", [], |row| row.get(0))
            .expect("count");
        assert_eq!(
            track_count, 1,
            "library must not keep a leftover duplicate row"
        );
    }

    const SAF_TREE: &str =
        "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/";

    #[test]
    fn syncing_a_duplicate_file_keeps_the_existing_row_on_its_own_file() {
        let library = open_test_library().expect("library");
        let playlist = library
            .create_playlist("Telegram", Some("content://tree"))
            .expect("create");
        let first = format!("{SAF_TREE}primary%3AMusic%2FTelegram%2Fsong.mp3");
        let copy = format!("{SAF_TREE}primary%3AMusic%2FTelegram%2Fsong%20(1).mp3");

        library
            .apply_playlist_sync(&playlist.id, &[], &[sample_track("a", &first)], &[])
            .expect("first sync");

        // The same song saved twice: both files are still in the folder.
        let desired = vec![first.clone(), copy.clone()];
        for _ in 0..3 {
            let (to_remove, to_add) = library
                .diff_playlist_paths(&playlist.id, &desired)
                .expect("diff");
            let extracted: Vec<Track> = to_add.iter().map(|p| sample_track("b", p)).collect();
            library
                .apply_playlist_sync(&playlist.id, &to_remove, &extracted, &[])
                .expect("sync");
            let found = library
                .get_tracks_by_paths(std::slice::from_ref(&first))
                .expect("lookup");
            assert!(
                found[0].as_ref().is_some_and(|t| t.id == "a"),
                "the first file must keep its row instead of handing it to the copy"
            );
        }
        let tracks = library.get_playlist_tracks(&playlist.id).expect("tracks");
        assert_eq!(tracks.len(), 1);
    }

    #[test]
    fn a_duplicate_takes_over_the_row_when_the_old_file_is_gone() {
        let library = open_test_library().expect("library");
        let playlist = library
            .create_playlist("Telegram", Some("content://tree"))
            .expect("create");
        let old = format!("{SAF_TREE}primary%3AMusic%2Fsong.mp3");
        let moved = format!("{SAF_TREE}primary%3AMusic%2FTelegram%2Fsong.mp3");
        library
            .apply_playlist_sync(&playlist.id, &[], &[sample_track("a", &old)], &[])
            .expect("first sync");

        let (to_remove, to_add) = library
            .diff_playlist_paths(&playlist.id, std::slice::from_ref(&moved))
            .expect("diff");
        let extracted: Vec<Track> = to_add.iter().map(|p| sample_track("b", p)).collect();
        library
            .apply_playlist_sync(&playlist.id, &to_remove, &extracted, &[])
            .expect("sync");

        let tracks = library.get_playlist_tracks(&playlist.id).expect("tracks");
        assert_eq!(tracks.len(), 1);
        assert_eq!(tracks[0].id, "a");
        assert_eq!(tracks[0].path, moved);
    }

    #[test]
    fn looking_up_a_document_finds_it_under_another_folder_grant() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let stored = format!("{SAF_TREE}primary%3AMusic%2FTelegram%2Fsong.mp3");
        library
            .apply_playlist_sync(&favorites_id, &[], &[sample_track("a", &stored)], &[])
            .expect("seed");

        // The same file, reached through a grant on Music/Telegram itself.
        let queued = "content://com.android.externalstorage.documents/tree/primary%3AMusic%2FTelegram/document/primary%3AMusic%2FTelegram%2Fsong.mp3".to_string();
        let other = "content://com.android.externalstorage.documents/tree/primary%3AMusic%2FTelegram/document/primary%3AMusic%2FTelegram%2Fother.mp3".to_string();
        let found = library
            .get_tracks_by_paths(&[queued, other])
            .expect("lookup");
        assert_eq!(found[0].as_ref().map(|t| t.id.as_str()), Some("a"));
        assert!(found[1].is_none());
    }

    #[test]
    fn untagged_documents_with_one_name_in_two_folders_stay_apart() {
        let a = format!("{SAF_TREE}primary%3AMusic%2FArtist%20One%2FCD1%2F01.mp3");
        let b = format!("{SAF_TREE}primary%3AMusic%2FArtist%20Two%2FCD1%2F01.mp3");
        assert_ne!(
            dedupe_key(&a, "Unknown Artist", "CD1", "01"),
            dedupe_key(&b, "Unknown Artist", "CD1", "01"),
            "an album guessed from the folder scopes the key to that folder"
        );
    }

    #[test]
    fn sync_playlist_to_paths_is_idempotent() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");

        let track = sample_track("stable-id", "/library/track.flac");
        library
            .apply_playlist_sync(&favorites_id, &[], &[track], &[])
            .expect("seed");

        let desired = vec!["/library/track.flac".to_string()];
        let (added, removed) = library
            .sync_playlist_to_paths(&favorites_id, &desired)
            .expect("first reconcile");
        assert_eq!((added, removed), (0, 0));

        let (added2, removed2) = library
            .sync_playlist_to_paths(&favorites_id, &desired)
            .expect("second reconcile");
        assert_eq!((added2, removed2), (0, 0));

        let favorites = library.get_playlist_tracks(&favorites_id).expect("tracks");
        assert_eq!(favorites.len(), 1);
    }

    #[test]
    fn clear_playlist_rejects_synced_folder() {
        let library = open_test_library().expect("library");
        let info = library
            .create_playlist("Synced Mix", Some("/music/synced"))
            .expect("create");
        let err = library
            .clear_playlist(&info.id)
            .expect_err("synced clear should fail");
        assert!(err.to_lowercase().contains("synced"));
    }

    #[test]
    fn remove_from_user_playlist_keeps_library_track() {
        let library = open_test_library().expect("library");
        let playlist = library.create_playlist("Workout", None).expect("create");
        let path = "/music/only-here.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &sample_track("t1", path)).expect("upsert");
            insert_playlist_track_with_connection(&connection, &playlist.id, &id, 0)
                .expect("playlist");
        }

        library
            .remove_track_from_playlist_by_path(&playlist.id, path)
            .expect("remove");

        let default_id = library.default_playlist_id().expect("default");
        assert_eq!(
            library
                .get_playlist_tracks(&default_id)
                .expect("library")
                .len(),
            1,
            "playlist remove must not delete the library row"
        );
        assert!(library
            .get_playlist_tracks(&playlist.id)
            .expect("pl")
            .is_empty());
    }

    #[test]
    fn remove_from_library_deletes_everywhere() {
        let library = open_test_library().expect("library");
        let playlist = library.create_playlist("Mix", None).expect("create");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let path = "/music/gone.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &sample_track("gone", path)).expect("upsert");
            insert_playlist_track_with_connection(&connection, &playlist.id, &id, 0)
                .expect("playlist");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id, 0)
                .expect("favorite");
        }

        library
            .remove_track_from_library(path)
            .expect("remove from library");

        let default_id = library.default_playlist_id().expect("default");
        assert!(library
            .get_playlist_tracks(&default_id)
            .expect("lib")
            .is_empty());
        assert!(library
            .get_playlist_tracks(&playlist.id)
            .expect("pl")
            .is_empty());
        assert!(library.get_favorites().expect("fav").is_empty());
    }

    #[test]
    fn remove_from_user_playlist_keeps_track_if_in_another_playlist() {
        let library = open_test_library().expect("library");
        let a = library.create_playlist("A", None).expect("a");
        let b = library.create_playlist("B", None).expect("b");
        let path = "/music/shared.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &sample_track("t-shared", path)).expect("upsert");
            insert_playlist_track_with_connection(&connection, &a.id, &id, 0).expect("a");
            insert_playlist_track_with_connection(&connection, &b.id, &id, 0).expect("b");
        }

        library
            .remove_track_from_playlist_by_path(&a.id, path)
            .expect("remove from a");

        let default_id = library.default_playlist_id().expect("default");
        let all = library.get_playlist_tracks(&default_id).expect("library");
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].path, path);
        assert_eq!(library.get_playlist_tracks(&b.id).expect("b").len(), 1);
    }

    #[test]
    fn remove_from_favorites_does_not_purge_library_track() {
        let library = open_test_library().expect("library");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let path = "/music/keep-me.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &sample_track("keep", path)).expect("upsert");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id, 0)
                .expect("favorite");
        }

        library
            .remove_track_from_favorites(path)
            .expect("unfavorite");

        let default_id = library.default_playlist_id().expect("default");
        assert_eq!(
            library.get_playlist_tracks(&default_id).expect("all").len(),
            1,
            "unfavoriting must not delete the library row"
        );
    }

    #[test]
    fn clear_user_playlist_keeps_library_tracks() {
        let library = open_test_library().expect("library");
        let playlist = library.create_playlist("Temp", None).expect("create");
        let path = "/music/temp-only.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &sample_track("temp", path)).expect("upsert");
            insert_playlist_track_with_connection(&connection, &playlist.id, &id, 0)
                .expect("insert");
        }

        library.clear_playlist(&playlist.id).expect("clear");

        let default_id = library.default_playlist_id().expect("default");
        assert_eq!(
            library.get_playlist_tracks(&default_id).expect("all").len(),
            1,
            "clearing a playlist must not wipe the library"
        );
    }

    #[test]
    fn reset_library_wipes_tracks_and_user_playlists() {
        let library = open_test_library().expect("library");
        let mix = library
            .create_playlist("Mix", Some("/music/mix"))
            .expect("mix");
        let favorites_id = library.favorites_playlist_id().expect("favorites");
        let library_id = library.default_playlist_id().expect("library");
        let path = "/music/wipe-me.mp3";

        {
            let connection = library.lock_connection().expect("connection");
            let id = upsert_track(&*connection, &sample_track("wipe", path)).expect("upsert");
            insert_playlist_track_with_connection(&connection, &mix.id, &id, 0).expect("mix");
            insert_playlist_track_with_connection(&connection, &favorites_id, &id, 0).expect("fav");
        }

        let (tracks, playlists) = library.reset_library().expect("reset");
        assert_eq!(tracks, 1);
        assert_eq!(playlists, 1);

        let remaining = library.list_playlists(None).expect("list");
        let names: Vec<_> = remaining.iter().map(|p| p.name.as_str()).collect();
        assert!(names.contains(&"Library"));
        assert!(names.contains(&"Favorites"));
        assert!(!names.contains(&"Mix"));
        assert!(library
            .get_playlist_tracks(&library_id)
            .expect("lib")
            .is_empty());
        assert!(library.get_favorites().expect("fav").is_empty());

        let sync: Option<String> = {
            let connection = library.lock_connection().expect("connection");
            connection
                .query_row(
                    "SELECT sync_folder FROM playlists WHERE id = ?1",
                    params![library_id],
                    |row| row.get(0),
                )
                .expect("sync")
        };
        assert!(sync.is_none());
    }

    #[test]
    fn search_tracks_rich_matches_title_artist_album_and_lyrics() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");
            let mut rainy = sample_track("s1", "/m/rainy.flac");
            rainy.title = "Rainy Day".into();
            rainy.artist = "Storm Band".into();
            rainy.album = "Cloud Nine".into();
            rainy.lyrics = Some("walking through the thunder and rain tonight".into());
            upsert_track(&*connection, &rainy).expect("upsert rainy");

            let mut sunny = sample_track("s2", "/m/sunny.flac");
            sunny.title = "Sunny Side".into();
            sunny.artist = "Blue Sky".into();
            sunny.album = "Clear Skies".into();
            sunny.lyrics = Some("nothing but sunshine".into());
            upsert_track(&*connection, &sunny).expect("upsert sunny");
        }

        let by_title = library
            .search_tracks_rich("Rainy", Some(20))
            .expect("title");
        assert_eq!(by_title.len(), 1);
        assert_eq!(by_title[0].track.title, "Rainy Day");
        assert!(by_title[0].matched_fields.iter().any(|f| f == "title"));

        let by_artist = library
            .search_tracks_rich("Storm", Some(20))
            .expect("artist");
        assert_eq!(by_artist.len(), 1);
        assert!(by_artist[0].matched_fields.iter().any(|f| f == "artist"));

        let by_album = library
            .search_tracks_rich("Cloud", Some(20))
            .expect("album");
        assert!(by_album.iter().any(|h| h.track.album == "Cloud Nine"));

        let by_lyrics = library
            .search_tracks_rich("thunder", Some(20))
            .expect("lyrics");
        assert_eq!(by_lyrics.len(), 1);
        assert!(by_lyrics[0].matched_fields.iter().any(|f| f == "lyrics"));
        assert!(by_lyrics[0]
            .lyrics_snippet
            .as_deref()
            .is_some_and(|s| s.to_lowercase().contains("thunder")));
    }

    #[test]
    fn search_tracks_orders_by_title_artist_album_lyrics() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");

            let mut lyrics_hit = sample_track("o1", "/m/lyrics.flac");
            lyrics_hit.title = "Something Else".into();
            lyrics_hit.artist = "Zulu".into();
            lyrics_hit.album = "Zed".into();
            lyrics_hit.lyrics = Some("echo echo echo in the night".into());
            upsert_track(&*connection, &lyrics_hit).expect("lyrics");

            let mut album_hit = sample_track("o2", "/m/album.flac");
            album_hit.title = "Other Song".into();
            album_hit.artist = "Yankee".into();
            album_hit.album = "Echo Chamber".into();
            album_hit.lyrics = None;
            upsert_track(&*connection, &album_hit).expect("album");

            let mut artist_hit = sample_track("o3", "/m/artist.flac");
            artist_hit.title = "Different".into();
            artist_hit.artist = "Echo Park".into();
            artist_hit.album = "West".into();
            artist_hit.lyrics = None;
            upsert_track(&*connection, &artist_hit).expect("artist");

            let mut title_hit = sample_track("o4", "/m/title.flac");
            title_hit.title = "Echo".into();
            title_hit.artist = "Alpha".into();
            title_hit.album = "Beta".into();
            title_hit.lyrics = None;
            upsert_track(&*connection, &title_hit).expect("title");
        }

        let hits = library
            .search_tracks_rich("echo", Some(20))
            .expect("search");
        assert!(
            hits.len() >= 4,
            "expected all four field matches, got {hits:?}"
        );
        assert_eq!(hits[0].track.title, "Echo");
        assert!(hits[0].matched_fields.iter().any(|f| f == "title"));
        assert_eq!(hits[1].track.artist, "Echo Park");
        assert!(hits[1].matched_fields.iter().any(|f| f == "artist"));
        assert_eq!(hits[2].track.album, "Echo Chamber");
        assert!(hits[2].matched_fields.iter().any(|f| f == "album"));
        assert!(hits[3].matched_fields.iter().any(|f| f == "lyrics"));
        assert_eq!(hits[3].track.title, "Something Else");
    }

    // ── Suggestion diversity (genre/vibe recommendations) ────────────────────

    #[test]
    fn cap_tracks_per_artist_limits_per_artist_and_preserves_order() {
        let tracks = vec![
            Track {
                artist: "Metallica".into(),
                ..sample_track("1", "/a1.mp3")
            },
            Track {
                artist: "Metallica".into(),
                ..sample_track("2", "/a2.mp3")
            },
            Track {
                artist: "Metallica".into(),
                ..sample_track("3", "/a3.mp3")
            },
            Track {
                artist: "Slayer".into(),
                ..sample_track("4", "/b1.mp3")
            },
            Track {
                artist: "Metallica".into(),
                ..sample_track("5", "/a4.mp3")
            },
        ];
        let capped = cap_tracks_per_artist(tracks, 2);
        let ids: Vec<&str> = capped.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, vec!["1", "2", "4"]);
    }

    #[test]
    fn cap_tracks_per_artist_matches_case_insensitively() {
        let tracks = vec![
            Track {
                artist: "Metallica".into(),
                ..sample_track("1", "/a1.mp3")
            },
            Track {
                artist: "METALLICA".into(),
                ..sample_track("2", "/a2.mp3")
            },
            Track {
                artist: "  metallica  ".into(),
                ..sample_track("3", "/a3.mp3")
            },
        ];
        let capped = cap_tracks_per_artist(tracks, 1);
        assert_eq!(capped.len(), 1);
        assert_eq!(capped[0].id, "1");
    }

    #[test]
    fn pick_diversity_seed_artists_prioritizes_favorite_then_recent_dedup() {
        let recent = vec![
            Track {
                artist: "Slayer".into(),
                ..sample_track("1", "/1.mp3")
            },
            Track {
                artist: "Metallica".into(),
                ..sample_track("2", "/2.mp3")
            },
            Track {
                artist: "slayer".into(),
                ..sample_track("3", "/3.mp3")
            },
            Track {
                artist: "Megadeth".into(),
                ..sample_track("4", "/4.mp3")
            },
        ];
        let seeds = pick_diversity_seed_artists(Some("Metallica"), &recent, 3);
        assert_eq!(
            seeds,
            vec![
                "Metallica".to_string(),
                "Slayer".to_string(),
                "Megadeth".to_string()
            ]
        );
    }

    #[test]
    fn pick_diversity_seed_artists_skips_empty_favorite() {
        let recent = vec![Track {
            artist: "Slayer".into(),
            ..sample_track("1", "/1.mp3")
        }];
        let seeds = pick_diversity_seed_artists(Some(""), &recent, 3);
        assert_eq!(seeds, vec!["Slayer".to_string()]);
    }

    #[test]
    fn diversity_seed_artists_reflects_favorite_and_recent_history() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");
            let track = Track {
                artist: "Metallica".into(),
                ..sample_track("m0", "/m0.mp3")
            };
            let id = upsert_track(&connection, &track).expect("upsert");
            connection
                .execute(
                    "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                     VALUES (?1, 5, 0, 300, ?2)",
                    params![id, now_timestamp()],
                )
                .expect("listen stats");
        }

        let seeds = library.diversity_seed_artists().expect("seeds");
        assert_eq!(seeds, vec!["Metallica".to_string()]);
    }

    #[test]
    fn artists_needing_enrichment_filters_fresh_cache_and_includes_missing_and_stale() {
        let library = open_test_library().expect("library");
        let now = now_timestamp();
        {
            let connection = library.lock_connection().expect("connection");
            connection
                .execute(
                    "INSERT INTO artist_enrichment (artist_key, artist_name, mbid, tags, status, fetched_at, profile_version)
                     VALUES ('metallica', 'Metallica', NULL, NULL, 'ok', ?1, ?2)",
                    params![now, ARTIST_ENRICHMENT_PROFILE_VERSION],
                )
                .expect("insert fresh");
            connection
                .execute(
                    "INSERT INTO artist_enrichment (artist_key, artist_name, mbid, tags, status, fetched_at, profile_version)
                     VALUES ('slayer', 'Slayer', NULL, NULL, 'ok', ?1, ?2)",
                    params![now - 40 * 24 * 60 * 60, ARTIST_ENRICHMENT_PROFILE_VERSION],
                )
                .expect("insert stale");
        }

        let names = vec![
            "Metallica".to_string(),
            "Slayer".to_string(),
            "Megadeth".to_string(),
        ];
        let needing = library.artists_needing_enrichment(&names).expect("query");
        assert_eq!(needing, vec!["Slayer".to_string(), "Megadeth".to_string()]);
    }

    #[test]
    fn artists_needing_enrichment_forces_refresh_when_cache_predates_current_profile_version() {
        let library = open_test_library().expect("library");
        let now = now_timestamp();
        {
            let connection = library.lock_connection().expect("connection");
            // Fresh by TTL, but saved under an older profile version (e.g.
            // before cover-art support existed), so it must still be refreshed.
            connection
                .execute(
                    "INSERT INTO artist_enrichment (artist_key, artist_name, mbid, tags, status, fetched_at, profile_version)
                     VALUES ('pantera', 'Pantera', NULL, NULL, 'ok', ?1, ?2)",
                    params![now, ARTIST_ENRICHMENT_PROFILE_VERSION - 1],
                )
                .expect("insert version-stale");
        }

        let needing = library
            .artists_needing_enrichment(&["Pantera".to_string()])
            .expect("query");
        assert_eq!(
            needing,
            vec!["Pantera".to_string()],
            "a fresh-by-TTL row saved under an older profile version must still be flagged as needing refresh"
        );
    }

    fn sample_similar(name: &str, score: f64) -> crate::enrichment::SimilarArtistEntry {
        crate::enrichment::SimilarArtistEntry {
            name: name.to_string(),
            mbid: None,
            score,
            cover_release_group_mbid: None,
        }
    }

    #[test]
    fn save_artist_enrichment_round_trips_and_replaces_similar_on_refresh() {
        let library = open_test_library().expect("library");
        library
            .save_artist_enrichment(
                "Metallica",
                Some("65f4f0c5-ef9e-490c-aee3-909e7ae6b2ab"),
                &["heavy metal".to_string(), "thrash metal".to_string()],
                &[
                    sample_similar("Slayer", 100.0),
                    sample_similar("Megadeth", 90.0),
                ],
                "ok",
            )
            .expect("save");

        let needing = library
            .artists_needing_enrichment(&["Metallica".to_string()])
            .expect("check");
        assert!(
            needing.is_empty(),
            "freshly saved artist should not need refresh"
        );

        // A refresh should replace the similar-artist set, not accumulate it.
        library
            .save_artist_enrichment(
                "Metallica",
                Some("65f4f0c5-ef9e-490c-aee3-909e7ae6b2ab"),
                &["heavy metal".to_string()],
                &[sample_similar("Anthrax", 80.0)],
                "ok",
            )
            .expect("re-save");

        let connection = library.lock_connection().expect("connection");
        let similar_count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM artist_similar WHERE artist_key = 'metallica'",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(similar_count, 1);
    }

    #[test]
    fn get_home_suggestions_surfaces_owned_similar_artist_without_flooding_favorite() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");
            for i in 0..6 {
                let track = Track {
                    artist: "Metallica".into(),
                    album: "Master of Puppets".into(),
                    ..sample_track(&format!("m{i}"), &format!("/m{i}.mp3"))
                };
                let id = upsert_track(&connection, &track).expect("upsert metallica");
                connection
                    .execute(
                        "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                         VALUES (?1, 5, 0, 300, ?2)",
                        params![id, now_timestamp()],
                    )
                    .expect("listen stats");
            }
            for i in 0..2 {
                let track = Track {
                    artist: "Slayer".into(),
                    album: "Reign in Blood".into(),
                    ..sample_track(&format!("s{i}"), &format!("/s{i}.mp3"))
                };
                upsert_track(&connection, &track).expect("upsert slayer");
            }
            connection
                .execute(
                    "INSERT INTO artist_similar (artist_key, similar_name, score, fetched_at)
                     VALUES ('metallica', 'Slayer', 100.0, ?1)",
                    params![now_timestamp()],
                )
                .expect("insert similar");
        }

        let suggestions = library.get_home_suggestions(None).expect("suggestions");
        let all: Vec<&Track> = suggestions
            .featured
            .iter()
            .chain(suggestions.mix.iter())
            .chain(suggestions.more.iter())
            .collect();

        let metallica_count = all.iter().filter(|t| t.artist == "Metallica").count();
        assert!(
            metallica_count <= MAX_TRACKS_PER_ARTIST_IN_SUGGESTIONS,
            "expected the per-artist cap to hold, got {metallica_count}"
        );
        assert!(
            all.iter().any(|t| t.artist == "Slayer"),
            "expected an owned similar artist to surface in suggestions"
        );
    }

    #[test]
    fn get_home_suggestions_lists_non_owned_similar_artist_as_discovery() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");
            let track = Track {
                artist: "Metallica".into(),
                ..sample_track("m0", "/m0.mp3")
            };
            let id = upsert_track(&connection, &track).expect("upsert");
            connection
                .execute(
                    "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                     VALUES (?1, 5, 0, 300, ?2)",
                    params![id, now_timestamp()],
                )
                .expect("listen stats");
            connection
                .execute(
                    "INSERT INTO artist_similar (artist_key, similar_name, score, fetched_at)
                     VALUES ('metallica', 'Anthrax', 90.0, ?1)",
                    params![now_timestamp()],
                )
                .expect("insert similar");
        }

        let suggestions = library.get_home_suggestions(None).expect("suggestions");
        let anthrax = suggestions
            .discovery
            .iter()
            .find(|d| d.name == "Anthrax" && d.similar_to == "Metallica");
        assert!(
            anthrax.is_some(),
            "expected a non-owned similar artist to appear in discovery, got {:?}",
            suggestions.discovery
        );
        assert_eq!(
            anthrax.unwrap().cover_url,
            None,
            "no cover was cached for this row, so cover_url must stay absent rather than a broken link"
        );
        assert!(
            !suggestions.discovery.iter().any(|d| d.name == "Metallica"),
            "the owned seed artist itself must never appear as a discovery suggestion"
        );
    }

    #[test]
    fn get_home_suggestions_balances_discovery_across_multiple_seed_artists() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");
            let metallica = Track {
                artist: "Metallica".into(),
                ..sample_track("m0", "/m0.mp3")
            };
            let metallica_id = upsert_track(&connection, &metallica).expect("upsert metallica");
            connection
                .execute(
                    "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                     VALUES (?1, 10, 0, 1000, ?2)",
                    params![metallica_id, now_timestamp()],
                )
                .expect("listen stats metallica");

            let slayer = Track {
                artist: "Slayer".into(),
                ..sample_track("s0", "/s0.mp3")
            };
            let slayer_id = upsert_track(&connection, &slayer).expect("upsert slayer");
            connection
                .execute(
                    "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                     VALUES (?1, 5, 0, 300, ?2)",
                    params![slayer_id, now_timestamp()],
                )
                .expect("listen stats slayer");

            // Metallica alone has more non-owned similar artists than the
            // whole discovery cap, so it must not be able to crowd out Slayer.
            for i in 0..10 {
                connection
                    .execute(
                        "INSERT INTO artist_similar (artist_key, similar_name, score, fetched_at)
                         VALUES ('metallica', ?1, ?2, ?3)",
                        params![
                            format!("Metallica Similar {i}"),
                            100.0 - i as f64,
                            now_timestamp()
                        ],
                    )
                    .expect("insert metallica similar");
            }
            connection
                .execute(
                    "INSERT INTO artist_similar (artist_key, similar_name, score, fetched_at)
                     VALUES ('slayer', 'Exodus', 90.0, ?1)",
                    params![now_timestamp()],
                )
                .expect("insert slayer similar");
        }

        let suggestions = library.get_home_suggestions(None).expect("suggestions");
        assert!(
            suggestions
                .discovery
                .iter()
                .any(|d| d.similar_to == "Slayer"),
            "expected discovery to include a pick derived from a second seed artist, got {:?}",
            suggestions.discovery
        );
    }

    #[test]
    fn get_home_suggestions_includes_cover_url_when_cached() {
        let library = open_test_library().expect("library");
        {
            let connection = library.lock_connection().expect("connection");
            let track = Track {
                artist: "Metallica".into(),
                ..sample_track("m0", "/m0.mp3")
            };
            let id = upsert_track(&connection, &track).expect("upsert");
            connection
                .execute(
                    "INSERT INTO listen_stats (track_id, play_count, skip_count, listen_seconds, last_played_at)
                     VALUES (?1, 5, 0, 300, ?2)",
                    params![id, now_timestamp()],
                )
                .expect("listen stats");
            connection
                .execute(
                    "INSERT INTO artist_similar (artist_key, similar_name, similar_mbid, cover_release_group_mbid, score, fetched_at)
                     VALUES ('metallica', 'Anthrax', 'artist-mbid', 'f1afec0b-26dd-3db5-9aa1-c91229a74a24', 90.0, ?1)",
                    params![now_timestamp()],
                )
                .expect("insert similar");
        }

        let suggestions = library.get_home_suggestions(None).expect("suggestions");
        let anthrax = suggestions
            .discovery
            .iter()
            .find(|d| d.name == "Anthrax")
            .expect("anthrax in discovery");
        assert_eq!(
            anthrax.cover_url.as_deref(),
            Some("https://coverartarchive.org/release-group/f1afec0b-26dd-3db5-9aa1-c91229a74a24/front-250")
        );
    }

    #[test]
    fn id_prefix_matches_only_whole_prefixes() {
        let library = open_test_library().unwrap();
        // Real track ids are UUIDs, which is what makes a hex prefix useful.
        let id = Uuid::new_v4().to_string();
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track(&id, "/music/song.mp3")).unwrap();
        }

        let hits = library
            .find_tracks_by_id_prefix(&id[..8])
            .expect("query ran");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, id);

        assert!(library
            .find_tracks_by_id_prefix("zzzzzzzz")
            .unwrap()
            .is_empty());
        // Underscore and percent are LIKE wildcards. Typing either should
        // match nothing rather than everything.
        assert!(library.find_tracks_by_id_prefix("%").unwrap().is_empty());
        assert!(library
            .find_tracks_by_id_prefix("________")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn id_prefix_query_is_capped() {
        let library = open_test_library().unwrap();
        {
            let connection = library.lock_connection().unwrap();
            for n in 0..12 {
                upsert_track(
                    &*connection,
                    &sample_track(&Uuid::new_v4().to_string(), &format!("/music/{n}.mp3")),
                )
                .unwrap();
            }
        }
        // An empty prefix matches every row, so the LIMIT is the only thing
        // stopping the error path from loading a large library.
        assert_eq!(library.find_tracks_by_id_prefix("").unwrap().len(), 10);
    }

    #[test]
    fn count_tracks_counts_library_rows_only() {
        let library = open_test_library().unwrap();
        assert_eq!(library.count_tracks().unwrap(), 0);
        {
            let connection = library.lock_connection().unwrap();
            for n in 0..2 {
                upsert_track(
                    &*connection,
                    &sample_track(&Uuid::new_v4().to_string(), &format!("/music/{n}.mp3")),
                )
                .unwrap();
            }
        }
        // A cached stream is playable but is not part of the library.
        library
            .upsert_cached_source_track(
                &sample_track("ignored", "/cache/deezer/9.mp3"),
                "deezer",
                "9",
                "https://example.com/9.mp3",
            )
            .unwrap();
        assert_eq!(library.count_tracks().unwrap(), 2);
    }

    /// A directory holding files that look like audio but are not. The repo
    /// ships no audio fixtures and these tests need none: the point is that
    /// the callback fires once per file and that failures come back.
    fn unreadable_audio_dir(count: usize) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wave-test-import-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for n in 0..count {
            std::fs::write(dir.join(format!("{n}.mp3")), b"not audio").unwrap();
        }
        dir
    }

    #[test]
    fn import_reports_progress_for_every_file() {
        let library = open_test_library().unwrap();
        let dir = unreadable_audio_dir(2);

        let mut seen: Vec<(usize, usize)> = Vec::new();
        let (tracks, failed) = library
            .index_directory_with_progress(
                None,
                None,
                dir.to_string_lossy().to_string(),
                &mut |done, total, _path| seen.push((done, total)),
            )
            .expect("import ran");

        assert!(tracks.is_empty());
        assert_eq!(failed.len(), 2, "both unreadable files are reported back");
        // The counter climbs and the total holds. WalkDir promises no order,
        // but these pairs do not depend on one.
        assert_eq!(seen, vec![(1, 2), (2, 2)]);
        std::fs::remove_dir_all(&dir).ok();
    }

    // macOS and Windows refuse to create a name that is not valid UTF-8.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_file_name_that_is_not_utf8_is_reported() {
        use std::os::unix::ffi::OsStrExt;
        let dir = std::env::temp_dir().join(format!("wave-test-utf8-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("fine.mp3"), b"").unwrap();
        std::fs::write(dir.join(std::ffi::OsStr::from_bytes(b"caf\xe9.mp3")), b"").unwrap();

        let (paths, unreadable) = audio_files_under(&dir);
        assert_eq!(paths.len(), 1);
        assert_eq!(unreadable.len(), 1);
        assert!(unreadable[0].ends_with("not valid UTF-8"));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// A few silent PCM frames. Symphonia can probe this, so the import loop
    /// reaches the "is this track new?" decision instead of the skip path.
    fn write_silent_wav(path: &std::path::Path) {
        let samples = vec![0u8; 8];
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36u32 + samples.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&8000u32.to_le_bytes());
        wav.extend_from_slice(&16000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(samples.len() as u32).to_le_bytes());
        wav.extend_from_slice(&samples);
        std::fs::write(path, wav).unwrap();
    }

    fn import_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wave-test-import-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    #[test]
    fn searching_playlists_counts_the_library_like_listing_does() {
        let library = open_test_library().unwrap();
        let library_id = library.default_playlist_id().unwrap();
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track("one", "/music/one.flac")).unwrap();
        }
        let listed = library.list_playlists(None).unwrap();
        let found = library.search_playlists("Lib").unwrap();
        let count_in = |rows: &[PlaylistInfo]| {
            rows.iter()
                .find(|p| p.id == library_id)
                .map(|p| p.track_count)
        };
        assert_eq!(count_in(&listed), Some(1));
        assert_eq!(count_in(&found), Some(1));
    }

    #[test]
    fn the_library_view_is_left_alone_once_it_is_current() {
        let library = open_test_library().unwrap();
        let connection = library.lock_connection().unwrap();
        let stored = |c: &Connection| -> String {
            c.query_row(
                "SELECT sql FROM sqlite_master WHERE name = 'library_tracks'",
                [],
                |row| row.get(0),
            )
            .unwrap()
        };
        // Stored text must match exactly, or every open would rebuild it.
        assert_eq!(stored(&connection), LIBRARY_TRACKS_VIEW_SQL);
        connection
            .execute_batch(
                "DROP VIEW library_tracks;
                 CREATE VIEW library_tracks AS SELECT * FROM tracks;",
            )
            .unwrap();
        ensure_library_tracks_view(&connection).unwrap();
        assert_eq!(stored(&connection), LIBRARY_TRACKS_VIEW_SQL);
        ensure_library_tracks_view(&connection).unwrap();
    }

    #[test]
    fn the_local_library_view_is_left_alone_once_it_is_current() {
        let library = open_test_library().unwrap();
        let connection = library.lock_connection().unwrap();
        let stored = |c: &Connection| -> String {
            c.query_row(
                "SELECT sql FROM sqlite_master WHERE name = 'local_library_tracks'",
                [],
                |row| row.get(0),
            )
            .unwrap()
        };
        assert_eq!(stored(&connection), LOCAL_LIBRARY_TRACKS_VIEW_SQL);
        connection
            .execute_batch(
                "DROP VIEW local_library_tracks;
                 CREATE VIEW local_library_tracks AS SELECT * FROM tracks;",
            )
            .unwrap();
        ensure_local_library_tracks_view(&connection).unwrap();
        assert_eq!(stored(&connection), LOCAL_LIBRARY_TRACKS_VIEW_SQL);
        ensure_local_library_tracks_view(&connection).unwrap();
    }

    fn insert_remote_row(
        library: &Library,
        remote_source_id: &str,
        remote_id: &str,
        visible: bool,
    ) -> rusqlite::Result<usize> {
        let connection = library.lock_connection().unwrap();
        connection.execute(
            "INSERT INTO tracks (id, path, name, title, artist, album, format, file_size,
                                 modified_at, indexed_at, source_provider, source_id,
                                 source_state, remote_source_id, remote_visible)
             VALUES (?1, ?2, 'r.flac', 'Remote Song', 'Remote Artist', 'Remote Album', 'FLAC',
                     1, 1, 1, ?6, ?3, 'remote', ?4, ?5)",
            params![
                format!("{remote_source_id}-{remote_id}"),
                format!("wave-remote://{remote_source_id}/{remote_id}"),
                remote_id,
                remote_source_id,
                visible as i64,
                if remote_source_id == "wave-peer" {
                    "wave"
                } else {
                    "plex"
                },
            ],
        )
    }

    #[test]
    fn library_folder_sync_never_deletes_remote_rows() {
        let library = open_test_library().unwrap();
        let default_id = library.default_playlist_id().unwrap();
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track("local", "/m/a.mp3")).unwrap();
        }
        insert_remote_row(&library, "s1", "1", true).unwrap();

        let (to_remove, _) = library
            .diff_playlist_paths(&default_id, &["/m/a.mp3".to_string()])
            .unwrap();
        assert!(
            !to_remove.iter().any(|p| p.starts_with("wave-remote://")),
            "{to_remove:?}"
        );

        library
            .apply_playlist_sync(&default_id, &to_remove, &[], &[])
            .unwrap();
        let connection = library.lock_connection().unwrap();
        let remote_rows: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM tracks WHERE path = 'wave-remote://s1/1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remote_rows, 1);
    }

    #[test]
    fn two_sources_may_share_a_remote_id() {
        let library = open_test_library().unwrap();
        insert_remote_row(&library, "s1", "100", true).unwrap();
        insert_remote_row(&library, "s2", "100", true).unwrap();

        // The same source cannot hold one remote id twice.
        let connection = library.lock_connection().unwrap();
        let duplicate = connection.execute(
            "INSERT INTO tracks (id, path, name, title, artist, album, format, file_size,
                                 modified_at, indexed_at, source_provider, source_id,
                                 source_state, remote_source_id)
             VALUES ('dup', 'wave-remote://s1/dup', 'r', 'r', 'r', 'r', 'FLAC', 1, 1, 1,
                     'plex', '100', 'remote', 's1')",
            [],
        );
        assert!(duplicate.is_err());

        // Search-source rows still conflict on (source_provider, source_id).
        let search_row = |id: &str| {
            connection.execute(
                "INSERT INTO tracks (id, path, name, title, artist, album, format, file_size,
                                     modified_at, indexed_at, source_provider, source_id,
                                     source_state)
                 VALUES (?1, ?2, 'r', 'r', 'r', 'r', 'MP3', 1, 1, 1, 'deezer', '7', 'cached')",
                params![id, format!("/cache/{id}.mp3")],
            )
        };
        search_row("a").unwrap();
        assert!(search_row("b").is_err());
    }

    #[test]
    fn hidden_remote_rows_stay_out_of_library_listing() {
        let library = open_test_library().unwrap();
        insert_remote_row(&library, "s1", "1", false).unwrap();

        let listed = |library: &Library| {
            let tracks = library.get_default_playlist_tracks().unwrap();
            let albums = library.list_albums().unwrap();
            (tracks.len(), albums.len())
        };
        assert_eq!(listed(&library), (0, 0));

        library
            .lock_connection()
            .unwrap()
            .execute("UPDATE tracks SET remote_visible = 1", [])
            .unwrap();
        assert_eq!(listed(&library), (1, 1));
        assert_eq!(
            library.get_tracks_by_artist("Remote Artist").unwrap().len(),
            1
        );
        assert_eq!(
            library
                .get_tracks_by_album("Remote Album", None)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn an_import_does_not_count_a_tag_duplicate_the_startup_dedupe_removes() {
        let library = open_test_library().unwrap();
        let dir = import_dir();
        // Same folder and stem, so the same fallback artist, album and title.
        write_silent_wav(&dir.join("song.wav"));
        write_silent_wav(&dir.join("song.wave"));

        let (tracks, failed) = library
            .index_directory_with_progress(
                None,
                None,
                dir.to_string_lossy().to_string(),
                &mut |_, _, _| {},
            )
            .expect("import ran");
        assert_eq!(tracks.len(), 1);
        assert_eq!(failed.len(), 1, "{failed:?}");
        assert!(failed[0].contains("same artist, album and title"));

        let rows: i64 = library
            .lock_connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM tracks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 1, "what was counted is what is stored");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_playlist_import_keeps_the_file_order_and_reuses_known_tracks() {
        let library = open_test_library().unwrap();
        let dir = import_dir();
        for name in ["a.wav", "b.wav", "c.wav"] {
            write_silent_wav(&dir.join(name));
        }
        let known = dir.join("b.wav").to_string_lossy().into_owned();
        library
            .add_track_to_default_playlist(known.clone())
            .unwrap();
        let list = dir.join("list.m3u");
        std::fs::write(&list, "#EXTM3U\nc.wav\nb.wav\nmissing.wav\na.wav\nc.wav\n").unwrap();

        let (id, added) = library
            .import_playlist_file(&list.to_string_lossy(), None)
            .unwrap();
        assert_eq!(added, 3, "the missing file and the repeat are not added");
        let names: Vec<String> = library
            .get_playlist_tracks(&id)
            .unwrap()
            .into_iter()
            .map(|t| t.name)
            .collect();
        assert_eq!(names, vec!["c.wav", "b.wav", "a.wav"]);
        let rows: i64 = library
            .read_connection()
            .query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 3, "b.wav was already known and is not stored twice");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn library_reimport_does_not_count_tracks_already_in_the_table() {
        let library = open_test_library().unwrap();
        let dir = import_dir();
        let already = dir.join("already.wav");
        let fresh = dir.join("fresh.wav");
        write_silent_wav(&already);
        write_silent_wav(&fresh);

        // The GUI indexes the Library playlist as the tracks table itself
        // and never writes playlist_tracks for it. Seed that shape.
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(
                &*connection,
                &sample_track("seed", &already.to_string_lossy()),
            )
            .unwrap();
        }

        let (tracks, failed) = library
            .index_directory_with_progress(
                None,
                None,
                dir.to_string_lossy().to_string(),
                &mut |_, _, _| {},
            )
            .expect("import ran");
        assert!(failed.is_empty(), "{failed:?}");
        let names: Vec<_> = tracks
            .iter()
            .filter_map(|t| std::path::Path::new(&t.path).file_name())
            .filter_map(|n| n.to_str())
            .collect();
        assert_eq!(names, vec!["fresh.wav"]);

        let playlist_id = library.default_playlist_id().unwrap();
        let links: i64 = library
            .lock_connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM playlist_tracks WHERE playlist_id = ?1",
                params![playlist_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(links, 0, "Library membership is not playlist_tracks");

        let (again, failed) = library
            .index_directory_with_progress(
                None,
                None,
                dir.to_string_lossy().to_string(),
                &mut |_, _, _| {},
            )
            .expect("second import ran");
        assert!(failed.is_empty(), "{failed:?}");
        assert!(again.is_empty(), "a second pass adds nothing");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn named_playlist_import_counts_a_track_new_to_that_playlist() {
        let library = open_test_library().unwrap();
        let dir = import_dir();
        let path = dir.join("song.wav");
        write_silent_wav(&path);
        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track("seed", &path.to_string_lossy())).unwrap();
        }

        let (tracks, failed) = library
            .index_directory_with_progress(
                None,
                Some("Mixtape".to_string()),
                dir.to_string_lossy().to_string(),
                &mut |_, _, _| {},
            )
            .expect("import ran");
        assert!(failed.is_empty(), "{failed:?}");
        assert_eq!(tracks.len(), 1, "the file is new to this playlist");

        let (again, _) = library
            .index_directory_with_progress(
                None,
                Some("Mixtape".to_string()),
                dir.to_string_lossy().to_string(),
                &mut |_, _, _| {},
            )
            .expect("second import ran");
        assert!(again.is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn adding_known_songs_keeps_their_order_and_skips_ones_already_there() {
        let library = open_test_library().unwrap();
        let playlist = library.create_playlist("Picks", None).unwrap();
        {
            let connection = library.lock_connection().unwrap();
            for (id, title) in [("a", "Alpha"), ("b", "Bravo"), ("c", "Charlie")] {
                let track = Track {
                    title: title.into(),
                    ..sample_track(id, &format!("/music/{id}.mp3"))
                };
                upsert_track(&*connection, &track).unwrap();
            }
        }
        let known = |ids: &[&str]| -> Vec<ImportEntry> {
            ids.iter()
                .map(|id| ImportEntry::Known(id.to_string()))
                .collect()
        };

        let added = library
            .append_import_entries(&playlist.id, &known(&["c", "a"]))
            .unwrap();
        assert_eq!(added, 2);
        let added = library
            .append_import_entries(&playlist.id, &known(&["a", "b", "c"]))
            .unwrap();
        assert_eq!(added, 1, "only the song new to the playlist is added");

        let order: Vec<String> = library
            .get_playlist_tracks(&playlist.id)
            .unwrap()
            .into_iter()
            .map(|track| track.title)
            .collect();
        assert_eq!(order, vec!["Charlie", "Alpha", "Bravo"]);
    }

    #[test]
    fn the_revision_moves_when_songs_join_or_leave_and_not_on_tag_edits() {
        let library = open_test_library().unwrap();
        let playlist = library.create_playlist("Mix", None).unwrap();
        let start = library.revision().unwrap();

        {
            let connection = library.lock_connection().unwrap();
            upsert_track(&*connection, &sample_track("a", "/music/a.mp3")).unwrap();
        }
        let added = library.revision().unwrap();
        assert!(added > start, "a new song");

        {
            let connection = library.lock_connection().unwrap();
            connection
                .execute("UPDATE tracks SET title = 'Renamed' WHERE id = 'a'", [])
                .unwrap();
            upsert_track(&*connection, &sample_track("a", "/music/a.mp3")).unwrap();
        }
        assert_eq!(library.revision().unwrap(), added, "same song, same path");

        library
            .append_import_entries(&playlist.id, &[ImportEntry::Known("a".into())])
            .unwrap();
        let linked = library.revision().unwrap();
        assert!(linked > added, "joined a playlist");

        library
            .remove_track_from_playlist_by_path(&playlist.id, "/music/a.mp3")
            .unwrap();
        assert!(library.revision().unwrap() > linked, "left a playlist");
    }

    #[test]
    fn queue_source_paths_list_a_playlist_in_its_order() {
        let library = open_test_library().unwrap();
        let playlist = library.create_playlist("Mix", None).unwrap();
        {
            let connection = library.lock_connection().unwrap();
            for id in ["a", "b"] {
                let track = Track {
                    title: id.into(),
                    ..sample_track(id, &format!("/music/{id}.mp3"))
                };
                upsert_track(&*connection, &track).unwrap();
            }
        }
        library
            .append_import_entries(
                &playlist.id,
                &[
                    ImportEntry::Known("b".into()),
                    ImportEntry::Known("a".into()),
                ],
            )
            .unwrap();
        assert_eq!(
            library.queue_source_paths(&playlist.id).unwrap(),
            ["/music/b.mp3", "/music/a.mp3"]
        );
        let library_id = library.default_playlist_id().unwrap();
        assert_eq!(library.queue_source_paths(&library_id).unwrap().len(), 2);
    }
}
