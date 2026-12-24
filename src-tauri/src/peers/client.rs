// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

//! Calls to another Wave's `/wave/` API. Every call after pairing names this
//! Wave in `X-Wave-Peer` and carries the pair's secret.

use std::sync::OnceLock;
use std::time::Duration;

use reqwest::blocking::{Client, RequestBuilder, Response};

use super::api::{
    AnswerBody, AskBody, CatalogPage, Hello, UnpairBody, YoutubeResult, YoutubeStreamInfo,
};
use super::cast::{CastControlBody, CastPlay, CastState};
use super::PeerRecord;
use crate::sources::youtube::{Candidate, Stream};

/// A paired Wave runs yt-dlp to answer, which takes seconds on a first look.
const YOUTUBE_TIMEOUT: Duration = Duration::from_secs(40);

/// Why a call to another Wave failed.
#[derive(Debug, Clone, PartialEq)]
pub enum CallError {
    /// No answer, or not a Wave answering.
    Unreachable,
    /// The other Wave no longer knows this one.
    Forgotten,
    Refused(u16),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CallError::Unreachable => write!(f, "The other device didn't answer"),
            CallError::Forgotten => write!(f, "The other device no longer shares with this one"),
            CallError::Refused(code) => write!(f, "The other device said no ({code})"),
        }
    }
}

/// Short calls: a peer on the same network answers well inside this.
fn client() -> &'static Client {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        Client::builder()
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(15))
            .no_proxy()
            .user_agent(concat!("Wave/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_else(|_| Client::new())
    })
}

fn checked(sent: Result<Response, reqwest::Error>) -> Result<Response, CallError> {
    let response = sent.map_err(|_| CallError::Unreachable)?;
    match response.status().as_u16() {
        200..=299 => Ok(response),
        403 => Err(CallError::Forgotten),
        code => Err(CallError::Refused(code)),
    }
}

/// Adds who is asking and the pair's secret.
pub fn signed(request: RequestBuilder, own_id: &str, peer: &PeerRecord) -> RequestBuilder {
    request
        .header("X-Wave-Peer", own_id)
        .header("X-Wave-Secret", &peer.secret)
}

pub fn hello(address: &str) -> Result<Hello, CallError> {
    checked(
        client()
            .get(format!("{address}/wave/hello"))
            .timeout(Duration::from_secs(2))
            .send(),
    )?
    .json()
    .map_err(|_| CallError::Unreachable)
}

pub fn ask(address: &str, body: &AskBody) -> Result<(), CallError> {
    checked(
        client()
            .post(format!("{address}/wave/request"))
            .json(body)
            .send(),
    )
    .map(drop)
}

pub fn answer(address: &str, body: &AnswerBody) -> Result<(), CallError> {
    checked(
        client()
            .post(format!("{address}/wave/answer"))
            .json(body)
            .send(),
    )
    .map(drop)
}

pub fn unpair(address: &str, body: &UnpairBody) -> Result<(), CallError> {
    checked(
        client()
            .post(format!("{address}/wave/unpair"))
            .json(body)
            .send(),
    )
    .map(drop)
}

pub fn prefer_route(peer: &PeerRecord, own_id: &str, port: u16) -> Result<(), CallError> {
    let request = client().post(format!("{}/wave/route?port={port}", peer.address));
    checked(signed(request, own_id, peer).send()).map(drop)
}

pub fn catalog_changed(peer: &PeerRecord, own_id: &str) -> Result<(), CallError> {
    let request = client().post(format!("{}/wave/catalog-changed", peer.address));
    checked(signed(request, own_id, peer).send()).map(drop)
}

pub fn catalog(peer: &PeerRecord, own_id: &str, cursor: usize) -> Result<CatalogPage, CallError> {
    let request = client().get(format!("{}/wave/catalog?cursor={cursor}", peer.address));
    checked(signed(request, own_id, peer).send())?
        .json()
        .map_err(|_| CallError::Unreachable)
}

pub fn cast_play(peer: &PeerRecord, own_id: &str, play: &CastPlay) -> Result<(), CallError> {
    let request = client().post(format!("{}/wave/cast/play", peer.address));
    checked(signed(request, own_id, peer).json(play).send()).map(drop)
}

pub fn cast_control(
    peer: &PeerRecord,
    own_id: &str,
    control: &CastControlBody,
) -> Result<(), CallError> {
    let request = client()
        .post(format!("{}/wave/cast/control", peer.address))
        .timeout(Duration::from_secs(5));
    checked(signed(request, own_id, peer).json(control).send()).map(drop)
}

pub fn cast_state(peer: &PeerRecord, own_id: &str) -> Result<CastState, CallError> {
    let request = client()
        .get(format!("{}/wave/cast/state", peer.address))
        .timeout(Duration::from_secs(3));
    checked(signed(request, own_id, peer).send())?
        .json()
        .map_err(|_| CallError::Unreachable)
}

/// Songs on YouTube, found by a paired desktop Wave with Online play.
pub fn youtube_search(
    own_id: &str,
    peer: &PeerRecord,
    query: &str,
) -> Result<Vec<Candidate>, CallError> {
    let url = reqwest::Url::parse_with_params(
        &format!("{}/wave/youtube/search", peer.address),
        &[("q", query)],
    )
    .map_err(|_| CallError::Unreachable)?;
    let request = client().get(url).timeout(YOUTUBE_TIMEOUT);
    let found: Vec<YoutubeResult> = checked(signed(request, own_id, peer).send())?
        .json()
        .map_err(|_| CallError::Unreachable)?;
    Ok(found.into_iter().map(Candidate::from).collect())
}

/// A YouTube stream relayed by a paired desktop Wave. The URL points at that
/// Wave, and carries this one's credentials in its headers.
pub fn youtube_stream(
    own_id: &str,
    peer: &PeerRecord,
    video_id: &str,
    itag: Option<&str>,
) -> Result<Stream, CallError> {
    let with_itag = |path: String| match itag {
        Some(itag) => reqwest::Url::parse_with_params(&path, &[("itag", itag)]),
        None => reqwest::Url::parse(&path),
    };
    let url = with_itag(format!("{}/wave/youtube/stream/{video_id}", peer.address))
        .map_err(|_| CallError::Unreachable)?;
    let request = client().get(url).timeout(YOUTUBE_TIMEOUT);
    let info: YoutubeStreamInfo = checked(signed(request, own_id, peer).send())?
        .json()
        .map_err(|_| CallError::Unreachable)?;
    // Relay the format the other Wave chose, so every range is the same file.
    let audio = match &info.itag {
        Some(itag) => reqwest::Url::parse_with_params(
            &format!("{}/wave/youtube/audio/{video_id}", peer.address),
            &[("itag", itag)],
        ),
        None => reqwest::Url::parse(&format!("{}/wave/youtube/audio/{video_id}", peer.address)),
    }
    .map_err(|_| CallError::Unreachable)?;
    Ok(Stream {
        url: audio.to_string(),
        http_headers: vec![
            ("X-Wave-Peer".to_string(), own_id.to_string()),
            ("X-Wave-Secret".to_string(), peer.secret.clone()),
        ],
        itag: info.itag,
        ext: info.ext,
        codec: info.codec,
        duration_seconds: info.duration,
        filesize: info.size,
        expires_at: info.expires_at,
    })
}

pub fn media_url(address: &str, track_id: &str, extension: &str) -> String {
    format!(
        "{address}/wave/media/{}.{extension}",
        crate::remote::uri::percent_encode(track_id)
    )
}

pub fn art_url(address: &str, track_id: &str) -> String {
    format!(
        "{address}/wave/art/{}.jpg",
        crate::remote::uri::percent_encode(track_id)
    )
}
