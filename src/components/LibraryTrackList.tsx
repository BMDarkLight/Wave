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
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  BiAlignLeft,
  BiChevronLeft,
  BiDotsHorizontalRounded,
  BiEditAlt,
  BiEraser,
  BiExport,
  BiHeart,
  BiImage,
  BiLinkAlt,
  BiMinus,
  BiMusic,
  BiPause,
  BiPlay,
  BiPlus,
  BiSearch,
  BiSortAlt2,
  BiSolidHeart,
  BiSync,
  BiTrash,
  BiX,
} from "react-icons/bi";
import PlaylistPicture from "./PlaylistPicture";
import Artwork from "./Artwork";
import VirtualizedList from "./VirtualizedList";
import ContextMenu, { type ContextMenuAnchor } from "./ContextMenu";
import MobileFilterField from "./MobileFilterField";
import DeviceSync from "./DeviceSync";
import { useBackLayer } from "../utils/backLayers";
import { formatTime } from "../utils/format";
import {
  LIBRARY_PLAYLIST_NAME,
  getTrackTitle,
  isLibraryPlaylistName,
  matchesQuery,
} from "../utils/track";
import type { PlaybackState, PlaylistInfo, Track } from "../utils/player";
import { hasTimestamps } from "../utils/lyrics";
import CoupleMarker from "./CoupleMarker";
import RemoteBadge from "./RemoteBadge";
import {
  RemoteStatusContext,
  isRemote,
  unavailableReason,
} from "../utils/remote";

const LOCAL_ONLY_KEY = "wave.libraryLocalOnly";

function readLocalOnly(): boolean {
  try {
    return localStorage.getItem(LOCAL_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

function writeLocalOnly(value: boolean) {
  try {
    localStorage.setItem(LOCAL_ONLY_KEY, value ? "1" : "0");
  } catch {
    // Storage can be unavailable; the filter just won't be remembered.
  }
}

export type SortColumn = "index" | "title" | "album" | "recent" | "duration";
export type SortDirection = "asc" | "desc" | "none";

export default function LibraryTrackList({
  mainSearchQuery,
  onMainSearchQueryChange,
  mainSearchOpen,
  onOpenMainSearch,
  onCloseMainSearch,
  mainSearchInputRef,
  mainSearchResultsSubtitle,
  mainSearchResultsPanel,
  selectedPlaylist,
  devicePeer,
  deviceOnline,
  playlist,
  sortedPlaylist,
  isLoadingPlaylist,
  isScanningFolder,
  isImporting,
  isAddingTracks,
  importingPlaylistId,
  selectedPlaylistId,
  importedCount,
  playbackState,
  androidHost,
  addTrackBtnRef,
  trackGridCols,
  sortColumn,
  sortDirection,
  favoritePaths,
  menuTrackPath,
  onPlayPause,
  onOrganize,
  onAddFolderAndroid,
  onOpenAddFromLibrary,
  onOpenAddTrackMenu,
  onClearPlaylist,
  onPicture,
  onRenamePlaylist,
  onExportPlaylist,
  onDeletePlaylist,
  onBack,
  onSort,
  onSetSort,
  onResizeAlbumColumn,
  onSyncPlaylist,
  isCurrentTrack,
  onPlayTrack,
  onUnavailableTrack,
  onOpenArtist,
  onOpenAlbum,
  onOpenTrackContextMenu,
  onCloseTrackMenu,
  onRemoveFromPlaylist,
  onRemoveFromLibrary,
  onToggleFavorite,
  onMash,
}: {
  mainSearchQuery: string;
  onMainSearchQueryChange: (value: string) => void;
  mainSearchOpen: boolean;
  onOpenMainSearch: () => void;
  onCloseMainSearch: () => void;
  mainSearchInputRef: RefObject<HTMLInputElement | null>;
  mainSearchResultsSubtitle: string;
  mainSearchResultsPanel: ReactNode;
  selectedPlaylist: PlaylistInfo | null;
  /** For a paired device's playlist: whether that device is in reach. */
  devicePeer?: import("../utils/peers").WavePeer;
  deviceOnline?: boolean;
  playlist: Track[];
  sortedPlaylist: Track[];
  isLoadingPlaylist: boolean;
  isScanningFolder: boolean;
  isImporting: boolean;
  isAddingTracks: boolean;
  importingPlaylistId: string | null;
  selectedPlaylistId: string | null;
  importedCount: number;
  playbackState: PlaybackState;
  androidHost: boolean;
  addTrackBtnRef: RefObject<HTMLButtonElement | null>;
  trackGridCols: string;
  sortColumn: SortColumn;
  sortDirection: SortDirection;
  favoritePaths: Set<string>;
  menuTrackPath: string | null;
  onPlayPause: () => void;
  onOrganize?: () => void;
  onAddFolderAndroid: () => void;
  onOpenAddFromLibrary: () => void;
  onOpenAddTrackMenu: () => void;
  onClearPlaylist: () => void;
  onPicture: (id: string, reset: boolean) => void;
  onRenamePlaylist: (id: string, currentName: string) => void;
  onExportPlaylist: (id: string, name: string) => void;
  onDeletePlaylist: (id: string) => void;
  /** Back to the Library tab. Only shown on the phone layout. */
  onBack: () => void;
  onSort: (column: SortColumn) => void;
  onSetSort: (column: SortColumn, direction: SortDirection) => void;
  onResizeAlbumColumn: (event: React.MouseEvent) => void;
  onSyncPlaylist: (playlistId: string) => void;
  isCurrentTrack: (track: Track) => boolean;
  onPlayTrack: (index: number) => void;
  /** A track that can't play right now was picked; `reason` says why. */
  onUnavailableTrack: (reason: string) => void;
  onOpenArtist: (artist: string) => void;
  onOpenAlbum: (album: string, albumArtist: string | null) => void;
  onOpenTrackContextMenu: (track: Track, anchor: ContextMenuAnchor) => void;
  onCloseTrackMenu: () => void;
  onRemoveFromPlaylist: (path: string) => void;
  onRemoveFromLibrary: (path: string) => void;
  onToggleFavorite: (path: string) => void;
  /** Open the mashup picker with this playlist in it. Left out while
   * playlist mashing is off. */
  onMash?: () => void;
}) {
  const [playlistMenu, setPlaylistMenu] = useState<ContextMenuAnchor | null>(
    null,
  );
  const [sortMenu, setSortMenu] = useState<ContextMenuAnchor | null>(null);
  useBackLayer(playlistMenu !== null, () => setPlaylistMenu(null));
  useBackLayer(sortMenu !== null, () => setSortMenu(null));
  const isLibrary = isLibraryPlaylistName(selectedPlaylist?.name);
  // Library and Favorites are built in; only playlists the user made can be
  // renamed, exported or deleted from here.
  const ownPlaylist =
    selectedPlaylist &&
    !isLibraryPlaylistName(selectedPlaylist.name) &&
    selectedPlaylist.name !== "Favorites"
      ? selectedPlaylist
      : null;
  const canClear = playlist.length > 0 && !ownPlaylist?.sync_folder;
  const fromMenu = (action: () => void) => () => {
    setPlaylistMenu(null);
    action();
  };
  // Ordinary playlists keep only the primary actions in the header; Sort and
  // Mash live in the overflow menu. Library and Favorites have no playlist
  // menu of their own, so their shortcuts stay where they are.
  const hasPlaylistMenuItems = !!ownPlaylist;
  const canSort = !mainSearchQuery.trim() && playlist.length > 0;
  const canMash = canSort && !!onMash && !isLibrary;
  const chooseSort = (column: SortColumn) => {
    const active = sortColumn === column;
    const direction = active ? sortDirection : "none";
    const firstDirection =
      column === "recent" || column === "duration" ? "desc" : "asc";
    const nextDirection =
      direction === "none"
        ? firstDirection
        : direction === firstDirection
          ? firstDirection === "asc"
            ? "desc"
            : "asc"
          : "none";
    onSetSort(nextDirection === "none" ? "index" : column, nextDirection);
  };

  // The phone layout's search narrows the list in place. Each shown row
  // keeps its position in the full list so playing it starts from there.
  const [filtering, setFiltering] = useState(false);
  const [filter, setFilter] = useState("");
  const remoteStatus = useContext(RemoteStatusContext);
  const hasRemote = useMemo(() => playlist.some(isRemote), [playlist]);
  const [localOnlyChoice, setLocalOnlyChoice] = useState(readLocalOnly);
  const localOnly = isLibrary && hasRemote && localOnlyChoice;
  const toggleLocalOnly = () => {
    setLocalOnlyChoice((current) => {
      writeLocalOnly(!current);
      return !current;
    });
  };
  const shownRows = useMemo(() => {
    const rows = sortedPlaylist
      .map((track, index) => ({ track, index }))
      .filter(({ track }) => !localOnly || !isRemote(track));
    if (!filter.trim()) return rows;
    return rows.filter(({ track }) =>
      matchesQuery(filter, getTrackTitle(track), track.artist, track.album),
    );
  }, [sortedPlaylist, filter, localOnly]);
  const closeFilter = () => {
    setFilter("");
    setFiltering(false);
  };

  const showArt = !!ownPlaylist && !mainSearchOpen && !mainSearchQuery.trim();
  const page = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = page.current!;
    const header = root.querySelector<HTMLElement>(".playlist-heading")!;
    const space = root.querySelector<HTMLElement>(".cover-space");
    let distance = 0;
    let previous = -1;
    const update = () => {
      const y = Math.max(0, root.scrollTop);
      const progress = distance ? Math.min(1, y / distance) : 1;
      if (progress !== previous) {
        header.style.setProperty("--fold", String(progress));
        previous = progress;
      }
      header.classList.toggle("is-pinned", y > distance + 48);
      header.classList.toggle("at-top", y <= distance);
    };
    const measure = () => {
      distance = space?.offsetHeight ?? 0;
      root.style.setProperty("--heading-height", header.offsetHeight + "px");
      update();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    if (space) observer.observe(space);
    measure();
    root.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", update);
    };
  }, [showArt]);

  return (
    <main ref={page} className="main-content playlist-page track-page">
      {showArt && <div aria-hidden className="cover-space" />}
      <div
        className={`hero-copy playlist-heading${showArt ? " with-cover" : ""}`}
      >
        <div className="hero-top">
          <button
            className="mlib-icon-btn playlist-back-btn"
            onClick={onBack}
            type="button"
            title="Back"
            aria-label="Back to library"
          >
            <BiChevronLeft />
          </button>
          {ownPlaylist && showArt && (
            <button
              type="button"
              className="picture-edit"
              title="Choose playlist picture"
              onClick={() => onPicture(ownPlaylist.id, false)}
            >
              <PlaylistPicture key={ownPlaylist.id} playlist={ownPlaylist} />
              <BiImage />
            </button>
          )}
          <h1>
            {mainSearchQuery.trim()
              ? "Search"
              : (selectedPlaylist?.name ?? LIBRARY_PLAYLIST_NAME)}
          </h1>
          <div className="hero-actions">
            {!mainSearchQuery.trim() && (
              <>
                <button
                  className="big-play"
                  onClick={onPlayPause}
                  type="button"
                  title="Play or pause"
                >
                  {playbackState.is_playing ? <BiPause /> : <BiPlay />}
                </button>
                {selectedPlaylist?.name !== "Favorites" && (
                  <div className="add-track-wrap">
                    <button
                      ref={addTrackBtnRef}
                      className="btn-secondary"
                      onClick={() => {
                        if (androidHost) {
                          const isLibrary = isLibraryPlaylistName(
                            selectedPlaylist?.name,
                          );
                          if (isLibrary) onAddFolderAndroid();
                          else onOpenAddFromLibrary();
                          return;
                        }
                        onOpenAddTrackMenu();
                      }}
                      disabled={isAddingTracks}
                      type="button"
                      title={
                        androidHost
                          ? isLibraryPlaylistName(selectedPlaylist?.name)
                            ? "Scan media folder"
                            : "Add from library"
                          : "Add tracks"
                      }
                    >
                      <BiPlus />
                    </button>
                  </div>
                )}
              </>
            )}
            <div
              className={`hero-search-wrap${mainSearchOpen || mainSearchQuery ? " is-open" : ""}`}
            >
              {!(mainSearchOpen || mainSearchQuery) ? (
                <button
                  className="btn-secondary hero-search-btn"
                  type="button"
                  onClick={onOpenMainSearch}
                  title="Search library"
                  aria-label="Search library"
                >
                  <BiSearch />
                </button>
              ) : (
                <div className="library-search-bar">
                  <BiSearch className="library-search-icon" aria-hidden />
                  <input
                    ref={mainSearchInputRef}
                    className="library-search-input"
                    type="search"
                    placeholder="Search songs, artists, albums, lyrics…"
                    value={mainSearchQuery}
                    onChange={(e) => onMainSearchQueryChange(e.target.value)}
                    aria-label="Search library"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  {mainSearchQuery ? (
                    <button
                      className="library-search-clear"
                      type="button"
                      onClick={() => onMainSearchQueryChange("")}
                      title="Clear search"
                      aria-label="Clear search"
                    >
                      <BiX />
                    </button>
                  ) : (
                    <button
                      className="library-search-clear"
                      type="button"
                      onClick={onCloseMainSearch}
                      title="Close search"
                      aria-label="Close search"
                    >
                      <BiX />
                    </button>
                  )}
                </div>
              )}
            </div>
            {!mainSearchQuery.trim() && playlist.length > 0 && (
              <button
                className={`btn-secondary playlist-filter-btn${filtering ? " active" : ""}`}
                onClick={() => (filtering ? closeFilter() : setFiltering(true))}
                type="button"
                title="Search this playlist"
                aria-label="Search this playlist"
                aria-expanded={filtering}
              >
                <BiSearch />
              </button>
            )}
            {canMash && (
              <button
                className={`btn-secondary playlist-mashup-btn${
                  hasPlaylistMenuItems ? " moved-to-playlist-menu" : ""
                }`}
                onClick={onMash}
                type="button"
                title="Mash up with other playlists or albums"
                aria-label="Mash up with other playlists or albums"
              >
                <BiLinkAlt />
              </button>
            )}
            {canSort && (
              <button
                className={`btn-secondary mobile-sort-btn${
                  hasPlaylistMenuItems ? " moved-to-playlist-menu" : ""
                }`}
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setSortMenu({
                    top: rect.bottom + 6,
                    left: rect.left,
                    flipAbove: rect.top - 6,
                  });
                }}
                type="button"
                title="Sort"
                aria-label="Sort tracks"
                aria-haspopup="menu"
                aria-expanded={sortMenu !== null}
              >
                <BiSortAlt2 />
              </button>
            )}
            {!mainSearchQuery.trim() && ownPlaylist && (
              <button
                className="btn-secondary"
                onClick={(event) => {
                  const rect = event.currentTarget.getBoundingClientRect();
                  setPlaylistMenu({
                    top: rect.bottom + 6,
                    left: rect.left,
                    flipAbove: rect.top - 6,
                  });
                }}
                type="button"
                title="Playlist options"
                aria-label="Playlist options"
                aria-haspopup="menu"
                aria-expanded={playlistMenu !== null}
              >
                <BiDotsHorizontalRounded />
              </button>
            )}
            {sortMenu && (
              <ContextMenu anchor={sortMenu} onClose={() => setSortMenu(null)}>
                <button
                  type="button"
                  role="menuitem"
                  className={sortColumn === "index" ? "sort-active" : ""}
                  onClick={() => {
                    onSetSort("index", "none");
                    setSortMenu(null);
                  }}
                >
                  Default
                </button>
                {(["recent", "duration", "title", "album"] as const).map(
                  (column) => {
                    const label =
                      column === "recent"
                        ? "Recent"
                        : column === "duration"
                          ? "Duration"
                          : column === "title"
                            ? "Title"
                            : "Album";
                    const active = sortColumn === column;
                    const direction = active ? sortDirection : "none";
                    return (
                      <button
                        key={column}
                        type="button"
                        role="menuitem"
                        className={active ? "sort-active" : ""}
                        onClick={() => {
                          chooseSort(column);
                          setSortMenu(null);
                        }}
                      >
                        {label}
                        {active && direction === "asc" && (
                          <span className="sort-indicator">▲</span>
                        )}
                        {active && direction === "desc" && (
                          <span className="sort-indicator">▼</span>
                        )}
                      </button>
                    );
                  },
                )}
              </ContextMenu>
            )}
            {playlistMenu && ownPlaylist && (
              <ContextMenu
                anchor={playlistMenu}
                onClose={() => setPlaylistMenu(null)}
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={fromMenu(() => onPicture(ownPlaylist.id, false))}
                >
                  <BiImage />{" "}
                  {ownPlaylist.picture ? "Change picture" : "Choose picture"}
                </button>
                {ownPlaylist.picture && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={fromMenu(() => onPicture(ownPlaylist.id, true))}
                  >
                    <BiSync /> Use album covers
                  </button>
                )}
                {canSort && (
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-only-menu-item"
                    onClick={() => {
                      const anchor = playlistMenu;
                      setPlaylistMenu(null);
                      setSortMenu(anchor);
                    }}
                  >
                    <BiSortAlt2 /> Sort tracks
                  </button>
                )}
                {canMash && (
                  <button
                    type="button"
                    role="menuitem"
                    className="mobile-only-menu-item"
                    onClick={fromMenu(onMash)}
                  >
                    <BiLinkAlt /> Mash up
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={fromMenu(() =>
                    onRenamePlaylist(ownPlaylist.id, ownPlaylist.name),
                  )}
                >
                  <BiEditAlt /> Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={fromMenu(() =>
                    onExportPlaylist(ownPlaylist.id, ownPlaylist.name),
                  )}
                >
                  <BiExport /> Export
                </button>
                {canClear && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={fromMenu(onClearPlaylist)}
                  >
                    <BiEraser /> Clear
                  </button>
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="delete-action"
                  onClick={fromMenu(() => onDeletePlaylist(ownPlaylist.id))}
                >
                  <BiTrash />{" "}
                  {ownPlaylist.peer_source_id ? "Unpair device" : "Delete"}
                </button>
              </ContextMenu>
            )}
          </div>
        </div>
        <p className="library-summary">
          {devicePeer &&
          !mainSearchQuery.trim() &&
          (devicePeer.sync_state === "syncing" || playlist.length === 0)
            ? null
            : mainSearchQuery.trim()
              ? mainSearchResultsSubtitle
              : playlist.length
                ? filter.trim()
                  ? `${shownRows.length} of ${playlist.length} tracks`
                  : `${playlist.length.toLocaleString()} ${playlist.length === 1 ? "track" : "tracks"}`
                : isLoadingPlaylist
                  ? "Loading tracks…"
                  : "No tracks in this playlist"}
          {!mainSearchQuery.trim() &&
          ((isScanningFolder &&
            (selectedPlaylist?.sync_folder ||
              isLibraryPlaylistName(selectedPlaylist?.name))) ||
            (isImporting && selectedPlaylist?.sync_folder)) ? (
            <span className="library-sync-state">
              <span aria-hidden>·</span>
              <span className="playlist-sync-badge playlist-sync-badge-active">
                <BiSync className="playlist-sync-spin" /> Syncing…
              </span>
            </span>
          ) : !mainSearchQuery.trim() && selectedPlaylist?.sync_folder ? (
            <span className="playlist-synced-note">
              <span aria-hidden>·</span>
              <span
                className="playlist-sync-badge"
                title={selectedPlaylist.sync_folder}
                onClick={() => onSyncPlaylist(selectedPlaylist.id)}
                style={{ cursor: "pointer" }}
              >
                <BiSync /> Synced folder
              </span>
            </span>
          ) : !mainSearchQuery.trim() && selectedPlaylist?.peer_source_id ? (
            <span className="playlist-synced-note">
              <span aria-hidden>·</span>
              <span className="playlist-device-badge">
                <span
                  className={`device-status-dot${deviceOnline ? " online" : ""}`}
                  aria-hidden
                />
                {deviceOnline
                  ? "Available"
                  : "Offline: its songs play when it's back"}
              </span>
            </span>
          ) : null}
          {devicePeer && !mainSearchQuery.trim() && (
            <DeviceSync peer={devicePeer} />
          )}
          {isLibrary && onOrganize && !mainSearchQuery.trim() && (
            <button type="button" className="filter-chip" onClick={onOrganize}>
              <BiEditAlt aria-hidden /> Organize library
            </button>
          )}
          {isLibrary && hasRemote && !mainSearchQuery.trim() && (
            <button
              type="button"
              className={`filter-chip ${localOnly ? "active" : ""}`}
              aria-pressed={localOnly}
              onClick={toggleLocalOnly}
            >
              Local only
            </button>
          )}
        </p>
      </div>

      <MobileFilterField
        open={filtering && !mainSearchQuery.trim()}
        label="Search this playlist"
        placeholder="Songs, artists or albums"
        query={filter}
        onQueryChange={setFilter}
        onClose={closeFilter}
      />

      <section className="playlist-container">
        {mainSearchQuery.trim() ? (
          mainSearchResultsPanel
        ) : playlist.length === 0 && isLoadingPlaylist ? (
          <div className="empty-state">
            <div className="empty-icon">
              <span className="import-spinner" />
            </div>
            <h2>Loading…</h2>
          </div>
        ) : importingPlaylistId != null &&
          selectedPlaylistId === importingPlaylistId ? (
          <div className="empty-state">
            <div className="empty-icon">
              <span className="import-spinner" />
            </div>
            <h2>
              Importing songs
              {importedCount > 0 ? ` (${importedCount} added)` : ""}…
            </h2>
            <p className="import-subtitle">
              Your songs will appear here as they are added.
            </p>
          </div>
        ) : playlist.length > 0 && shownRows.length === 0 ? (
          <p className="mcol-status">Nothing matches “{filter.trim()}”</p>
        ) : playlist.length === 0 && selectedPlaylist?.peer_source_id ? (
          <div className="empty-state">
            <div className="empty-icon">
              <BiSync
                className={
                  devicePeer?.sync_state === "syncing"
                    ? "playlist-sync-spin"
                    : ""
                }
              />
            </div>
            <h2>
              {devicePeer?.sync_state === "syncing"
                ? "Syncing shared songs…"
                : devicePeer?.sync_error
                  ? "Sync interrupted"
                  : "No shared songs yet"}
            </h2>
            <p>
              Open Devices to check this Wave’s connection and shared library.
            </p>
          </div>
        ) : playlist.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon">
              <BiMusic />
            </div>
            <h2>Your playlist is empty</h2>
            {!isLibraryPlaylistName(selectedPlaylist?.name) &&
              selectedPlaylist?.name !== "Favorites" && (
                <button
                  className="btn-primary"
                  onClick={() => onOpenAddFromLibrary()}
                  disabled={isAddingTracks}
                  type="button"
                >
                  Add songs
                </button>
              )}
          </div>
        ) : (
          <div
            className="track-list"
            style={{ "--track-grid": trackGridCols } as CSSProperties}
          >
            <div className="track-list-header">
              <div
                className="track-col-index sort-header"
                onClick={() => onSort("index")}
              >
                #
                {sortColumn === "index" && sortDirection !== "none"
                  ? sortDirection === "asc"
                    ? " ▲"
                    : " ▼"
                  : ""}
              </div>
              <div
                className="track-title-cell sort-header"
                onClick={() => onSort("title")}
              >
                Title
                {sortColumn === "title" && sortDirection !== "none"
                  ? sortDirection === "asc"
                    ? " ▲"
                    : " ▼"
                  : ""}
                <div
                  className="resize-handle"
                  onMouseDown={onResizeAlbumColumn}
                  onClick={(e) => e.stopPropagation()}
                  title="Resize columns"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize title and album columns"
                />
              </div>
              <div
                className="track-album sort-header"
                onClick={() => onSort("album")}
              >
                Album
                {sortColumn === "album" && sortDirection !== "none"
                  ? sortDirection === "asc"
                    ? " ▲"
                    : " ▼"
                  : ""}
              </div>
              <div className="track-duration track-duration-header">
                Duration
              </div>
            </div>
            <VirtualizedList
              count={shownRows.length}
              estimateSize={64}
              className="track-list-virtual"
            >
              {(row) => {
                const shownRow = shownRows[row];
                if (!shownRow) return null;
                const { track, index } = shownRow;
                const unavailable = unavailableReason(track, remoteStatus);
                return (
                  <div
                    key={track.id}
                    className={`track-item ${isCurrentTrack(track) ? "active" : ""} ${unavailable ? "track-unavailable" : ""}`}
                    title={unavailable ?? undefined}
                    onClick={() =>
                      unavailable
                        ? onUnavailableTrack(unavailable)
                        : onPlayTrack(index)
                    }
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onOpenTrackContextMenu(track, {
                        top: event.clientY,
                        left: event.clientX,
                        flipAbove: event.clientY,
                      });
                    }}
                  >
                    <div className="track-col-index">
                      {isCurrentTrack(track) && playbackState.is_playing ? (
                        <span className="mini-bars">
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : (
                        index + 1
                      )}
                    </div>
                    <div className="track-title-cell">
                      <span className="track-thumb-wrap">
                        <Artwork
                          track={track}
                          fallback={getTrackTitle(track)
                            .slice(0, 1)
                            .toUpperCase()}
                          className="track-thumb"
                        />
                        {isCurrentTrack(track) && playbackState.is_playing && (
                          <span className="track-thumb-playing" aria-hidden>
                            <span className="mini-bars">
                              <i />
                              <i />
                              <i />
                            </span>
                          </span>
                        )}
                      </span>
                      <div>
                        <button
                          type="button"
                          className="track-name track-play"
                          aria-label={
                            unavailable
                              ? getTrackTitle(track) + ", " + unavailable
                              : "Play " + getTrackTitle(track)
                          }
                          title={unavailable ?? getTrackTitle(track)}
                          onClick={(event) => {
                            event.stopPropagation();
                            if (unavailable) onUnavailableTrack(unavailable);
                            else onPlayTrack(index);
                          }}
                        >
                          {getTrackTitle(track)}
                          <RemoteBadge track={track} />
                        </button>
                        <div className="track-meta">
                          <button
                            className="track-meta-link"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (window.innerWidth <= 900) return;
                              onOpenArtist(track.artist);
                            }}
                            type="button"
                          >
                            {track.artist}
                          </button>
                          <span className="track-meta-icons">
                            {track.has_synced_lyrics ||
                            hasTimestamps(track.lyrics) ? (
                              <span
                                className="track-meta-icon-wrap"
                                title="Live lyrics"
                                aria-label="Live lyrics"
                              >
                                <BiAlignLeft
                                  className="track-meta-icon"
                                  aria-hidden
                                />
                              </span>
                            ) : null}
                            {track.cover_art_source === "cover-art-archive" ? (
                              <span
                                className="track-meta-icon-wrap"
                                title="Online cover"
                                aria-label="Online cover"
                              >
                                <BiImage
                                  className="track-meta-icon"
                                  aria-hidden
                                />
                              </span>
                            ) : null}
                            <CoupleMarker path={track.path} />
                          </span>
                        </div>
                      </div>
                    </div>
                    <div
                      className="track-album"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (window.innerWidth <= 900) return;
                        onOpenAlbum(
                          track.album,
                          track.album_artist || track.artist,
                        );
                      }}
                    >
                      {track.album}
                    </div>
                    <div className="track-duration">
                      {formatTime(track.duration_seconds)}
                    </div>
                    <div className="track-actions-cell">
                      <div className="track-actions-hover">
                        <button
                          className="track-action-btn"
                          onClick={(event) => {
                            event.stopPropagation();
                            if (menuTrackPath === track.path) {
                              onCloseTrackMenu();
                            } else {
                              const rect =
                                event.currentTarget.getBoundingClientRect();
                              onOpenTrackContextMenu(track, {
                                top: rect.bottom + 4,
                                flipAbove: rect.top - 4,
                                right: window.innerWidth - rect.right,
                              });
                            }
                          }}
                          title="More"
                          type="button"
                        >
                          <BiDotsHorizontalRounded />
                        </button>
                        {!isLibraryPlaylistName(selectedPlaylist?.name) && (
                          <button
                            className="track-action-btn track-remove-action"
                            onClick={(event) => {
                              event.stopPropagation();
                              onRemoveFromPlaylist(track.path);
                            }}
                            title="Remove from playlist"
                            type="button"
                          >
                            <BiMinus />
                          </button>
                        )}
                        <button
                          className="track-action-btn track-remove-action"
                          onClick={(event) => {
                            event.stopPropagation();
                            onRemoveFromLibrary(track.path);
                          }}
                          title="Remove from library"
                          type="button"
                        >
                          <BiTrash />
                        </button>
                      </div>
                      <button
                        className={`track-action-btn favorite-btn ${favoritePaths.has(track.path) ? "active" : ""}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          onToggleFavorite(track.path);
                        }}
                        title={
                          favoritePaths.has(track.path)
                            ? "Remove from Favorites"
                            : "Add to Favorites"
                        }
                        type="button"
                      >
                        {favoritePaths.has(track.path) ? (
                          <BiSolidHeart />
                        ) : (
                          <BiHeart />
                        )}
                      </button>
                    </div>
                  </div>
                );
              }}
            </VirtualizedList>
          </div>
        )}
      </section>
    </main>
  );
}
