/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

// The Code for Frontend of Wave is currently completely AI Generated and may contain bugs or rough edges. Please report any issues you encounter at

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { BiFolderOpen, BiSearch, BiChevronRight } from "react-icons/bi";
import type { SourceSettings, SourceTrack } from "./utils/player";
import { getOnlineTrackRefs } from "./utils/player";
import {
  addTrackToPlaylistById,
  addTracksToPlaylistById,
  getSourceSettings,
  listenToDownloadFallback,
  setSourceSettings,
  clearAudioImports,
  createPlaylist,
  resetApp,
  exportLyrics,
  getTrackDetails,
  getFavorites,
  getPlaybackMode,
  getPlaybackState,
  getPlaylistTracksById,
  importLyrics,
  scanDirectory,
  listPlaylists,
  listenToMediaControls,
  openLyricsDialog,
  pauseTrack,
  playNext,
  playPrevious,
  playTrack,
  playTracks,
  playTrackFromSpecificPlaylist,
  renamePlaylist,
  resumeTrack,
  saveLyricsDialog,
  seekTrack,
  setPlayerVolume,
  setRepeat,
  setShuffle,
  updateMediaMetadata,
  listOutputDevices,
  setOutputDevice,
  scanDirectoryRecursive,
  syncPlaylistFolder,
  takeAndroidCrashReport,
  clearAndroidCrashReport,
  listenToSyncProgress,
  listenToOpenNowPlaying,
  listenToQueueChanged,
  getRecentlyPlayed,
  getMostPlayed,
  getFileName,
  updateTrackMetadata,
  showMiniPlayer,
  selectAudioFile,
  selectCoverImage,
  setPlaylistPicture,
  selectAudioFolder,
  selectMediaFolder,
  openDropped,
  type PlaylistInfo,
  type TagEdit,
  type Track,
} from "./utils/player";
import { isAndroid } from "./utils/platform";
import { formatInvokeError } from "./utils/errors";
import { formatTime } from "./utils/format";
import {
  LIBRARY_PLAYLIST_NAME,
  isLibraryPlaylistName,
  getTrackTitle,
} from "./utils/track";
import {
  MATCH_FIELD_LABEL,
  hitMatchesSearchScope,
  mainSearchScopeLabel,
  highlightMatch,
  type MainSearchScope,
} from "./utils/search";
import { useEqualizerSettings } from "./hooks/useEqualizerSettings";
import { useTheme } from "./hooks/useTheme";
import { useAppUpdate } from "./hooks/useAppUpdate";
import { useOnlinePlayUpdates } from "./hooks/useOnlinePlayUpdates";
import OnlinePlayUpdateToast from "./components/OnlinePlayUpdateToast";
import { useFileDrop } from "./hooks/useFileDrop";
import { useAppCommands } from "./hooks/useAppCommands";
import { useWavePeers } from "./hooks/useWavePeers";
import PeerPrompts from "./components/PeerPrompts";
import {
  answerWaveRequest,
  castToWave,
  connectWavePeer,
  getWaveSharePaths,
  onWaveCastChanged,
  onWaveCastEnded,
  setWaveShare,
  stopCasting,
  type PeerEvent,
  type WavePeer,
} from "./utils/peers";
import { useSongCoupling } from "./hooks/useSongCoupling";
import {
  usePlaylistMashing,
  type MashSource,
} from "./hooks/usePlaylistMashing";
import { useResizablePanels } from "./hooks/useResizablePanels";
import { useLibrarySearch } from "./hooks/useLibrarySearch";
import { useStatusFade } from "./hooks/useStatusFade";
import { useSourceSearch } from "./hooks/useSourceSearch";
import { SourceResults } from "./components/SourceResults";
import { useLyricsPanel } from "./hooks/useLyricsPanel";
import { useMobileOverlays } from "./hooks/useMobileOverlays";
import { usePlaylistManager } from "./hooks/usePlaylistManager";
import { usePlaybackController } from "./hooks/usePlaybackController";
import { useMediaImport } from "./hooks/useMediaImport";
import { useBackLayer } from "./utils/backLayers";
import { useAndroidBackTrap } from "./hooks/useAndroidBackTrap";
import { armDragDismissGhostClickGuard } from "./hooks/useDragDismiss";
import { useSoftKeyboard } from "./hooks/useSoftKeyboard";
import AlbumPage from "./components/AlbumPage";
import ArtistPage from "./components/ArtistPage";
import WindowControls from "./components/WindowControls";
import HomePage from "./components/HomePage";
import PlayedTracksPage from "./components/PlayedTracksPage";
import Artwork from "./components/Artwork";
import ClearPlaylistDialog from "./components/dialogs/ClearPlaylistDialog";
import SourceTrackMenu from "./components/SourceTrackMenu";
import type { ContextMenuAnchor } from "./components/ContextMenu";
import { OnlineAlbumView, OnlineArtistView } from "./components/OnlinePages";
import DeletePlaylistDialog from "./components/dialogs/DeletePlaylistDialog";
import RemoveFromLibraryDialog from "./components/dialogs/RemoveFromLibraryDialog";
import AddToPlaylistDialog from "./components/dialogs/AddToPlaylistDialog";
import AddFromLibraryDialog from "./components/dialogs/AddFromLibraryDialog";
import CoupleSongDialog from "./components/dialogs/CoupleSongDialog";
import MashupDialog from "./components/dialogs/MashupDialog";
import CoupleMarker from "./components/CoupleMarker";
import { SongCouplingContext } from "./utils/songCoupling";
import CreatePlaylistDialog from "./components/dialogs/CreatePlaylistDialog";
import OrganizeLibraryDialog from "./components/dialogs/OrganizeLibraryDialog";
import EditMetadataDialog from "./components/dialogs/EditMetadataDialog";
import TrackContextMenu from "./components/TrackContextMenu";
import TrackMenuButton from "./components/TrackMenuButton";
import QueueContextMenu from "./components/QueueContextMenu";
import AddTrackMenu from "./components/AddTrackMenu";
import StatusToasts from "./components/StatusToasts";
import EqPanel from "./components/EqPanel";
import QueuePanel from "./components/QueuePanel";
import LyricsPanel from "./components/LyricsPanel";
import DeviceListPanel from "./components/DeviceListPanel";
import CastDeviceList from "./components/CastDeviceList";
import WaveDevicesPage from "./components/WaveDevicesPage";
import StatsPage from "./components/StatsPage";
import Onboarding from "./components/Onboarding";
import PlayerBar from "./components/PlayerBar";
import Sidebar, { type MainView } from "./components/Sidebar";
import LibraryTrackList, {
  type SortColumn,
  type SortDirection,
} from "./components/LibraryTrackList";
import MobileNowPlaying from "./components/MobileNowPlaying";
import MobileSettings from "./components/MobileSettings";
import UpdateToast from "./components/UpdateToast";
import ImportProgressDialog from "./components/ImportProgressDialog";
import MobileTabBar, { type MobileTab } from "./components/MobileTabBar";
import MobileLibraryPage from "./components/MobileLibraryPage";
import MobileSearchPage from "./components/MobileSearchPage";
import {
  MobileAlbumsPage,
  MobileArtistsPage,
} from "./components/MobileCollectionPages";
import { useRemoteStatus } from "./hooks/useRemoteStatus";
import { useLibraryRefresh } from "./hooks/useLibraryRefresh";
import RemoteSourceSetupDialog from "./components/dialogs/RemoteSourceSetupDialog";
import {
  RemoteStatusContext,
  downloadRemoteTrack,
  isOnlineSong,
  isRemote,
  listenToLibraryChanged,
  listenToRemoteStreamFailed,
  listenToRemoteTrackCached,
} from "./utils/remote";
import { organizeTracks } from "./utils/organizer";
import "./App.css";
import "./touch-hover.css";

/** How long Wave has to be out of sight before coming back resyncs folders. */
const RESYNC_AFTER_AWAY_MS = 30 * 1000;

/** The share picker has nothing it can't pick. */
const NO_PATHS = new Set<string>();

function App() {
  useSoftKeyboard();
  const remoteStatus = useRemoteStatus();
  const [settingUpRemote, setSettingUpRemote] = useState(false);
  const [playlist, setPlaylist] = useState<Track[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sourceSettings, setSourceSettingsState] = useState<SourceSettings>({
    // Matches the backend default, so the tier stays hidden until settings load.
    outside_sourcing_enabled: false,
    online_play_enabled: false,
    online_play_save: "off",
    remote_sources_enabled: false,
    remote_cellular_enabled: false,
    cache_limit_mb: 2048,
    share_name: "",
    share_in_background: false,
    // Asked, until the real value loads, so the question never flashes up.
    sourcing_chosen: true,
  });
  const [crashReport, setCrashReport] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingPlaylist, setIsLoadingPlaylist] = useState(true);
  // Playlist management
  const [playlists, setPlaylists] = useState<PlaylistInfo[]>([]);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | null>(
    null,
  );
  /** Top-level main pane: Home suggestions vs playlist vs listen stats / settings. */
  const [mainView, setMainView] = useState<MainView>("home");

  // Favorited track paths (for heart toggle state in the track list)
  const [favoritePaths, setFavoritePaths] = useState<Set<string>>(new Set());

  // Refresh the set of favorited track paths (drives heart toggle state).
  const loadFavoritePaths = async () => {
    try {
      const favorites = await getFavorites();
      setFavoritePaths(new Set(favorites.map((t) => t.path)));
    } catch (err) {
      // Loading favorites is best-effort; don't surface hard errors for the heart UI.
      console.warn("Failed to load favorites:", err);
    }
  };

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [androidHost, setAndroidHost] = useState(false);
  const androidHostRef = useRef(false);
  // Create / rename playlist dialog
  const addTrackBtnRef = useRef<HTMLButtonElement>(null);
  const selectedPlaylistIdRef = useRef<string | null>(null);

  const setActivePlaylistId = (id: string | null) => {
    selectedPlaylistIdRef.current = id;
    setSelectedPlaylistId(id);
  };

  const {
    browseStack,
    viewingAlbum,
    viewingArtist,
    viewingOnline,
    openArtistPage,
    openAlbumPage,
    openOnlineArtist,
    openOnlineAlbum,
    replaceBrowsePage,
    browseBack: popBrowse,
    pushBrowsePage,
    clearBrowse,
    showClearConfirm,
    setShowClearConfirm,
    deletePlaylistConfirm,
    setDeletePlaylistConfirm,
    playlistDialog,
    playlistNameInput,
    setPlaylistNameInput,
    playlistSyncFolder,
    setPlaylistSyncFolderInput,
    playlistDialogError,
    setPlaylistDialogError,
    playlistNameInputRef,
    selectedPlaylist,
    libraryPlaylist,
    favoritesPlaylist,
    userPlaylists,
    loadPlaylists,
    loadPlaylistTracks,
    getDefaultPlaylistId,
    handleClearPlaylist,
    confirmClearPlaylist,
    openCreatePlaylistDialog,
    openCreatePlaylistWithSongs,
    openRenamePlaylistDialog,
    closePlaylistDialog,
    pickPlaylistSyncFolder,
    handleDeletePlaylist,
    confirmDeletePlaylist,
    handleExportPlaylistById,
    handleImportPlaylist,
  } = usePlaylistManager({
    playlists,
    setPlaylists,
    selectedPlaylistId,
    androidHost,
    setError,
    setPlaylist,
    setIsLoadingPlaylist,
    setIsLoading,
    loadFavoritePaths,
    setMobileNavOpen,
    setMainView,
    setActivePlaylistId,
    selectedPlaylistIdRef,
  });
  const {
    mainSearchQuery,
    setMainSearchQuery,
    mainSearchHits,
    mainSearchAlbums,
    mainSearchArtists,
    mainSearchLoading,
    mainSearchFullLibrary,
    setMainSearchFullLibrary,
    mainSearchOpen,
    mainSearchInputRef,
    mobileSearchInputRef,
    focusMainSearchInput,
    openMainSearch,
    closeMainSearch,
  } = useLibrarySearch();

  // Tier 3 of the search ladder. Manual by design: unlike scope and library,
  // this one costs a network round trip per provider.
  const {
    sourceResults,
    sourceLoading,
    sourceSearched,
    sourceError,
    sourceBusy,
    sourceStages,
    searchSourcesNow,
    streamSourceHit,
    downloadSourceHit,
  } = useSourceSearch(mainSearchQuery);

  // Audio output device selection
  const [outputDevices, setOutputDevices] = useState<string[]>([]);
  const [showDeviceList, setShowDeviceList] = useState(false);

  // Equalizer
  const {
    showEqPanel,
    setShowEqPanel,
    eqSettings,
    crossfadeDuration,
    gaplessEnabled,
    volumeNormalizationEnabled,
    autoLyricsDownload,
    organizerEnabled,
    handleOrganizerChange,
    waveformSeekEnabled,
    glassEffectsEnabled,
    animationsEnabled,
    reduceMotionEnabled,
    eqAnchor,
    setEqAnchor,
    volumeIconRef,
    loadEqSettings,
    handleToggleEqPanel,
    handleEqEnabled,
    handleEqBandChange,
    handleEqBandsChange,
    handleEqPreset,
    handleEqReset,
    handleCrossfadeChange,
    handleGaplessChange,
    handleVolumeNormalizationChange,
    handleAutoLyricsDownloadChange,
    handleWaveformSeekChange,
    handleGlassEffectsChange,
    handleAnimationsChange,
    handleReduceMotionChange,
  } = useEqualizerSettings(setError);

  const { themeMode, handleThemeModeChange } = useTheme(setError);
  const appUpdate = useAppUpdate(setError);
  const onlinePlayUpdates = useOnlinePlayUpdates(setError);

  const {
    showFolderSetup,
    setShowFolderSetup,
    skipFolderSetup,
    mobilePlayerOpen,
    setMobilePlayerOpen,
    mobilePlayerClosing,
    setMobilePlayerClosing,
    mobilePlayerKey,
    setMobilePlayerKey,
    mobilePlayerOpenRef,
    mobilePlayerClosingRef,
    mobilePlayerCloseTimer,
    mobilePlayerView,
    setMobilePlayerView,
    mobilePlayerMenuOpen,
    setMobilePlayerMenuOpen,
    mobileSettingsOpen,
    setMobileSettingsOpen,
    mobileSettingsClosing,
    setMobileSettingsClosing,
    mobileSettingsClosingRef,
    mobileSettingsCloseTimer,
    forceCloseMobileSettings,
    forceCloseMobilePlayer,
    handleCloseMobilePlayer,
    handleDragCloseMobilePlayer,
  } = useMobileOverlays({
    mobileNavOpen,
    setMobileNavOpen,
    androidHost,
    setAndroidHost,
    androidHostRef,
    playlists,
    setMainView,
    clearBrowse,
    onAndroidDetected: () => {
      setVolumeValue(1);
      void setPlayerVolume(1);
    },
  });

  // Android uses system volume — keep Wave at 100% always.
  useEffect(() => {
    if (!androidHost) return;
    setVolumeValue(1);
    void setPlayerVolume(1);
  }, [androidHost]);

  // Opening search on a phone dismisses drawers and panels that would cover
  // it. On desktop the side panel sits beside the results, so it stays.
  useEffect(() => {
    if (!mainSearchOpen) return;
    setMobileNavOpen(false);
    if (isMobileLayout()) {
      setShowQueue(false);
      setShowDeviceList(false);
      setLyricsPanelTrack(null);
    }
    // Wait for the search field (the mobile Search page) to be mounted.
    const id = window.setTimeout(() => focusMainSearchInput(), 50);
    return () => window.clearTimeout(id);
  }, [mainSearchOpen]);

  // Track context menu. The track itself is kept, not just its path: album
  // and artist pages show tracks that are not in the open playlist.
  const [menuTrack, setMenuTrack] = useState<Track | null>(null);
  const [couplingTrack, setCouplingTrack] = useState<Track | null>(null);
  const [mashupStart, setMashupStart] = useState<MashSource | null>(null);
  const menuTrackPath = menuTrack?.path ?? null;
  const [menuAnchor, setMenuAnchor] = useState<{
    top: number;
    right?: number;
    left?: number;
    flipAbove?: number;
  } | null>(null);
  const [addToPlaylistTrack, setAddToPlaylistTrack] = useState<string | null>(
    null,
  );
  // Tracks currently open in the metadata editor. One from the track menu, a
  // whole album from the album page.
  const [organizing, setOrganizing] = useState<Track[] | null>(null);
  const openOrganizer = async () => {
    if (!libraryPlaylist) return;
    try {
      setOrganizing(await getPlaylistTracksById(libraryPlaylist.id));
    } catch (error) {
      setError(String(error));
    }
  };
  const [editingMetadata, setEditingMetadata] = useState<Track[] | null>(null);
  // Album and artist pages read the library themselves, so they need a nudge
  // once an edit lands.
  const [browseRefresh, setBrowseRefresh] = useState(0);
  // The song waiting on "Remove from library?". Kept here because the menu
  // that asked has already closed.
  const [removeFromLibraryTrack, setRemoveFromLibraryTrack] = useState<{
    path: string;
    title: string;
  } | null>(null);

  // Sort state — cycles asc → desc → off on repeated header clicks
  const [sortColumn, setSortColumn] = useState<SortColumn>("index");
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");

  // Resizable title/album split. Album uses minmax(0, width) so it collapses
  // first when the main pane shrinks; title keeps a larger minimum.
  const [albumColWidth, setAlbumColWidth] = useState(200);
  const trackGridCols = `max(48px, var(--position-width)) minmax(200px, 1fr) minmax(0px, ${albumColWidth}px) 64px 40px`;

  const handleAlbumColResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = albumColWidth;
    const onMouseMove = (ev: MouseEvent) => {
      // Handle sits on the title/album boundary: drag right → title grows, album shrinks.
      const dx = ev.clientX - startX;
      // Preferred album width from the drag; layout may still collapse it
      // further via minmax(0, …) when the window is narrow.
      setAlbumColWidth(Math.max(72, Math.min(480, startWidth - dx)));
    };
    const onMouseUp = () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
  };

  const sortedPlaylist = useMemo(() => {
    const sorted = [...playlist];
    if (sortDirection === "none") return sorted;
    if (sortColumn === "title") {
      sorted.sort((a, b) =>
        (getTrackTitle(a) ?? "").localeCompare(getTrackTitle(b) ?? ""),
      );
    } else if (sortColumn === "album") {
      sorted.sort((a, b) => (a.album ?? "").localeCompare(b.album ?? ""));
    } else if (sortColumn === "recent") {
      sorted.sort((a, b) => (a.modified_at ?? 0) - (b.modified_at ?? 0));
    } else if (sortColumn === "duration") {
      // Unknown lengths belong at the end in both directions.
      const sign = sortDirection === "asc" ? 1 : -1;
      return sorted.sort((a, b) => {
        if (a.duration_seconds == null)
          return b.duration_seconds == null ? 0 : 1;
        if (b.duration_seconds == null) return -1;
        return sign * (a.duration_seconds - b.duration_seconds);
      });
    }
    if (sortDirection === "desc") sorted.reverse();
    return sorted;
  }, [playlist, sortColumn, sortDirection]);

  const {
    playbackState,
    setSeekValue,
    volumeValue,
    setVolumeValue,
    playbackMode,
    queueData,
    setQueueData,
    showQueue,
    setShowQueue,
    queueMenuIndex,
    setQueueMenuIndex,
    queueMenuAnchor,
    setQueueMenuAnchor,
    currentTrack,
    canSkip,
    displayDuration,
    displayPosition,
    updatePlaybackState,
    pollPlaybackState,
    loadPlaybackMode,
    loadQueueTracks,
    handlePlayTrack,
    handlePlayPause,
    handleStop,
    handlePrevious,
    handleNext,
    handleSeek,
    handleVolume,
    handleToggleFavorite,
    handlePlayNext,
    handleAddToQueue,
    handleRemoveFromQueue,
    handleMoveQueueTrack,
    closeQueueContextMenu,
    openQueueContextMenu,
    handleClearQueue,
    handleToggleShuffle,
    handleCycleRepeat,
    handleSetSleepTimer,
    handleSetSpeed,
    handlePlayFromQueue,
  } = usePlaybackController({
    androidHost,
    androidHostRef,
    playlist,
    playlists,
    sortedPlaylist,
    sortDirection,
    selectedPlaylistId,
    loadPlaylists,
    loadPlaylistTracks,
    favoritePaths,
    setFavoritePaths,
    setError,
    closeTrackMenu: () => setMenuTrack(null),
    setAddToPlaylistTrack,
    onNoTrackFallback: () => {
      void handleAddTrack(false);
    },
  });
  const {
    songCoupling,
    handleSongCouplingChange,
    handleCoupleSongs,
    handleUncoupleSong,
  } = useSongCoupling(setError, loadQueueTracks);
  const activeCouples = useMemo(
    () => (songCoupling.enabled ? songCoupling.couples : []),
    [songCoupling],
  );
  const {
    playlistMashingEnabled,
    handlePlaylistMashingChange,
    handleMash,
    handleReshuffleMashup,
  } = usePlaylistMashing(setError, async () => {
    await updatePlaybackState();
    await loadQueueTracks();
  });
  // The shuffle button turns into the mashup's reshuffle button while one
  // plays, as long as mashing is still on.
  const reshuffleMashup =
    playlistMashingEnabled && queueData.is_mashup
      ? handleReshuffleMashup
      : undefined;

  const {
    isAddingTracks,
    importingPlaylistId,
    importingPlaylistIdRef,
    isImporting,
    importedCount,
    showAddTrackMenu,
    setShowAddTrackMenu,
    addTrackMenuAnchor,
    setAddTrackMenuAnchor,
    showAddFromLibrary,
    addFromLibraryTarget,
    librarySearchAdding,
    isScanningFolder,
    setIsScanningFolder,
    folderScanIsSync,
    setFolderScanIsSync,
    beginPlaylistImport,
    endPlaylistImport,
    handleAddTrack,
    openAddFromLibrary,
    closeAddFromLibrary,
    handleAddSelectedFromLibrary,
    handlePickFileFromLibraryModal,
    handleAddFolder,
    handleAddFolderAndroid,
    importProgress,
    closeImportProgress,
    handleAddMediaSource,
    handleAddExtraMediaSource,
    handleRemoveMediaSource,
    handleSelectOutputDeviceSettings,
    handleAddFolderAsPlaylist,
    handleSyncPlaylistFolder,
    setImportedCount,
    handleRemoveFromLibrary,
    handleRemoveFromPlaylist,
  } = useMediaImport({
    androidHost,
    selectedPlaylistId,
    selectedPlaylistIdRef,
    selectedPlaylist,
    playlists,
    loadPlaylists,
    loadPlaylistTracks,
    getDefaultPlaylistId,
    setActivePlaylistId,
    setMainView,
    setError,
    setShowFolderSetup,
    playbackState,
    setSeekValue,
    loadQueueTracks,
    updatePlaybackState,
    loadFavoritePaths,
  });
  // The picker greys out songs already in the playlist it adds to.
  const addFromLibraryExisting = useMemo(
    () =>
      new Set(
        addFromLibraryTarget && addFromLibraryTarget === selectedPlaylistId
          ? playlist.map((track) => track.path)
          : [],
      ),
    [addFromLibraryTarget, selectedPlaylistId, playlist],
  );

  const handleSort = (column: typeof sortColumn) => {
    if (sortColumn === column) {
      setSortDirection((d) =>
        d === "asc" ? "desc" : d === "desc" ? "none" : "asc",
      );
    } else {
      setSortColumn(column);
      setSortDirection("asc");
    }
  };

  // Panel toggles (only one open at a time)
  const handleToggleQueue = () => {
    setMobileNavOpen(false);
    closeMainSearch();
    setRightPanelWidth((width) => clampRightPanelWidth(width));
    if (showQueue && !rightPanelClosing) {
      closeRightPanelDelayed();
      return;
    }
    cancelCloseRightPanel();
    setShowDeviceList(false);
    setLyricsPanelTrack(null);
    setShowQueue(true);
    void loadEqSettings();
  };

  const handleToggleLyrics = () => {
    setMobileNavOpen(false);
    closeMainSearch();
    setRightPanelWidth((width) => clampRightPanelWidth(width));
    if (lyricsPanelTrack && !rightPanelClosing) {
      closeRightPanelDelayed();
      return;
    }
    cancelCloseRightPanel();
    setShowQueue(false);
    setShowDeviceList(false);
    setLyricsPanelTrack(currentTrack ?? null);
  };

  const handleOpenLyrics = () => {
    if (!currentTrack) return;
    // Second click on art/title should close the sidebar, not replace the
    // enriched panel track with a stale playlist entry (which drops lyrics).
    if (lyricsPanelTrack?.path === currentTrack.path && !rightPanelClosing) {
      closeRightPanelDelayed();
      return;
    }
    setMobileNavOpen(false);
    closeMainSearch();
    setRightPanelWidth((width) => clampRightPanelWidth(width));
    cancelCloseRightPanel();
    setShowQueue(false);
    setShowDeviceList(false);
    setLyricsPanelTrack(currentTrack);
  };

  // ── Mobile-only Settings / Now Playing page open-close ──────────────────
  const handleOpenMobilePlayer = () => {
    if (!currentTrack) return;
    setMobileNavOpen(false);
    setShowQueue(false);
    setShowDeviceList(false);
    setLyricsPanelTrack(null);
    forceCloseMobileSettings();
    const wasOpen = mobilePlayerOpenRef.current;
    const wasClosing = mobilePlayerClosingRef.current;
    if (mobilePlayerCloseTimer.current) {
      clearTimeout(mobilePlayerCloseTimer.current);
      mobilePlayerCloseTimer.current = null;
    }
    mobilePlayerClosingRef.current = false;
    setMobilePlayerClosing(false);
    setMobilePlayerView("cover");
    setMobilePlayerMenuOpen(false);
    // Remount when opening from closed/closing so enter animation and
    // pointer-events reset cleanly (avoids an invisible-but-open sheet).
    if (!wasOpen || wasClosing) {
      setMobilePlayerKey((key) => key + 1);
    }
    mobilePlayerOpenRef.current = true;
    setMobilePlayerOpen(true);
    void loadEqSettings();
  };

  /** Album art / track name tap in the mini player bar: mobile gets the
   *  fullscreen Now Playing page, desktop keeps the lyrics sidebar. */
  const handleOpenNowPlaying = () => {
    if (isMobileLayout()) handleOpenMobilePlayer();
    else handleOpenLyrics();
  };

  // Opened from the media notification or the lock screen: show Now
  // Playing. A page that is still loading has no track to show yet, so the
  // request waits for one, though not for long: a tap from a minute ago must
  // not pop the player up when a track is finally picked.
  const nowPlayingRequestedAt = useRef<number | null>(null);
  const [nowPlayingRequest, setNowPlayingRequest] = useState(0);
  const openFromSessionRef = useRef(() => {});
  openFromSessionRef.current = () => {
    if (isMobileLayout()) handleOpenMobilePlayer();
  };
  useEffect(() => {
    if (!androidHost) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    listenToOpenNowPlaying(() => {
      nowPlayingRequestedAt.current = Date.now();
      setNowPlayingRequest((count) => count + 1);
    })
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [androidHost]);
  useEffect(() => {
    const requestedAt = nowPlayingRequestedAt.current;
    if (requestedAt === null || !currentTrack) return;
    nowPlayingRequestedAt.current = null;
    if (Date.now() - requestedAt <= 15_000) openFromSessionRef.current();
  }, [nowPlayingRequest, currentTrack]);

  const handleOpenMobileSettings = () => {
    setMobileNavOpen(false);
    closeMainSearch();
    if (isMobileLayout()) {
      setShowQueue(false);
      setShowDeviceList(false);
      setLyricsPanelTrack(null);
    }
    forceCloseMobilePlayer();
    void loadEqSettings();
    if (isMobileLayout()) {
      if (mobileSettingsCloseTimer.current) {
        clearTimeout(mobileSettingsCloseTimer.current);
        mobileSettingsCloseTimer.current = null;
      }
      mobileSettingsClosingRef.current = false;
      setMobileSettingsClosing(false);
      setMobileSettingsOpen(true);
      return;
    }
    // Desktop: show Settings in the middle pane like Home / playlists.
    forceCloseMobileSettings();
    clearBrowse();
    setMainView("settings");
  };

  const handleCloseMobileSettings = () => {
    if (mainView === "settings" && !isMobileLayout()) {
      setMainView("home");
      return;
    }
    if (!mobileSettingsOpen || mobileSettingsClosingRef.current) return;
    mobileSettingsClosingRef.current = true;
    setMobileSettingsClosing(true);
    mobileSettingsCloseTimer.current = setTimeout(() => {
      mobileSettingsClosingRef.current = false;
      setMobileSettingsClosing(false);
      setMobileSettingsOpen(false);
      mobileSettingsCloseTimer.current = null;
    }, 320);
  };

  const handleResetApp = async () => {
    try {
      setError(null);
      await resetApp();
      // Fresh boot so every cached list / session bit is rebuilt from the empty DB.
      window.location.reload();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to reset Wave"));
      throw err;
    }
  };

  const handleToggleDevice = () => {
    setMobileNavOpen(false);
    setRightPanelWidth((width) => clampRightPanelWidth(width));
    if (showDeviceList && !rightPanelClosing) {
      closeRightPanelDelayed();
      return;
    }
    cancelCloseRightPanel();
    setShowQueue(false);
    setLyricsPanelTrack(null);
    setShowDeviceList(true);
  };

  /** Reconcile every playlist that has a sync_folder with its folder on disk. */
  const syncFolderPlaylists = async (
    list: PlaylistInfo[],
    isAndroidDevice: boolean,
  ) => {
    const synced = list.filter((p) => p.sync_folder);
    if (!synced.length) return;

    setIsScanningFolder(true);
    setFolderScanIsSync(true);
    setImportedCount(0);
    const stopProgress = await listenToSyncProgress((p) => {
      if (typeof p.processed === "number") setImportedCount(p.processed);
      else if (typeof p.extracted === "number") setImportedCount(p.extracted);
      else if (typeof p.added === "number") setImportedCount(p.added);
    }).catch(() => null);

    let failed = 0;
    for (const [i, pl] of synced.entries()) {
      const firstTimeFill = pl.track_count === 0;
      if (firstTimeFill) beginPlaylistImport(pl.id);
      try {
        const folder = pl.sync_folder!;
        const paths = isAndroidDevice
          ? await scanDirectoryRecursive(folder)
          : null; // desktop: Rust walks sync_folder itself
        await syncPlaylistFolder(pl.id, paths);
        // Soft-refresh the open playlist without clearing the list first —
        // but not while a first-time import UI is covering that playlist.
        const viewId = selectedPlaylistIdRef.current;
        if (!firstTimeFill && (viewId === pl.id || (!viewId && i === 0))) {
          const id = viewId ?? pl.id;
          getPlaylistTracksById(id)
            .then((tracks) => {
              if (selectedPlaylistIdRef.current === id) {
                setPlaylist(tracks);
              }
            })
            .catch(() => {});
        }
        loadPlaylists().catch(() => {});
      } catch (err) {
        failed++;
        console.warn(`Failed to sync playlist "${pl.name}":`, err);
      } finally {
        if (firstTimeFill) {
          if (selectedPlaylistIdRef.current === pl.id) {
            await loadPlaylistTracks(pl.id).catch(() => {});
          }
          endPlaylistImport(pl.id);
        }
      }
      // Let the UI process clicks between playlists.
      await new Promise((r) => setTimeout(r, 0));
    }
    stopProgress?.();
    setIsScanningFolder(false);
    setFolderScanIsSync(false);
    if (failed > 0) {
      setError(`Folder sync finished with ${failed} issue(s).`);
    } else if (isAndroidDevice && synced.length > 0) {
      // Drop legacy materialized copies after a successful URI re-sync.
      clearAudioImports().catch(() => {});
    }
  };

  // Pull to refresh and the desktop Home button: rescan folders and sync
  // remote sources, then reload what the lists show.
  const [homeRefreshKey, setHomeRefreshKey] = useState(0);
  const libraryRefresh = useLibraryRefresh({
    runLocalRescan: () => syncFolderPlaylists(playlists, androidHost),
    onFinished: () => {
      setBrowseRefresh((count) => count + 1);
      setHomeRefreshKey((count) => count + 1);
      loadPlaylists().catch(() => {});
    },
  });

  // Background playback keeps Wave's process, and often the page, alive for
  // days on Android, so the launch sync above may not run again for a long
  // time. Catch up whenever Wave comes back after a while, so moved or deleted
  // files drop out instead of failing on play.
  const folderSyncOnReturn = useRef(() => Promise.resolve());
  useEffect(() => {
    folderSyncOnReturn.current = () => syncFolderPlaylists(playlists, true);
  });
  useEffect(() => {
    if (!androidHost) return;
    let hiddenAt = 0;
    let running = false;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (!hiddenAt || running) return;
      const away = Date.now() - hiddenAt;
      hiddenAt = 0;
      if (away < RESYNC_AFTER_AWAY_MS) return;
      running = true;
      folderSyncOnReturn.current().finally(() => {
        running = false;
      });
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [androidHost]);

  const {
    lyricsPanelTrack,
    setLyricsPanelTrack,
    lyricsFullCover,
    activeLyricLineRef,
    lyricsFetchPath,
    cancelLyricsFetch,
    applyLyricsToTrack,
    timedLyrics,
    isLyricsPanelOnCurrentTrack,
    activeLyricIndex,
    lyricsScrollHandlers,
  } = useLyricsPanel({
    currentTrack,
    autoLyricsDownload,
    playbackCurrentPath: playbackState.current_path,
    displayPosition,
    setPlaylist,
    setQueueData,
  });

  const {
    dragging,
    sidebarWidth,
    compactSidebar,
    setCompactSidebar,
    rightPanelWidth,
    setRightPanelWidth,
    rightPanelOpen,
    rightPanelClosing,
    isMobileLayout,
    closeRightPanelDelayed,
    cancelCloseRightPanel,
    clampRightPanelWidth,
    onDragStart,
  } = useResizablePanels({
    panelOpen: showQueue || !!lyricsPanelTrack || showDeviceList,
    onCloseQueue: () => setShowQueue(false),
    onCloseDeviceList: () => setShowDeviceList(false),
    onCloseLyrics: () => setLyricsPanelTrack(null),
  });

  // Parts of the page pick their phone or desktop markup with
  // isMobileLayout() as they render, and a resize alone does not re-render
  // them, so re-render when the window crosses the breakpoint. Without this,
  // widening the window back to desktop could leave phone-only markup behind.
  const [, setNarrowLayout] = useState(isMobileLayout);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 900px)");
    const onChange = () => setNarrowLayout(narrow.matches);
    narrow.addEventListener("change", onChange);
    return () => narrow.removeEventListener("change", onChange);
  }, []);

  // Now Playing only renders while a track is loaded. Left open once playback
  // ends (the queue ran out, or Android stopped it), it keeps the tabs and
  // mini player faded out for a page that is no longer there.
  useEffect(() => {
    if (!currentTrack && mobilePlayerOpen) forceCloseMobilePlayer();
  }, [currentTrack, mobilePlayerOpen, forceCloseMobilePlayer]);

  const playlistSearchPaths = useMemo(
    () => new Set(playlist.map((t) => t.path)),
    [playlist],
  );

  // Paths for Recently / Most Played so search stays scoped to those lists.
  const [playedSearchPaths, setPlayedSearchPaths] = useState<Set<string>>(
    () => new Set(),
  );
  useEffect(() => {
    if (mainView !== "recently_played" && mainView !== "most_played") {
      setPlayedSearchPaths(new Set());
      return;
    }
    let cancelled = false;
    const load =
      mainView === "recently_played" ? getRecentlyPlayed : getMostPlayed;
    void load(100)
      .then((tracks) => {
        if (!cancelled) {
          setPlayedSearchPaths(new Set(tracks.map((t) => t.path)));
        }
      })
      .catch(() => {
        if (!cancelled) setPlayedSearchPaths(new Set());
      });
    return () => {
      cancelled = true;
    };
  }, [mainView]);

  const albumScopeName = viewingAlbum?.name ?? null;
  const albumScopeArtist = viewingAlbum?.albumArtist ?? null;

  // The phone's Search tab is a page of its own, not a search inside
  // whatever page it was opened from, so it always covers the library.
  const onMobileSearchPage = mainSearchOpen && isMobileLayout();

  const mainSearchScope = useMemo((): MainSearchScope => {
    if (onMobileSearchPage) return { kind: "library" };
    // Prefer browse stack over mainView so album/artist opened from Home
    // still scopes search (and can offer "Search full library").
    if (albumScopeName) {
      return {
        kind: "album",
        name: albumScopeName,
        albumArtist: albumScopeArtist,
      };
    }
    if (viewingArtist) {
      return { kind: "artist", name: viewingArtist };
    }
    if (
      mainView === "home" ||
      mainView === "settings" ||
      mainView === "devices" ||
      mainView === "stats"
    ) {
      return { kind: "library" };
    }
    if (mainView === "recently_played" || mainView === "most_played") {
      return {
        kind: "playlist",
        label:
          mainView === "recently_played" ? "Recently Played" : "Most Played",
        paths: playedSearchPaths,
      };
    }
    const label = selectedPlaylist?.name ?? LIBRARY_PLAYLIST_NAME;
    if (isLibraryPlaylistName(label)) {
      return { kind: "library" };
    }
    return {
      kind: "playlist",
      label,
      paths: playlistSearchPaths,
    };
  }, [
    onMobileSearchPage,
    albumScopeName,
    albumScopeArtist,
    viewingArtist,
    mainView,
    selectedPlaylist?.name,
    playlistSearchPaths,
    playedSearchPaths,
  ]);

  const mainSearchScopeIsLibrary = mainSearchScope.kind === "library";

  // Stable key so object identity / path Set refreshes don't reset full-library mode.
  const mainSearchScopeKey =
    mainSearchScope.kind === "library"
      ? "library"
      : mainSearchScope.kind === "playlist"
        ? `playlist:${mainSearchScope.label}`
        : mainSearchScope.kind === "album"
          ? `album:${mainSearchScope.name}:${mainSearchScope.albumArtist ?? ""}`
          : `artist:${mainSearchScope.name}`;

  const displayedMainSearchHits = useMemo(() => {
    if (mainSearchFullLibrary || mainSearchScopeIsLibrary) {
      return mainSearchHits;
    }
    return mainSearchHits.filter((hit) =>
      hitMatchesSearchScope(hit, mainSearchScope),
    );
  }, [
    mainSearchHits,
    mainSearchFullLibrary,
    mainSearchScopeIsLibrary,
    mainSearchScope,
  ]);

  // Album and artist hits are library-wide, so they'd be misleading under a
  // playlist/album/artist scope — show them only once the search really is
  // library-wide.
  const showSearchCollections =
    mainSearchFullLibrary || mainSearchScopeIsLibrary;
  const displayedSearchAlbums = showSearchCollections ? mainSearchAlbums : [];
  const displayedSearchArtists = showSearchCollections ? mainSearchArtists : [];
  const mainSearchResultCount =
    displayedMainSearchHits.length +
    displayedSearchAlbums.length +
    displayedSearchArtists.length;

  const showSearchFullLibraryBtn =
    !!mainSearchQuery.trim() &&
    !mainSearchFullLibrary &&
    !mainSearchScopeIsLibrary;

  const mainSearchResultsSubtitle = useMemo(() => {
    if (!mainSearchQuery.trim()) return "";
    if (mainSearchLoading && mainSearchResultCount === 0) {
      return "Searching…";
    }
    const count = mainSearchResultCount;
    const matchLabel = `${count} match${count === 1 ? "" : "es"}`;
    if (mainSearchFullLibrary || mainSearchScopeIsLibrary) {
      return matchLabel;
    }
    return `${matchLabel} in ${mainSearchScopeLabel(mainSearchScope)}`;
  }, [
    mainSearchQuery,
    mainSearchLoading,
    mainSearchResultCount,
    mainSearchFullLibrary,
    mainSearchScopeIsLibrary,
    mainSearchScope,
  ]);

  useEffect(() => {
    setMainSearchFullLibrary(false);
  }, [mainSearchQuery, mainSearchScopeKey]);

  useEffect(() => {
    const initApp = async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      try {
        const android = await isAndroid().catch(() => false);
        if (android) {
          try {
            const report = await takeAndroidCrashReport();
            if (report && report.trim()) {
              const trimmed = report.trim();
              // Safe-mode deferrals are not crashes — clear them silently.
              if (trimmed.startsWith("Wave soft failure")) {
                void clearAndroidCrashReport().catch(() => {});
              } else {
                setCrashReport(trimmed);
              }
            }
          } catch (crashErr) {
            console.warn("Crash report unavailable:", crashErr);
          }
        }
        setIsLoadingPlaylist(true);
        const list = await loadPlaylists();
        const defaultId = getDefaultPlaylistId(list);
        if (defaultId) {
          setActivePlaylistId(defaultId);
          await loadPlaylistTracks(defaultId);
        }
        await updatePlaybackState();
        await loadQueueTracks();
        await loadPlaybackMode();
        await loadEqSettings();
        await loadFavoritePaths();
        listOutputDevices().then(setOutputDevices).catch(console.error);

        // Reconcile synced playlists in the background — UI stays interactive.
        void syncFolderPlaylists(list, android);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : undefined;
        if (
          message?.includes("not available") ||
          message?.includes("undefined")
        ) {
          setError(
            "Tauri API not available. Run `npm run tauri dev` instead of plain Vite.",
          );
        }
      } finally {
        setIsLoadingPlaylist(false);
      }
    };

    initApp();
    const interval = setInterval(
      () => pollPlaybackState().catch(() => {}),
      500,
    );
    const queueInterval = setInterval(
      () => loadQueueTracks().catch(() => {}),
      2000,
    );
    const modeInterval = setInterval(
      () => loadPlaybackMode().catch(() => {}),
      2000,
    );
    return () => {
      clearInterval(interval);
      clearInterval(queueInterval);
      clearInterval(modeInterval);
    };
  }, []);

  // Auto-advance is handled natively in Rust (`tick_auto_advance`) so the
  // queue keeps going on Android even when sink-empty detection is flaky.
  // Frontend only polls playback state for the UI.

  // When the playing track changes (including crossfade handoff), refresh the
  // queue highlight immediately instead of waiting for the slow poll.
  useEffect(() => {
    if (!playbackState.current_path) return;
    loadQueueTracks().catch(() => {});
  }, [playbackState.current_path]);

  // The queue follows songs added to or taken out of the playlist it plays.
  const onQueueChanged = useEffectEvent(() => {
    loadQueueTracks().catch(() => {});
  });
  useEffect(() => {
    let cancelled = false;
    let stop: (() => void) | undefined;
    listenToQueueChanged(() => onQueueChanged())
      .then((fn) => {
        if (cancelled) fn();
        else stop = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  // Poll queue more frequently while the panel is open
  useEffect(() => {
    if (!showQueue) return;
    loadQueueTracks().catch(() => {});
    const interval = setInterval(() => loadQueueTracks().catch(() => {}), 500);
    return () => clearInterval(interval);
  }, [showQueue]);

  useEffect(() => {
    if (!playlistDialog) return;
    playlistNameInputRef.current?.focus();
    playlistNameInputRef.current?.select();
  }, [playlistDialog]);

  // Push track metadata to OS media controls (Control Center, SMTC, MPRIS).
  // Fires on track change regardless of play state so the flyout updates immediately.
  // Cover art is omitted here on purpose — the Rust command fills in the 512px
  // media-session JPEG from the current track so we never overwrite OS art with
  // the 96px UI list thumb.
  useEffect(() => {
    if (currentTrack && playbackState.current_path) {
      updateMediaMetadata({
        title: currentTrack.title || currentTrack.name || "Unknown",
        artist: currentTrack.artist,
        album: currentTrack.album,
        duration_seconds: currentTrack.duration_seconds,
      }).catch(console.error);
    }
  }, [currentTrack?.path, playbackState.current_path]);

  // Listen for OS media control events (play/pause/next/prev/seek from OS).
  // Uses backend playback state directly — never opens the file picker.
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let cancelled = false;

    const osTogglePlayback = async () => {
      const state = await getPlaybackState();
      if (state.is_playing) {
        await pauseTrack();
      } else if (state.is_paused) {
        await resumeTrack();
      } else if (state.current_path) {
        await playTrack(state.current_path);
      } else {
        const list = await listPlaylists();
        const defaultId =
          list.find((p) => isLibraryPlaylistName(p.name))?.id ??
          list[0]?.id ??
          null;
        if (defaultId) {
          const tracks = await getPlaylistTracksById(defaultId);
          if (tracks.length > 0) {
            await playTrackFromSpecificPlaylist(defaultId, 0);
          }
        }
      }
      await updatePlaybackState();
    };

    const setup = async () => {
      const stop = await listenToMediaControls({
        onPlay: async () => {
          const state = await getPlaybackState();
          if (!state.is_playing) await osTogglePlayback();
        },
        onPause: async () => {
          const state = await getPlaybackState();
          if (state.is_playing) {
            await pauseTrack();
            await updatePlaybackState();
          }
        },
        onToggle: () => {
          osTogglePlayback().catch(console.error);
        },
        onNext: async () => {
          await playNext();
          await updatePlaybackState();
          await loadQueueTracks();
        },
        onPrevious: async () => {
          await playPrevious();
          await updatePlaybackState();
          await loadQueueTracks();
        },
        onStop: () => {
          handleStop().catch(console.error);
        },
        onSetPosition: async (seconds) => {
          const state = await getPlaybackState();
          if (state.current_path) {
            await seekTrack(seconds);
            await updatePlaybackState();
          }
        },
        onShuffle: async () => {
          const mode = await getPlaybackMode();
          await setShuffle(!mode.shuffle);
          await loadPlaybackMode();
          await loadQueueTracks();
        },
        onRepeat: async () => {
          const mode = await getPlaybackMode();
          const next =
            mode.repeat === "off"
              ? "all"
              : mode.repeat === "all"
                ? "one"
                : "off";
          await setRepeat(next);
          await loadPlaybackMode();
        },
      });
      // Registration finishes after the effect may already have torn down —
      // StrictMode does exactly that on every mount. Unsubscribing right away
      // in that case is what keeps a second listener from stacking up and
      // firing every OS media key twice.
      if (cancelled) stop();
      else unlisten = stop;
    };
    setup();
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  // Cmd/Ctrl+K opens/focuses search; Escape clears or collapses it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        openMainSearch();
      }
      if (event.key === "Escape" && (mainSearchQuery || mainSearchOpen)) {
        if (mainSearchQuery) setMainSearchQuery("");
        else closeMainSearch();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mainSearchQuery, mainSearchOpen]);

  // ── Playlist management ────────────────────────────────────────────────────

  /** Make a playlist that stays in step with `folder`, and fill it. */
  const createFolderPlaylist = async (name: string, folder: string) => {
    const info = await createPlaylist(name, folder);
    await loadPlaylists();
    setActivePlaylistId(info.id);
    setMainView("playlist");
    await loadPlaylistTracks(info.id);
    const paths = androidHost
      ? await scanDirectoryRecursive(folder)
      : await scanDirectory(folder);
    if (!paths.length) {
      setError(`No audio files found in the selected folder.`);
      return;
    }
    beginPlaylistImport(info.id);
    setIsScanningFolder(true);
    setFolderScanIsSync(true);
    setImportedCount(0);
    const stopProgress = await listenToSyncProgress((p) => {
      if (typeof p.processed === "number") setImportedCount(p.processed);
      else if (typeof p.extracted === "number") setImportedCount(p.extracted);
      else if (typeof p.added === "number") setImportedCount(p.added);
    }).catch(() => null);
    try {
      // Playlist was created with sync_folder — use the batched sync path.
      const syncResult = await syncPlaylistFolder(info.id, paths);
      if (syncResult.errors?.length) {
        setError(`Imported with ${syncResult.errors.length} error(s).`);
      }
      await loadPlaylists();
      await new Promise((r) => setTimeout(r, 0));
      await loadPlaylistTracks(info.id);
    } finally {
      stopProgress?.();
      endPlaylistImport(info.id);
      setIsScanningFolder(false);
      setFolderScanIsSync(false);
    }
  };

  /** Pick a folder (or take a dropped one) and make it a synced playlist. */
  const addFolderAsPlaylist = async (folder?: string) => {
    try {
      let chosen = folder ?? null;
      if (!chosen) {
        chosen = androidHost
          ? ((await selectMediaFolder())?.uri ?? null)
          : await selectAudioFolder();
      }
      if (!chosen) return;
      const name = getFileName(chosen.replace(/[\\/]+$/, "")) || "Folder";
      await createFolderPlaylist(name, chosen);
    } catch (err) {
      setError(formatInvokeError(err, "Could not add the folder"));
    }
  };

  const dropActive = useFileDrop(!androidHost, addFolderAsPlaylist, setError);

  // ── Other Waves on the network ──────────────────────────────────────────
  const wavePeers = useWavePeers(sourceSettings.remote_sources_enabled);
  const [waveShareTarget, setWaveShareTarget] = useState<{
    peer: PeerEvent;
    /** Its request still waits for an answer. */
    answering: boolean;
    initial: string[];
  } | null>(null);
  const [waveShareBusy, setWaveShareBusy] = useState(false);
  const deviceOnline = useMemo(
    () =>
      Object.fromEntries(
        wavePeers.peers
          .filter((p) => p.playlist_id)
          .map((p) => [p.playlist_id as string, p.online]),
      ),
    [wavePeers.peers],
  );

  const chooseWaveShare = async (peer: PeerEvent, answering: boolean) => {
    const initial = answering
      ? []
      : await getWaveSharePaths(peer.id).catch(() => []);
    setWaveShareTarget({ peer, answering, initial });
  };

  const shareWithWave = async (paths: string[]) => {
    if (!waveShareTarget) return;
    const { peer, answering } = waveShareTarget;
    setWaveShareBusy(true);
    try {
      if (answering) {
        await answerWaveRequest(peer.id, true, { kind: "songs", paths });
      } else {
        await setWaveShare(peer.id, { kind: "songs", paths });
      }
      setWaveShareTarget(null);
    } catch (err) {
      setError(formatInvokeError(err, `Couldn't share with ${peer.name}`));
    } finally {
      setWaveShareBusy(false);
      wavePeers.refresh();
    }
  };

  // ── Playing on another Wave ─────────────────────────────────────────────
  const [castBusy, setCastBusy] = useState<string | null>(null);
  const castDevice = playbackState.cast_device ?? null;
  const devicesOnline = wavePeers.peers.filter(
    (p) => p.paired && p.online,
  ).length;
  const devicesAsking = wavePeers.peers.filter(
    (p) => !p.paired && p.asking,
  ).length;

  const onCastChanged = useEffectEvent(() => {
    updatePlaybackState().catch(() => {});
    loadQueueTracks().catch(() => {});
  });
  const onCastEnded = useEffectEvent((reason: string) => {
    setError(`${reason}. Playback is back on this device.`);
    updatePlaybackState().catch(() => {});
  });
  useEffect(() => {
    let cancelled = false;
    const stops: (() => void)[] = [];
    for (const subscribe of [
      onWaveCastChanged(() => onCastChanged()),
      onWaveCastEnded((reason) => onCastEnded(reason)),
    ]) {
      subscribe
        .then((stop) => {
          if (cancelled) stop();
          else stops.push(stop);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      for (const stop of stops) stop();
    };
  }, []);

  /** Plays here: on `name`, or on the output in use when null. */
  const playOnOutput = async (name: string | null) => {
    setCastBusy(name ?? "here");
    try {
      if (castDevice) await stopCasting();
      if (name) await setOutputDevice(name);
      await updatePlaybackState();
    } catch (err) {
      setError(formatInvokeError(err, "Couldn't switch where music plays"));
    } finally {
      setCastBusy(null);
    }
  };

  const playOnWave = async (peer: WavePeer) => {
    setCastBusy(peer.id);
    try {
      await castToWave(peer.id);
      await updatePlaybackState();
    } catch (err) {
      setError(formatInvokeError(err, `Couldn't play on ${peer.name}`));
    } finally {
      setCastBusy(null);
    }
  };

  const castDeviceList = (
    <CastDeviceList
      onPhone={androidHost}
      outputs={androidHost ? [] : outputDevices}
      currentOutput={androidHost ? "" : playbackState.output_device_name}
      castDevice={castDevice}
      peers={wavePeers.peers}
      sourcingOn={sourceSettings.remote_sources_enabled}
      busy={castBusy}
      onPickOutput={(name) => void playOnOutput(name)}
      onPickPeer={(peer) => void playOnWave(peer)}
      onManage={() => {
        setMobilePlayerMenuOpen(false);
        if (mobilePlayerOpen) forceCloseMobilePlayer();
        goDevices();
      }}
      onPair={(peer) =>
        void connectWavePeer(peer.id)
          .catch((err) =>
            setError(formatInvokeError(err, `Couldn't reach ${peer.name}`)),
          )
          .finally(wavePeers.refresh)
      }
    />
  );

  const openFilesFromDialog = async () => {
    try {
      const paths = await selectAudioFile(true);
      if (paths?.length) await openDropped(paths);
    } catch (err) {
      setError(formatInvokeError(err, "Could not open the files"));
    }
  };

  useAppCommands(!androidHost, (command) => {
    const VOLUME_STEP = 0.05;
    switch (command) {
      case "play_pause":
        void handlePlayPause();
        break;
      case "next":
        void handleNext();
        break;
      case "previous":
        void handlePrevious();
        break;
      case "volume_up":
        void handleVolume(Math.min(1, volumeValue + VOLUME_STEP));
        break;
      case "volume_down":
        void handleVolume(Math.max(0, volumeValue - VOLUME_STEP));
        break;
      case "shuffle":
        void handleToggleShuffle();
        break;
      case "repeat":
        void handleCycleRepeat();
        break;
      case "search":
        openMainSearch();
        break;
      case "queue":
        handleToggleQueue();
        break;
      case "lyrics":
        handleToggleLyrics();
        break;
      case "mini_player":
        void showMiniPlayer().catch((err) =>
          setError(formatInvokeError(err, "Could not open the mini player")),
        );
        break;
      case "settings":
        handleOpenMobileSettings();
        break;
      case "open_files":
        void openFilesFromDialog();
        break;
      case "add_folder":
        void addFolderAsPlaylist();
        break;
      case "new_playlist":
        openCreatePlaylistDialog();
        break;
      case "check_updates":
        handleOpenMobileSettings();
        appUpdate.checkNow();
        break;
    }
  });

  const submitPlaylistDialog = async () => {
    if (!playlistDialog) return;

    const name = playlistNameInput.trim();
    if (!name) {
      setPlaylistDialogError("Enter a playlist name.");
      return;
    }

    try {
      setError(null);
      setPlaylistDialogError(null);

      if (playlistDialog.mode === "create") {
        if (playlistSyncFolder) {
          closePlaylistDialog();
          await createFolderPlaylist(name, playlistSyncFolder);
          return;
        }
        const info = await createPlaylist(name);
        await loadPlaylists();
        setActivePlaylistId(info.id);
        setMainView("playlist");
        await loadPlaylistTracks(info.id);
        closePlaylistDialog();
        // A playlist started from a song gets that song; a blank one opens
        // straight onto the picker, since filling it is the next step anyway.
        const seeds = playlistDialog.seedPaths ?? [];
        if (seeds.length > 0) {
          await addTracksToPlaylistById(info.id, seeds);
          await loadPlaylistTracks(info.id);
          await loadPlaylists();
        } else {
          openAddFromLibrary(info.id);
        }
        return;
      } else {
        await renamePlaylist(playlistDialog.playlistId, name);
        await loadPlaylists();
      }

      closePlaylistDialog();
    } catch (err) {
      setPlaylistDialogError(formatInvokeError(err, "Failed to save playlist"));
    }
  };

  const handleSelectPlaylist = (id: string) => {
    const samePlaylist =
      selectedPlaylistIdRef.current === id && mainView === "playlist";
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setMainView("playlist");

    // Already showing this playlist (e.g. leaving an album view) — no refetch flash.
    if (samePlaylist) {
      return;
    }

    setActivePlaylistId(id);
    // Clear immediately so the title and list never disagree while loading.
    setPlaylist([]);
    setIsLoadingPlaylist(true);

    void (async () => {
      try {
        // First-time import still running — keep the importing UI, don't flash
        // a partial track list from what's been written so far.
        if (importingPlaylistIdRef.current === id) {
          return;
        }
        await loadPlaylistTracks(id);
      } catch (err) {
        if (selectedPlaylistIdRef.current === id) {
          setError(formatInvokeError(err, "Failed to load playlist"));
        }
      } finally {
        if (selectedPlaylistIdRef.current === id) {
          setIsLoadingPlaylist(false);
        }
      }
    })();
  };

  const showingHome =
    mainView === "home" &&
    !mainSearchOpen &&
    !mainSearchQuery.trim() &&
    !viewingAlbum &&
    !viewingArtist &&
    !viewingOnline;
  const goHome = () => {
    if (showingHome && !mobileNavOpen && !menuTrack) return;
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setMainView("home");
  };

  const goLibrary = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setMainView("library");
  };

  const goAlbums = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMainView("albums");
  };

  const goArtists = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMainView("artists");
  };

  const goRecentlyPlayed = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setMainView("recently_played");
  };

  const goMostPlayed = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setMainView("most_played");
  };

  // Devices goes away with Outside Sourcing, page and all.
  useEffect(() => {
    if (mainView === "devices" && !sourceSettings.remote_sources_enabled) {
      setMainView("home");
    }
  }, [mainView, sourceSettings.remote_sources_enabled]);

  const goStats = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setMainView("stats");
  };

  const goDevices = () => {
    clearBrowse();
    closeMainSearch();
    setMenuTrack(null);
    setMobileNavOpen(false);
    setShowDeviceList(false);
    setMainView("devices");
  };

  // Every list lives under the Library tab, so it stays lit on them too.
  const mobileTab: MobileTab | null = mainSearchOpen
    ? "search"
    : viewingAlbum || viewingArtist || viewingOnline
      ? null
      : mainView === "home" || mainView === "stats"
        ? "home"
        : mainView === "settings"
          ? null
          : "library";

  const statusFadeRef = useStatusFade([
    mainView,
    selectedPlaylistId,
    viewingAlbum,
    viewingArtist,
    viewingOnline,
    mainSearchOpen,
  ]);

  // ── Queue operations ───────────────────────────────────────────────────────

  const handleAddTrackToPlaylist = async (
    targetPlaylistId: string,
    path: string,
  ) => {
    try {
      setError(null);
      await addTrackToPlaylistById(targetPlaylistId, path);
      setAddToPlaylistTrack(null);
      setMenuTrack(null);
      await loadPlaylists();
      if (targetPlaylistId === selectedPlaylistId) {
        await loadPlaylistTracks(targetPlaylistId);
      }
    } catch (err) {
      setError(formatInvokeError(err, "Failed to add track to playlist"));
    }
  };

  // ── Metadata editing ───────────────────────────────────────────────────────

  const refreshAfterTags = async (paths: string[]) => {
    setHomeRefreshKey((count) => count + 1);
    if (selectedPlaylistId) {
      await loadPlaylistTracks(selectedPlaylistId);
    }
    await loadPlaylists();
    await loadQueueTracks();

    // The OS media flyout is keyed off the playing path, which an edit never
    // changes, so push the new title and artist to it by hand.
    const playing = playbackState.current_path;
    if (playing && paths.includes(playing)) {
      const details = await getTrackDetails(playing);
      if (details) {
        await updateMediaMetadata({
          title: details.title || details.name || "Unknown",
          artist: details.artist,
          album: details.album,
          duration_seconds: details.duration_seconds,
        }).catch(() => {});
      }
    }
  };

  const handleSaveMetadata = async (edit: TagEdit) => {
    const tracks = editingMetadata ?? [];
    const paths = tracks.map((track) => track.path);
    // Album and artist pages now include synced server songs. The organizer
    // command knows to keep their corrections in Wave instead of writing to a
    // file that isn't on this machine.
    const result = tracks.some(isRemote)
      ? await organizeTracks(tracks.map(({ id, path }) => ({ id, path, edit })))
      : await updateTrackMetadata(paths, edit);

    setEditingMetadata(null);
    await refreshAfterTags(paths);

    // Renaming an album or an artist moves the page you are standing on, so
    // follow it rather than leaving an empty one behind.
    if (viewingAlbum && (edit.album || edit.album_artist !== undefined)) {
      replaceBrowsePage({
        kind: "album",
        name: edit.album || viewingAlbum.name,
        albumArtist:
          edit.album_artist === undefined
            ? viewingAlbum.albumArtist
            : edit.album_artist || null,
      });
    } else if (viewingArtist && edit.artist) {
      replaceBrowsePage({ kind: "artist", name: edit.artist });
    } else {
      setBrowseRefresh((count) => count + 1);
    }

    if (result.failed.length > 0) {
      const [first] = result.failed;
      setError(
        result.failed.length === 1
          ? `Could not update ${getFileName(first.path)}: ${first.reason}`
          : `Updated ${result.updated} of ${paths.length} tracks. ${getFileName(first.path)}: ${first.reason}`,
      );
    }
  };

  const openTrackContextMenu = (
    track: Track,
    anchor: { top: number; right?: number; left?: number; flipAbove?: number },
  ) => {
    setQueueMenuIndex(null);
    setQueueMenuAnchor(null);
    setMenuTrack(track);
    setMenuAnchor(anchor);
    setAddToPlaylistTrack(null);
  };

  const closeTrackContextMenu = () => {
    setMenuTrack(null);
    setMenuAnchor(null);
  };

  // ── Export / Import ────────────────────────────────────────────────────────

  const handleExportLyrics = async (): Promise<string | null> => {
    try {
      setError(null);
      const path = await saveLyricsDialog();
      if (!path) return null;
      const count = await exportLyrics(path);
      return count === 0
        ? "No saved lyrics to export."
        : `Exported lyrics for ${count} track${count === 1 ? "" : "s"}.`;
    } catch (err) {
      setError(formatInvokeError(err, "Failed to export lyrics"));
      return null;
    }
  };

  const handleImportLyrics = async (): Promise<string | null> => {
    try {
      setError(null);
      const path = await openLyricsDialog();
      if (!path) return null;
      const result = await importLyrics(path);
      if (lyricsPanelTrack?.path) {
        const details = await getTrackDetails(lyricsPanelTrack.path);
        if (details?.lyrics) {
          applyLyricsToTrack(
            lyricsPanelTrack.path,
            details.lyrics,
            details.lyrics_source,
          );
        }
      }
      const parts = [
        `Imported ${result.imported}`,
        result.missing > 0 ? `${result.missing} not found` : null,
        result.skipped > 0 ? `${result.skipped} skipped` : null,
      ].filter(Boolean);
      return `${parts.join(" · ")}.`;
    } catch (err) {
      setError(formatInvokeError(err, "Failed to import lyrics"));
      return null;
    }
  };

  const browseBack = () => {
    const query = browseStack[browseStack.length - 1]?.returnQuery;
    popBrowse();
    if (query) {
      setMainSearchQuery(query);
      openMainSearch();
    }
  };
  const [onboarding, setOnboarding] = useState(false);

  // ── Hardware/OS back button ─────────────────────────────────────────────
  // Push one history entry per navigation layer (album + now playing = two
  // backs to reach home). Transient overlays (menus, dialogs) add layers too.
  // On Android, keep a root guard entry for double-back-to-exit.
  const { showExitToast } = useAndroidBackTrap({
    androidHost,
    androidHostRef,
    showFolderSetup:
      showFolderSetup &&
      !onboarding &&
      androidHost &&
      sourceSettings.sourcing_chosen,
    skipFolderSetup,
    showImportProgress: importProgress !== null && !onboarding,
    closeImportProgress,
    menuTrackPath,
    closeTrackContextMenu,
    queueMenuIndex,
    closeQueueContextMenu,
    showAddTrackMenu,
    setShowAddTrackMenu,
    setAddTrackMenuAnchor,
    showEqPanel,
    setShowEqPanel,
    setEqAnchor,
    mobilePlayerMenuOpen,
    setMobilePlayerMenuOpen,
    playlistDialog,
    closePlaylistDialog,
    showClearConfirm,
    setShowClearConfirm,
    showAddFromLibrary,
    closeAddFromLibrary,
    deletePlaylistConfirm,
    setDeletePlaylistConfirm,
    addToPlaylistTrack,
    setAddToPlaylistTrack,
    mobilePlayerView,
    setMobilePlayerView,
    rightPanelOpen,
    cancelCloseRightPanel,
    setShowQueue,
    setShowDeviceList,
    setLyricsPanelTrack,
    mobileSettingsOpen,
    mobileSettingsClosing,
    mobileSettingsClosingRef,
    forceCloseMobileSettings,
    handleCloseMobileSettings,
    mobilePlayerOpen,
    mobilePlayerClosing,
    mobilePlayerClosingRef,
    forceCloseMobilePlayer,
    handleCloseMobilePlayer,
    mobileNavOpen,
    setMobileNavOpen,
    mainSearchOpen,
    closeMainSearch,
    browseStackLength: browseStack.length,
    browseBack,
    libraryDepth: !isMobileLayout()
      ? 0
      : mainView === "library" || mainView === "stats"
        ? 1
        : mainView === "playlist" ||
            mainView === "recently_played" ||
            mainView === "most_played" ||
            mainView === "devices" ||
            mainView === "albums" ||
            mainView === "artists"
          ? 2
          : 0,
    goLibrary,
    goHome,
  });

  const isCurrentTrack = (track: Track) =>
    track.path === playbackState.current_path;

  useEffect(() => {
    void getSourceSettings()
      .then(setSourceSettingsState)
      .catch(() => {});
  }, []);

  const handleSourceSettingsChange = useCallback((next: SourceSettings) => {
    // Optimistic: the field stays responsive while the write lands.
    setSourceSettingsState(next);
    void setSourceSettings(next).catch((e) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, []);

  // Online search sits under Outside Sourcing and is gone while it's off.
  const searchingOutside =
    sourceSettings.remote_sources_enabled &&
    sourceSettings.outside_sourcing_enabled;

  // Nothing in the whole library matched: look online without being asked,
  // once the typing settles. Once per query, since the online search resets
  // with the query and stays searched after it ran, failed or not.
  const searchOnlineByItself =
    searchingOutside &&
    mainSearchQuery.trim() !== "" &&
    !mainSearchLoading &&
    mainSearchResultCount === 0 &&
    !showSearchFullLibraryBtn &&
    !sourceSearched &&
    !sourceLoading;
  useEffect(() => {
    if (!searchOnlineByItself) return;
    const id = window.setTimeout(() => void searchSourcesNow(), 700);
    return () => window.clearTimeout(id);
  }, [searchOnlineByItself, searchSourcesNow]);

  // First run, and after a reset: the onboarding screen, which stays up
  // until its fade-out is over even though the answer is saved before.
  useEffect(() => {
    if (!sourceSettings.sourcing_chosen) setOnboarding(true);
  }, [sourceSettings.sourcing_chosen]);
  const chooseSourcing = (enabled: boolean) => {
    if (sourceSettings.sourcing_chosen) return;
    handleSourceSettingsChange({
      ...sourceSettings,
      remote_sources_enabled: enabled,
      sourcing_chosen: true,
    });
  };

  // A download that fell back to another folder must say so — silently
  // saving somewhere the user didn't choose is worse than not saving.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listenToDownloadFallback((reason) => setError(reason))
      .then((fn) => {
        // Same teardown race as the media-control listener above: unsubscribe
        // immediately if the effect is already gone, or the toast fires once
        // per stacked registration.
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  // A sync, a download or a finished cache changes what the lists show. Bursts
  // (a sync finishing several sources) are folded into one reload, but a long
  // sync still shows its songs every couple of seconds as they come in.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let burstStart: number | null = null;
    const reload = () => {
      const now = Date.now();
      burstStart ??= now;
      if (timer !== undefined && now - burstStart >= 2000) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        burstStart = null;
        loadPlaylists().catch(() => {});
        const id = selectedPlaylistIdRef.current;
        if (id) {
          getPlaylistTracksById(id)
            .then((tracks) => {
              if (selectedPlaylistIdRef.current === id) setPlaylist(tracks);
            })
            .catch(() => {});
        }
        setBrowseRefresh((count) => count + 1);
      }, 500);
    };
    const stops: (() => void)[] = [];
    let cancelled = false;
    for (const subscribe of [
      listenToLibraryChanged(reload),
      listenToRemoteTrackCached(reload),
    ]) {
      void subscribe
        .then((fn) => {
          if (cancelled) fn();
          else stops.push(fn);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
      clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
    // Registered once; the handlers read current state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A remote track that stops downloading mid-song says why, but only when
  // it is the one playing; a background prefetch failing is not news.
  const currentPathRef = useRef<string | null>(null);
  useEffect(() => {
    currentPathRef.current = playbackState.current_path;
  }, [playbackState.current_path]);
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void listenToRemoteStreamFailed(({ path, message }) => {
      if (path === currentPathRef.current) setError(message);
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  /** Play a remote result, streaming it first unless the user already owns it. */
  const handleSourcePlay = useCallback(
    async (track: SourceTrack) => {
      try {
        // Owning it already makes the remote copy pointless — play the local file.
        const path = track.already_in_library
          ? track.already_in_library
          : (await streamSourceHit(track)).path;
        await playTracks([path], 0);
        updatePlaybackState();
        loadQueueTracks();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [streamSourceHit, updatePlaybackState, loadQueueTracks],
  );

  /** Keep a remote result in the library. */
  const handleSourceDownload = useCallback(
    async (track: SourceTrack) => {
      try {
        await downloadSourceHit(track);
        // The row is library content now, so the browse surfaces need it.
        await loadPlaylists();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [downloadSourceHit, loadPlaylists],
  );

  // Keep the query on the exact browse entry that replaced mobile search.
  const returnQuery = onMobileSearchPage ? mainSearchQuery : undefined;
  const openArtistFromSearch = (name: string) => {
    closeMainSearch();
    pushBrowsePage({ kind: "artist", name, returnQuery });
  };
  const openAlbumFromSearch = (name: string, albumArtist: string | null) => {
    closeMainSearch();
    pushBrowsePage({ kind: "album", name, albumArtist, returnQuery });
  };

  // The menu of an online result, wherever it is listed.
  const [sourceMenu, setSourceMenu] = useState<{
    track: SourceTrack;
    anchor: ContextMenuAnchor;
  } | null>(null);
  useBackLayer(!!sourceMenu, () => setSourceMenu(null));
  useBackLayer(!!couplingTrack, () => setCouplingTrack(null));
  useBackLayer(!!mashupStart, () => setMashupStart(null));
  useBackLayer(!!waveShareTarget, () => {
    if (!waveShareBusy) setWaveShareTarget(null);
  });
  const openSourceMenu = (track: SourceTrack, anchor: ContextMenuAnchor) =>
    setSourceMenu({ track, anchor });
  // Like a library page opened from search, an online one leaves search.
  const goToOnlineArtist = (provider: string, id: string, name: string) => {
    closeMainSearch();
    pushBrowsePage({ kind: "online-artist", provider, id, name, returnQuery });
  };
  const goToOnlineAlbum = (provider: string, id: string, title: string) => {
    closeMainSearch();
    pushBrowsePage({
      kind: "online-album",
      provider,
      id,
      name: title,
      returnQuery,
    });
  };

  // A song streamed from an online catalog has no library artist or album
  // to open: its links go to the catalog's pages, and anything else's to the
  // library's.
  const openArtistOf = (track: Track | null, name: string) => {
    if (!track || !isOnlineSong(track)) {
      openArtistFromSearch(name);
      return;
    }
    void getOnlineTrackRefs(track.path)
      .then((refs) =>
        refs?.artist_ref
          ? goToOnlineArtist(refs.provider, refs.artist_ref, name)
          : setError("This song's artist has no page online"),
      )
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };
  const openAlbumOf = (
    track: Track | null,
    name: string,
    albumArtist: string | null,
  ) => {
    if (!track || !isOnlineSong(track)) {
      openAlbumFromSearch(name, albumArtist);
      return;
    }
    void getOnlineTrackRefs(track.path)
      .then((refs) =>
        refs?.album_ref
          ? goToOnlineAlbum(refs.provider, refs.album_ref, name)
          : setError("This song's album has no page online"),
      )
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  };

  const playSearchHit = (path: string) => {
    const paths = displayedMainSearchHits.map((h) => h.track.path);
    const index = Math.max(
      0,
      paths.findIndex((p) => p === path),
    );
    void playTracks(paths, index).then(() => {
      updatePlaybackState();
      loadQueueTracks();
    });
  };

  const mainSearchResultsPanel = (
    <div className="search-results">
      {mainSearchLoading && mainSearchResultCount === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">
            <span className="import-spinner" />
          </div>
          <h2>Searching…</h2>
        </div>
      ) : mainSearchResultCount === 0 ? (
        <div className="empty-state">
          <div className="empty-icon">
            <BiSearch />
          </div>
          <h2>No matches</h2>
          <p className="import-subtitle">
            {showSearchFullLibraryBtn
              ? `Nothing in ${mainSearchScopeLabel(mainSearchScope)} matched. Try searching the full library.`
              : "Try another song, artist, album, or lyric phrase."}
          </p>
          {showSearchFullLibraryBtn && (
            <button
              className="search-full-library-btn"
              type="button"
              onClick={() => setMainSearchFullLibrary(true)}
            >
              Search full library
            </button>
          )}
          {searchingOutside &&
            mainSearchQuery.trim() &&
            !sourceSearched &&
            !sourceLoading && (
              <button
                className="search-sources-btn"
                type="button"
                onClick={() => void searchSourcesNow()}
              >
                Search online catalogs
              </button>
            )}
          <SourceResults
            results={sourceResults}
            loading={sourceLoading}
            searched={sourceSearched}
            error={sourceError}
            busy={sourceBusy}
            stages={sourceStages}
            query={mainSearchQuery}
            onPlay={(track) => void handleSourcePlay(track)}
            onDownload={(track) => void handleSourceDownload(track)}
            onOpenMenu={openSourceMenu}
          />
        </div>
      ) : (
        <>
          {displayedSearchArtists.length > 0 && (
            <section className="search-section">
              <h3 className="search-section-title">Artists</h3>
              <div className="search-hit-list">
                {displayedSearchArtists.map((artist) => (
                  <button
                    key={`artist-${artist.name}`}
                    type="button"
                    className="search-hit search-hit-collection"
                    onClick={() => openArtistFromSearch(artist.name)}
                  >
                    <div className="search-hit-thumb search-hit-artist-avatar">
                      {artist.name.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="search-hit-body">
                      <div className="search-hit-title">
                        {highlightMatch(artist.name, mainSearchQuery)}
                      </div>
                      <div className="search-hit-meta">
                        Artist · {artist.track_count} song
                        {artist.track_count === 1 ? "" : "s"} ·{" "}
                        {artist.album_count} album
                        {artist.album_count === 1 ? "" : "s"}
                      </div>
                    </div>
                    <BiChevronRight
                      className="search-hit-chevron"
                      aria-hidden
                    />
                  </button>
                ))}
              </div>
            </section>
          )}
          {displayedSearchAlbums.length > 0 && (
            <section className="search-section">
              <h3 className="search-section-title">Albums</h3>
              <div className="search-hit-list">
                {displayedSearchAlbums.map((album) => (
                  <button
                    key={`album-${album.name}-${album.album_artist ?? ""}`}
                    type="button"
                    className="search-hit search-hit-collection"
                    onClick={() =>
                      openAlbumFromSearch(album.name, album.album_artist)
                    }
                  >
                    <Artwork
                      overrideSrc={album.cover_art_data_url}
                      alt={`${album.name} cover`}
                      fallback={album.name.slice(0, 1).toUpperCase()}
                      className="track-thumb search-hit-thumb"
                    />
                    <div className="search-hit-body">
                      <div className="search-hit-title">
                        {highlightMatch(album.name, mainSearchQuery)}
                      </div>
                      <div className="search-hit-meta">
                        Album ·{" "}
                        {highlightMatch(
                          album.album_artist || album.artist,
                          mainSearchQuery,
                        )}
                        {" · "}
                        {album.track_count} song
                        {album.track_count === 1 ? "" : "s"}
                        {album.year ? ` · ${album.year}` : ""}
                      </div>
                    </div>
                    <BiChevronRight
                      className="search-hit-chevron"
                      aria-hidden
                    />
                  </button>
                ))}
              </div>
            </section>
          )}
          {displayedMainSearchHits.length > 0 &&
            (displayedSearchArtists.length > 0 ||
              displayedSearchAlbums.length > 0) && (
              <h3 className="search-section-title">Songs</h3>
            )}
          <div className="search-hit-list">
            {displayedMainSearchHits.map((hit) => {
              const track = hit.track;
              const fields = hit.matched_fields.filter(
                (f) => f in MATCH_FIELD_LABEL,
              );
              return (
                // A div acting as the button, since it holds the menu button.
                <div
                  key={track.id}
                  role="button"
                  tabIndex={0}
                  className={`search-hit search-hit-track ${isCurrentTrack(track) ? "active" : ""}`}
                  onClick={() => playSearchHit(track.path)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      playSearchHit(track.path);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    openTrackContextMenu(track, {
                      top: event.clientY,
                      left: event.clientX,
                      flipAbove: event.clientY,
                    });
                  }}
                >
                  <Artwork
                    track={track}
                    fallback={getTrackTitle(track).slice(0, 1).toUpperCase()}
                    className="track-thumb search-hit-thumb"
                  />
                  <div className="search-hit-body">
                    <div className="search-hit-title">
                      {highlightMatch(getTrackTitle(track), mainSearchQuery)}
                    </div>
                    <div className="search-hit-meta">
                      {highlightMatch(track.artist, mainSearchQuery)}
                      {track.album ? (
                        <>
                          {" · "}
                          {highlightMatch(track.album, mainSearchQuery)}
                        </>
                      ) : null}
                      <span className="track-meta-icons">
                        <CoupleMarker path={track.path} />
                      </span>
                    </div>
                    {hit.lyrics_snippet ? (
                      <div className="search-hit-lyrics">
                        {highlightMatch(hit.lyrics_snippet, mainSearchQuery)}
                      </div>
                    ) : null}
                    <div className="search-hit-fields">
                      {fields.map((field) => (
                        <span
                          key={field}
                          className={`search-field-chip search-field-${field}`}
                        >
                          {MATCH_FIELD_LABEL[field] ?? field}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="search-hit-duration">
                    {formatTime(track.duration_seconds)}
                  </div>
                  <TrackMenuButton
                    track={track}
                    isOpen={menuTrackPath === track.path}
                    onOpen={openTrackContextMenu}
                    onClose={closeTrackContextMenu}
                  />
                </div>
              );
            })}
          </div>
          {showSearchFullLibraryBtn && (
            <button
              className="search-full-library-btn"
              type="button"
              onClick={() => setMainSearchFullLibrary(true)}
            >
              Search full library
            </button>
          )}
          {searchingOutside &&
            mainSearchQuery.trim() &&
            !sourceSearched &&
            !sourceLoading && (
              <button
                className="search-sources-btn"
                type="button"
                onClick={() => void searchSourcesNow()}
              >
                Search online catalogs
              </button>
            )}
          <SourceResults
            results={sourceResults}
            loading={sourceLoading}
            searched={sourceSearched}
            error={sourceError}
            busy={sourceBusy}
            stages={sourceStages}
            query={mainSearchQuery}
            onPlay={(track) => void handleSourcePlay(track)}
            onDownload={(track) => void handleSourceDownload(track)}
            onOpenMenu={openSourceMenu}
          />
        </>
      )}
    </div>
  );

  const coverLetters = getTrackTitle(currentTrack, playbackState.current_path)
    .slice(0, 2)
    .toUpperCase();

  return (
    <RemoteStatusContext.Provider value={remoteStatus}>
      <SongCouplingContext.Provider value={activeCouples}>
        <div
          onScrollCapture={(event) => {
            const page = event.target;
            if (
              !(page instanceof HTMLElement) ||
              !page.matches(".main-content") ||
              isMobileLayout()
            )
              return;
            const top = page.scrollTop;
            const hero = page.classList.contains("page-with-float-back")
              ? page.querySelector<HTMLElement>(".artist-hero, .album-hero")
              : null;
            page.classList.toggle("heading-scrolled", top > 6);
            const threshold = hero ? hero.offsetHeight - 28 : 60;
            if (top > threshold) page.classList.add("heading-compact");
            else if (top < threshold - 20)
              page.classList.remove("heading-compact");
          }}
          className={`app-container${compactSidebar ? " compact-sidebar" : ""}${dragging ? " resizing" : ""}${mobileNavOpen ? " nav-open" : ""}${rightPanelOpen || rightPanelClosing ? " panel-open" : ""}${rightPanelClosing ? " panel-closing" : ""}${mobilePlayerOpen && currentTrack && !mobilePlayerClosing ? " now-playing-open" : ""}`}
          style={
            {
              "--sidebar-width": `${sidebarWidth}px`,
              "--panel-size": `${rightPanelWidth}px`,
              "--right-panel-width":
                rightPanelOpen || rightPanelClosing
                  ? `${rightPanelWidth}px`
                  : "0px",
              "--right-handle-width":
                rightPanelOpen || rightPanelClosing
                  ? "var(--section-inset)"
                  : "0px",
            } as React.CSSProperties
          }
        >
          {/* Narrow layout: no top bar, just a fade under the status bar. */}
          <div className="mobile-status-fade" ref={statusFadeRef} aria-hidden />

          <button
            className={`nav-backdrop${mobileNavOpen || rightPanelOpen || rightPanelClosing ? " nav-backdrop-open" : ""}${rightPanelClosing ? " nav-backdrop-closing" : ""}`}
            onClick={() => {
              setMobileNavOpen(false);
              closeRightPanelDelayed();
            }}
            type="button"
            aria-label="Close panel"
          />

          <WindowControls />
          <Sidebar
            compact={compactSidebar}
            onToggleCompact={() => setCompactSidebar((value) => !value)}
            isScanningFolder={isScanningFolder}
            folderScanIsSync={folderScanIsSync}
            isBrowsing={!!viewingAlbum || !!viewingArtist || !!viewingOnline}
            mainView={mainView}
            selectedPlaylistId={selectedPlaylistId}
            libraryPlaylist={libraryPlaylist}
            favoritesPlaylist={favoritesPlaylist}
            userPlaylists={userPlaylists}
            onGoHome={goHome}
            onGoRecentlyPlayed={goRecentlyPlayed}
            onGoMostPlayed={goMostPlayed}
            onGoDevices={
              sourceSettings.remote_sources_enabled ? goDevices : null
            }
            devicesOnline={devicesOnline}
            devicesAsking={devicesAsking}
            onSelectPlaylist={handleSelectPlaylist}
            onImportPlaylist={() => void handleImportPlaylist()}
            onAddFolder={() => void addFolderAsPlaylist()}
            deviceOnline={deviceOnline}
            onCreatePlaylist={openCreatePlaylistDialog}
            onSyncPlaylist={(id) => void handleSyncPlaylistFolder(id)}
            onExportPlaylist={handleExportPlaylistById}
            onRenamePlaylist={openRenamePlaylistDialog}
            onDeletePlaylist={handleDeletePlaylist}
            onOpenSettings={handleOpenMobileSettings}
          />

          <div
            className="drag-handle drag-handle-sidebar"
            onMouseDown={onDragStart("sidebar")}
          />

          {mainSearchOpen && isMobileLayout() ? (
            <MobileSearchPage
              inputRef={mobileSearchInputRef}
              query={mainSearchQuery}
              onQueryChange={setMainSearchQuery}
              results={mainSearchResultsPanel}
            />
          ) : mainSearchQuery.trim() &&
            (viewingAlbum || viewingArtist || viewingOnline) ? (
            <main className="main-content">
              <div className="hero-copy">
                <h1>Search</h1>
                <p>{mainSearchResultsSubtitle}</p>
              </div>
              <section className="playlist-container">
                {mainSearchResultsPanel}
              </section>
            </main>
          ) : viewingOnline?.kind === "online-artist" ? (
            <OnlineArtistView
              key={`${viewingOnline.provider}:${viewingOnline.id}`}
              provider={viewingOnline.provider}
              id={viewingOnline.id}
              name={viewingOnline.name}
              onBack={browseBack}
              busy={sourceBusy}
              stages={sourceStages}
              onPlay={(track) => void handleSourcePlay(track)}
              onOpenTrackMenu={openSourceMenu}
              onOpenAlbum={openOnlineAlbum}
            />
          ) : viewingOnline?.kind === "online-album" ? (
            <OnlineAlbumView
              key={`${viewingOnline.provider}:${viewingOnline.id}`}
              provider={viewingOnline.provider}
              id={viewingOnline.id}
              name={viewingOnline.name}
              onBack={browseBack}
              busy={sourceBusy}
              stages={sourceStages}
              onPlay={(track) => void handleSourcePlay(track)}
              onOpenTrackMenu={openSourceMenu}
              onOpenArtist={openOnlineArtist}
            />
          ) : viewingAlbum ? (
            <AlbumPage
              album={viewingAlbum.name}
              albumArtist={viewingAlbum.albumArtist}
              onBack={browseBack}
              onPlayTrack={(path, tracks) => {
                const index = Math.max(
                  0,
                  tracks.findIndex((t) => t.path === path),
                );
                void playTracks(
                  tracks.map((t) => t.path),
                  index,
                ).then(() => {
                  updatePlaybackState();
                  loadQueueTracks();
                });
              }}
              onPlayPause={handlePlayPause}
              onArtistClick={(name) => {
                openArtistPage(name);
              }}
              onEditMetadata={setEditingMetadata}
              onOpenTrackMenu={openTrackContextMenu}
              onCloseTrackMenu={closeTrackContextMenu}
              menuTrackPath={menuTrackPath}
              refreshKey={browseRefresh}
              playbackState={playbackState}
              onMash={
                playlistMashingEnabled
                  ? () =>
                      setMashupStart({
                        kind: "album",
                        name: viewingAlbum.name,
                        albumArtist: viewingAlbum.albumArtist,
                      })
                  : undefined
              }
            />
          ) : viewingArtist ? (
            <ArtistPage
              artist={viewingArtist}
              onBack={browseBack}
              onPlayTrack={(path, tracks) => {
                const index = Math.max(
                  0,
                  tracks.findIndex((t) => t.path === path),
                );
                void playTracks(
                  tracks.map((t) => t.path),
                  index,
                ).then(() => {
                  updatePlaybackState();
                  loadQueueTracks();
                });
              }}
              onAlbumClick={(name, albumArtist) => {
                // Keep artist underneath so hardware/UI back returns to it.
                openAlbumPage(name, albumArtist);
              }}
              onOpenTrackMenu={openTrackContextMenu}
              onCloseTrackMenu={closeTrackContextMenu}
              menuTrackPath={menuTrackPath}
              refreshKey={browseRefresh}
              playbackState={playbackState}
            />
          ) : showingHome ? null : (mainView === "recently_played" ||
              mainView === "most_played") &&
            !mainSearchQuery.trim() ? (
            <PlayedTracksPage
              mode={mainView}
              onBack={goLibrary}
              playbackState={playbackState}
              onOpenTrackMenu={openTrackContextMenu}
              onCloseTrackMenu={closeTrackContextMenu}
              menuTrackPath={menuTrackPath}
              onPlayTrack={(path, tracks) => {
                const index = Math.max(
                  0,
                  tracks.findIndex((t) => t.path === path),
                );
                void playTracks(
                  tracks.map((t) => t.path),
                  index,
                ).then(() => {
                  updatePlaybackState();
                  loadQueueTracks();
                });
              }}
            />
          ) : mainView === "stats" && !mainSearchQuery.trim() ? (
            <StatsPage
              onPlayTrack={(path, tracks) => {
                const index = Math.max(
                  0,
                  tracks.findIndex((t) => t.path === path),
                );
                void playTracks(
                  tracks.map((t) => t.path),
                  index,
                ).then(() => {
                  updatePlaybackState();
                  loadQueueTracks();
                });
              }}
              onOpenArtist={openArtistPage}
              onBack={goHome}
            />
          ) : mainView === "devices" && !mainSearchQuery.trim() ? (
            <WaveDevicesPage
              peers={wavePeers.peers}
              searching={wavePeers.searching}
              onSearch={wavePeers.search}
              onChanged={wavePeers.refresh}
              onChoose={(peer, answering) =>
                void chooseWaveShare(peer, answering)
              }
              setError={setError}
              sourceSettings={sourceSettings}
              onSourceSettingsChange={handleSourceSettingsChange}
              castDeviceId={castDevice?.id ?? null}
              onPlayThere={(peer) => void playOnWave(peer)}
              onOpenPlaylist={handleSelectPlaylist}
              onBack={goLibrary}
            />
          ) : mainView === "albums" && !mainSearchQuery.trim() ? (
            <MobileAlbumsPage onOpenAlbum={openAlbumPage} onBack={goLibrary} />
          ) : mainView === "artists" && !mainSearchQuery.trim() ? (
            <MobileArtistsPage
              onOpenArtist={openArtistPage}
              onBack={goLibrary}
            />
          ) : mainView === "library" && !mainSearchQuery.trim() ? (
            <MobileLibraryPage
              deviceOnline={deviceOnline}
              libraryPlaylist={libraryPlaylist}
              favoritesPlaylist={favoritesPlaylist}
              userPlaylists={userPlaylists}
              onSelectPlaylist={handleSelectPlaylist}
              onGoRecentlyPlayed={goRecentlyPlayed}
              onGoMostPlayed={goMostPlayed}
              onGoDevices={
                sourceSettings.remote_sources_enabled ? goDevices : null
              }
              devicesOnline={devicesOnline}
              devicesAsking={devicesAsking}
              onGoAlbums={goAlbums}
              onGoArtists={goArtists}
              onOpenSettings={handleOpenMobileSettings}
              onImportPlaylist={() => void handleImportPlaylist()}
              onCreatePlaylist={openCreatePlaylistDialog}
              onRefresh={() => void libraryRefresh.refresh()}
              refreshing={libraryRefresh.refreshing}
              refreshCooldownSeconds={libraryRefresh.cooldownSeconds}
            />
          ) : mainView === "settings" && !mainSearchQuery.trim() ? (
            <MobileSettings
              embedded
              onClose={handleCloseMobileSettings}
              playlists={playlists}
              isScanningFolder={isScanningFolder}
              onCreatePlaylist={openCreatePlaylistDialog}
              onImportPlaylist={handleImportPlaylist}
              onRenamePlaylist={openRenamePlaylistDialog}
              onDeletePlaylist={handleDeletePlaylist}
              onExportPlaylist={handleExportPlaylistById}
              onSyncPlaylist={handleSyncPlaylistFolder}
              onAddMediaSource={handleAddMediaSource}
              onAddExtraMediaSource={handleAddExtraMediaSource}
              onRemoveMediaSource={handleRemoveMediaSource}
              onExportLyrics={handleExportLyrics}
              onImportLyrics={handleImportLyrics}
              autoLyricsDownload={autoLyricsDownload}
              organizerEnabled={organizerEnabled}
              onOrganizerChange={(enabled) =>
                void handleOrganizerChange(enabled)
              }
              onAutoLyricsDownloadChange={(enabled) =>
                void handleAutoLyricsDownloadChange(enabled)
              }
              waveformSeekEnabled={waveformSeekEnabled}
              onWaveformSeekChange={(enabled) =>
                void handleWaveformSeekChange(enabled)
              }
              themeMode={themeMode}
              onThemeModeChange={(mode) => void handleThemeModeChange(mode)}
              glassEffectsEnabled={glassEffectsEnabled}
              onGlassEffectsChange={(enabled) =>
                void handleGlassEffectsChange(enabled)
              }
              animationsEnabled={animationsEnabled}
              onAnimationsChange={(enabled) =>
                void handleAnimationsChange(enabled)
              }
              reduceMotionEnabled={reduceMotionEnabled}
              onReduceMotionChange={(enabled) =>
                void handleReduceMotionChange(enabled)
              }
              eqSettings={eqSettings}
              onEqEnabledChange={handleEqEnabled}
              onEqBandChange={handleEqBandChange}
              onEqPreset={handleEqPreset}
              onEqReset={handleEqReset}
              crossfadeDuration={crossfadeDuration}
              onCrossfadeChange={handleCrossfadeChange}
              gaplessEnabled={gaplessEnabled}
              onGaplessChange={(enabled) => void handleGaplessChange(enabled)}
              volumeNormalizationEnabled={volumeNormalizationEnabled}
              onVolumeNormalizationChange={(enabled) =>
                void handleVolumeNormalizationChange(enabled)
              }
              songCouplingEnabled={songCoupling.enabled}
              onSongCouplingChange={(enabled) =>
                void handleSongCouplingChange(enabled)
              }
              playlistMashingEnabled={playlistMashingEnabled}
              onPlaylistMashingChange={(enabled) =>
                void handlePlaylistMashingChange(enabled)
              }
              sourceSettings={sourceSettings}
              onSourceSettingsChange={handleSourceSettingsChange}
              currentOutputDevice={playbackState.output_device_name}
              onSelectOutputDevice={handleSelectOutputDeviceSettings}
              onResetApp={handleResetApp}
              update={appUpdate}
              onlinePlayUpdates={onlinePlayUpdates}
              wavePeers={wavePeers.peers}
              onOpenWaveDevices={goDevices}
            />
          ) : (
            <LibraryTrackList
              devicePeer={wavePeers.peers.find(
                (p) => p.playlist_id === selectedPlaylistId,
              )}
              deviceOnline={
                !!selectedPlaylistId && !!deviceOnline[selectedPlaylistId]
              }
              // A new playlist is a new page: it fades in and starts at the top.
              key={selectedPlaylistId ?? "library"}
              mainSearchQuery={mainSearchQuery}
              onMainSearchQueryChange={setMainSearchQuery}
              mainSearchOpen={mainSearchOpen}
              onOpenMainSearch={openMainSearch}
              onCloseMainSearch={closeMainSearch}
              mainSearchInputRef={mainSearchInputRef}
              mainSearchResultsSubtitle={mainSearchResultsSubtitle}
              mainSearchResultsPanel={mainSearchResultsPanel}
              onPicture={async (id, reset) => {
                try {
                  const path = reset ? null : await selectCoverImage();
                  if (!reset && !path) return;
                  await setPlaylistPicture(id, path);
                  await loadPlaylists();
                } catch (error) {
                  setError(
                    formatInvokeError(
                      error,
                      "Couldn't change the playlist picture",
                    ),
                  );
                }
              }}
              selectedPlaylist={selectedPlaylist}
              playlist={playlist}
              sortedPlaylist={sortedPlaylist}
              isLoadingPlaylist={isLoadingPlaylist}
              isScanningFolder={isScanningFolder}
              isImporting={isImporting}
              isAddingTracks={isAddingTracks}
              importingPlaylistId={importingPlaylistId}
              selectedPlaylistId={selectedPlaylistId}
              importedCount={importedCount}
              playbackState={playbackState}
              androidHost={androidHost}
              addTrackBtnRef={addTrackBtnRef}
              trackGridCols={trackGridCols}
              sortColumn={sortColumn}
              sortDirection={sortDirection}
              favoritePaths={favoritePaths}
              menuTrackPath={menuTrackPath}
              onPlayPause={handlePlayPause}
              onOrganize={organizerEnabled ? openOrganizer : undefined}
              onAddFolderAndroid={() => void handleAddFolderAndroid()}
              onOpenAddFromLibrary={() => openAddFromLibrary()}
              onOpenAddTrackMenu={() => {
                if (addTrackBtnRef.current) {
                  const rect = addTrackBtnRef.current.getBoundingClientRect();
                  setAddTrackMenuAnchor({
                    top: rect.bottom + 6,
                    left: rect.left,
                  });
                }
                setShowAddTrackMenu((v) => !v);
              }}
              onClearPlaylist={handleClearPlaylist}
              onRenamePlaylist={openRenamePlaylistDialog}
              onExportPlaylist={handleExportPlaylistById}
              onDeletePlaylist={handleDeletePlaylist}
              onBack={goLibrary}
              onSort={handleSort}
              onSetSort={(column, direction) => {
                setSortColumn(column);
                setSortDirection(direction);
              }}
              onResizeAlbumColumn={handleAlbumColResizeStart}
              onSyncPlaylist={(id) => void handleSyncPlaylistFolder(id)}
              isCurrentTrack={isCurrentTrack}
              onPlayTrack={handlePlayTrack}
              onUnavailableTrack={setError}
              onOpenArtist={openArtistPage}
              onOpenAlbum={openAlbumPage}
              onOpenTrackContextMenu={openTrackContextMenu}
              onCloseTrackMenu={closeTrackContextMenu}
              onRemoveFromPlaylist={(path) =>
                void handleRemoveFromPlaylist(path)
              }
              onRemoveFromLibrary={(path) => {
                const track = playlist.find((t) => t.path === path);
                setRemoveFromLibraryTrack({
                  path,
                  title: track ? getTrackTitle(track) : "This song",
                });
              }}
              onToggleFavorite={handleToggleFavorite}
              onMash={
                playlistMashingEnabled && selectedPlaylist
                  ? () =>
                      setMashupStart({
                        kind: "playlist",
                        id: selectedPlaylist.id,
                        name: selectedPlaylist.name,
                      })
                  : undefined
              }
            />
          )}

          <div className="home-slot" hidden={!showingHome}>
            <HomePage
              active={showingHome}
              onRecent={goRecentlyPlayed}
              onTrackMenu={openTrackContextMenu}
              closeTrackMenu={closeTrackContextMenu}
              menuPath={menuTrackPath}
              libraryPlaylistId={libraryPlaylist?.id ?? null}
              onPlayTrack={(path, tracks) => {
                const index = Math.max(
                  0,
                  tracks.findIndex((t) => t.path === path),
                );
                void playTracks(
                  tracks.map((t) => t.path),
                  index,
                ).then(() => {
                  updatePlaybackState();
                  loadQueueTracks();
                });
              }}
              onOpenAlbum={(name, albumArtist) => {
                openAlbumPage(name, albumArtist);
              }}
              onOpenArtist={(name) => {
                openArtistPage(name);
              }}
              onOpenLibrary={() => {
                if (libraryPlaylist) handleSelectPlaylist(libraryPlaylist.id);
              }}
              onOpenStats={goStats}
              onOpenSearch={openMainSearch}
              refreshKey={homeRefreshKey}
              onRefresh={() => void libraryRefresh.refresh()}
              refreshing={libraryRefresh.refreshing}
              refreshCooldownSeconds={libraryRefresh.cooldownSeconds}
            />
          </div>

          {(rightPanelOpen || rightPanelClosing) && (
            <div
              className="drag-handle drag-handle-right"
              onMouseDown={onDragStart("right")}
            />
          )}

          <aside className="right-panel">
            {showQueue && (
              <QueuePanel
                tracks={queueData.tracks}
                currentIndex={queueData.current_index}
                menuIndex={queueMenuIndex}
                onClose={closeRightPanelDelayed}
                onClear={handleClearQueue}
                onPlayFromQueue={handlePlayFromQueue}
                onOpenMenu={openQueueContextMenu}
                onCloseMenu={closeQueueContextMenu}
                onRemove={handleRemoveFromQueue}
              />
            )}
            {lyricsPanelTrack && (
              <LyricsPanel
                track={lyricsPanelTrack}
                fullCover={lyricsFullCover}
                onClose={closeRightPanelDelayed}
                onOpenArtist={(name) => openArtistOf(lyricsPanelTrack, name)}
                onOpenAlbum={(name, albumArtist) =>
                  openAlbumOf(lyricsPanelTrack, name, albumArtist)
                }
                timedLyrics={timedLyrics}
                activeLyricIndex={activeLyricIndex}
                activeLyricLineRef={activeLyricLineRef}
                position={displayPosition}
                isPlaying={playbackState.is_playing}
                isCurrentTrack={isLyricsPanelOnCurrentTrack}
                onSeek={(time) => void handleSeek(time)}
                scrollHandlers={lyricsScrollHandlers}
              />
            )}
            {showDeviceList && (
              <DeviceListPanel onClose={closeRightPanelDelayed}>
                {castDeviceList}
              </DeviceListPanel>
            )}
          </aside>

          {showAddTrackMenu && addTrackMenuAnchor && (
            <AddTrackMenu
              anchor={addTrackMenuAnchor}
              onClose={() => {
                setShowAddTrackMenu(false);
                setAddTrackMenuAnchor(null);
              }}
              androidHost={androidHost}
              onAddFromLibrary={
                isLibraryPlaylistName(selectedPlaylist?.name)
                  ? undefined
                  : () => {
                      setShowAddTrackMenu(false);
                      setAddTrackMenuAnchor(null);
                      openAddFromLibrary();
                    }
              }
              onAddFiles={() => void handleAddTrack(true)}
              onAddFolder={() => void handleAddFolder()}
              onAddFolderAsPlaylist={() => void handleAddFolderAsPlaylist()}
              remoteSourcesEnabled={sourceSettings.remote_sources_enabled}
              onAddRemoteSource={() => {
                setShowAddTrackMenu(false);
                setAddTrackMenuAnchor(null);
                setSettingUpRemote(true);
              }}
            />
          )}

          {settingUpRemote && (
            <RemoteSourceSetupDialog
              onClose={() => setSettingUpRemote(false)}
            />
          )}

          {sourceMenu && (
            <SourceTrackMenu
              track={sourceMenu.track}
              anchor={sourceMenu.anchor}
              onClose={() => setSourceMenu(null)}
              onPlay={(track) => void handleSourcePlay(track)}
              onDownload={(track) => void handleSourceDownload(track)}
              onGoToArtist={goToOnlineArtist}
              onGoToAlbum={goToOnlineAlbum}
            />
          )}
          {menuTrack &&
            menuAnchor &&
            (() => {
              // Album and artist pages are not a playlist you can take a track out
              // of, so that entry only belongs to the playlist view.
              const browsing = !!viewingAlbum || !!viewingArtist;
              return (
                <TrackContextMenu
                  track={menuTrack}
                  anchor={menuAnchor}
                  onClose={closeTrackContextMenu}
                  canAddToPlaylist
                  canRemoveFromPlaylist={
                    mainView === "playlist" &&
                    !browsing &&
                    !isLibraryPlaylistName(selectedPlaylist?.name)
                  }
                  // Already on that album or artist page, unless the menu came
                  // from Now Playing on top of it.
                  canGoToAlbum={!viewingAlbum || mobilePlayerOpen}
                  canGoToArtist={!viewingArtist || mobilePlayerOpen}
                  onPlayNext={handlePlayNext}
                  onAddToQueue={handleAddToQueue}
                  onAddToPlaylist={setAddToPlaylistTrack}
                  onEditMetadata={(track) => setEditingMetadata([track])}
                  onDownload={(track) => {
                    void downloadRemoteTrack(track.path).catch((err) =>
                      setError(
                        formatInvokeError(err, "Could not download the track"),
                      ),
                    );
                  }}
                  onGoToAlbum={(name, albumArtist) =>
                    openAlbumOf(menuTrack, name, albumArtist)
                  }
                  onGoToArtist={(name) => openArtistOf(menuTrack, name)}
                  onRemoveFromPlaylist={(path) =>
                    void handleRemoveFromPlaylist(path)
                  }
                  onRemoveFromLibrary={(path) =>
                    setRemoveFromLibraryTrack({
                      path,
                      title: getTrackTitle(menuTrack),
                    })
                  }
                  songCoupling={
                    songCoupling.enabled
                      ? {
                          couple:
                            songCoupling.couples.find(
                              (c) =>
                                c.first === menuTrack.path ||
                                c.second === menuTrack.path,
                            ) ?? null,
                          onCoupleWith: setCouplingTrack,
                          onCouple: (first, second) =>
                            void handleCoupleSongs(first, second),
                          onUncouple: (path) => void handleUncoupleSong(path),
                        }
                      : undefined
                  }
                />
              );
            })()}

          {queueMenuIndex != null && queueMenuAnchor && (
            <QueueContextMenu
              index={queueMenuIndex}
              queueLength={queueData.tracks.length}
              anchor={queueMenuAnchor}
              onClose={closeQueueContextMenu}
              onMove={handleMoveQueueTrack}
              onRemove={handleRemoveFromQueue}
            />
          )}

          {playlistDialog && (
            <CreatePlaylistDialog
              dialog={playlistDialog}
              onClose={closePlaylistDialog}
              onSubmit={submitPlaylistDialog}
              nameInputRef={playlistNameInputRef}
              name={playlistNameInput}
              onNameChange={setPlaylistNameInput}
              androidHost={androidHost}
              syncFolder={playlistSyncFolder}
              onClearSyncFolder={() => setPlaylistSyncFolderInput(null)}
              onPickSyncFolder={() => void pickPlaylistSyncFolder()}
              error={playlistDialogError}
            />
          )}

          {showClearConfirm && (
            <ClearPlaylistDialog
              onCancel={() => setShowClearConfirm(false)}
              onConfirm={confirmClearPlaylist}
            />
          )}

          {couplingTrack && (
            <CoupleSongDialog
              track={couplingTrack}
              onClose={() => setCouplingTrack(null)}
              onCouple={(first, second) => {
                setCouplingTrack(null);
                void handleCoupleSongs(first, second);
              }}
            />
          )}

          {mashupStart && (
            <MashupDialog
              start={mashupStart}
              playlists={playlists}
              onClose={() => setMashupStart(null)}
              onMash={(sources) => {
                setMashupStart(null);
                void handleMash(sources);
              }}
            />
          )}

          {addFromLibraryTarget && (
            <AddFromLibraryDialog
              targetPlaylistId={addFromLibraryTarget}
              targetName={
                playlists.find((p) => p.id === addFromLibraryTarget)?.name ??
                "playlist"
              }
              libraryPlaylistId={libraryPlaylist?.id ?? null}
              playlists={playlists}
              existingPaths={addFromLibraryExisting}
              adding={librarySearchAdding}
              onClose={closeAddFromLibrary}
              onPickFile={() => void handlePickFileFromLibraryModal()}
              onAdd={(paths) => void handleAddSelectedFromLibrary(paths)}
            />
          )}

          {removeFromLibraryTrack && (
            <RemoveFromLibraryDialog
              title={removeFromLibraryTrack.title}
              onCancel={() => setRemoveFromLibraryTrack(null)}
              onConfirm={() => {
                const { path } = removeFromLibraryTrack;
                setRemoveFromLibraryTrack(null);
                void handleRemoveFromLibrary(path).then(() =>
                  setBrowseRefresh((count) => count + 1),
                );
              }}
            />
          )}

          {deletePlaylistConfirm && (
            <DeletePlaylistDialog
              name={deletePlaylistConfirm.name}
              device={deletePlaylistConfirm.device}
              onCancel={() => setDeletePlaylistConfirm(null)}
              onConfirm={() => {
                // On a phone the deleted playlist was the page on screen, so go
                // back to the library it was opened from.
                const leaving =
                  isMobileLayout() &&
                  mainView === "playlist" &&
                  deletePlaylistConfirm.id === selectedPlaylistId;
                void confirmDeletePlaylist();
                if (leaving) goLibrary();
              }}
            />
          )}

          {organizerEnabled && organizing && libraryPlaylist && (
            <OrganizeLibraryDialog
              tracks={organizing}
              playlists={playlists}
              libraryId={libraryPlaylist.id}
              online={sourceSettings.remote_sources_enabled}
              onClose={() => setOrganizing(null)}
              onUpdated={async (paths) => {
                setBrowseRefresh((count) => count + 1);
                await refreshAfterTags(paths);
              }}
            />
          )}

          {editingMetadata && (
            <EditMetadataDialog
              tracks={editingMetadata}
              onClose={() => setEditingMetadata(null)}
              onSave={handleSaveMetadata}
              onGrantWriteAccess={() => {
                setEditingMetadata(null);
                void handleAddFolderAndroid();
              }}
            />
          )}

          {addToPlaylistTrack && (
            <AddToPlaylistDialog
              playlists={playlists}
              excludePlaylistId={selectedPlaylistId}
              onClose={() => setAddToPlaylistTrack(null)}
              onSelect={(playlistId) =>
                handleAddTrackToPlaylist(playlistId, addToPlaylistTrack)
              }
              onCreateNew={() => {
                setAddToPlaylistTrack(null);
                setMenuTrack(null);
                openCreatePlaylistWithSongs([addToPlaylistTrack]);
              }}
            />
          )}

          {/* Mobile only: one glass layer behind both the mini player and the
          tabs, so the two read as a single surface. */}
          <div
            className={`mobile-dock-glass${playbackState.current_path ? " is-extended" : ""}`}
            aria-hidden
          />

          <PlayerBar
            currentTrack={currentTrack}
            playbackState={playbackState}
            playbackMode={playbackMode}
            displayPosition={displayPosition}
            displayDuration={displayDuration}
            canSkip={canSkip}
            showQueue={showQueue}
            showEqPanel={showEqPanel}
            eqSettings={eqSettings}
            volumeValue={volumeValue}
            coverLetters={coverLetters}
            isMobileLayout={isMobileLayout}
            mobilePlayerOpenRef={mobilePlayerOpenRef}
            mobilePlayerClosingRef={mobilePlayerClosingRef}
            mobilePlayerClosing={mobilePlayerClosing}
            volumeIconRef={volumeIconRef}
            onOpenMobilePlayer={handleOpenMobilePlayer}
            onOpenNowPlaying={handleOpenNowPlaying}
            onOpenArtist={(name) => openArtistOf(currentTrack ?? null, name)}
            onOpenAlbum={(name, albumArtist) =>
              openAlbumOf(currentTrack ?? null, name, albumArtist)
            }
            onToggleShuffle={handleToggleShuffle}
            onReshuffleMashup={reshuffleMashup}
            onPrevious={handlePrevious}
            onStop={handleStop}
            onPlayPause={handlePlayPause}
            onNext={handleNext}
            onCycleRepeat={handleCycleRepeat}
            onSeekChange={setSeekValue}
            onSeekCommit={(value) => void handleSeek(value)}
            onToggleQueue={handleToggleQueue}
            onMiniPlayer={
              androidHost
                ? undefined
                : () =>
                    void showMiniPlayer().catch((err) =>
                      setError(
                        formatInvokeError(
                          err,
                          "Could not open the mini player",
                        ),
                      ),
                    )
            }
            onToggleEqPanel={() => void handleToggleEqPanel()}
            onVolumeChange={(value) => void handleVolume(value)}
            onToggleDevice={handleToggleDevice}
            onRefreshOutputDevices={() =>
              listOutputDevices().then(setOutputDevices).catch(console.error)
            }
            waveformEnabled={waveformSeekEnabled}
          />

          <MobileTabBar
            active={mobileTab}
            onHome={goHome}
            onSearch={openMainSearch}
            onLibrary={goLibrary}
            librarySyncLabel={
              isScanningFolder
                ? folderScanIsSync
                  ? "Syncing"
                  : "Importing"
                : null
            }
          />

          {mobilePlayerOpen && currentTrack && (
            <MobileNowPlaying
              key={mobilePlayerKey}
              track={currentTrack}
              isPlaying={playbackState.is_playing}
              isBuffering={playbackState.is_buffering ?? false}
              isFavorite={favoritePaths.has(currentTrack.path)}
              onToggleFavorite={() => handleToggleFavorite(currentTrack.path)}
              displayPosition={displayPosition}
              displayDuration={displayDuration}
              onSeekChange={setSeekValue}
              onSeekCommit={handleSeek}
              playbackMode={playbackMode}
              canSkip={canSkip}
              onPlayPause={handlePlayPause}
              onPrevious={handlePrevious}
              onNext={handleNext}
              onToggleShuffle={handleToggleShuffle}
              onReshuffleMashup={reshuffleMashup}
              onCycleRepeat={handleCycleRepeat}
              sleepTimer={playbackState.sleep_timer}
              onSetSleepTimer={(request) => void handleSetSleepTimer(request)}
              speed={playbackState.speed}
              onSpeedChange={(speed) => void handleSetSpeed(speed)}
              closing={mobilePlayerClosing}
              onClose={handleCloseMobilePlayer}
              onDragClose={handleDragCloseMobilePlayer}
              onOpenArtist={(name) => {
                armDragDismissGhostClickGuard();
                forceCloseMobilePlayer();
                openArtistOf(currentTrack ?? null, name);
              }}
              onOpenAlbum={(name, albumArtist) => {
                armDragDismissGhostClickGuard();
                forceCloseMobilePlayer();
                openAlbumOf(currentTrack ?? null, name, albumArtist);
              }}
              volumeValue={volumeValue}
              onVolumeChange={handleVolume}
              hideVolume={androidHost}
              eqSettings={eqSettings}
              onEqEnabledChange={handleEqEnabled}
              onEqBandChange={handleEqBandChange}
              onEqBandsChange={handleEqBandsChange}
              onEqPreset={handleEqPreset}
              onEqReset={handleEqReset}
              view={mobilePlayerView}
              onViewChange={setMobilePlayerView}
              menuOpen={mobilePlayerMenuOpen}
              onMenuOpenChange={setMobilePlayerMenuOpen}
              queueTracks={queueData.tracks}
              queueCurrentIndex={queueData.current_index}
              onPlayFromQueue={handlePlayFromQueue}
              onRemoveFromQueue={handleRemoveFromQueue}
              onReorderQueue={handleMoveQueueTrack}
              onClearQueue={handleClearQueue}
              waveformEnabled={waveformSeekEnabled}
              devices={castDeviceList}
              castName={castDevice?.name ?? null}
              playingFrom={playbackState.playing_from ?? null}
            />
          )}

          {mobileSettingsOpen && (
            <MobileSettings
              closing={mobileSettingsClosing}
              onClose={handleCloseMobileSettings}
              playlists={playlists}
              isScanningFolder={isScanningFolder}
              onCreatePlaylist={openCreatePlaylistDialog}
              onImportPlaylist={handleImportPlaylist}
              onRenamePlaylist={openRenamePlaylistDialog}
              onDeletePlaylist={handleDeletePlaylist}
              onExportPlaylist={handleExportPlaylistById}
              onSyncPlaylist={handleSyncPlaylistFolder}
              onAddMediaSource={handleAddMediaSource}
              onAddExtraMediaSource={handleAddExtraMediaSource}
              onRemoveMediaSource={handleRemoveMediaSource}
              onExportLyrics={handleExportLyrics}
              onImportLyrics={handleImportLyrics}
              autoLyricsDownload={autoLyricsDownload}
              organizerEnabled={organizerEnabled}
              onOrganizerChange={(enabled) =>
                void handleOrganizerChange(enabled)
              }
              onAutoLyricsDownloadChange={(enabled) =>
                void handleAutoLyricsDownloadChange(enabled)
              }
              waveformSeekEnabled={waveformSeekEnabled}
              onWaveformSeekChange={(enabled) =>
                void handleWaveformSeekChange(enabled)
              }
              themeMode={themeMode}
              onThemeModeChange={(mode) => void handleThemeModeChange(mode)}
              glassEffectsEnabled={glassEffectsEnabled}
              onGlassEffectsChange={(enabled) =>
                void handleGlassEffectsChange(enabled)
              }
              animationsEnabled={animationsEnabled}
              onAnimationsChange={(enabled) =>
                void handleAnimationsChange(enabled)
              }
              reduceMotionEnabled={reduceMotionEnabled}
              onReduceMotionChange={(enabled) =>
                void handleReduceMotionChange(enabled)
              }
              eqSettings={eqSettings}
              onEqEnabledChange={handleEqEnabled}
              onEqBandChange={handleEqBandChange}
              onEqPreset={handleEqPreset}
              onEqReset={handleEqReset}
              crossfadeDuration={crossfadeDuration}
              onCrossfadeChange={handleCrossfadeChange}
              gaplessEnabled={gaplessEnabled}
              onGaplessChange={(enabled) => void handleGaplessChange(enabled)}
              volumeNormalizationEnabled={volumeNormalizationEnabled}
              onVolumeNormalizationChange={(enabled) =>
                void handleVolumeNormalizationChange(enabled)
              }
              songCouplingEnabled={songCoupling.enabled}
              onSongCouplingChange={(enabled) =>
                void handleSongCouplingChange(enabled)
              }
              playlistMashingEnabled={playlistMashingEnabled}
              onPlaylistMashingChange={(enabled) =>
                void handlePlaylistMashingChange(enabled)
              }
              sourceSettings={sourceSettings}
              onSourceSettingsChange={handleSourceSettingsChange}
              currentOutputDevice={playbackState.output_device_name}
              onSelectOutputDevice={handleSelectOutputDeviceSettings}
              onResetApp={handleResetApp}
              update={appUpdate}
              onlinePlayUpdates={onlinePlayUpdates}
              wavePeers={wavePeers.peers}
              onOpenWaveDevices={() => {
                handleCloseMobileSettings();
                goDevices();
              }}
            />
          )}

          {showEqPanel && eqAnchor && (
            <EqPanel
              anchor={eqAnchor}
              onClose={() => {
                setShowEqPanel(false);
                setEqAnchor(null);
              }}
              settings={eqSettings}
              onEnabledChange={handleEqEnabled}
              onPresetSelect={(presetId) => void handleEqPreset(presetId)}
              onReset={handleEqReset}
              onBandChange={handleEqBandChange}
              crossfadeDuration={crossfadeDuration}
              onCrossfadeChange={handleCrossfadeChange}
              gaplessEnabled={gaplessEnabled}
              onGaplessChange={(enabled) => void handleGaplessChange(enabled)}
              sleepTimer={playbackState.sleep_timer}
              onSleepTimerChange={(request) =>
                void handleSetSleepTimer(request)
              }
              speed={playbackState.speed}
              onSpeedChange={(speed) => void handleSetSpeed(speed)}
            />
          )}

          {onboarding && (
            <Onboarding
              animate={animationsEnabled && !reduceMotionEnabled}
              askForMusic={(libraryPlaylist?.track_count ?? 0) === 0}
              onPickMusic={() =>
                void handleAddMediaSource({ showProgress: true })
              }
              progress={importProgress}
              error={error}
              onLeaveImport={closeImportProgress}
              onFinish={(outside) => {
                chooseSourcing(outside);
                // The folder question was part of it.
                if (androidHost) void skipFolderSetup();
              }}
              onDone={() => setOnboarding(false)}
            />
          )}

          {showFolderSetup &&
            androidHost &&
            !onboarding &&
            sourceSettings.sourcing_chosen && (
              <div className="modal-backdrop" onClick={() => {}}>
                <div
                  className="modal-dialog"
                  onClick={(e) => e.stopPropagation()}
                >
                  <h2>Welcome to Wave</h2>
                  <p className="modal-desc">
                    Select a folder containing your music to get started. Wave
                    indexes the files in place (no copies) and lists them in
                    your Library.
                  </p>
                  <div className="modal-actions">
                    <button
                      className="btn-ghost"
                      onClick={() => void skipFolderSetup()}
                      type="button"
                    >
                      Skip for now
                    </button>
                    <button
                      className="btn-primary"
                      onClick={() =>
                        void handleAddFolderAndroid({ showProgress: true })
                      }
                      type="button"
                    >
                      <BiFolderOpen /> Select Media Source
                    </button>
                  </div>
                </div>
              </div>
            )}

          {importProgress && !onboarding && (
            <ImportProgressDialog
              progress={importProgress}
              onClose={closeImportProgress}
            />
          )}

          <StatusToasts
            showExitToast={showExitToast}
            crashReport={crashReport}
            onDismissCrashReport={() => {
              void clearAndroidCrashReport().catch(() => {});
              setCrashReport(null);
            }}
            error={error}
            onDismissError={() => setError(null)}
            lyricsFetchPath={lyricsFetchPath}
            onCancelLyricsFetch={cancelLyricsFetch}
            isLoading={isLoading}
          />
          <UpdateToast update={appUpdate} />
          <OnlinePlayUpdateToast updates={onlinePlayUpdates} />
          <PeerPrompts
            prompt={wavePeers.current}
            onSettled={wavePeers.settle}
            onChoose={(peer, answering) =>
              void chooseWaveShare(peer, answering)
            }
            setError={setError}
          />
          {waveShareTarget && (
            <AddFromLibraryDialog
              mode="share"
              targetPlaylistId=""
              targetName={waveShareTarget.peer.name}
              libraryPlaylistId={libraryPlaylist?.id ?? null}
              playlists={playlists}
              existingPaths={NO_PATHS}
              initialPaths={waveShareTarget.initial}
              adding={waveShareBusy}
              onClose={() => setWaveShareTarget(null)}
              onPickFile={() => {}}
              onAdd={(paths) => void shareWithWave(paths)}
            />
          )}
          {dropActive && (
            <div className="drop-overlay" aria-hidden>
              <div className="drop-overlay-card">
                <strong>Drop to play</strong>
                <span>Songs start playing. A folder becomes a playlist.</span>
              </div>
            </div>
          )}
        </div>
      </SongCouplingContext.Provider>
    </RemoteStatusContext.Provider>
  );
}

export default App;
