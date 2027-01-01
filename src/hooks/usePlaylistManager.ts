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
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  clearPlaylistById,
  deletePlaylist,
  exportPlaylist,
  getFileName,
  getPlaylistTracksById,
  importPlaylist,
  listPlaylists,
  openPlaylistDialog,
  savePlaylistDialog,
  selectAudioFolder,
  selectMediaFolder,
  type PlaylistInfo,
  type Track,
} from "../utils/player";
import { formatInvokeError } from "../utils/errors";
import { LIBRARY_PLAYLIST_NAME, isLibraryPlaylistName } from "../utils/track";
import type { MainView } from "../components/Sidebar";
import type { PlaylistDialogState } from "../components/dialogs/CreatePlaylistDialog";

export type BrowsePage =
  | { kind: "artist"; name: string }
  | { kind: "album"; name: string; albumArtist: string | null }
  /** An artist or album page fetched from an online catalog. */
  | { kind: "online-artist"; provider: string; id: string; name: string }
  | { kind: "online-album"; provider: string; id: string; name: string };

/** Album and artist pages kept for back; older ones fall off the bottom. */
const MAX_BROWSE_DEPTH = 50;

const samePage = (a: BrowsePage, b: BrowsePage) => {
  if (a.kind === "online-artist" || a.kind === "online-album") {
    return (
      a.kind === b.kind &&
      "id" in b &&
      a.provider === b.provider &&
      a.id === b.id
    );
  }
  return (
    a.kind === b.kind &&
    a.name === b.name &&
    (a.kind !== "album" ||
      b.kind !== "album" ||
      a.albumArtist === b.albumArtist)
  );
};

/** Playlist CRUD (create/rename/delete/clear/export/import), the create/rename
 * dialog, and the album/artist browse stack. Navigation-level orchestration
 * (select-playlist, go-home, etc.) that also touches search/mobile-nav/media
 * import state stays in App.tsx. */
export function usePlaylistManager({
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
}: {
  playlists: PlaylistInfo[];
  setPlaylists: Dispatch<SetStateAction<PlaylistInfo[]>>;
  selectedPlaylistId: string | null;
  androidHost: boolean;
  setError: (message: string | null) => void;
  setPlaylist: Dispatch<SetStateAction<Track[]>>;
  setIsLoadingPlaylist: (loading: boolean) => void;
  setIsLoading: (loading: boolean) => void;
  loadFavoritePaths: () => Promise<void>;
  setMobileNavOpen: (open: boolean) => void;
  setMainView: (view: MainView) => void;
  setActivePlaylistId: (id: string | null) => void;
  selectedPlaylistIdRef: { current: string | null };
}) {
  // Album / artist browse stack (artist → album nests correctly for back)
  const [browseStack, setBrowseStack] = useState<
    (BrowsePage & { returnQuery?: string })[]
  >([]);
  const browseTop = browseStack[browseStack.length - 1] ?? null;
  const viewingAlbum =
    browseTop?.kind === "album"
      ? { name: browseTop.name, albumArtist: browseTop.albumArtist }
      : null;
  const viewingArtist = browseTop?.kind === "artist" ? browseTop.name : null;
  const viewingOnline =
    browseTop?.kind === "online-artist" || browseTop?.kind === "online-album"
      ? browseTop
      : null;

  // Each album or artist opened goes on top of the stack, so back walks
  // through them in reverse however deep they were stacked. The tabs and
  // the Library rows clear the stack first, so those start fresh.
  const pushBrowsePage = (page: BrowsePage & { returnQuery?: string }) => {
    setBrowseStack((stack) => {
      const top = stack[stack.length - 1];
      if (top && !page.returnQuery && samePage(top, page)) return stack;
      return [...stack, page].slice(-MAX_BROWSE_DEPTH);
    });
  };
  const openArtistPage = (name: string) => {
    pushBrowsePage({ kind: "artist", name });
  };
  const openAlbumPage = (name: string, albumArtist: string | null) => {
    pushBrowsePage({ kind: "album", name, albumArtist });
  };
  const openOnlineArtist = (provider: string, id: string, name: string) => {
    pushBrowsePage({ kind: "online-artist", provider, id, name });
  };
  const openOnlineAlbum = (provider: string, id: string, name: string) => {
    pushBrowsePage({ kind: "online-album", provider, id, name });
  };
  /** Swap the page on top, for when it was renamed while open. */
  const replaceBrowsePage = (page: BrowsePage) => {
    setBrowseStack((stack) => [
      ...stack.slice(0, -1),
      { ...page, returnQuery: stack[stack.length - 1]?.returnQuery },
    ]);
  };
  const browseBack = () => {
    setBrowseStack((stack) => stack.slice(0, -1));
  };
  const clearBrowse = () => {
    setBrowseStack([]);
  };

  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [deletePlaylistConfirm, setDeletePlaylistConfirm] = useState<{
    device: boolean;
    id: string;
    name: string;
  } | null>(null);

  const [playlistDialog, setPlaylistDialog] =
    useState<PlaylistDialogState | null>(null);
  const [playlistNameInput, setPlaylistNameInput] = useState("");
  const [playlistSyncFolder, setPlaylistSyncFolderInput] = useState<
    string | null
  >(null);
  const [playlistDialogError, setPlaylistDialogError] = useState<string | null>(
    null,
  );
  const playlistNameInputRef = useRef<HTMLInputElement>(null);
  const playlistLoadSeqRef = useRef(0);

  const selectedPlaylist =
    playlists.find((p) => p.id === selectedPlaylistId) ?? null;

  const sortedPlaylists = useMemo(() => {
    const priority = [LIBRARY_PLAYLIST_NAME, "Favorites"];
    return [...playlists].sort((a, b) => {
      const ai = priority.indexOf(a.name);
      const bi = priority.indexOf(b.name);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    });
  }, [playlists]);

  const libraryPlaylist = useMemo(
    () => playlists.find((p) => isLibraryPlaylistName(p.name)) ?? null,
    [playlists],
  );
  const favoritesPlaylist = useMemo(
    () => playlists.find((p) => p.name === "Favorites") ?? null,
    [playlists],
  );
  const userPlaylists = useMemo(
    () =>
      sortedPlaylists.filter(
        (p) => !isLibraryPlaylistName(p.name) && p.name !== "Favorites",
      ),
    [sortedPlaylists],
  );

  const loadPlaylists = async () => {
    const list = await listPlaylists();
    setPlaylists(list);
    return list;
  };

  const loadPlaylistTracks = async (playlistId: string) => {
    const seq = ++playlistLoadSeqRef.current;
    const tracks = await getPlaylistTracksById(playlistId);
    // Ignore stale responses from a prior playlist selection.
    if (
      seq !== playlistLoadSeqRef.current ||
      selectedPlaylistIdRef.current !== playlistId
    ) {
      return false;
    }
    setPlaylist(tracks);
    await loadFavoritePaths();
    return true;
  };

  // Resolve the default playlist ID from the playlists list.
  const getDefaultPlaylistId = (list: PlaylistInfo[]): string | null => {
    return (
      (list.find((p) => isLibraryPlaylistName(p.name)) ?? list[0])?.id ?? null
    );
  };

  const handleClearPlaylist = async () => {
    if (selectedPlaylist?.sync_folder) {
      setError("Synced playlists cannot be cleared.");
      return;
    }
    setShowClearConfirm(true);
  };

  const confirmClearPlaylist = async () => {
    try {
      setError(null);
      setIsLoading(true);
      setShowClearConfirm(false);
      if (!selectedPlaylistId) return;
      await clearPlaylistById(selectedPlaylistId);
      await loadPlaylistTracks(selectedPlaylistId);
      await loadPlaylists();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to clear playlist"));
    } finally {
      setIsLoading(false);
    }
  };

  const openCreatePlaylistDialog = () => {
    setMobileNavOpen(false);
    setPlaylistNameInput("");
    setPlaylistSyncFolderInput(null);
    setPlaylistDialogError(null);
    setPlaylistDialog({ mode: "create" });
  };

  const openCreatePlaylistWithSongs = (paths: string[]) => {
    setMobileNavOpen(false);
    setPlaylistNameInput("");
    setPlaylistSyncFolderInput(null);
    setPlaylistDialogError(null);
    setPlaylistDialog({ mode: "create", seedPaths: paths });
  };

  const openRenamePlaylistDialog = (
    playlistId: string,
    currentName: string,
  ) => {
    setMobileNavOpen(false);
    setPlaylistNameInput(currentName);
    setPlaylistSyncFolderInput(null);
    setPlaylistDialogError(null);
    setPlaylistDialog({ mode: "rename", playlistId, currentName });
  };

  const closePlaylistDialog = () => {
    setPlaylistDialog(null);
    setPlaylistSyncFolderInput(null);
    setPlaylistDialogError(null);
  };

  const pickPlaylistSyncFolder = async () => {
    try {
      if (androidHost) {
        const result = await selectMediaFolder();
        if (!result) return;
        setPlaylistSyncFolderInput(result.uri);
        if (!playlistNameInput.trim()) {
          setPlaylistNameInput(result.displayName || getFileName(result.uri));
        }
        return;
      }
      const directory = await selectAudioFolder();
      if (!directory) return;
      setPlaylistSyncFolderInput(directory);
      if (!playlistNameInput.trim()) {
        setPlaylistNameInput(getFileName(directory));
      }
    } catch (err) {
      setPlaylistDialogError(formatInvokeError(err, "Failed to select folder"));
    }
  };

  const handleDeletePlaylist = async (id: string) => {
    const playlistInfo = playlists.find((p) => p.id === id);
    setDeletePlaylistConfirm({
      id,
      device: !!playlistInfo?.peer_source_id,
      name: playlistInfo?.name ?? "Unknown",
    });
  };

  const confirmDeletePlaylist = async () => {
    if (!deletePlaylistConfirm) return;
    const { id } = deletePlaylistConfirm;
    setDeletePlaylistConfirm(null);
    try {
      setError(null);
      await deletePlaylist(id);
      const list = await loadPlaylists();
      if (selectedPlaylistId === id) {
        const defaultId = getDefaultPlaylistId(list);
        if (defaultId) {
          setActivePlaylistId(defaultId);
          setPlaylist([]);
          setIsLoadingPlaylist(true);
          try {
            await loadPlaylistTracks(defaultId);
          } finally {
            if (selectedPlaylistIdRef.current === defaultId) {
              setIsLoadingPlaylist(false);
            }
          }
        }
      }
    } catch (err) {
      setError(formatInvokeError(err, "Failed to delete playlist"));
    }
  };

  const handleExportPlaylistById = async (
    playlistId: string,
    playlistName: string,
  ) => {
    try {
      setError(null);
      const chosen = await savePlaylistDialog(playlistName);
      if (!chosen) return;
      const exportFormat = chosen.toLowerCase().endsWith(".json")
        ? "json"
        : "m3u";
      // Not every platform's save dialog adds the extension, and the backend
      // refuses a path without one.
      const path = chosen.toLowerCase().endsWith(`.${exportFormat}`)
        ? chosen
        : `${chosen}.${exportFormat}`;
      await exportPlaylist(playlistId, path, exportFormat);
    } catch (err) {
      setError(formatInvokeError(err, `Failed to export "${playlistName}"`));
    }
  };

  const handleImportPlaylist = async () => {
    try {
      setError(null);
      const path = await openPlaylistDialog();
      if (!path) return;
      const result = await importPlaylist(path);
      await loadPlaylists();
      setActivePlaylistId(result.playlist_id);
      setMainView("playlist");
      await loadPlaylistTracks(result.playlist_id);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to import playlist"));
    }
  };

  return {
    browseStack,
    pushBrowsePage,
    viewingAlbum,
    viewingArtist,
    viewingOnline,
    openArtistPage,
    openAlbumPage,
    openOnlineArtist,
    openOnlineAlbum,
    replaceBrowsePage,
    browseBack,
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
    sortedPlaylists,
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
  };
}
