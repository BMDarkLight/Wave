// Wave
// Copyright (C) 2025 BMDarkLight
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

//! Explicit, metadata-only MusicBrainz lookups. No library lock during HTTP.
use crate::commands::blocking;
use crate::enrichment::{enrichment_client, RATE_LIMIT_DELAY};
use crate::metadata::escape_musicbrainz_query;
use crate::remote::gate::NetworkGate;
use serde::Serialize;
use serde_json::Value;
use std::sync::Mutex;
use std::time::Instant;

fn request(endpoint: &str, params: &[(&str, &str)]) -> Result<Value, String> {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    {
        let mut last = LAST.lock().map_err(|_| "MusicBrainz lookup unavailable")?;
        if let Some(time) = *last {
            std::thread::sleep(RATE_LIMIT_DELAY.saturating_sub(time.elapsed()));
        }
        NetworkGate::global().check().map_err(|e| e.to_string())?;
        *last = Some(Instant::now());
    }
    enrichment_client()
        .get(format!("https://musicbrainz.org/ws/2/{endpoint}"))
        .query(&[("fmt", "json")])
        .query(params)
        .send()
        .and_then(|response| response.error_for_status())
        .map_err(|e| format!("MusicBrainz lookup failed: {}", e.without_url()))?
        .json()
        .map_err(|_| "Could not read the MusicBrainz response".into())
}

fn credit(row: &Value) -> String {
    let mut name = String::new();
    for part in row["artist-credit"].as_array().into_iter().flatten() {
        name.push_str(
            part["name"]
                .as_str()
                .or_else(|| part["artist"]["name"].as_str())
                .unwrap_or_default(),
        );
        name.push_str(part["joinphrase"].as_str().unwrap_or_default());
    }
    name
}

#[derive(Serialize)]
pub struct Release {
    id: String,
    title: String,
    artist: String,
    date: Option<String>,
    country: Option<String>,
    count: Option<u64>,
    edition: Option<String>,
}

fn releases(data: &Value, by_song: bool) -> Result<Vec<Release>, String> {
    let rows = if by_song {
        data["recordings"]
            .as_array()
            .ok_or("Missing recording results")?
            .iter()
            .flat_map(|recording| recording["releases"].as_array().into_iter().flatten())
            .collect::<Vec<_>>()
    } else {
        data["releases"]
            .as_array()
            .ok_or("Missing release results")?
            .iter()
            .collect()
    };
    let mut seen = std::collections::HashSet::new();
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            let id = row["id"].as_str()?;
            let title = row["title"].as_str()?;
            if !seen.insert(id) {
                return None;
            }
            Some(Release {
                id: id.into(),
                title: title.into(),
                artist: credit(row),
                date: row["date"].as_str().map(String::from),
                country: row["country"].as_str().map(String::from),
                count: row["track-count"].as_u64(),
                edition: row["disambiguation"].as_str().map(String::from),
            })
        })
        .take(24)
        .collect())
}

#[tauri::command]
pub async fn search_releases(
    album: String,
    artist: String,
    song: Option<String>,
) -> Result<Vec<Release>, String> {
    blocking(move || {
        let song = song.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let (endpoint, name) = match song {
            Some(title) => ("recording", title),
            None if !album.trim().is_empty() => ("release", album.trim()),
            None => return Err("Enter a song or album name".into()),
        };
        // Local filenames often append a mastering label that is absent
        // from the recording title. Keep the original in the review UI.
        let name = name.trim_end();
        let stripped = name
            .rsplit_once(" (")
            .filter(|(_, suffix)| {
                let lower = suffix.to_lowercase();
                lower.ends_with(')') && (lower.contains("remaster") || lower == "album version)")
            })
            .map_or(name, |(base, _)| base);
        let name = if stripped.is_empty() { name } else { stripped };
        let mut query = format!("{endpoint}:\"{}\"", escape_musicbrainz_query(name));
        if !artist.trim().is_empty() {
            query.push_str(&format!(
                " AND artist:\"{}\"",
                escape_musicbrainz_query(artist.trim())
            ));
        }
        let data = request(endpoint, &[("query", &query), ("limit", "12")])?;
        releases(&data, song.is_some())
    })
    .await
}

#[derive(Serialize)]
pub struct Position {
    title: String,
    artist: String,
    disc: u64,
    number: u64,
    seconds: Option<f64>,
}

fn positions(data: &Value) -> Result<Vec<Position>, String> {
    let mut result = Vec::new();
    for medium in data["media"].as_array().ok_or("No media on this release")? {
        let disc = medium["position"].as_u64().unwrap_or(1);
        for track in medium["tracks"].as_array().into_iter().flatten() {
            let (Some(title), Some(number)) = (track["title"].as_str(), track["position"].as_u64())
            else {
                continue;
            };
            let artist = credit(track);
            result.push(Position {
                title: title.into(),
                artist: if artist.is_empty() {
                    credit(data)
                } else {
                    artist
                },
                disc,
                number,
                seconds: track["length"].as_f64().map(|ms| ms / 1000.0),
            });
        }
    }
    if result.is_empty() {
        return Err("No track list available for this edition".into());
    }
    Ok(result)
}

#[tauri::command]
pub async fn release_tracks(id: String) -> Result<Vec<Position>, String> {
    let id = uuid::Uuid::parse_str(&id).map_err(|_| "Invalid release ID")?;
    blocking(move || {
        positions(&request(
            &format!("release/{id}"),
            &[("inc", "recordings+artist-credits")],
        )?)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn song_queries_collect_editions_across_recordings() {
        let rows = releases(
            &serde_json::json!({"recordings":[
                {"releases":[{"id":"a","title":"Studio"}]},
                {"releases":[{"id":"a","title":"Studio"},{"id":"b","title":"Live"}]},
                {"title":"No releases"}
            ]}),
            true,
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].title, "Live");
        assert!(releases(&serde_json::json!({"recordings":[]}), true)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn track_credits_and_disc_positions_are_preserved() {
        let tracks = positions(&serde_json::json!({
            "artist-credit": [{"name": "Ensemble"}],
            "media": [{"position": 2, "tracks": [
                {"position": 1, "title": "First", "length": 95000,
                 "artist-credit": [{"name":"A","joinphrase":" & "},{"name":"B"}]},
                {"position": 2, "title": "Second"}
            ]}]
        }))
        .unwrap();
        assert_eq!(tracks[0].artist, "A & B");
        assert_eq!(tracks[0].seconds, Some(95.0));
        assert_eq!((tracks[1].disc, tracks[1].number), (2, 2));
        assert_eq!(tracks[1].artist, "Ensemble");
    }
}
