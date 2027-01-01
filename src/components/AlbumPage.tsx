/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useEffect, useState } from "react";
import {
  BiChevronLeft,
  BiEditAlt,
  BiLinkAlt,
  BiPause,
  BiPlay,
} from "react-icons/bi";
import {
  getAlbumTracks,
  getTrackFullCover,
  resolveCoverSrc,
} from "../utils/player";
import type { Track, PlaybackState } from "../utils/player";
import { canEditMetadata } from "../utils/track";
import type { ContextMenuAnchor } from "./ContextMenu";
import TrackMenuButton from "./TrackMenuButton";
import VirtualizedList from "./VirtualizedList";
import CoupleMarker from "./CoupleMarker";

const formatTime = (seconds?: number | null) => {
  if (!seconds || !Number.isFinite(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${s}`;
};

const getTrackTitle = (track?: Track | null) => {
  if (track?.title) return track.title;
  if (track?.name) return track.name;
  return "Unknown";
};

const Artwork = ({
  track,
  fallback,
  className,
  preferFull = false,
}: {
  track?: Track | null;
  fallback: string;
  className: string;
  /** When true, upgrade from thumb to full embedded cover. */
  preferFull?: boolean;
}) => {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);

    void (async () => {
      const thumb = track?.cover_art_data_url ?? null;
      if (thumb) {
        const resolved = await resolveCoverSrc(thumb);
        if (!cancelled && resolved) setSrc(resolved);
      }

      if (!preferFull || !track?.path) return;
      try {
        const full = await getTrackFullCover(track.path);
        if (!cancelled && full) setSrc(full);
      } catch {
        // Keep thumb / letter fallback.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [track?.path, track?.cover_art_data_url, preferFull]);

  if (src) {
    return (
      <img
        className={className}
        src={src}
        alt={`${fallback} cover`}
        draggable={false}
      />
    );
  }
  return <div className={className}>{fallback}</div>;
};

interface AlbumPageProps {
  album: string;
  albumArtist: string | null;
  onBack: () => void;
  onPlayTrack: (path: string, tracks: Track[]) => void;
  onPlayPause: () => void;
  onArtistClick: (artist: string) => void;
  onEditMetadata: (tracks: Track[]) => void;
  onOpenTrackMenu: (track: Track, anchor: ContextMenuAnchor) => void;
  onCloseTrackMenu: () => void;
  menuTrackPath: string | null;
  /** Bumped after a metadata edit so the page re-reads the library. */
  refreshKey: number;
  playbackState: PlaybackState;
  /** Open the mashup picker with this album in it. Left out while playlist
   * mashing is off. */
  onMash?: () => void;
}

export default function AlbumPage({
  album,
  albumArtist,
  onBack,
  onPlayTrack,
  onPlayPause,
  onArtistClick,
  onEditMetadata,
  onOpenTrackMenu,
  onCloseTrackMenu,
  menuTrackPath,
  refreshKey,
  playbackState,
  onMash,
}: AlbumPageProps) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    getAlbumTracks(album, albumArtist)
      .then(setTracks)
      .catch(() => setTracks([]))
      .finally(() => setLoading(false));
  }, [album, albumArtist, refreshKey]);

  const editableTracks = tracks.filter(canEditMetadata);
  const displayArtist = albumArtist || tracks[0]?.artist || "Unknown Artist";
  const year = tracks[0]?.year;
  const coverTrack = tracks[0];

  const isCurrentTrack = (track: Track) =>
    playbackState.current_path === track.path;
  // With one of the album's songs loaded, the button pauses and resumes it
  // instead of starting the album over.
  const albumLoaded = tracks.some(isCurrentTrack);
  const albumPlaying = albumLoaded && playbackState.is_playing;
  const playLabel = albumPlaying
    ? "Pause"
    : albumLoaded
      ? "Play"
      : "Play album";

  const totalDuration = tracks.reduce(
    (sum, t) => sum + (t.duration_seconds || 0),
    0,
  );
  const totalMin = Math.floor(totalDuration / 60);

  if (loading) {
    return (
      <div className="main-content page-with-float-back playlist-page playlist-page-ranked">
        <button
          className="page-back-btn"
          onClick={onBack}
          type="button"
          title="Back"
          aria-label="Back"
        >
          <BiChevronLeft />
        </button>
        <div className="empty-state">
          <div className="empty-icon">
            <span className="import-spinner" />
          </div>
          <h2>Loading album…</h2>
        </div>
      </div>
    );
  }

  return (
    // Shares the playlist pages' look on the phone layout; the ranked
    // variant keeps the track numbers.
    <div className="main-content page-with-float-back playlist-page playlist-page-ranked">
      <button
        className="page-back-btn"
        onClick={onBack}
        type="button"
        title="Back"
        aria-label="Back"
      >
        <BiChevronLeft />
      </button>
      {tracks.length > 0 && (
        <button
          className="page-float-play"
          onClick={() =>
            albumLoaded ? onPlayPause() : onPlayTrack(tracks[0].path, tracks)
          }
          type="button"
          title={playLabel}
          aria-label={playLabel}
        >
          {albumPlaying ? <BiPause /> : <BiPlay />}
        </button>
      )}
      {onMash && tracks.length > 0 && (
        <button
          className={`page-float-mashup${editableTracks.length > 0 ? " beside-pen" : ""}`}
          onClick={onMash}
          type="button"
          title="Mash up with other albums or playlists"
          aria-label="Mash up with other albums or playlists"
        >
          <BiLinkAlt />
        </button>
      )}
      {editableTracks.length > 0 && (
        <button
          className="page-float-action"
          onClick={() => onEditMetadata(editableTracks)}
          type="button"
          title="Edit metadata"
          aria-label="Edit metadata"
        >
          <BiEditAlt />
        </button>
      )}
      <div className="browse-heading" aria-hidden>
        <span>{album}</span>
      </div>
      <div className="album-hero">
        <Artwork
          track={coverTrack}
          fallback={album.slice(0, 2).toUpperCase()}
          className="album-hero-cover"
          preferFull
        />
        <div className="album-hero-info">
          <span className="album-hero-type">Album</span>
          <h1 className="album-hero-title">{album}</h1>
          <div className="album-hero-meta">
            <button
              className="album-hero-artist-btn"
              onClick={() => onArtistClick(displayArtist)}
              type="button"
            >
              {displayArtist}
            </button>
            {year && <span>· {year}</span>}
            <span>
              · {tracks.length} song{tracks.length !== 1 ? "s" : ""}, about{" "}
              {totalMin} min
            </span>
          </div>
          {editableTracks.length > 0 && (
            <div className="album-hero-actions">
              <button
                className="btn-ghost btn-sm"
                onClick={() => onEditMetadata(editableTracks)}
                type="button"
              >
                <BiEditAlt /> Edit metadata
              </button>
            </div>
          )}
        </div>
      </div>

      <section className="playlist-container">
        {tracks.length === 0 ? (
          <div className="empty-state">
            <h2>No tracks found</h2>
          </div>
        ) : (
          <div
            className="track-list track-list-compact album-track-list"
            style={
              {
                "--track-grid": "36px minmax(0, 1fr) 78px 40px",
              } as React.CSSProperties
            }
          >
            <div className="track-list-header">
              <div className="track-col-index" title="Track number">
                #
              </div>
              <div className="track-title-cell">Title</div>
              <div className="track-duration track-duration-header">
                Duration
              </div>
            </div>
            <VirtualizedList
              count={tracks.length}
              estimateSize={58}
              className="track-list-virtual"
            >
              {(i) => {
                const track = tracks[i];
                if (!track) return null;
                const trackNo =
                  track.track_number != null && track.track_number > 0
                    ? String(track.track_number)
                    : String(i + 1);
                return (
                  <div
                    className={`track-item ${isCurrentTrack(track) ? "active" : ""}`}
                    onClick={() => onPlayTrack(track.path, tracks)}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenTrackMenu(track, {
                        top: event.clientY,
                        left: event.clientX,
                        flipAbove: event.clientY,
                      });
                    }}
                  >
                    <div className="track-col-index track-col-number">
                      {isCurrentTrack(track) && playbackState.is_playing ? (
                        <span className="mini-bars">
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : (
                        trackNo
                      )}
                    </div>
                    <div className="track-title-cell">
                      <Artwork
                        track={track}
                        fallback={getTrackTitle(track)
                          .slice(0, 1)
                          .toUpperCase()}
                        className="track-thumb"
                      />
                      <div>
                        <div className="track-name">{getTrackTitle(track)}</div>
                        {track.artist && (
                          <div className="track-meta">
                            {track.artist}
                            <span className="track-meta-icons">
                              <CoupleMarker path={track.path} />
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                    <div className="track-duration">
                      {formatTime(track.duration_seconds)}
                    </div>
                    <TrackMenuButton
                      track={track}
                      isOpen={menuTrackPath === track.path}
                      onOpen={onOpenTrackMenu}
                      onClose={onCloseTrackMenu}
                    />
                  </div>
                );
              }}
            </VirtualizedList>
          </div>
        )}
      </section>
    </div>
  );
}
