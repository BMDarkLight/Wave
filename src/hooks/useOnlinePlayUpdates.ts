/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  checkOnlinePlayUpdates,
  listenOnlinePlayInstallProgress,
  listenOnlinePlayUpdates,
  updateOnlinePlay,
  type OnlinePlayInstallProgress,
  type OnlinePlayUpdate,
} from "../utils/player";
import { formatInvokeError } from "../utils/errors";

/**
 * Announces newer yt-dlp or Deno builds found at launch, and runs the update
 * when the listener asks for it. Nothing is replaced without their say.
 */
export function useOnlinePlayUpdates(
  setError: (message: string | null) => void,
) {
  const [updates, setUpdates] = useState<OnlinePlayUpdate[]>([]);
  const [dismissed, setDismissed] = useState(false);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<OnlinePlayInstallProgress | null>(
    null,
  );
  const running = useRef(false);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    listenOnlinePlayUpdates((found) => {
      if (!found.length) return;
      setUpdates(found);
      setDismissed(false);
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
  }, []);

  useEffect(() => {
    if (!busy) return;
    let stop: (() => void) | undefined;
    let cancelled = false;
    listenOnlinePlayInstallProgress(setProgress)
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [busy]);

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const found = await checkOnlinePlayUpdates();
      setUpdates(found);
      if (found.length) setDismissed(false);
      return found;
    } catch (err) {
      setError(
        formatInvokeError(err, "Could not check for Online play updates"),
      );
      return [];
    } finally {
      setChecking(false);
    }
  }, [setError]);

  const update = useCallback(async () => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setProgress(null);
    let updated = false;
    try {
      await updateOnlinePlay();
      setUpdates([]);
      setDismissed(false);
      updated = true;
    } catch (err) {
      setError(formatInvokeError(err, "Could not update Online play tools"));
    } finally {
      setBusy(false);
      setProgress(null);
      running.current = false;
    }
    return updated;
  }, [setError]);

  const clear = useCallback(() => {
    setUpdates([]);
    setDismissed(false);
  }, []);

  return {
    updates,
    showPopup: !dismissed && updates.length > 0,
    checking,
    busy,
    progress,
    check,
    update,
    clear,
    dismiss: () => setDismissed(true),
  };
}

export type OnlinePlayUpdates = ReturnType<typeof useOnlinePlayUpdates>;
