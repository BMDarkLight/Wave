/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { BiX } from "react-icons/bi";
import type { OnlinePlayUpdates } from "../hooks/useOnlinePlayUpdates";

/** Announces newer yt-dlp or Deno builds, and updates them on request. */
export default function OnlinePlayUpdateToast({
  updates,
}: {
  updates: OnlinePlayUpdates;
}) {
  if (!updates.showPopup) return null;
  const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;
  const progress = updates.progress;
  const tool = progress ? (progress.tool === "deno" ? "Deno" : "yt-dlp") : null;
  const text = updates.busy
    ? progress
      ? `Updating Online play · ${tool} ${megabytes(progress.received)} of ${megabytes(progress.total)}`
      : "Updating Online play…"
    : `Online play ${updates.updates.length === 1 ? "runtime" : "runtimes"} update available · ${updates.updates
        .map(
          (u) =>
            `${u.tool === "deno" ? "Deno" : "yt-dlp"} ${u.installed} → ${u.latest}`,
        )
        .join(", ")}`;

  return (
    <div
      className="update-toast runtime-update-toast"
      role="status"
      aria-live="polite"
    >
      <span className="update-toast-text">{text}</span>
      {!updates.busy && (
        <button
          className="btn-primary"
          type="button"
          onClick={() => void updates.update()}
        >
          Update now
        </button>
      )}
      <button
        className="update-toast-close"
        type="button"
        aria-label="Dismiss"
        disabled={updates.busy}
        onClick={updates.dismiss}
      >
        <BiX />
      </button>
    </div>
  );
}
