/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import {
  useContext,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  BiChevronLeft,
  BiChevronRight,
  BiShuffle,
  BiPlay,
  BiMusic,
  BiRefresh,
  BiSearch,
} from "react-icons/bi";
import TrackMenuButton from "./TrackMenuButton";
import type { ContextMenuAnchor } from "./ContextMenu";
import { formatTime } from "../utils/format";
import PullToRefresh from "./PullToRefresh";
import HomeListening from "./HomeListening";
import { isMobileLayout } from "../utils/platform";
import {
  getHomeSuggestions,
  getRecentlyPlayed,
  getPlaylistTracksById,
  getTrackFullCover,
  listAlbums,
  resolveCoverSrc,
} from "../utils/player";
import type { AlbumSummary, HomeSuggestions, Track } from "../utils/player";
import { splitRemasterTag } from "../utils/track";
import { RemoteStatusContext, unavailableReason } from "../utils/remote";

const getTrackTitle = (track?: Track | null) => {
  if (track?.title) return track.title;
  if (track?.name) return track.name;
  return "Unknown";
};

const UNKNOWN_RE =
  /^(unknown(\s+artist)?|various(\s+artists)?|untitled|unknown album)?$/i;

function hasRealValue(value?: string | null): boolean {
  const trimmed = value?.trim();
  if (!trimmed) return false;
  return !UNKNOWN_RE.test(trimmed);
}

/** Higher = richer tags / art. Used to bias Home suggestions when cold. */
function trackMetadataScore(track: Track): number {
  let score = 0;
  const title = track.title?.trim();
  if (title && title !== track.name) score += 3;
  else if (hasRealValue(title) || hasRealValue(track.name)) score += 1;
  if (hasRealValue(track.artist)) score += 3;
  if (hasRealValue(track.album)) score += 2;
  if (track.cover_art_data_url || track.album_art_id) score += 4;
  return score;
}

function albumMetadataScore(album: AlbumSummary): number {
  let score = 0;
  if (hasRealValue(album.name) && album.name !== "Unknown Album") score += 2;
  if (hasRealValue(album.album_artist) || hasRealValue(album.artist))
    score += 3;
  if (album.cover_art_data_url || album.cover_track_path) score += 4;
  return score;
}

function shufflePick<T>(items: T[], count: number): T[] {
  if (items.length === 0) return [];
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, Math.min(count, copy.length));
}

function shufflePickPreferring<T>(
  items: T[],
  count: number,
  scoreOf: (item: T) => number,
  minPreferredScore: number,
): T[] {
  if (items.length === 0 || count <= 0) return [];
  const rich = items.filter((item) => scoreOf(item) >= minPreferredScore);
  const rest = items.filter((item) => scoreOf(item) < minPreferredScore);
  const preferred = shufflePick(rich, count);
  if (preferred.length >= count) return preferred;
  return [...preferred, ...shufflePick(rest, count - preferred.length)];
}

function Shelf({ title, children }: { title: string; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  useEffect(() => {
    const el = row.current!;
    const measure = () => {
      const start = el.scrollLeft <= 1;
      const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      setEdges((old) =>
        old.start === start && old.end === end ? old : { start, end },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure);
    measure();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [children]);
  function page(direction: number) {
    const el = row.current!;
    el.scrollBy({ left: direction * el.clientWidth * 0.85 });
  }
  return (
    <section className="home-section" aria-label={title}>
      <div className="home-section-head">
        <h3>{title}</h3>
        {!(edges.start && edges.end) && (
          <div className="shelf-nav">
            <button
              type="button"
              aria-label={`Previous in ${title}`}
              disabled={edges.start}
              onClick={() => page(-1)}
            >
              <BiChevronLeft />
            </button>
            <button
              type="button"
              aria-label={`Next in ${title}`}
              disabled={edges.end}
              onClick={() => page(1)}
            >
              <BiChevronRight />
            </button>
          </div>
        )}
      </div>
      <div className="home-card-row" ref={row}>
        {children}
      </div>
    </section>
  );
}

const AlbumCover = ({
  album,
  className,
}: {
  album: AlbumSummary;
  className: string;
}) => {
  const [src, setSrc] = useState<string | null>(null);
  const fallback = album.name.slice(0, 1).toUpperCase();

  useEffect(() => {
    let cancelled = false;
    setSrc(null);

    void (async () => {
      if (album.cover_art_data_url) {
        const resolved = await resolveCoverSrc(album.cover_art_data_url);
        if (!cancelled && resolved) setSrc(resolved);
      }
      const path = album.cover_track_path;
      if (!path) return;
      try {
        const full = await getTrackFullCover(path);
        if (!cancelled && full) setSrc(full);
      } catch {
        // Keep thumb / letter fallback.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [album.cover_art_data_url, album.cover_track_path]);

  if (src) {
    return (
      <img
        className={className}
        src={src}
        alt={`${album.name} cover`}
        draggable={false}
      />
    );
  }
  return <div className={className}>{fallback}</div>;
};

const TrackCover = ({
  track,
  className,
  preferFull = false,
}: {
  track: Track;
  className: string;
  preferFull?: boolean;
}) => {
  const [src, setSrc] = useState<string | null>(null);
  const fallback = getTrackTitle(track).slice(0, 1).toUpperCase();

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    void (async () => {
      const thumb = track.cover_art_data_url;
      if (thumb) {
        const resolved = await resolveCoverSrc(thumb);
        if (!cancelled && resolved) setSrc(resolved);
      }
      if (!preferFull || !track.path) return;
      try {
        const full = await getTrackFullCover(track.path);
        if (!cancelled && full) setSrc(full);
      } catch {
        /* keep thumb */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [track.path, track.cover_art_data_url, preferFull]);

  if (src) {
    return (
      <img
        className={className}
        src={src}
        alt={`${getTrackTitle(track)} cover`}
        draggable={false}
      />
    );
  }
  return <div className={className}>{fallback}</div>;
};

type HomeCache = {
  libraryPlaylistId: string | null;
  suggestions: HomeSuggestions | null;
  fallbackTracks: Track[];
  fallbackAlbums: AlbumSummary[];
  seed: number;
};

let homeSessionCache: HomeCache | null = null;

const readHomeCache = (libraryPlaylistId: string | null) =>
  homeSessionCache?.libraryPlaylistId === libraryPlaylistId
    ? homeSessionCache
    : null;

const writeHomeCache = (cache: HomeCache) => {
  homeSessionCache = cache;
};

async function loadFallbackLibrary(libraryPlaylistId: string | null) {
  const [albumList, libraryTracks] = await Promise.all([
    listAlbums().catch(() => [] as AlbumSummary[]),
    libraryPlaylistId
      ? getPlaylistTracksById(libraryPlaylistId).catch(() => [] as Track[])
      : Promise.resolve([] as Track[]),
  ]);
  return { albums: albumList, tracks: libraryTracks };
}

/**
 * Reorder so two songs from the same album don't sit side by side, which
 * reads as a duplicate when both cards show the same cover. Keeps the
 * original order wherever it can.
 */
function spreadAlbums(tracks: Track[]): Track[] {
  const albumOf = (track: Track) =>
    track.album
      ? `${track.album}\u0000${track.album_artist || track.artist}`
      : null;
  const left = [...tracks];
  const out: Track[] = [];
  while (left.length > 0) {
    const previous = out.length ? albumOf(out[out.length - 1]) : null;
    const next = left.findIndex(
      (track) => previous === null || albumOf(track) !== previous,
    );
    out.push(...left.splice(next === -1 ? 0 : next, 1));
  }
  return out;
}

/** A card title with any remaster note moved into a small tag. */
function CardTitle({ title }: { title: string }) {
  const { name, tag } = splitRemasterTag(title);
  return (
    <span className="home-card-title" title={title}>
      {name}
      {tag && <span className="home-card-tag">{tag}</span>}
    </span>
  );
}

type HomePageProps = {
  active: boolean;
  libraryPlaylistId: string | null;
  onPlayTrack: (path: string, queue: Track[]) => void;
  onOpenAlbum: (album: string, albumArtist: string | null) => void;
  onOpenArtist: (artist: string) => void;
  onOpenLibrary: () => void;
  onRecent: () => void;
  onTrackMenu: (track: Track, anchor: ContextMenuAnchor) => void;
  closeTrackMenu: () => void;
  menuPath: string | null;
  /** Opens the full listening stats. */
  onOpenStats: () => void;
  /** Opens search; the desktop Home has a button for it. */
  onOpenSearch: () => void;
  /** Bumped after a library refresh; reloads the suggestions. */
  refreshKey: number;
  onRefresh: () => void;
  refreshing: boolean;
  refreshCooldownSeconds: number;
};

/** The desktop Home's refresh button. */
function RefreshButton({
  onRefresh,
  refreshing,
  cooldownSeconds,
}: {
  onRefresh: () => void;
  refreshing: boolean;
  cooldownSeconds: number;
}) {
  return (
    <button
      className="home-refresh-btn"
      type="button"
      aria-label="Refresh library"
      title={
        cooldownSeconds > 0
          ? `Just refreshed. Try again in ${cooldownSeconds}s.`
          : "Refresh library"
      }
      disabled={refreshing || cooldownSeconds > 0}
      onClick={onRefresh}
    >
      <BiRefresh className={refreshing ? "spinning" : undefined} />
    </button>
  );
}

function HomePage({
  active,
  libraryPlaylistId,
  onPlayTrack,
  onOpenAlbum,
  onOpenArtist,
  onOpenLibrary,
  onRecent,
  onTrackMenu,
  closeTrackMenu,
  menuPath,
  onOpenStats,
  onOpenSearch,
  refreshKey,
  onRefresh,
  refreshing,
  refreshCooldownSeconds,
}: HomePageProps) {
  const remoteStatus = useContext(RemoteStatusContext);
  const [recent, setRecent] = useState<Track[]>([]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    void getRecentlyPlayed(4)
      .then((tracks) => {
        if (current) setRecent(tracks.slice(0, 4));
      })
      .catch(() => {
        if (current) setRecent([]);
      });
    return () => {
      current = false;
    };
  }, [active, libraryPlaylistId, refreshKey]);
  const initialCache = readHomeCache(libraryPlaylistId);
  const [suggestions, setSuggestions] = useState<HomeSuggestions | null>(
    initialCache?.suggestions ?? null,
  );
  const [fallbackTracks, setFallbackTracks] = useState<Track[]>(
    initialCache?.fallbackTracks ?? [],
  );
  const [fallbackAlbums, setFallbackAlbums] = useState<AlbumSummary[]>(
    initialCache?.fallbackAlbums ?? [],
  );
  const [loading, setLoading] = useState(!initialCache);
  const [seed] = useState(initialCache?.seed ?? 0);

  const loadSuggestions = async (nextSeed: number) => {
    try {
      const curated = await getHomeSuggestions();
      if (
        curated.featured ||
        curated.mix.length > 0 ||
        curated.more.length > 0
      ) {
        setSuggestions(curated);
        writeHomeCache({
          libraryPlaylistId,
          suggestions: curated,
          fallbackTracks,
          fallbackAlbums,
          seed: nextSeed,
        });
        return;
      }
    } catch {
      // Fall through to metadata shuffle.
    }

    const { albums: albumList, tracks: libraryTracks } =
      await loadFallbackLibrary(libraryPlaylistId);
    setSuggestions(null);
    setFallbackAlbums(albumList);
    setFallbackTracks(libraryTracks);
    writeHomeCache({
      libraryPlaylistId,
      suggestions: null,
      fallbackTracks: libraryTracks,
      fallbackAlbums: albumList,
      seed: nextSeed,
    });
  };

  useEffect(() => {
    if (readHomeCache(libraryPlaylistId)) return;

    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        await loadSuggestions(0);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [libraryPlaylistId]);

  // A refresh changed the library: rebuild the picks even when cached.
  useEffect(() => {
    if (!refreshKey) return;
    void loadSuggestions(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const mobile = isMobileLayout();
  // The phone has a Search tab and pull to refresh instead.
  const refreshButton = mobile ? null : (
    <div className="home-header-actions">
      <button
        className="home-refresh-btn home-search"
        type="button"
        aria-label="Search"
        title="Search"
        onClick={onOpenSearch}
      >
        <BiSearch /> Search music
      </button>
      <RefreshButton
        onRefresh={onRefresh}
        refreshing={refreshing}
        cooldownSeconds={refreshCooldownSeconds}
      />
    </div>
  );
  const pullable = (content: ReactNode) =>
    mobile ? (
      <PullToRefresh
        onRefresh={onRefresh}
        refreshing={refreshing}
        cooldownSeconds={refreshCooldownSeconds}
      >
        {content}
      </PullToRefresh>
    ) : (
      content
    );

  const coldSuggestions = useMemo(() => {
    void seed;
    return shufflePickPreferring(fallbackTracks, 18, trackMetadataScore, 10);
  }, [fallbackTracks, seed]);

  const featured = suggestions?.featured ?? coldSuggestions[0] ?? null;
  const mixRow = useMemo(
    () =>
      spreadAlbums(
        suggestions?.mix?.length
          ? suggestions.mix
          : coldSuggestions.slice(1, 9),
      ),
    [suggestions, coldSuggestions],
  );
  const moreRow = suggestions?.more?.length
    ? suggestions.more
    : coldSuggestions.slice(9, 18);
  const discoveryRow = suggestions?.discovery ?? [];
  const [brokenCovers, setBrokenCovers] = useState<Set<string>>(new Set());
  const albumPicks = useMemo(() => {
    void seed;
    if (suggestions?.albums?.length) return suggestions.albums.slice(0, 8);
    return shufflePickPreferring(fallbackAlbums, 8, albumMetadataScore, 5);
  }, [suggestions, fallbackAlbums, seed]);

  const playQueue = useMemo(() => {
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const track of [featured, ...mixRow, ...moreRow]) {
      if (!track || seen.has(track.path)) continue;
      seen.add(track.path);
      out.push(track);
    }
    return out;
  }, [featured, mixRow, moreRow]);

  const playable = playQueue.filter(
    (track) => !unavailableReason(track, remoteStatus),
  );
  const shuffle = () => {
    const queue = shufflePick(playable, playable.length);
    if (queue.length) onPlayTrack(queue[0].path, queue);
  };

  const playFeatured = () => {
    if (!featured) return;
    onPlayTrack(featured.path, playable);
  };

  function songRow(track: Track, tracks: Track[]) {
    const reason = unavailableReason(track, remoteStatus);
    return (
      <div
        key={track.path}
        className="home-song"
        onContextMenu={(event) => {
          event.preventDefault();
          onTrackMenu(track, {
            left: event.clientX,
            top: event.clientY,
            flipAbove: event.clientY,
          });
        }}
      >
        <button
          type="button"
          className="home-song-play"
          title={reason ?? getTrackTitle(track)}
          disabled={!!reason}
          onClick={() =>
            onPlayTrack(
              track.path,
              tracks.filter((item) => !unavailableReason(item, remoteStatus)),
            )
          }
        >
          <TrackCover track={track} className="home-suggest-thumb" />
          <span className="home-suggest-text">
            <CardTitle title={getTrackTitle(track)} />
            <span className="home-card-meta">
              {track.artist || "Unknown artist"}
            </span>
          </span>
          <span className="song-length">
            {formatTime(track.duration_seconds)}
          </span>
        </button>
        <TrackMenuButton
          track={track}
          isOpen={menuPath === track.path}
          onOpen={onTrackMenu}
          onClose={closeTrackMenu}
        />
      </div>
    );
  }

  const curated = Boolean(suggestions?.curated);

  if (loading) {
    return (
      <main className="main-content home-page">
        <div className="empty-state">
          <div className="empty-icon">
            <span className="import-spinner" />
          </div>
          <h2>Finding music for you…</h2>
        </div>
      </main>
    );
  }

  if (!featured && mixRow.length === 0 && albumPicks.length === 0) {
    return (
      <main className="main-content home-page">
        {pullable(
          <>
            <header className="home-header">
              <div>
                <h1>Home</h1>
                <p className="home-sub">Your library is empty</p>
              </div>
              {refreshButton}
            </header>
            <div className="empty-state">
              <div className="empty-icon">
                <BiMusic />
              </div>
              <h2>Nothing to suggest yet</h2>
              <p>Add music to your library to get personalized picks.</p>
              <button
                className="btn-primary"
                type="button"
                onClick={onOpenLibrary}
              >
                Open Library
              </button>
            </div>
          </>,
        )}
      </main>
    );
  }

  return (
    <main className="main-content home-page">
      {pullable(
        <>
          <header className="home-header">
            <div>
              <h1>Home</h1>
            </div>
            {refreshButton}
          </header>

          <div className="home-lead">
            {featured && (
              <section className="home-featured" aria-label="Featured track">
                <div className="home-featured-art">
                  <TrackCover
                    track={featured}
                    className="home-featured-cover"
                    preferFull
                  />
                  <div className="home-featured-glow" aria-hidden />
                </div>
                <div className="home-featured-copy">
                  <p className="home-eyebrow">
                    {curated && suggestions?.favorite_artist
                      ? `Because you listen to ${suggestions.favorite_artist.name}`
                      : curated
                        ? "Picked for you"
                        : "Suggested for you"}
                  </p>
                  <h2 title={getTrackTitle(featured)}>
                    {getTrackTitle(featured)}
                  </h2>
                  <button
                    className="home-link"
                    type="button"
                    disabled={!featured.artist}
                    onClick={() =>
                      featured.artist && onOpenArtist(featured.artist)
                    }
                  >
                    {featured.artist || "Unknown artist"}
                  </button>
                  {featured.album && (
                    <button
                      className="home-link home-link-muted"
                      type="button"
                      onClick={() =>
                        onOpenAlbum(
                          featured.album,
                          featured.album_artist || featured.artist,
                        )
                      }
                    >
                      {featured.album}
                    </button>
                  )}
                  <div className="featured-actions">
                    <button
                      disabled={!!unavailableReason(featured, remoteStatus)}
                      title={
                        unavailableReason(featured, remoteStatus) ?? undefined
                      }
                      className="home-play-btn"
                      type="button"
                      onClick={playFeatured}
                    >
                      <BiPlay /> Play
                    </button>
                    {playable.length > 1 && (
                      <button
                        type="button"
                        className="home-shuffle"
                        aria-label="Shuffle recommendations"
                        title="Shuffle recommendations"
                        onClick={shuffle}
                      >
                        <BiShuffle />
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}

            {recent.length > 0 && (
              <section className="home-recent">
                <div className="home-section-head">
                  <h3>Recently played</h3>
                  <button type="button" onClick={onRecent}>
                    View all <BiChevronRight />
                  </button>
                </div>
                {recent.map((track) => songRow(track, recent))}
              </section>
            )}
          </div>
          {albumPicks.length > 0 && (
            <Shelf title="Albums">
              {albumPicks.map((album) => (
                <button
                  key={`${album.name}-${album.album_artist ?? ""}`}
                  className="home-track-card"
                  type="button"
                  onClick={() => onOpenAlbum(album.name, album.album_artist)}
                >
                  <div className="home-track-card-art">
                    <AlbumCover album={album} className="home-card-cover" />
                  </div>
                  <span className="home-card-title">{album.name}</span>
                  <span className="home-card-meta">
                    {album.album_artist || album.artist || "Various"}
                  </span>
                </button>
              ))}
            </Shelf>
          )}

          {mixRow.length > 0 && (
            <Shelf title="Mix for you">
              {mixRow.map((track) => (
                <button
                  key={`mix-${track.path}`}
                  className={`home-track-card ${unavailableReason(track, remoteStatus) ? "track-unavailable" : ""}`}
                  type="button"
                  title={unavailableReason(track, remoteStatus) ?? undefined}
                  disabled={unavailableReason(track, remoteStatus) !== null}
                  onClick={() =>
                    onPlayTrack(track.path, [
                      track,
                      ...playable.filter((t) => t.path !== track.path),
                    ])
                  }
                >
                  <div className="home-track-card-art">
                    <TrackCover
                      track={track}
                      className="home-card-cover"
                      preferFull
                    />
                    <span className="home-card-play" aria-hidden>
                      <BiPlay />
                    </span>
                  </div>
                  <CardTitle title={getTrackTitle(track)} />
                  <span className="home-card-meta">
                    {track.artist || "Unknown"}
                  </span>
                </button>
              ))}
            </Shelf>
          )}

          {moreRow.length > 0 && (
            <section className="home-section">
              <div className="home-section-head">
                <h3>More tracks</h3>
              </div>
              <div className="more-songs">
                {moreRow.map((track) => songRow(track, playable))}
              </div>
            </section>
          )}

          {discoveryRow.length > 0 && (
            <Shelf title="Similar artists">
              {discoveryRow.map((artist) => {
                const key = `${artist.name}-${artist.similar_to}`;
                const showCover =
                  Boolean(artist.cover_url) && !brokenCovers.has(key);
                return (
                  <div key={key} className="home-discovery-card">
                    <div className="home-discovery-art">
                      {showCover ? (
                        <img
                          src={artist.cover_url ?? undefined}
                          alt=""
                          loading="lazy"
                          onError={() =>
                            setBrokenCovers((prev) => {
                              const next = new Set(prev);
                              next.add(key);
                              return next;
                            })
                          }
                        />
                      ) : (
                        <BiMusic aria-hidden />
                      )}
                    </div>
                    <span className="home-card-title">{artist.name}</span>
                    <span className="home-card-meta">
                      Similar to {artist.similar_to}
                    </span>
                  </div>
                );
              })}
            </Shelf>
          )}

          <HomeListening refreshKey={refreshKey} onOpenStats={onOpenStats} />
        </>,
      )}
    </main>
  );
}

// Keep the shelves and scroll positions intact across tab changes. Playback
// ticks need not reconcile the hidden page.
export default memo(HomePage, (prev, next) => !prev.active && !next.active);
