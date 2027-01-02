// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::{MediaSourceStream, MediaSourceStreamOptions};
use symphonia::core::meta::{MetadataOptions, StandardTagKey, StandardVisualKey, Tag, Visual};
use symphonia::core::probe::Hint;
use uuid::Uuid;

const MAX_EMBEDDED_ART_BYTES: usize = 8 * 1024 * 1024;
const ONLINE_LOOKUP_TIMEOUT_SECONDS: u64 = 5;
// MusicBrainz and LRCLIB ask for the real version and a way to reach us.
const USER_AGENT: &str = concat!(
    "Wave/",
    env!("CARGO_PKG_VERSION"),
    " (https://github.com/BMDarkLight/Wave)"
);

fn metadata_client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(Duration::from_secs(ONLINE_LOOKUP_TIMEOUT_SECONDS))
            .user_agent(USER_AGENT)
            .build()
            .expect("failed to build metadata HTTP client")
    })
}

pub(crate) const SUPPORTED_EXTENSIONS: &[&str] = &[
    "aac", "aiff", "alac", "caf", "flac", "m4a", "m4b", "m4p", "mka", "mkv", "mp1", "mp2", "mp3",
    "mp4", "oga", "ogg", "opus", "wav", "wave", "weba",
];

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Track {
    pub id: String,
    pub path: String,
    pub name: String,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i32>,
    pub track_number: Option<i32>,
    pub disc_number: Option<i32>,
    pub format: String,
    pub duration_seconds: Option<f64>,
    pub sample_rate: Option<i32>,
    pub channels: Option<i32>,
    pub bit_depth: Option<i32>,
    pub lyrics: Option<String>,
    pub lyrics_source: Option<String>,
    /// Whether the lyrics are synced to the music. Set even in list rows,
    /// which leave the lyrics text itself out to stay small.
    #[serde(default)]
    pub has_synced_lyrics: bool,
    /// Absolute thumb path (or legacy data URL). Never a full-size image in list payloads.
    pub cover_art_data_url: Option<String>,
    pub cover_art_mime: Option<String>,
    pub cover_art_source: Option<String>,
    /// Shared album-art row id (content hash of the thumb JPEG).
    #[serde(default)]
    pub album_art_id: Option<String>,
    pub fingerprint_sha256: Option<String>,
    pub acoustid_fingerprint: Option<String>,
    pub musicbrainz_recording_id: Option<String>,
    pub file_size: i64,
    pub modified_at: i64,
    pub indexed_at: i64,
    pub is_saf_uri: bool,
    /// Remote provider this track came from; `None` for locally indexed files.
    #[serde(default)]
    pub source_provider: Option<String>,
    /// `None` local, `"cached"` streamed only, `"downloaded"` kept. Drives the
    /// preview badge and the download affordance in the UI.
    #[serde(default)]
    pub source_state: Option<String>,
    /// Remote library source this track belongs to; `None` for local files
    /// and search-source rows.
    #[serde(default)]
    pub remote_source_id: Option<String>,
    /// Remote tracks only: `None` not cached, `"partial"` or `"complete"`.
    #[serde(default)]
    pub cache_state: Option<String>,
    /// The remote server no longer lists this track.
    #[serde(default)]
    pub remote_missing: bool,
}

#[derive(Default)]
struct Tags {
    title: Option<String>,
    artist: Option<String>,
    album: Option<String>,
    album_artist: Option<String>,
    genre: Option<String>,
    year: Option<i32>,
    track_number: Option<i32>,
    disc_number: Option<i32>,
    lyrics: Option<String>,
    acoustid_fingerprint: Option<String>,
    musicbrainz_recording_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MusicBrainzSearch {
    recordings: Option<Vec<MusicBrainzRecording>>,
}

#[derive(Debug, Deserialize)]
struct MusicBrainzRecording {
    releases: Option<Vec<MusicBrainzRelease>>,
}

#[derive(Debug, Deserialize)]
struct MusicBrainzRelease {
    id: String,
}

pub fn supported_audio_extensions() -> Vec<String> {
    SUPPORTED_EXTENSIONS
        .iter()
        .map(|value| value.to_string())
        .collect()
}

pub fn is_supported_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            SUPPORTED_EXTENSIONS
                .iter()
                .any(|supported| supported.eq_ignore_ascii_case(extension))
        })
        .unwrap_or(false)
}

/// Extract tags + embedded cover thumb. Online Cover Art Archive lookup is
/// skipped here so sync stays fast; call [`enrich_cover_art_online`] later.
pub fn extract_track(app: Option<&tauri::AppHandle>, path: &str) -> Result<Track, String> {
    extract_track_with_options(app, path, false, true)
}

/// Bulk import variant: skips full-file SHA-256 (very expensive on large
/// libraries) so folder indexing stays responsive. Dedup still uses path.
pub fn extract_track_for_bulk(app: Option<&tauri::AppHandle>, path: &str) -> Result<Track, String> {
    extract_track_with_options(app, path, false, false)
}

/// Like [`extract_track`], optionally running online cover enrichment inline.
pub fn extract_track_with_options(
    app: Option<&tauri::AppHandle>,
    path: &str,
    online_cover: bool,
    compute_fingerprint: bool,
) -> Result<Track, String> {
    if path.starts_with("content://") {
        return extract_track_content_uri(app, path, online_cover);
    }

    let path_buf = PathBuf::from(path);
    if !path_buf.is_file() {
        return Err("Audio file does not exist".to_string());
    }
    if !is_supported_audio_file(&path_buf) {
        return Err("Unsupported audio file extension".to_string());
    }

    let metadata = std::fs::metadata(&path_buf)
        .map_err(|error| format!("Failed to read file metadata: {error}"))?;
    let file_size = metadata.len() as i64;
    let modified_at = timestamp(metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH));
    let indexed_at = timestamp(SystemTime::now());

    let fingerprint_sha256 = if compute_fingerprint {
        hash_file_sha256(&path_buf).ok()
    } else {
        None
    };

    let file =
        File::open(&path_buf).map_err(|error| format!("Failed to open audio file: {error}"))?;
    let source = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    if let Some(extension) = path_buf
        .extension()
        .and_then(|extension| extension.to_str())
    {
        hint.with_extension(extension);
    }

    let mut probed = symphonia::default::get_probe()
        .format(
            &hint,
            source,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|error| format!("Failed to inspect audio file: {error}"))?;

    let mut format = probed.format;
    let codec_params = format
        .tracks()
        .iter()
        .find(|track| track.codec_params.codec != symphonia::core::codecs::CODEC_TYPE_NULL)
        .map(|track| &track.codec_params);

    let duration_seconds = codec_params.and_then(|params| {
        params
            .time_base
            .zip(params.n_frames)
            .map(|(time_base, frames)| {
                let time = time_base.calc_time(frames);
                time.seconds as f64 + time.frac
            })
    });
    let sample_rate = codec_params
        .and_then(|params| params.sample_rate)
        .map(|value| value as i32);
    let channels = codec_params
        .and_then(|params| params.channels)
        .map(|channels| channels.count() as i32);
    let bit_depth = codec_params
        .and_then(|params| params.bits_per_sample.or(params.bits_per_coded_sample))
        .map(|value| value as i32);

    let mut tags = Tags::default();
    let mut cover_art = None;
    if keeps_tags_in_id3_chunk(&path_buf) {
        cover_art = merge_lofty_tags(&mut tags, &path_buf);
    }
    if let Some(metadata) = probed.metadata.get() {
        if let Some(revision) = metadata.current() {
            merge_tags(&mut tags, revision.tags());
            cover_art = cover_art.or_else(|| extract_cover_art(revision.visuals()));
        }
    }
    if let Some(revision) = format.metadata().current() {
        merge_tags(&mut tags, revision.tags());
        cover_art = cover_art.or_else(|| extract_cover_art(revision.visuals()));
    }

    let fallback = fallback_fields(&path_buf);
    let name = path_buf
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Unknown")
        .to_string();
    let extension = path_buf
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("Audio")
        .to_uppercase();

    let lyrics = tags.lyrics.or_else(|| read_sidecar_lyrics(&path_buf));
    let lyrics_source = lyrics.as_ref().map(|_| "embedded-or-sidecar".to_string());

    let track_id = Uuid::new_v4().to_string();
    let mut track = Track {
        id: track_id.clone(),
        path: path.to_string(),
        name,
        title: tags.title.unwrap_or(fallback.title),
        artist: tags.artist.unwrap_or(fallback.artist),
        album: tags.album.unwrap_or(fallback.album),
        album_artist: tags.album_artist,
        genre: tags.genre,
        year: tags.year,
        track_number: tags.track_number.or(fallback.track_number),
        disc_number: tags.disc_number,
        format: extension,
        duration_seconds,
        sample_rate,
        channels,
        bit_depth,
        has_synced_lyrics: lyrics.as_deref().is_some_and(crate::lyrics::is_synced),
        lyrics,
        lyrics_source,
        cover_art_data_url: None,
        cover_art_mime: None,
        cover_art_source: None,
        album_art_id: None,
        fingerprint_sha256,
        acoustid_fingerprint: tags.acoustid_fingerprint,
        musicbrainz_recording_id: tags.musicbrainz_recording_id,
        file_size,
        modified_at,
        indexed_at,
        source_provider: None,
        source_state: None,
        remote_source_id: None,
        cache_state: None,
        remote_missing: false,
        is_saf_uri: path.starts_with("content://"),
    };

    if let Some(art) = cover_art {
        apply_extracted_cover(app, &mut track, art.data, &art.mime, &art.source);
    }

    if online_cover && track.album_art_id.is_none() && track.cover_art_data_url.is_none() {
        if let Some(app_handle) = app {
            enrich_cover_art_online(app_handle, &mut track);
        }
    }
    Ok(track)
}

fn extract_track_content_uri(
    app: Option<&tauri::AppHandle>,
    path: &str,
    online_cover: bool,
) -> Result<Track, String> {
    let Some(app_handle) = app else {
        return Err("content:// metadata requires an app handle".into());
    };

    let probed = crate::android::metadata::probe_content_uri(app_handle, path)?;
    let indexed_at = timestamp(SystemTime::now());
    let track_id = Uuid::new_v4().to_string();

    let (display, fallback) = content_uri_fallback(path, probed.display_name.as_deref());
    let format = probed
        .mime
        .as_deref()
        .and_then(|mime| mime.rsplit('/').next())
        .map(|s| s.to_uppercase())
        .or_else(|| display.rsplit_once('.').map(|(_, ext)| ext.to_uppercase()))
        .unwrap_or_else(|| "AUDIO".to_string());

    let mut track = Track {
        id: track_id.clone(),
        path: path.to_string(),
        name: display.clone(),
        title: probed.title.unwrap_or(fallback.title),
        artist: probed.artist.unwrap_or(fallback.artist),
        album: probed.album.unwrap_or(fallback.album),
        album_artist: probed.album_artist,
        genre: probed.genre,
        year: probed.year,
        track_number: probed.track_number.or(fallback.track_number),
        disc_number: None,
        format,
        duration_seconds: probed
            .duration_ms
            .filter(|&ms| ms > 0)
            .map(|ms| ms as f64 / 1000.0),
        sample_rate: None,
        channels: None,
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
        file_size: probed.file_size,
        modified_at: indexed_at,
        indexed_at,
        source_provider: None,
        source_state: None,
        remote_source_id: None,
        cache_state: None,
        remote_missing: false,
        is_saf_uri: true,
    };

    if let Some(cover_bytes) = probed.cover_jpeg {
        apply_extracted_cover(
            Some(app_handle),
            &mut track,
            cover_bytes,
            "image/jpeg",
            "embedded",
        );
    }

    if online_cover && track.album_art_id.is_none() && track.cover_art_data_url.is_none() {
        enrich_cover_art_online(app_handle, &mut track);
    }

    Ok(track)
}

fn apply_extracted_cover(
    app: Option<&tauri::AppHandle>,
    track: &mut Track,
    data: Vec<u8>,
    mime: &str,
    source: &str,
) {
    if let Some(app_handle) = app {
        match crate::cover_art::save_album_art_thumb(
            app_handle,
            crate::cover_art::ExtractedCoverArt { data },
        ) {
            Ok(saved) => {
                track.album_art_id = Some(saved.id);
                track.cover_art_data_url =
                    Some(saved.thumb_abs_path.to_string_lossy().into_owned());
                track.cover_art_mime = Some(saved.mime);
                track.cover_art_source = Some(source.to_string());
            }
            Err(e) => tracing::warn!("Cover art thumb save skipped: {e}"),
        }
    } else {
        match crate::cover_art::encode_cover_data_url(data, mime) {
            Ok(data_url) => {
                track.cover_art_data_url = Some(data_url);
                track.cover_art_mime = Some("image/jpeg".into());
                track.cover_art_source = Some(source.to_string());
            }
            Err(e) => tracing::warn!("Cover art encode skipped: {e}"),
        }
    }
}

fn merge_tags(target: &mut Tags, tags: &[Tag]) {
    for tag in tags {
        let value = tag.value.to_string();
        if value.trim().is_empty() {
            continue;
        }

        match tag.std_key {
            Some(StandardTagKey::TrackTitle) => set_once(&mut target.title, value),
            Some(StandardTagKey::Artist) => set_once(&mut target.artist, value),
            Some(StandardTagKey::Album) => set_once(&mut target.album, value),
            Some(StandardTagKey::AlbumArtist) => set_once(&mut target.album_artist, value),
            Some(StandardTagKey::Genre) => set_once(&mut target.genre, value),
            Some(StandardTagKey::Date) => target.year = target.year.or_else(|| parse_year(&value)),
            Some(StandardTagKey::TrackNumber) => {
                target.track_number = target.track_number.or_else(|| parse_number(&value))
            }
            Some(StandardTagKey::DiscNumber) => {
                target.disc_number = target.disc_number.or_else(|| parse_number(&value))
            }
            Some(StandardTagKey::Lyrics) => set_once(&mut target.lyrics, value),
            Some(StandardTagKey::AcoustidFingerprint) => {
                set_once(&mut target.acoustid_fingerprint, value)
            }
            Some(StandardTagKey::MusicBrainzRecordingId)
            | Some(StandardTagKey::MusicBrainzTrackId) => {
                set_once(&mut target.musicbrainz_recording_id, value)
            }
            _ => {}
        }
    }
}

/// WAV and AIFF files that Wave tags carry the tags in an ID3 chunk, which
/// Symphonia's readers for those containers skip. Without this, a title set
/// in Wave reads back as the file name on the next scan.
fn keeps_tags_in_id3_chunk(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
        matches!(
            e.to_ascii_lowercase().as_str(),
            "wav" | "wave" | "aiff" | "aif"
        )
    })
}

/// Fill `target` from every tag lofty finds in the file, and return its
/// front cover if it has one.
fn merge_lofty_tags(target: &mut Tags, path: &Path) -> Option<CoverArt> {
    use lofty::file::TaggedFileExt;
    use lofty::prelude::{Accessor, ItemKey};

    let file = lofty::probe::Probe::open(path)
        .ok()?
        .guess_file_type()
        .ok()?
        .read()
        .ok()?;
    let mut cover = None;
    for tag in file.tags() {
        let text = |target: &mut Option<String>, value: Option<String>| {
            if let Some(value) = value.filter(|v| !v.trim().is_empty()) {
                set_once(target, value);
            }
        };
        text(&mut target.title, tag.title().map(|v| v.into_owned()));
        text(&mut target.artist, tag.artist().map(|v| v.into_owned()));
        text(&mut target.album, tag.album().map(|v| v.into_owned()));
        text(&mut target.genre, tag.genre().map(|v| v.into_owned()));
        text(
            &mut target.album_artist,
            tag.get_string(ItemKey::AlbumArtist).map(str::to_string),
        );
        text(
            &mut target.lyrics,
            tag.get_string(ItemKey::Lyrics).map(str::to_string),
        );
        target.year = target.year.or_else(|| {
            tag.get_string(ItemKey::RecordingDate)
                .or_else(|| tag.get_string(ItemKey::Year))
                .and_then(parse_year)
        });
        target.track_number = target
            .track_number
            .or_else(|| tag.track().map(|n| n as i32));
        target.disc_number = target.disc_number.or_else(|| tag.disk().map(|n| n as i32));

        if cover.is_none() {
            let picture = tag
                .pictures()
                .iter()
                .find(|p| p.pic_type() == lofty::picture::PictureType::CoverFront)
                .or_else(|| tag.pictures().first());
            if let Some(picture) = picture {
                let data = picture.data();
                if !data.is_empty() && data.len() <= MAX_EMBEDDED_ART_BYTES {
                    cover = Some(CoverArt {
                        data: data.to_vec(),
                        mime: picture
                            .mime_type()
                            .map(|m| m.as_str().to_string())
                            .unwrap_or_else(|| "image/jpeg".to_string()),
                        source: "embedded".to_string(),
                    });
                }
            }
        }
    }
    cover
}

struct CoverArt {
    data: Vec<u8>,
    mime: String,
    source: String,
}

fn extract_cover_art(visuals: &[Visual]) -> Option<CoverArt> {
    let visual = visuals
        .iter()
        .find(|visual| matches!(visual.usage, Some(StandardVisualKey::FrontCover)))
        .or_else(|| visuals.first())?;

    if visual.data.is_empty() {
        return None;
    }
    // Cap absurdly large APIC/frames; normal album art is resized in cover_art::save_album_art_thumb.
    if visual.data.len() > MAX_EMBEDDED_ART_BYTES {
        tracing::warn!(
            "Skipping embedded cover art ({} bytes > {} limit)",
            visual.data.len(),
            MAX_EMBEDDED_ART_BYTES
        );
        return None;
    }

    let mime = if visual.media_type.trim().is_empty() {
        "image/jpeg".to_string()
    } else {
        visual.media_type.clone()
    };

    Some(CoverArt {
        data: visual.data.to_vec(),
        mime,
        source: "embedded".to_string(),
    })
}

/// Extract full embedded cover as a one-shot data URL (not persisted).
pub fn extract_full_cover_data_url(
    app: Option<&tauri::AppHandle>,
    path: &str,
) -> Result<Option<String>, String> {
    let Some(path) = crate::remote::stream::local_file_for(path) else {
        return Ok(None);
    };
    let path = path.as_str();
    if path.starts_with("content://") {
        let Some(app_handle) = app else {
            return Err("content:// cover requires an app handle".into());
        };
        let probed = crate::android::metadata::probe_content_uri(app_handle, path)?;
        return Ok(probed
            .cover_jpeg
            .map(|bytes| crate::cover_art::full_cover_data_url(bytes, "image/jpeg")));
    }

    Ok(embedded_cover(path)?.map(|art| crate::cover_art::full_cover_data_url(art.data, &art.mime)))
}

/// The cover embedded in a local file, at full size, with its MIME type.
pub fn extract_embedded_cover(path: &str) -> Result<Option<(Vec<u8>, String)>, String> {
    let Some(path) = crate::remote::stream::local_file_for(path) else {
        return Ok(None);
    };
    Ok(embedded_cover(&path)?.map(|art| (art.data, art.mime)))
}

fn embedded_cover(path: &str) -> Result<Option<CoverArt>, String> {
    let path_buf = PathBuf::from(path);
    if !path_buf.is_file() {
        return Err("Audio file does not exist".to_string());
    }

    let file =
        File::open(&path_buf).map_err(|error| format!("Failed to open audio file: {error}"))?;
    let source = MediaSourceStream::new(Box::new(file), MediaSourceStreamOptions::default());
    let mut hint = Hint::new();
    if let Some(extension) = path_buf
        .extension()
        .and_then(|extension| extension.to_str())
    {
        hint.with_extension(extension);
    }

    let mut probed = symphonia::default::get_probe()
        .format(
            &hint,
            source,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|error| format!("Failed to inspect audio file: {error}"))?;

    let mut cover_art = None;
    if keeps_tags_in_id3_chunk(&path_buf) {
        cover_art = merge_lofty_tags(&mut Tags::default(), &path_buf);
    }
    if cover_art.is_none() {
        if let Some(metadata) = probed.metadata.get() {
            if let Some(revision) = metadata.current() {
                cover_art = extract_cover_art(revision.visuals());
            }
        }
    }
    if cover_art.is_none() {
        if let Some(revision) = probed.format.metadata().current() {
            cover_art = extract_cover_art(revision.visuals());
        }
    }

    Ok(cover_art)
}

/// Sidecar lyric files sitting beside the audio, in preference order.
///
/// Word-level timings are ordered first deliberately. `.ttml` carries
/// per-syllable timing plus duet and background-vocal attribution, and `.elrc`
/// is the conventional extension for Enhanced LRC, whose `<mm:ss.xx>` word
/// tags also produce a karaoke wipe. Plain `.lrc` gives line timings, and
/// `.txt` gives none, so a track with both a `.ttml` and a `.txt` beside it
/// should get the richer one.
///
/// This preference is the main way word timings reach Wave at all: no free
/// lyrics API serves them. LRCLIB, the built-in provider, is line-level only.
const SIDECAR_LYRIC_EXTENSIONS: [&str; 4] = ["ttml", "elrc", "lrc", "txt"];

fn read_sidecar_lyrics(path: &Path) -> Option<String> {
    SIDECAR_LYRIC_EXTENSIONS
        .iter()
        .map(|extension| path.with_extension(extension))
        .find(|candidate| candidate.is_file())
        .and_then(|candidate| std::fs::read_to_string(candidate).ok())
        .map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

/// Re-read a track's own lyrics straight from its file, without needing an
/// `AppHandle` or paying for a full fingerprint. Import only reads tags and
/// sidecars once, so a `.lrc` dropped next to a file later (or embedded tags
/// added by another tool) would otherwise never be seen again. Returns the
/// text and whether it carries timings.
///
/// Local files only: content URIs and remote tracks have no sidecar path, and
/// their metadata is read by their own providers.
pub fn read_local_lyrics(path: &str) -> Option<(String, bool)> {
    if path.starts_with("content://") || path.starts_with("wave-remote://") {
        return None;
    }
    let path_buf = PathBuf::from(path);
    if !path_buf.is_file() || !is_supported_audio_file(&path_buf) {
        return None;
    }
    // A full extraction keeps import's precedence (embedded tags, then
    // sidecar). If the audio stream can't be probed, still honour a sidecar
    // sitting next to the file — the parser needs the text, not the stream.
    let lyrics = extract_track_with_options(None, path, false, false)
        .ok()
        .and_then(|track| track.lyrics)
        .or_else(|| read_sidecar_lyrics(&path_buf))?;
    let lyrics = lyrics.trim().to_string();
    let synced = crate::lyrics::is_synced(&lyrics);
    (!lyrics.is_empty()).then_some((lyrics, synced))
}

fn hash_file_sha256(path: &Path) -> Result<String, String> {
    let metadata = std::fs::metadata(path)
        .map_err(|error| format!("Failed to read file metadata: {error}"))?;
    if metadata.len() > crate::path_validation::MAX_FILE_HASH_BYTES {
        return Err(format!(
            "File too large to fingerprint ({} bytes, max {})",
            metadata.len(),
            crate::path_validation::MAX_FILE_HASH_BYTES
        ));
    }

    let mut file =
        File::open(path).map_err(|error| format!("Failed to open file for hashing: {error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];

    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("Failed to read file for hashing: {error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }

    Ok(format!("{:x}", hasher.finalize()))
}

pub fn enrich_cover_art_online(app: &tauri::AppHandle, track: &mut Track) {
    let Some(release_id) = find_musicbrainz_release_id(track) else {
        return;
    };

    let url = format!("https://coverartarchive.org/release/{release_id}/front-500");
    let client = metadata_client();

    let response = match client.get(&url).send().and_then(|r| r.error_for_status()) {
        Ok(r) => r,
        Err(_) => return,
    };

    let bytes = match response.bytes() {
        Ok(b) => b.to_vec(),
        Err(_) => return,
    };

    apply_extracted_cover(Some(app), track, bytes, "image/jpeg", "cover-art-archive");
}

pub fn enrich_lyrics_online(track: &mut Track) {
    let client = metadata_client();

    let mut request = client.get("https://lrclib.net/api/get").query(&[
        ("artist_name", track.artist.as_str()),
        ("track_name", track.title.as_str()),
    ]);

    if track.album != "Local Files" {
        request = request.query(&[("album_name", track.album.as_str())]);
    }

    let duration_string;
    if let Some(duration) = track.duration_seconds {
        duration_string = duration.round().to_string();
        request = request.query(&[("duration", duration_string.as_str())]);
    }

    let response = match request
        .send()
        .and_then(|response| response.error_for_status())
    {
        Ok(response) => response,
        Err(_) => return,
    };

    let value = match response.json::<serde_json::Value>() {
        Ok(value) => value,
        Err(_) => return,
    };

    let lyrics = value
        .get("syncedLyrics")
        .and_then(|value| value.as_str())
        .or_else(|| value.get("plainLyrics").and_then(|value| value.as_str()))
        .map(str::trim)
        .filter(|value| !value.is_empty());

    if let Some(lyrics) = lyrics {
        track.lyrics = Some(lyrics.to_string());
        track.lyrics_source = Some("lrclib".to_string());
        track.has_synced_lyrics = crate::lyrics::is_synced(lyrics);
    }
}

fn find_musicbrainz_release_id(track: &Track) -> Option<String> {
    let client = metadata_client();

    let mut query_parts = Vec::new();
    if !track.title.trim().is_empty() {
        query_parts.push(format!(
            "recording:\"{}\"",
            escape_musicbrainz_query(&track.title)
        ));
    }
    if !track.artist.trim().is_empty() && track.artist != "Unknown Artist" {
        query_parts.push(format!(
            "artist:\"{}\"",
            escape_musicbrainz_query(&track.artist)
        ));
    }
    if !track.album.trim().is_empty() && track.album != "Local Files" {
        query_parts.push(format!(
            "release:\"{}\"",
            escape_musicbrainz_query(&track.album)
        ));
    }

    if query_parts.is_empty() {
        return None;
    }

    let response = client
        .get("https://musicbrainz.org/ws/2/recording")
        .query(&[
            ("query", query_parts.join(" AND ")),
            ("fmt", "json".to_string()),
            ("limit", "1".to_string()),
        ])
        .send()
        .ok()?
        .error_for_status()
        .ok()?
        .json::<MusicBrainzSearch>()
        .ok()?;

    response
        .recordings?
        .into_iter()
        .flat_map(|recording| recording.releases.unwrap_or_default())
        .next()
        .map(|release| release.id)
}

pub(crate) fn escape_musicbrainz_query(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn set_once(target: &mut Option<String>, value: String) {
    if target.is_none() {
        *target = Some(value);
    }
}

pub(crate) struct FallbackFields {
    pub(crate) title: String,
    pub(crate) artist: String,
    pub(crate) album: String,
    pub(crate) track_number: Option<i32>,
}

/// The readable path inside a document URI: `Music/Telegram/song.mp3` for
/// `content://…/document/primary%3AMusic%2FTelegram%2Fsong.mp3`. The last
/// segment of the URI is the percent-encoded document id, which is never
/// something to show anyone. `None` for anything but a content URI.
pub(crate) fn content_uri_display_path(uri: &str) -> Option<String> {
    let rest = uri.trim().strip_prefix("content://")?;
    let rest = rest.split(['?', '#']).next().unwrap_or(rest);
    let encoded = match rest.rfind("/document/") {
        Some(at) => &rest[at + "/document/".len()..],
        None => rest.rsplit('/').next().unwrap_or(rest),
    };
    let decoded = percent_encoding::percent_decode_str(encoded)
        .decode_utf8_lossy()
        .into_owned();
    // Shared storage ids are `<volume>:<path>` (`primary:Music/a.mp3`), and
    // the downloads provider uses `raw:/storage/…`.
    let path = decoded
        .split_once(':')
        .map_or(decoded.as_str(), |(_, path)| path);
    (!path.is_empty()).then(|| path.to_string())
}

/// The file name and the title, artist and album guesses for an untagged
/// content URI, made the same way as for a plain file: from the file name
/// and the folder it sits in. Providers report the real file name, so it wins
/// over the one inside the document id.
pub(crate) fn content_uri_fallback(
    uri: &str,
    display_name: Option<&str>,
) -> (String, FallbackFields) {
    let doc_path = content_uri_display_path(uri);
    let doc_path = doc_path.as_deref().unwrap_or_default();
    let (folder, doc_name) = match doc_path.rsplit_once('/') {
        Some((folder, name)) => (Some(folder), name),
        None => (None, doc_path),
    };
    let name = display_name
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .or_else(|| (!doc_name.is_empty()).then_some(doc_name))
        .unwrap_or("Unknown")
        .to_string();
    let named_path = match folder {
        Some(folder) => format!("{folder}/{name}"),
        None => name.clone(),
    };
    (name, fallback_fields(Path::new(&named_path)))
}

pub(crate) fn fallback_fields(path: &Path) -> FallbackFields {
    let file_stem = path
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("Unknown");
    let album = path
        .parent()
        .and_then(|parent| parent.file_name())
        .and_then(|name| name.to_str())
        .unwrap_or("Local Files")
        .to_string();
    // The rules a WebDAV file name is read by: "07 - Title" is track 7,
    // "Artist - Title" names the artist. Splitting on " - " alone made the
    // track number of "02 - Song" the artist.
    let name = crate::remote::webdav::name_meta(file_stem, None);

    FallbackFields {
        title: name.title,
        artist: name.artist.unwrap_or_else(|| "Unknown Artist".to_string()),
        album,
        track_number: name.track_number,
    }
}

fn parse_year(value: &str) -> Option<i32> {
    value
        .split(|character: char| !character.is_ascii_digit())
        .find(|part| part.len() == 4)
        .and_then(|part| part.parse().ok())
}

fn parse_number(value: &str) -> Option<i32> {
    value
        .split('/')
        .next()
        .and_then(|part| part.trim().parse().ok())
}

fn timestamp(system_time: SystemTime) -> i64 {
    system_time
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {

    #[test]
    fn a_remote_track_without_a_finished_file_has_no_cover_yet() {
        assert_eq!(
            super::extract_embedded_cover("wave-remote://s1/1"),
            Ok(None)
        );
        assert_eq!(
            super::extract_full_cover_data_url(None, "wave-remote://s1/1"),
            Ok(None)
        );
    }

    #[test]
    fn sidecar_lyrics_prefer_word_level_formats() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!("wave-sidecar-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let audio = dir.join("song.mp3");
        std::fs::File::create(&audio).unwrap();

        let write = |ext: &str, body: &str| {
            let mut f = std::fs::File::create(dir.join(format!("song.{ext}"))).unwrap();
            f.write_all(body.as_bytes()).unwrap();
        };

        // Least informative first, so a naive implementation would pick it.
        write("txt", "plain");
        assert_eq!(read_sidecar_lyrics(&audio).as_deref(), Some("plain"));

        write("lrc", "line");
        assert_eq!(
            read_sidecar_lyrics(&audio).as_deref(),
            Some("line"),
            "line timings beat plain text"
        );

        write("elrc", "enhanced");
        assert_eq!(
            read_sidecar_lyrics(&audio).as_deref(),
            Some("enhanced"),
            "word timings beat line timings"
        );

        write("ttml", "syllable");
        assert_eq!(
            read_sidecar_lyrics(&audio).as_deref(),
            Some("syllable"),
            "TTML is the richest and must win"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_lyrics_probe_reads_sidecar_added_after_import() {
        use std::io::Write as _;
        let dir = std::env::temp_dir().join(format!("wave-local-lyrics-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let audio = dir.join("song.mp3");
        std::fs::File::create(&audio).unwrap();

        // A file whose audio stream can't be probed still gets its sidecar.
        assert_eq!(super::read_local_lyrics(audio.to_str().unwrap()), None);

        let mut lrc = std::fs::File::create(dir.join("song.lrc")).unwrap();
        lrc.write_all(b"[00:01.00]hello\n[00:02.00]world\n")
            .unwrap();
        let (lyrics, synced) = super::read_local_lyrics(audio.to_str().unwrap()).unwrap();
        assert_eq!(lyrics, "[00:01.00]hello\n[00:02.00]world");
        assert!(synced, "an LRC sidecar is synced");

        // Remote and content URIs have no sidecar to read.
        assert_eq!(super::read_local_lyrics("wave-remote://s1/1"), None);
        assert_eq!(super::read_local_lyrics("content://media/1"), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    use super::*;

    // ── supported_audio_extensions / is_supported_audio_file ───────────────

    #[test]
    fn supported_audio_extensions_matches_const_list() {
        let mut extensions = supported_audio_extensions();
        extensions.sort();
        let mut expected: Vec<String> =
            SUPPORTED_EXTENSIONS.iter().map(|s| s.to_string()).collect();
        expected.sort();
        assert_eq!(extensions, expected);
        assert_eq!(extensions.len(), 20);
        assert!(extensions.contains(&"mp3".to_string()));
        assert!(extensions.contains(&"flac".to_string()));
    }

    #[test]
    fn is_supported_audio_file_is_case_insensitive() {
        assert!(is_supported_audio_file(Path::new("song.MP3")));
        assert!(is_supported_audio_file(Path::new("song.mp3")));
    }

    #[test]
    fn is_supported_audio_file_rejects_unsupported_extension() {
        assert!(!is_supported_audio_file(Path::new("document.txt")));
    }

    #[test]
    fn is_supported_audio_file_rejects_no_extension() {
        assert!(!is_supported_audio_file(Path::new("noextension")));
    }

    // ── fallback_fields ──────────────────────────────────────────────────

    #[test]
    fn fallback_fields_splits_artist_and_title_on_dash() {
        let fields = fallback_fields(Path::new("/music/SomeAlbum/Artist - Title.mp3"));
        assert_eq!(fields.artist, "Artist");
        assert_eq!(fields.title, "Title");
        assert_eq!(fields.album, "SomeAlbum");
    }

    #[test]
    fn fallback_fields_uses_whole_stem_when_no_separator() {
        let fields = fallback_fields(Path::new("/music/SomeAlbum/JustAFilename.mp3"));
        assert_eq!(fields.artist, "Unknown Artist");
        assert_eq!(fields.title, "JustAFilename");
    }

    #[test]
    fn fallback_fields_reads_a_leading_track_number() {
        let fields = fallback_fields(Path::new("/music/Album/02 - Untagged Song.mp3"));
        assert_eq!(fields.artist, "Unknown Artist");
        assert_eq!(fields.title, "Untagged Song");
        assert_eq!(fields.track_number, Some(2));
        let fields = fallback_fields(Path::new("/music/01 - Yoko Takahashi - Thesis.flac"));
        assert_eq!(fields.artist, "Yoko Takahashi");
        assert_eq!(fields.title, "Thesis");
        assert_eq!(fields.track_number, Some(1));
        // A title that only starts with digits keeps them.
        let fields = fallback_fields(Path::new("/music/1979.mp3"));
        assert_eq!(fields.title, "1979");
        assert_eq!(fields.track_number, None);
    }

    #[test]
    fn fallback_fields_album_falls_back_to_local_files_without_parent() {
        let fields = fallback_fields(Path::new("Track.mp3"));
        assert_eq!(fields.album, "Local Files");
    }

    // ── content URIs ─────────────────────────────────────────────────────

    const TELEGRAM_URI: &str = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FTelegram%2FArtist%20-%20Song.mp3";

    #[test]
    fn content_uri_display_path_decodes_the_document_id() {
        assert_eq!(
            content_uri_display_path(TELEGRAM_URI).as_deref(),
            Some("Music/Telegram/Artist - Song.mp3")
        );
    }

    #[test]
    fn content_uri_display_path_reads_raw_download_ids() {
        let uri = "content://com.android.providers.downloads.documents/document/raw%3A%2Fstorage%2Femulated%2F0%2FDownload%2Fa.mp3";
        assert_eq!(
            content_uri_display_path(uri).as_deref(),
            Some("/storage/emulated/0/Download/a.mp3")
        );
    }

    #[test]
    fn content_uri_display_path_ignores_plain_paths() {
        assert_eq!(content_uri_display_path("/music/a.mp3"), None);
    }

    #[test]
    fn content_uri_fallback_guesses_from_file_and_folder_names() {
        let (name, fields) = content_uri_fallback(TELEGRAM_URI, None);
        assert_eq!(name, "Artist - Song.mp3");
        assert_eq!(fields.artist, "Artist");
        assert_eq!(fields.title, "Song");
        assert_eq!(fields.album, "Telegram");
    }

    #[test]
    fn content_uri_fallback_prefers_the_provider_display_name() {
        let uri = "content://com.android.providers.media.documents/document/audio%3A1234";
        let (name, fields) = content_uri_fallback(uri, Some("Song.flac"));
        assert_eq!(name, "Song.flac");
        assert_eq!(fields.title, "Song");
        assert_eq!(fields.artist, "Unknown Artist");
    }

    #[test]
    fn content_uri_fallback_never_shows_the_encoded_id() {
        let (name, fields) = content_uri_fallback(TELEGRAM_URI, None);
        assert!(!name.contains('%'));
        assert!(!fields.title.contains('%'));
    }

    // ── parse_year ───────────────────────────────────────────────────────

    #[test]
    fn parse_year_extracts_year_from_iso_date() {
        assert_eq!(parse_year("2023-05-01"), Some(2023));
    }

    #[test]
    fn parse_year_rejects_two_digit_year() {
        assert_eq!(parse_year("'99"), None);
    }

    #[test]
    fn parse_year_extracts_four_digit_run_from_free_text() {
        assert_eq!(parse_year("circa 1975 or so"), Some(1975));
    }

    #[test]
    fn parse_year_empty_string_is_none() {
        assert_eq!(parse_year(""), None);
    }

    // ── parse_number ─────────────────────────────────────────────────────

    #[test]
    fn parse_number_takes_numerator_of_fraction() {
        assert_eq!(parse_number("3/12"), Some(3));
    }

    #[test]
    fn parse_number_parses_plain_integer() {
        assert_eq!(parse_number("4"), Some(4));
    }

    #[test]
    fn parse_number_rejects_non_numeric() {
        assert_eq!(parse_number("abc"), None);
    }

    #[test]
    fn parse_number_trims_whitespace_around_numerator() {
        assert_eq!(parse_number("  4 /12"), Some(4));
    }

    // ── escape_musicbrainz_query ─────────────────────────────────────────

    #[test]
    fn escape_musicbrainz_query_escapes_backslash_and_quote() {
        let input = "back\\slash\"quote";
        let expected = "back\\\\slash\\\"quote";
        assert_eq!(escape_musicbrainz_query(input), expected);
    }

    #[test]
    fn escape_musicbrainz_query_leaves_plain_text_untouched() {
        assert_eq!(escape_musicbrainz_query("plain text"), "plain text");
    }
}
