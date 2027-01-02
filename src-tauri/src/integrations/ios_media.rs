// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

use std::sync::mpsc;
use tauri::AppHandle;
use tauri_plugin_media_session::{MediaSessionExt, MediaState};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TrackMetadata {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_seconds: Option<f64>,
    pub cover_url: Option<String>,
}

// Swift plugin invocations wait for the UI thread. Serialize them off that
// thread, including updates sent from a window focus callback.
#[derive(Clone)]
pub struct MediaBridgeState(mpsc::Sender<Option<MediaState>>);

impl MediaBridgeState {
    pub fn new(app: AppHandle) -> Self {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for state in rx {
                let session = app.media_session();
                let result = match state {
                    Some(state) => session.update_state(state),
                    None => session.clear(),
                };
                if let Err(error) = result {
                    tracing::warn!("iOS media session: {error}");
                }
            }
        });
        Self(tx)
    }

    // The plugin initializes on the first playback update.
    pub fn ensure_initialized_main(&self) {}
    pub fn ensure_initialized(&self) {}

    fn update(&self, state: MediaState) {
        let _ = self.0.send(Some(state));
    }
    pub fn set_metadata(&self, meta: TrackMetadata) {
        self.update(MediaState {
            title: Some(meta.title.unwrap_or_default()),
            artist: Some(meta.artist.unwrap_or_default()),
            album: Some(meta.album.unwrap_or_default()),
            duration: Some(meta.duration_seconds.unwrap_or_default()),
            artwork_url: Some(meta.cover_url.unwrap_or_default()),
            can_prev: Some(true),
            can_next: Some(true),
            can_seek: Some(true),
            ..Default::default()
        });
    }
    pub fn now_playing_at(&self, meta: TrackMetadata, position: f64) {
        self.set_metadata(meta);
        self.set_playing(position);
    }
    pub fn set_playing(&self, position: f64) {
        self.update_position(position, true);
    }
    pub fn set_paused(&self, position: f64) {
        self.update_position(position, false);
    }
    pub fn set_stopped(&self) {
        let _ = self.0.send(None);
    }
    pub fn set_playback_mode(&self, _: bool, _: String) {}
    pub fn update_position(&self, position: f64, playing: bool) {
        self.update(MediaState {
            position: Some(position),
            is_playing: Some(playing),
            ..Default::default()
        });
    }
    pub fn set_speed(&self, speed: f64, position: f64, playing: bool) {
        self.update(MediaState {
            playback_speed: Some(speed),
            position: Some(position),
            is_playing: Some(playing),
            ..Default::default()
        });
    }
}

#[tauri::command]
pub async fn pick_ios_audio(
    app: AppHandle,
    multiple: bool,
    folder: bool,
) -> Result<Vec<String>, String> {
    crate::commands::blocking(move || {
        app.media_session()
            .pick_audio(multiple, folder, crate::metadata::SUPPORTED_EXTENSIONS)
    })
    .await
}
