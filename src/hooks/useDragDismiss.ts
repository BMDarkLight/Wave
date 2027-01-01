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
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

type UseDragDismissOptions = {
  /** Receives how far the surface had travelled when it was let go. */
  onDismiss: (offset: number) => void;
  /** Move a large surface directly without reconciling its children. */
  onMove?: (offset: number) => void;
  enabled?: boolean;
  /** Downward travel (px) required to dismiss on release. */
  threshold?: number;
  /** Downward velocity (px/ms) that dismisses even below the travel threshold. */
  velocityThreshold?: number;
  /**
   * Furthest the surface may travel (px), read when the drag starts.
   * Reaching it dismisses straight away, without waiting for release.
   */
  maxOffset?: () => number;
};

/**
 * After a drag-dismiss removes/disables an overlay, Android WebView often
 * synthesizes a click at the release point without a new pointerdown. Swallow
 * that single capture-phase click. A real tap always starts with pointerdown
 * after this is armed, so intentional reopens are never blocked.
 */
export function armDragDismissGhostClickGuard(timeoutMs = 320): void {
  let seenPointerDown = false;

  const cleanup = () => {
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("click", onClick, true);
    window.clearTimeout(timer);
  };

  const onPointerDown = () => {
    seenPointerDown = true;
  };

  const onClick = (event: Event) => {
    if (seenPointerDown) {
      cleanup();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    cleanup();
  };

  const timer = window.setTimeout(cleanup, timeoutMs);
  document.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("click", onClick, true);
}

/**
 * Pointer-driven downward swipe-to-dismiss for full-screen sheets / pages.
 * Bind the returned handlers to a drag surface (header, handle, cover).
 *
 * On dismiss, arms {@link armDragDismissGhostClickGuard} so the Android
 * WebView's delayed synthetic click cannot reopen the surface or steal the
 * first intentional tap.
 */
export function useDragDismiss({
  onDismiss,
  onMove,
  enabled = true,
  threshold = 110,
  velocityThreshold = 0.55,
  maxOffset,
}: UseDragDismissOptions) {
  const [offset, updateOffset] = useState(0);
  const setOffset = onMove ?? updateOffset;
  const [dragging, setDragging] = useState(false);
  const activeRef = useRef(false);
  const startYRef = useRef(0);
  const lastYRef = useRef(0);
  const lastTRef = useRef(0);
  const offsetRef = useRef(0);
  const velocityRef = useRef(0);
  const movedRef = useRef(false);
  const limitRef = useRef(Number.POSITIVE_INFINITY);
  const onDismissRef = useRef(onDismiss);
  const enabledRef = useRef(enabled);
  onDismissRef.current = onDismiss;
  enabledRef.current = enabled;

  const reset = () => {
    activeRef.current = false;
    offsetRef.current = 0;
    velocityRef.current = 0;
    movedRef.current = false;
    setDragging(false);
    setOffset(0);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!enabledRef.current) return;
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        "button, a, input, select, textarea, label, [data-no-drag-dismiss]",
      )
    )
      return;

    activeRef.current = true;
    movedRef.current = false;
    startYRef.current = e.clientY;
    lastYRef.current = e.clientY;
    lastTRef.current = performance.now();
    offsetRef.current = 0;
    velocityRef.current = 0;
    limitRef.current = maxOffset?.() ?? Number.POSITIVE_INFINITY;
    setDragging(true);
    setOffset(0);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    if (!activeRef.current) return;
    const now = performance.now();
    const dy = e.clientY - lastYRef.current;
    const dt = Math.max(1, now - lastTRef.current);
    velocityRef.current = dy / dt;
    lastYRef.current = e.clientY;
    lastTRef.current = now;
    const next = Math.min(
      limitRef.current,
      Math.max(0, e.clientY - startYRef.current),
    );
    if (next > 8) movedRef.current = true;
    offsetRef.current = next;
    setOffset(next);
    if (next >= limitRef.current) finish(e, true);
  };

  const finish = (event?: ReactPointerEvent<HTMLElement>, force = false) => {
    if (!activeRef.current) return;
    const shouldDismiss =
      force ||
      offsetRef.current >= threshold ||
      velocityRef.current >= velocityThreshold;
    activeRef.current = false;
    setDragging(false);
    if (shouldDismiss) {
      // Prevent the compatibility mouse/click synthesized from this gesture
      // when the browser still delivers them on the same target.
      event?.preventDefault?.();
      if (
        event?.currentTarget &&
        event.pointerId != null &&
        event.currentTarget.hasPointerCapture?.(event.pointerId)
      ) {
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          /* already released */
        }
      }
      armDragDismissGhostClickGuard();
      onDismissRef.current(offsetRef.current);
      requestAnimationFrame(() => {
        offsetRef.current = 0;
        movedRef.current = false;
        setOffset(0);
      });
      return;
    }
    offsetRef.current = 0;
    movedRef.current = false;
    setOffset(0);
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => finish(e);
  const onPointerCancel = () => reset();

  // Swallow the ghost click that follows a drag-dismiss on the drag surface
  // itself (sheet handle / header). Player-bar reopens are guarded separately
  // via armDragDismissGhostClickGuard.
  const onClick = (e: ReactMouseEvent<HTMLElement>) => {
    if (movedRef.current) {
      e.preventDefault();
      e.stopPropagation();
      movedRef.current = false;
    }
  };

  return {
    offset,
    dragging,
    bind: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onClick,
    },
  };
}
