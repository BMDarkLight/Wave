/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useEffect, useRef } from "react";

type WakeLockSentinelLike = {
  released: boolean;
  addEventListener: (
    type: "release",
    listener: () => void,
  ) => void;
  release: () => Promise<void>;
};

type WakeLockManagerLike = {
  request: (type: "screen") => Promise<WakeLockSentinelLike>;
};

type NavigatorWithWakeLock = Navigator & {
  wakeLock?: WakeLockManagerLike;
};

/** Keep a mobile screen awake for a focused, full-screen reading surface.
 *
 * The lock is deliberately scoped to the enabled state. Browsers release it
 * when the tab is backgrounded; the visibility listener requests it again when
 * the lyrics view becomes visible, while cleanup always releases the lock.
 * Unsupported browsers simply continue without this enhancement.
 */
export function useScreenWakeLock(enabled: boolean) {
  const lockRef = useRef<WakeLockSentinelLike | null>(null);

  useEffect(() => {
    const wakeLock = (navigator as NavigatorWithWakeLock).wakeLock;
    if (!enabled || !wakeLock) return;

    let cancelled = false;

    const releaseCurrent = () => {
      const current = lockRef.current;
      lockRef.current = null;
      if (current && !current.released) void current.release().catch(() => {});
    };

    const request = async () => {
      if (
        cancelled ||
        document.visibilityState !== "visible" ||
        lockRef.current
      ) {
        return;
      }
      try {
        const lock = await wakeLock.request("screen");
        if (cancelled) {
          await lock.release().catch(() => {});
          return;
        }
        lockRef.current = lock;
        lock.addEventListener("release", () => {
          if (!cancelled) {
            lockRef.current = null;
            void request();
          }
        });
      } catch {
        // Wake Lock is permission/OS dependent. Lyrics remain usable when it
        // is unavailable or temporarily denied by the browser.
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void request();
      else releaseCurrent();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    void request();

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      releaseCurrent();
    };
  }, [enabled]);
}
