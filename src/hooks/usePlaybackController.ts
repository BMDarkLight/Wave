/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
  addToQueue,
  clearQueue,
  getPlaybackMode,
  getPlaybackState,
  getQueueTracks,
  moveQueueTrack,
  pauseTrack,
  playNext,
  playPrevious,
  playTrack,
  playTrackFromQueue,
  playTrackFromSpecificPlaylist,
  queueInsertNext,
  removeFromQueue,
  resumeTrack,
  seekTrack,
  setPlayerVolume,
  setRepeat,
  setShuffle,
  setPlaybackSpeed,
  setSleepTimer,
  stopTrack,
  toggleFavorite,
  updateMediaPosition,
  type PlaybackMode,
  type PlaybackState,
  type PlaylistInfo,
  type QueueTrackState,
  type SleepRequest,
  type Track,
} from "../utils/player";
import { formatInvokeError } from "../utils/errors";
import { emptyPlaybackState } from "../utils/track";
import { useOutputDelay } from "../utils/audioSync";
import { endSeekGesture, isSeeking } from "../utils/seekGesture";
import type { ContextMenuAnchor } from "../components/ContextMenu";
import type { SortDirection } from "../components/LibraryTrackList";

/** Playback transport (play/pause/seek/volume/shuffle/repeat), the in-memory
 * playback queue, and favorites. Owns `currentTrack` and the derived
 * position/duration values other panels (lyrics, player bar) read. */
export function usePlaybackController({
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
  closeTrackMenu,
  setAddToPlaylistTrack,
  onNoTrackFallback,
}: {
  androidHost: boolean;
  androidHostRef: { current: boolean };
  playlist: Track[];
  playlists: PlaylistInfo[];
  sortedPlaylist: Track[];
  sortDirection: SortDirection;
  selectedPlaylistId: string | null;
  loadPlaylists: () => Promise<PlaylistInfo[]>;
  loadPlaylistTracks: (playlistId: string) => Promise<boolean>;
  favoritePaths: Set<string>;
  setFavoritePaths: (
    updater: Set<string> | ((prev: Set<string>) => Set<string>),
  ) => void;
  setError: (message: string | null) => void;
  closeTrackMenu: () => void;
  setAddToPlaylistTrack: (path: string | null) => void;
  onNoTrackFallback: () => void;
}) {
  const [playbackState, setPlaybackState] =
    useState<PlaybackState>(emptyPlaybackState);
  const [seekValue, setSeekValue] = useState(0);
  const [volumeValue, setVolumeValue] = useState(0.8);
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>({
    repeat: "off",
    shuffle: false,
  });
  const [queueData, setQueueData] = useState<QueueTrackState>({
    tracks: [],
    current_index: null,
    is_shuffled: false,
    is_mashup: false,
  });
  const [showQueue, setShowQueue] = useState(false);
  const [queueMenuIndex, setQueueMenuIndex] = useState<number | null>(null);
  const [queueMenuAnchor, setQueueMenuAnchor] =
    useState<ContextMenuAnchor | null>(null);

  // Android uses system volume — keep Wave at 100% always.
  useEffect(() => {
    if (!androidHost) return;
    setVolumeValue(1);
    void setPlayerVolume(1);
  }, [androidHost]);

  const currentTrack = useMemo(() => {
    if (!playbackState.current_path) return null;
    const fromQueue = queueData.tracks.find(
      (track) => track.path === playbackState.current_path,
    );
    if (fromQueue) return fromQueue;
    const fromPlaylist = playlist.find(
      (track) => track.path === playbackState.current_path,
    );
    return fromPlaylist ?? null;
  }, [playbackState.current_path, queueData.tracks, playlist]);

  const hasActiveQueue = queueData.tracks.length > 0;
  const canSkip = hasActiveQueue || playlist.length > 0;
  const displayDuration =
    playbackState.duration_seconds ?? currentTrack?.duration_seconds ?? 0;
  const delayMs = useOutputDelay(playbackState.output_device_name);
  const position = Math.min(seekValue, displayDuration || seekValue);
  const displayPosition =
    playbackState.is_playing && !playbackState.cast_device && !isSeeking()
      ? Math.max(0, position - (delayMs * (playbackState.speed || 1)) / 1000)
      : position;

  // Answers to playback polls can come back out of order when the backend is
  // busy, and one sent before a seek still carries the old position. Either
  // used to drag the seek bar back until the next poll. `pollSeq` numbers the
  // requests, `appliedSeq` is the newest one shown, and `seekEpoch` counts
  // seeks so a position read before the latest one is dropped.
  const pollSeqRef = useRef(0);
  const appliedSeqRef = useRef(0);
  const seekEpochRef = useRef(0);
  const pollsInFlightRef = useRef(0);

  const updatePlaybackState = async () => {
    const seq = ++pollSeqRef.current;
    const seekEpoch = seekEpochRef.current;
    pollsInFlightRef.current += 1;
    let state: PlaybackState;
    try {
      state = await getPlaybackState();
    } finally {
      pollsInFlightRef.current -= 1;
    }
    if (seq < appliedSeqRef.current) return;
    appliedSeqRef.current = seq;
    const positionIsCurrent = seekEpoch === seekEpochRef.current;
    const next = { ...emptyPlaybackState, ...state };
    setPlaybackState((last) =>
      last.position_seconds === next.position_seconds &&
      JSON.stringify(last) === JSON.stringify(next)
        ? last
        : next,
    );
    if (androidHostRef.current) {
      if ((state.volume ?? 1) !== 1) {
        void setPlayerVolume(1);
      }
      setVolumeValue(1);
    } else {
      setVolumeValue(state.volume ?? 0.8);
    }
    if (positionIsCurrent && !isSeeking()) {
      setSeekValue(state.position_seconds ?? 0);
    }
    // Keep the OS media controls position in sync during playback and pause.
    // Never clear the session just because a poll saw no path — that tears down
    // the live notification / FGS and causes flicker + empty "wave" cards during
    // startup and folder sync. Backend stop/auto-advance already call clear.
    if (state.current_path && positionIsCurrent) {
      updateMediaPosition(state.position_seconds, state.is_playing).catch(
        console.error,
      );
    }
  };

  /** The timer's poll. It waits its turn rather than piling up requests
   * behind a busy backend. */
  const pollPlaybackState = async () => {
    if (pollsInFlightRef.current > 0) return;
    await updatePlaybackState();
  };

  const loadPlaybackMode = async () => {
    try {
      const mode = await getPlaybackMode();
      setPlaybackMode((last) =>
        last.shuffle === mode.shuffle && last.repeat === mode.repeat
          ? last
          : mode,
      );
    } catch {
      /* ignore */
    }
  };

  const loadQueueTracks = async () => {
    const data = await getQueueTracks();
    setQueueData(data);
  };

  const handlePlayTrack = async (sortedIndex: number) => {
    try {
      setError(null);
      if (!selectedPlaylistId) return;
      const sortedPaths = sortedPlaylist.map((t) => t.path);
      await playTrackFromSpecificPlaylist(
        selectedPlaylistId,
        sortedIndex,
        sortDirection !== "none" ? sortedPaths : undefined,
      );
      await updatePlaybackState();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Could not start playback"));
    }
  };

  const handlePlayPause = async () => {
    try {
      setError(null);
      if (playbackState.is_playing) {
        await pauseTrack();
      } else if (playbackState.is_paused && playbackState.current_path) {
        // Resume whatever is loaded — do not gate on playlist membership
        // (materialized Android paths often differ from library URIs).
        await resumeTrack();
      } else if (playbackState.current_path) {
        try {
          await playTrack(playbackState.current_path);
        } catch {
          // File may be gone; fall through to queue / playlist / picker.
          if (hasActiveQueue && queueData.current_index != null) {
            await playTrackFromQueue(queueData.current_index);
          } else if (hasActiveQueue) {
            await playTrackFromQueue(0);
          } else if (playlist.length > 0 && selectedPlaylistId) {
            await playTrackFromSpecificPlaylist(selectedPlaylistId, 0);
          } else {
            onNoTrackFallback();
            return;
          }
        }
      } else if (hasActiveQueue && queueData.current_index != null) {
        await playTrackFromQueue(queueData.current_index);
      } else if (hasActiveQueue) {
        await playTrackFromQueue(0);
      } else if (playlist.length > 0 && selectedPlaylistId) {
        await playTrackFromSpecificPlaylist(selectedPlaylistId, 0);
      } else {
        // Absolutely nothing loaded — invite the user to add music.
        onNoTrackFallback();
        return;
      }
      await updatePlaybackState();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to control playback"));
    }
  };

  const handleStop = async () => {
    try {
      setError(null);
      await stopTrack();
      setSeekValue(0);
      await updatePlaybackState();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to stop track"));
    }
  };

  const handlePrevious = async () => {
    if (!canSkip) return;
    try {
      setError(null);
      const path = await playPrevious();
      // Only an empty queue falls back to the playlist on screen. At the
      // start of a queue the current track stays, as it does everywhere else.
      if (
        !path &&
        !hasActiveQueue &&
        selectedPlaylistId &&
        sortedPlaylist.length > 0
      ) {
        const orderedPaths = sortedPlaylist.map((t) => t.path);
        const fromIndex = sortedPlaylist.findIndex(
          (track) => track.path === playbackState.current_path,
        );
        const prevIndex =
          fromIndex > 0
            ? fromIndex - 1
            : fromIndex === 0
              ? sortedPlaylist.length - 1
              : Math.max(0, sortedPlaylist.length - 1);
        await playTrackFromSpecificPlaylist(
          selectedPlaylistId,
          prevIndex,
          sortDirection !== "none" ? orderedPaths : undefined,
        );
      }
      await updatePlaybackState();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to go to previous track"));
    }
  };

  const handleNext = async () => {
    if (!canSkip) return;
    try {
      setError(null);
      const path = await playNext();
      // The end of a queue is the end, not a cue to start whatever playlist
      // happens to be on screen.
      if (
        !path &&
        !hasActiveQueue &&
        selectedPlaylistId &&
        sortedPlaylist.length > 0
      ) {
        const orderedPaths = sortedPlaylist.map((t) => t.path);
        const fromIndex = sortedPlaylist.findIndex(
          (track) => track.path === playbackState.current_path,
        );
        const nextIndex =
          fromIndex >= 0 ? (fromIndex + 1) % sortedPlaylist.length : 0;
        await playTrackFromSpecificPlaylist(
          selectedPlaylistId,
          nextIndex,
          sortDirection !== "none" ? orderedPaths : undefined,
        );
      }
      await updatePlaybackState();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to go to next track"));
    }
  };

  const handleSeek = async (value: number) => {
    seekEpochRef.current += 1;
    try {
      setSeekValue(value);
      if (playbackState.current_path) {
        await seekTrack(value);
        await updatePlaybackState();
      }
    } catch (err) {
      setError(formatInvokeError(err, "Failed to seek track"));
    } finally {
      endSeekGesture();
    }
  };

  const handlePlayPauseRef = useRef(handlePlayPause);
  const handleSeekRef = useRef(handleSeek);
  const mediaKeysRef = useRef({ position: 0, duration: 0, hasTrack: false });
  handlePlayPauseRef.current = handlePlayPause;
  handleSeekRef.current = handleSeek;
  mediaKeysRef.current = {
    position,
    duration: displayDuration,
    hasTrack: Boolean(playbackState.current_path),
  };

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target.isContentEditable
      );
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditableTarget(event.target)
      )
        return;

      if (event.code === "Space" || event.key === " ") {
        event.preventDefault();
        void handlePlayPauseRef.current();
        return;
      }

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const { position, duration, hasTrack } = mediaKeysRef.current;
        if (!hasTrack) return;
        event.preventDefault();
        const delta = event.key === "ArrowLeft" ? -5 : 5;
        const next = Math.max(0, position + delta);
        void handleSeekRef.current(
          duration > 0 ? Math.min(duration, next) : next,
        );
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleVolume = async (value: number) => {
    if (androidHostRef.current) {
      value = 1;
    }
    try {
      setVolumeValue(value);
      await setPlayerVolume(value);
      await updatePlaybackState();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to set volume"));
    }
  };

  const handleToggleFavorite = async (path: string) => {
    // Optimistic update: flip the heart immediately so the UI feels instant.
    const wasFavorited = favoritePaths.has(path);
    setFavoritePaths((prev) => {
      const next = new Set(prev);
      if (wasFavorited) next.delete(path);
      else next.add(path);
      return next;
    });
    try {
      setError(null);
      await toggleFavorite(path);
      // Refresh playlist counts in the background (don't block the heart UI).
      loadPlaylists().catch(() => {});
      // If viewing the Favorites playlist, refresh its tracks so it stays accurate.
      const favPlaylist = playlists.find((p) => p.name === "Favorites");
      if (favPlaylist && selectedPlaylistId === favPlaylist.id) {
        await loadPlaylistTracks(favPlaylist.id);
      }
    } catch (err) {
      // Revert on failure.
      setFavoritePaths((prev) => {
        const next = new Set(prev);
        if (wasFavorited) next.add(path);
        else next.delete(path);
        return next;
      });
      setError(formatInvokeError(err, "Failed to toggle favorite"));
    }
  };

  const handlePlayNext = async (path: string) => {
    try {
      setError(null);
      await queueInsertNext(path);
      closeTrackMenu();
      if (!playbackState.current_path && !playbackState.is_paused) {
        const data = await getQueueTracks();
        const idx = data.tracks.findIndex((track) => track.path === path);
        if (idx >= 0) {
          await playTrackFromQueue(idx);
          await updatePlaybackState();
        }
      }
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to add track to play next"));
    }
  };

  const handleAddToQueue = async (path: string) => {
    try {
      setError(null);
      await addToQueue(path);
      closeTrackMenu();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to add track to queue"));
    }
  };

  const handleRemoveFromQueue = async (index: number) => {
    try {
      setError(null);
      await removeFromQueue(index);
      // Removing the playing track moves playback on to the next one.
      await updatePlaybackState();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to remove from queue"));
    }
  };

  const handleMoveQueueTrack = async (from: number, to: number) => {
    if (to < 0 || to >= queueData.tracks.length) return;
    try {
      setError(null);
      setQueueMenuIndex(null);
      setQueueMenuAnchor(null);
      await moveQueueTrack(from, to);
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to reorder queue"));
    }
  };

  const closeQueueContextMenu = () => {
    setQueueMenuIndex(null);
    setQueueMenuAnchor(null);
  };

  const openQueueContextMenu = (index: number, anchor: ContextMenuAnchor) => {
    closeTrackMenu();
    setAddToPlaylistTrack(null);
    setQueueMenuIndex(index);
    setQueueMenuAnchor(anchor);
  };

  const handleClearQueue = async () => {
    try {
      setError(null);
      await clearQueue();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to clear queue"));
    }
  };

  const handleToggleShuffle = async () => {
    try {
      const next = !playbackMode.shuffle;
      await setShuffle(next);
      await loadPlaybackMode();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to toggle shuffle"));
    }
  };

  const handleCycleRepeat = async () => {
    try {
      const next =
        playbackMode.repeat === "off"
          ? "all"
          : playbackMode.repeat === "all"
            ? "one"
            : "off";
      await setRepeat(next);
      await loadPlaybackMode();
    } catch (err) {
      setError(formatInvokeError(err, "Failed to change repeat mode"));
    }
  };

  const handleSetSleepTimer = async (request: SleepRequest) => {
    try {
      const sleepTimer = await setSleepTimer(request);
      setPlaybackState((state) => ({ ...state, sleep_timer: sleepTimer }));
    } catch (err) {
      setError(formatInvokeError(err, "Failed to set the sleep timer"));
    }
  };

  const handleSetSpeed = async (speed: number) => {
    try {
      const applied = await setPlaybackSpeed(speed);
      setPlaybackState((state) => ({ ...state, speed: applied }));
    } catch (err) {
      setError(formatInvokeError(err, "Failed to change the playback speed"));
    }
  };

  const handlePlayFromQueue = async (index: number) => {
    try {
      setError(null);
      await playTrackFromQueue(index);
      await updatePlaybackState();
      await loadQueueTracks();
    } catch (err) {
      setError(formatInvokeError(err, "Could not start playback"));
    }
  };

  return {
    playbackState,
    setPlaybackState,
    seekValue,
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
    hasActiveQueue,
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
  };
}
