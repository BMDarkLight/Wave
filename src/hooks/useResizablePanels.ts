/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { lessMotion } from "../utils/appearance";
import { useEffect, useRef, useState } from "react";

const railWidth = 74;
const minimumWidth = 180;

/** Sidebar/right-panel widths, drag-to-resize, and the delayed-close
 * animation used when the right panel (queue/lyrics/device list) closes. */
export function useResizablePanels({
  panelOpen,
  onCloseQueue,
  onCloseDeviceList,
  onCloseLyrics,
}: {
  panelOpen: boolean;
  onCloseQueue: () => void;
  onCloseDeviceList: () => void;
  onCloseLyrics: () => void;
}) {
  const [expandedWidth, setExpandedWidth] = useState(252);
  const [compactSidebar, setCompactSidebar] = useState(false);
  const sidebarWidth = compactSidebar ? railWidth : expandedWidth;
  const [rightPanelWidth, setRightPanelWidth] = useState(320);
  const [rightPanelClosing, setRightPanelClosing] = useState(false);
  const rightPanelClosingRef = useRef(false);
  const rightPanelCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const [dragging, setDragging] = useState<"sidebar" | "right" | null>(null);
  const dragStartRef = useRef({ x: 0, width: 0 });

  const isMobileLayout = () => window.innerWidth <= 900;

  const closeAllPanels = () => {
    onCloseQueue();
    onCloseDeviceList();
    onCloseLyrics();
  };

  const closeRightPanelDelayed = () => {
    if (rightPanelClosingRef.current) return;
    if (!panelOpen) return;
    if (
      lessMotion() ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      closeAllPanels();
      return;
    }
    rightPanelClosingRef.current = true;
    setRightPanelClosing(true);
    rightPanelCloseTimer.current = setTimeout(
      () => {
        rightPanelClosingRef.current = false;
        setRightPanelClosing(false);
        closeAllPanels();
      },
      isMobileLayout() ? 280 : 240,
    );
  };

  useEffect(
    () => () => {
      if (rightPanelCloseTimer.current)
        clearTimeout(rightPanelCloseTimer.current);
    },
    [],
  );

  const cancelCloseRightPanel = () => {
    if (rightPanelCloseTimer.current) {
      clearTimeout(rightPanelCloseTimer.current);
      rightPanelCloseTimer.current = null;
    }
    if (rightPanelClosingRef.current) {
      rightPanelClosingRef.current = false;
      setRightPanelClosing(false);
    }
  };

  const clampRightPanelWidth = (width: number, sidebar = sidebarWidth) => {
    const reserved = sidebar + 24 + 340; // resize gutters + minimum main column
    const max = Math.max(280, Math.min(400, window.innerWidth - reserved));
    return Math.max(280, Math.min(max, width));
  };

  useEffect(() => {
    const clamp = () =>
      setRightPanelWidth((width) => clampRightPanelWidth(width));
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarWidth]);

  useEffect(() => {
    if (!dragging) return;
    const endDrag = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.documentElement.style.userSelect = "";
      setDragging(null);
    };
    const onMouseMove = (e: MouseEvent) => {
      // A release outside the window never reaches us, which would leave the
      // divider stuck to the cursor. The first move back over the app reports
      // no button held — treat that as the mouseup we missed.
      if (e.buttons === 0) {
        endDrag();
        return;
      }
      const dx = e.clientX - dragStartRef.current.x;
      if (dragging === "sidebar") {
        const width = dragStartRef.current.width + dx;
        // Different snap points prevent oscillation near the boundary.
        if (width <= 132) setCompactSidebar(true);
        if (width >= 154) {
          setCompactSidebar(false);
          setExpandedWidth(Math.max(minimumWidth, Math.min(400, width)));
        }
      } else {
        setRightPanelWidth(
          clampRightPanelWidth(dragStartRef.current.width - dx),
        );
      }
    };
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", endDrag);
    return () => {
      document.removeEventListener("mousemove", onMouseMove);
      // Not `{ once: true }`: a drag interrupted before the release would
      // otherwise leave this handler on the document for good.
      document.removeEventListener("mouseup", endDrag);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.documentElement.style.userSelect = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging]);

  const onDragStart = (which: "sidebar" | "right") => (e: React.MouseEvent) => {
    e.preventDefault();
    dragStartRef.current = {
      x: e.clientX,
      width: which === "sidebar" ? sidebarWidth : rightPanelWidth,
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.documentElement.style.userSelect = "none";
    setDragging(which);
  };

  return {
    sidebarWidth,
    compactSidebar,
    setCompactSidebar,
    rightPanelWidth,
    setRightPanelWidth,
    rightPanelOpen: panelOpen,
    rightPanelClosing,
    isMobileLayout,
    closeRightPanelDelayed,
    cancelCloseRightPanel,
    clampRightPanelWidth,
    dragging,
    onDragStart,
  };
}
