/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useLayoutEffect, useRef } from "react";
import { lessMotion } from "../utils/appearance";

function smooth(value: number) {
  const x = Math.max(0, Math.min(1, value));
  return x * x * (3 - 2 * x);
}

/** Transform the artwork inside a stable sticky box. The track virtualizer
 * measures the same start offset throughout a scroll, in either direction. */
export function usePlaylistHeading(showArt: boolean) {
  const page = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = page.current!;
    const header = root.querySelector<HTMLElement>(".playlist-heading")!;
    const space = root.querySelector<HTMLElement>(".cover-space");
    const picture = header.querySelector<HTMLButtonElement>(".picture-thumb");
    const title = header.querySelector<HTMLElement>("h1")!;
    const summary = header.querySelector<HTMLElement>(".library-summary")!;
    const actions = header.querySelector<HTMLElement>(".hero-actions")!;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let position = 0;
    let target = 0;
    let distance = 0;
    let travel = 0;
    let actionWidth = 0;
    let stacked = false;

    const paint = () => {
      header.classList.toggle("at-top", root.scrollTop <= distance);
      if (!picture || !space || !distance) return;

      // The two covers occupy separate boxes. Open the gap before revealing
      // the thumbnail, and fade it out before sliding the title back.
      const progress = Math.min(1, position / distance);
      const compact = smooth((position - distance - 36) / 108);
      const fade = smooth(compact / 0.56);
      const shift = smooth((compact - 0.56) / 0.44);
      const slot = 64 * smooth((progress - 0.06) / 0.4) * (1 - shift);
      const large = 1 - smooth((progress - 0.26) / 0.54);
      const small = smooth((progress - 0.46) / 0.34) * (1 - fade);
      space.style.opacity = String(large);
      space.inert = large < 0.5;
      picture.style.opacity = String(small);
      picture.style.transform = `scale(${0.84 + 0.16 * small})`;
      picture.inert = small < 0.5;
      const scale = 1 - 0.2 * compact;
      const reserve = slot + (stacked ? actionWidth * fade : 0);
      title.style.maxWidth = `calc(${100 / scale}% - ${reserve / scale}px)`;
      title.style.transform = `translate3d(${slot}px,${6 * compact}px,0) scale(${scale})`;
      summary.style.transform = `translate3d(${slot}px,0,0)`;
      summary.style.maxWidth = `calc(100% - ${slot}px)`;
      summary.style.opacity = String(1 - fade);
      summary.inert = fade === 1;
      const lift = travel * smooth((compact - 0.18) / 0.82);
      actions.style.transform = `translate3d(0,${-lift}px,0)`;
      header.style.setProperty("--trim", lift + "px");
    };

    // Follow continuous gestures closely, but interpolate large wheel deltas
    // so a single notch cannot skip the transition to the compact heading.
    const animate = (now: number) => {
      frame = 0;
      const dt = Math.max(1, Math.min(40, now - last));
      last = now;
      position += (target - position) * (1 - Math.exp(-dt / 42));
      if (Math.abs(target - position) < 0.25) position = target;
      paint();
      if (position !== target) frame = requestAnimationFrame(animate);
    };
    const scroll = () => {
      target = Math.min(distance + 144, Math.max(0, root.scrollTop));
      if (frame || target === position) return;
      if (!picture || lessMotion() || motion.matches) {
        position = target;
        paint();
      } else {
        last = performance.now();
        frame = requestAnimationFrame(animate);
      }
    };
    const measure = () => {
      distance =
        (space?.offsetHeight ?? 0) +
          parseFloat(
            getComputedStyle(root).getPropertyValue("--heading-gap"),
          ) || 0;
      stacked = actions.offsetTop > title.offsetTop + title.offsetHeight;
      actionWidth = actions.offsetWidth + 8;
      travel = stacked ? actions.offsetTop - title.offsetTop - 3 : 0;
      root.style.setProperty(
        "--heading-height",
        header.offsetHeight - travel + "px",
      );
      position = target = Math.min(distance + 144, Math.max(0, root.scrollTop));
      paint();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(actions);
    if (space) observer.observe(space);
    measure();
    root.addEventListener("scroll", scroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      header.style.removeProperty("--trim");
      observer.disconnect();
      root.removeEventListener("scroll", scroll);
      for (const element of [title, summary, actions]) {
        element.style.removeProperty("transform");
        element.style.removeProperty("max-width");
        element.style.removeProperty("opacity");
        element.inert = false;
      }
    };
  }, [showArt]);
  return page;
}
