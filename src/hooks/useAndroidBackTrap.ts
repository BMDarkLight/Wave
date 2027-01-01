/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { exitApp } from "../utils/player";
import {
  closeTopBackLayer,
  openBackLayers,
  useBackLayersVersion,
} from "../utils/backLayers";

type OverlaySnapshot = {
  showFolderSetup: boolean;
  showImportProgress: boolean;
  menuTrackPath: string | null;
  queueMenuIndex: number | null;
  showAddTrackMenu: boolean;
  showEqPanel: boolean;
  mobilePlayerMenuOpen: boolean;
  playlistDialog: unknown;
  showClearConfirm: boolean;
  showAddFromLibrary: boolean;
  deletePlaylistConfirm: unknown;
  addToPlaylistTrack: string | null;
  mobilePlayerSubView: boolean;
  rightPanelOpen: boolean;
  mobilePlayerOpen: boolean;
  mobileSettingsOpen: boolean;
  mobileNavOpen: boolean;
  mainSearchOpen: boolean;
  browseDepth: number;
  /** 2 on a list opened from the Library tab, 1 on the tab, else 0. */
  libraryDepth: number;
};

/** Android hardware back-button trap: maintains a synthetic browser-history
 * stack matching the number of open overlay "layers" so hardware back closes
 * the topmost one (context menus first, then sheets/dialogs, then Now
 * Playing subviews, then panels, then nav/search/browse), and shows a
 * double-back-to-exit toast once nothing is left to close. */
export function useAndroidBackTrap({
  androidHost,
  androidHostRef,
  showFolderSetup,
  skipFolderSetup,
  showImportProgress,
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
  browseStackLength,
  browseBack,
  libraryDepth,
  goLibrary,
  goHome,
}: {
  androidHost: boolean;
  androidHostRef: { current: boolean };
  showFolderSetup: boolean;
  skipFolderSetup: () => void | Promise<void>;
  /** The import progress dialog; back hides it and the import goes on. */
  showImportProgress: boolean;
  closeImportProgress: () => void;
  menuTrackPath: string | null;
  closeTrackContextMenu: () => void;
  queueMenuIndex: number | null;
  closeQueueContextMenu: () => void;
  showAddTrackMenu: boolean;
  setShowAddTrackMenu: (show: boolean) => void;
  setAddTrackMenuAnchor: (anchor: null) => void;
  showEqPanel: boolean;
  setShowEqPanel: (show: boolean) => void;
  setEqAnchor: (anchor: null) => void;
  mobilePlayerMenuOpen: boolean;
  setMobilePlayerMenuOpen: (open: boolean) => void;
  playlistDialog: unknown;
  closePlaylistDialog: () => void;
  showClearConfirm: boolean;
  setShowClearConfirm: (show: boolean) => void;
  showAddFromLibrary: boolean;
  closeAddFromLibrary: () => void;
  deletePlaylistConfirm: unknown;
  setDeletePlaylistConfirm: (v: null) => void;
  addToPlaylistTrack: string | null;
  setAddToPlaylistTrack: (v: string | null) => void;
  mobilePlayerView: string;
  setMobilePlayerView: (view: "cover") => void;
  rightPanelOpen: boolean;
  cancelCloseRightPanel: () => void;
  setShowQueue: (show: boolean) => void;
  setShowDeviceList: (show: boolean) => void;
  setLyricsPanelTrack: (track: null) => void;
  mobileSettingsOpen: boolean;
  mobileSettingsClosing: boolean;
  mobileSettingsClosingRef: { current: boolean };
  forceCloseMobileSettings: () => void;
  handleCloseMobileSettings: () => void;
  mobilePlayerOpen: boolean;
  mobilePlayerClosing: boolean;
  mobilePlayerClosingRef: { current: boolean };
  forceCloseMobilePlayer: () => void;
  handleCloseMobilePlayer: () => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (open: boolean) => void;
  mainSearchOpen: boolean;
  closeMainSearch: () => void;
  browseStackLength: number;
  browseBack: () => void;
  libraryDepth: number;
  goLibrary: () => void;
  goHome: () => void;
}) {
  const overlaySnapshotRef = useRef<OverlaySnapshot>({
    showFolderSetup,
    showImportProgress,
    menuTrackPath,
    queueMenuIndex,
    showAddTrackMenu,
    showEqPanel,
    mobilePlayerMenuOpen,
    playlistDialog,
    showClearConfirm,
    showAddFromLibrary,
    deletePlaylistConfirm,
    addToPlaylistTrack,
    mobilePlayerSubView:
      mobilePlayerOpen && !mobilePlayerClosing && mobilePlayerView !== "cover",
    rightPanelOpen,
    // Closing counts as dismissed so history can shrink during the exit anim.
    mobilePlayerOpen: mobilePlayerOpen && !mobilePlayerClosing,
    mobileSettingsOpen: mobileSettingsOpen && !mobileSettingsClosing,
    mobileNavOpen,
    mainSearchOpen,
    browseDepth: browseStackLength,
    libraryDepth,
  });
  overlaySnapshotRef.current = {
    showFolderSetup,
    showImportProgress,
    menuTrackPath,
    queueMenuIndex,
    showAddTrackMenu,
    showEqPanel,
    mobilePlayerMenuOpen,
    playlistDialog,
    showClearConfirm,
    showAddFromLibrary,
    deletePlaylistConfirm,
    addToPlaylistTrack,
    mobilePlayerSubView:
      mobilePlayerOpen && !mobilePlayerClosing && mobilePlayerView !== "cover",
    rightPanelOpen,
    mobilePlayerOpen: mobilePlayerOpen && !mobilePlayerClosing,
    mobileSettingsOpen: mobileSettingsOpen && !mobileSettingsClosing,
    mobileNavOpen,
    mainSearchOpen,
    browseDepth: browseStackLength,
    libraryDepth,
  };

  const countHistoryLayers = (
    s: OverlaySnapshot = overlaySnapshotRef.current,
  ) => {
    let layers = openBackLayers("popup") + openBackLayers("page");
    if (s.showFolderSetup) layers++;
    if (s.showImportProgress) layers++;
    if (s.menuTrackPath) layers++;
    if (s.queueMenuIndex != null) layers++;
    if (s.showAddTrackMenu) layers++;
    if (s.showEqPanel) layers++;
    if (s.playlistDialog) layers++;
    if (s.showClearConfirm) layers++;
    if (s.showAddFromLibrary) layers++;
    if (s.deletePlaylistConfirm) layers++;
    if (s.addToPlaylistTrack) layers++;
    if (s.mobilePlayerMenuOpen) layers++;
    if (s.mobilePlayerSubView) layers++;
    if (s.mobilePlayerOpen) layers++;
    if (s.mobileSettingsOpen) layers++;
    if (s.rightPanelOpen) layers++;
    if (s.mobileNavOpen) layers++;
    if (s.mainSearchOpen) layers++;
    layers += s.browseDepth;
    layers += s.libraryDepth;
    return layers;
  };

  const targetTrapDepth = () => {
    // The root guard is pushed from the very first layout effect, before the
    // async host-OS lookup resolves. Android's WebView finishes the Activity
    // as soon as it has no history to go back to, so waiting for `isAndroid()`
    // left a window where an early back press quit the app instead of showing
    // the exit gate. The extra entry is harmless on other platforms.
    // Chromium limits the session history. Refill the guard as deep stacks unwind.
    return Math.min(32, countHistoryLayers() + 1);
  };

  // Closes whichever overlay is "on top" — context menus first, then sheets /
  // dialogs, then NP subviews, then panels, then nav/search/browse.
  // Also clears the matching snapshot field immediately so a rapid second back
  // (before React re-renders) still sees the updated stack.
  const closeTopOverlay = (): boolean => {
    const s = overlaySnapshotRef.current;
    // Menus, cards and dialogs that keep their own state sit over everything.
    if (closeTopBackLayer("popup")) return true;
    if (s.showFolderSetup) {
      s.showFolderSetup = false;
      void skipFolderSetup();
      return true;
    }
    if (s.showImportProgress) {
      s.showImportProgress = false;
      closeImportProgress();
      return true;
    }
    if (s.menuTrackPath) {
      s.menuTrackPath = null;
      closeTrackContextMenu();
      return true;
    }
    if (s.queueMenuIndex != null) {
      s.queueMenuIndex = null;
      closeQueueContextMenu();
      return true;
    }
    if (s.showAddTrackMenu) {
      s.showAddTrackMenu = false;
      setShowAddTrackMenu(false);
      setAddTrackMenuAnchor(null);
      return true;
    }
    if (s.showEqPanel) {
      s.showEqPanel = false;
      setShowEqPanel(false);
      setEqAnchor(null);
      return true;
    }
    if (s.mobilePlayerMenuOpen) {
      s.mobilePlayerMenuOpen = false;
      setMobilePlayerMenuOpen(false);
      return true;
    }
    if (s.playlistDialog) {
      s.playlistDialog = null;
      closePlaylistDialog();
      return true;
    }
    if (s.showClearConfirm) {
      s.showClearConfirm = false;
      setShowClearConfirm(false);
      return true;
    }
    if (s.showAddFromLibrary) {
      s.showAddFromLibrary = false;
      closeAddFromLibrary();
      return true;
    }
    if (s.deletePlaylistConfirm) {
      s.deletePlaylistConfirm = null;
      setDeletePlaylistConfirm(null);
      return true;
    }
    if (s.addToPlaylistTrack) {
      s.addToPlaylistTrack = null;
      setAddToPlaylistTrack(null);
      return true;
    }
    if (s.mobilePlayerSubView) {
      s.mobilePlayerSubView = false;
      setMobilePlayerView("cover");
      return true;
    }
    if (s.rightPanelOpen) {
      s.rightPanelOpen = false;
      cancelCloseRightPanel();
      setShowQueue(false);
      setShowDeviceList(false);
      setLyricsPanelTrack(null);
      return true;
    }
    // Settings is a sibling overlay to Now Playing — close it before the player
    // so a lone Settings page always pops first.
    // A press while Settings or Now Playing is still sliding away finishes
    // that close at once and then goes on to the next layer, so quick
    // presses each take a step instead of one being spent on the animation.
    if (mobileSettingsClosingRef.current) {
      s.mobileSettingsOpen = false;
      forceCloseMobileSettings();
    }
    if (s.mobileSettingsOpen) {
      s.mobileSettingsOpen = false;
      handleCloseMobileSettings();
      return true;
    }
    if (mobilePlayerClosingRef.current) {
      s.mobilePlayerOpen = false;
      forceCloseMobilePlayer();
    }
    if (s.mobilePlayerOpen) {
      s.mobilePlayerOpen = false;
      handleCloseMobilePlayer();
      return true;
    }
    if (s.mobileNavOpen) {
      s.mobileNavOpen = false;
      setMobileNavOpen(false);
      return true;
    }
    if (s.mainSearchOpen) {
      s.mainSearchOpen = false;
      closeMainSearch();
      return true;
    }
    // A page's own search field closes before back leaves the page.
    if (closeTopBackLayer("page")) return true;
    if (s.browseDepth > 0) {
      s.browseDepth -= 1;
      browseBack();
      return true;
    }
    // A list opened from the Library tab steps back to the tab, and the
    // tab steps back to Home, the way Android apps with tabs behave.
    if (s.libraryDepth > 0) {
      s.libraryDepth -= 1;
      if (s.libraryDepth > 0) goLibrary();
      else goHome();
      return true;
    }
    return false;
  };

  const backLayersVersion = useBackLayersVersion();
  const trapDepthRef = useRef(0);
  const ignorePopCountRef = useRef(0);
  const ignorePopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitPressAtRef = useRef(0);
  const exitToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showExitToast, setShowExitToast] = useState(false);
  const closeTopOverlayRef = useRef(closeTopOverlay);
  closeTopOverlayRef.current = closeTopOverlay;
  // The host-OS command is the primary signal, but the WebView's user agent
  // is available synchronously. Use it as a fallback so a failed IPC lookup
  // cannot take the exit gate down with it.
  const isAndroidUi = () =>
    androidHostRef.current ||
    (typeof navigator !== "undefined" && /android/i.test(navigator.userAgent));
  const isAndroidUiRef = useRef(isAndroidUi);
  isAndroidUiRef.current = isAndroidUi;
  const targetTrapDepthRef = useRef(targetTrapDepth);
  targetTrapDepthRef.current = targetTrapDepth;

  const clearExitPrompt = () => {
    exitPressAtRef.current = 0;
    setShowExitToast(false);
    if (exitToastTimerRef.current) {
      clearTimeout(exitToastTimerRef.current);
      exitToastTimerRef.current = null;
    }
  };

  const scheduleExitPromptExpiry = () => {
    if (exitToastTimerRef.current) {
      clearTimeout(exitToastTimerRef.current);
    }
    exitToastTimerRef.current = setTimeout(() => {
      exitPressAtRef.current = 0;
      setShowExitToast(false);
      exitToastTimerRef.current = null;
    }, 2100);
  };

  // Match synthetic history entries to open navigation layers (+ root guard).
  // Grow with pushState; shrink with history.go when UI dismisses overlays
  // without a hardware back (drag/chevron), so orphan entries don't skip the
  // double-back-to-exit toast.
  //
  // history.go is asynchronous, so nothing else may touch history until its
  // popstate arrives. A pushState issued in between (one layer closing as
  // another opens a render later) lands before the traversal and the count
  // drifts one entry off, until a later back leaves the app with no prompt.
  // So while a go is pending this waits, and the popstate runs it again.
  const reconcileHistory = () => {
    if (ignorePopCountRef.current > 0) return;
    const target = targetTrapDepthRef.current();

    while (trapDepthRef.current < target) {
      window.history.pushState({ waveNav: true }, "");
      trapDepthRef.current += 1;
    }

    const excess = trapDepthRef.current - target;
    if (excess > 0) {
      // history.go(-n) emits a single popstate, not n.
      ignorePopCountRef.current += 1;
      trapDepthRef.current = target;
      scheduleIgnorePopFallback();
      window.history.go(-excess);
    }
  };
  const reconcileHistoryRef = useRef(reconcileHistory);
  reconcileHistoryRef.current = reconcileHistory;

  /** A traversal the WebView never reports must not swallow a real back. */
  function scheduleIgnorePopFallback() {
    if (ignorePopTimerRef.current) clearTimeout(ignorePopTimerRef.current);
    ignorePopTimerRef.current = setTimeout(() => {
      ignorePopTimerRef.current = null;
      if (ignorePopCountRef.current <= 0) return;
      ignorePopCountRef.current = 0;
      reconcileHistoryRef.current();
    }, 600);
  }

  useLayoutEffect(() => {
    reconcileHistoryRef.current();
    if (countHistoryLayers() > 0) {
      clearExitPrompt();
    }
  }, [
    showFolderSetup,
    showImportProgress,
    menuTrackPath,
    queueMenuIndex,
    showAddTrackMenu,
    showEqPanel,
    mobilePlayerMenuOpen,
    playlistDialog,
    showClearConfirm,
    showAddFromLibrary,
    deletePlaylistConfirm,
    addToPlaylistTrack,
    mobilePlayerView,
    rightPanelOpen,
    mobilePlayerOpen,
    mobilePlayerClosing,
    mobileSettingsOpen,
    mobileSettingsClosing,
    mobileNavOpen,
    mainSearchOpen,
    browseStackLength,
    libraryDepth,
    backLayersVersion,
    androidHost,
  ]);

  useEffect(() => {
    const onPopState = () => {
      if (ignorePopCountRef.current > 0) {
        ignorePopCountRef.current -= 1;
        if (ignorePopCountRef.current === 0 && ignorePopTimerRef.current) {
          clearTimeout(ignorePopTimerRef.current);
          ignorePopTimerRef.current = null;
        }
        // Catch up on any layers that opened while the traversal was pending.
        reconcileHistoryRef.current();
        return;
      }

      trapDepthRef.current = Math.max(0, trapDepthRef.current - 1);

      // Commit the dismissal before another Back can target the same layer.
      // A nested step or a busy dialog can keep the same layer registered.
      const handled = flushSync(() => closeTopOverlayRef.current());
      if (handled) {
        reconcileHistoryRef.current();
        clearExitPrompt();
        return;
      }

      if (!isAndroidUiRef.current()) {
        // Keep the stack from running empty even when host detection has not
        // resolved (or failed): once WebView has no entry to pop, the next
        // hardware back leaves the app with no JS popstate to intercept.
        window.history.pushState({ waveExitGuard: true }, "");
        trapDepthRef.current += 1;
        return;
      }

      const now = Date.now();
      if (exitPressAtRef.current > 0 && now - exitPressAtRef.current < 2000) {
        clearExitPrompt();
        // Confirm exit — the back press already consumed history; explicitly
        // leave the process so the user is not stuck needing a third back.
        void exitApp().catch((err) => {
          console.error("Failed to exit Wave:", err);
        });
        return;
      }

      exitPressAtRef.current = now;
      setShowExitToast(true);
      scheduleExitPromptExpiry();
      window.history.pushState({ waveExitGuard: true }, "");
      trapDepthRef.current += 1;
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      if (exitToastTimerRef.current) {
        clearTimeout(exitToastTimerRef.current);
      }
      if (ignorePopTimerRef.current) {
        clearTimeout(ignorePopTimerRef.current);
      }
    };
  }, []);

  return { showExitToast };
}
