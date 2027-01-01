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
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BiMinus, BiSquare, BiX } from "react-icons/bi";
import { getHostOs } from "../utils/platform";

export default function WindowControls() {
  const [side, setSide] = useState<"native" | "left" | "right" | null>(null);
  useEffect(() => {
    void getHostOs().then(async (os) => {
      if (os === "macos") setSide("native");
      if (os === "windows") setSide("right");
      if (os === "linux") {
        const left = await invoke<boolean>("left_window_controls").catch(
          () => false,
        );
        setSide(left ? "left" : "right");
      }
    });
  }, []);
  if (!side) return null;
  return (
    <div className={`window-strip controls-${side}`} data-tauri-drag-region>
      {side !== "native" && (
        <>
          <button
            type="button"
            title="Minimize"
            onClick={() => void getCurrentWindow().minimize()}
          >
            <BiMinus />
          </button>
          <button
            type="button"
            title="Maximize or restore"
            onClick={() => void getCurrentWindow().toggleMaximize()}
          >
            <BiSquare />
          </button>
          <button
            type="button"
            title="Close window"
            onClick={() => void getCurrentWindow().close()}
          >
            <BiX />
          </button>
        </>
      )}
    </div>
  );
}
