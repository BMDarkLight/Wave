/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

// Mobile-only fullscreen "Now Playing" page. Replaces the desktop lyrics
// sidebar on narrow/responsive layouts: big cover art, transport controls,
// a lyrics view toggle, and a bottom-sheet menu with the volume dial + EQ.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLyricsAutoScroll } from "../hooks/useLyricsAutoScroll";
import { useLyricsSheet } from "../hooks/useLyricsSheet";
import { LyricsLines } from "./LyricsLines";
import {
  BiChevronDown,
  BiCloud,
  BiDevices,
  BiHeart,
  BiSolidHeart,
  BiShuffle,
  BiSkipPrevious,
  BiSkipNext,
  BiPlay,
  BiPause,
  BiRepeat,
  BiAlignLeft,
  BiListUl,
  BiSliderAlt,
  BiX,
  BiGridVertical,
  BiVolumeMute,
  BiVolumeLow,
  BiVolumeFull,
} from "react-icons/bi";
import { isOnlineSong, isRemote } from "../utils/remote";
import { OnlineLabel } from "./RemoteBadge";
import MashupButton from "./MashupButton";
import {
  getTrackFullCover,
  getTrackDetails,
  resolveCoverSrc,
  EQ_BAND_LABELS,
  EQ_PRESETS,
} from "../utils/player";
import type {
  Track,
  PlaybackMode,
  EqSettings,
  SleepRequest,
  SleepTimerStatus,
} from "../utils/player";
import { useDragDismiss } from "../hooks/useDragDismiss";
import VirtualizedList from "./VirtualizedList";
import SleepTimerButton from "./SleepTimerButton";
import WaveformSeek from "./WaveformSeek";
import SpeedRow from "./SpeedRow";
import Select from "./Select";
import { beginSeekGesture, endSeekGesture } from "../utils/seekGesture";
import { useScreenWakeLock } from "../hooks/useScreenWakeLock";

const formatTime = (seconds?: number | null) => {
  if (!seconds || !Number.isFinite(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0");
  return `${m}:${s}`;
};

const getTrackTitle = (track?: Track | null) => {
  if (track?.title) return track.title;
  if (track?.name) return track.name;
  return "Unknown";
};

const Artwork = ({
  track,
  overrideSrc,
  fallback,
  className,
}: {
  track: Track;
  overrideSrc?: string | null;
  fallback: string;
  className: string;
}) => {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const raw = overrideSrc || track.cover_art_data_url || null;
    void resolveCoverSrc(raw).then((resolved) => {
      if (!cancelled) setSrc(resolved);
    });
    return () => {
      cancelled = true;
    };
  }, [track.cover_art_data_url, overrideSrc]);

  if (src) {
    return (
      <img
        className={className}
        src={src}
        alt={`${getTrackTitle(track)} cover`}
        draggable={false}
      />
    );
  }
  return <div className={className}>{fallback}</div>;
};

/** Circular drag dial (270° sweep, gap at the bottom). `value` is 0..1. */
function CircularDial({
  value,
  onChange,
  size = 128,
  ariaLabel,
  ariaValueMin = 0,
  ariaValueMax = 100,
  ariaValueNow,
  formatCenter,
  className = "",
  verticalAdjust,
}: {
  value: number;
  onChange: (value: number) => void;
  size?: number;
  ariaLabel: string;
  ariaValueMin?: number;
  ariaValueMax?: number;
  ariaValueNow: number;
  formatCenter: (value: number) => ReactNode;
  className?: string;
  /** Optional up/down drag: step size in native units per ~10px travel. */
  verticalAdjust?: {
    step: number;
    toNative: (value: number) => number;
    fromNative: (native: number) => number;
    clampNative: (native: number) => number;
  };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const gestureRef = useRef<{
    x: number;
    y: number;
    startValue: number;
    mode: "undecided" | "arc" | "vertical";
  } | null>(null);
  const r = size * 0.36;
  const stroke = Math.max(7, size * 0.078);
  const thumb = Math.max(5, size * 0.055);
  const cx = size / 2;
  const cy = size / 2;
  const clamped = Math.max(0, Math.min(1, value));

  const updateFromPointer = (clientX: number, clientY: number) => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const dx = clientX - centerX;
    const dy = clientY - centerY;
    const deg = Math.atan2(dy, dx) * (180 / Math.PI);
    let a = deg + 90;
    a = ((a % 360) + 360) % 360;
    let shifted = a - 225;
    if (shifted < 0) shifted += 360;
    let next: number;
    if (shifted <= 270) {
      next = shifted / 270;
    } else {
      next = shifted < 315 ? 1 : 0;
    }
    onChange(Math.max(0, Math.min(1, next)));
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const dx = e.clientX - gesture.x;
      const dy = gesture.y - e.clientY;

      if (gesture.mode === "undecided") {
        if (Math.hypot(dx, dy) < 8) return;
        if (
          verticalAdjust &&
          Math.abs(dy) > Math.abs(dx) * 1.15 &&
          Math.abs(dy) > 10
        ) {
          gesture.mode = "vertical";
        } else {
          gesture.mode = "arc";
        }
      }

      if (gesture.mode === "vertical" && verticalAdjust) {
        const steps = Math.round(dy / 10);
        const native =
          verticalAdjust.toNative(gesture.startValue) +
          steps * verticalAdjust.step;
        onChange(verticalAdjust.fromNative(verticalAdjust.clampNative(native)));
        return;
      }

      updateFromPointer(e.clientX, e.clientY);
    };
    const onUp = () => {
      gestureRef.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragging, verticalAdjust]);

  const angleFor = (v: number) => 225 + Math.max(0, Math.min(1, v)) * 270;
  const pointFor = (angleDeg: number) => {
    const rad = (angleDeg * Math.PI) / 180;
    return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
  };

  const startPoint = pointFor(225);
  const endPoint = pointFor(135);
  const valuePoint = pointFor(angleFor(clamped));
  const valueSweepDeg = clamped * 270;

  return (
    <div
      ref={ref}
      className={`mnp-dial ${dragging ? "dragging" : ""} ${className}`.trim()}
      style={{ width: size, height: size }}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={ariaValueMin}
      aria-valuemax={ariaValueMax}
      aria-valuenow={ariaValueNow}
      onPointerDown={(e) => {
        e.preventDefault();
        gestureRef.current = {
          x: e.clientX,
          y: e.clientY,
          startValue: clamped,
          mode: "undecided",
        };
        setDragging(true);
        if (!verticalAdjust) {
          updateFromPointer(e.clientX, e.clientY);
        }
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowRight") {
          e.preventDefault();
          onChange(Math.min(1, clamped + 0.05));
        } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
          e.preventDefault();
          onChange(Math.max(0, clamped - 0.05));
        }
      }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <path
          d={`M ${startPoint.x} ${startPoint.y} A ${r} ${r} 0 1 1 ${endPoint.x} ${endPoint.y}`}
          className="mnp-dial-track"
          fill="none"
          strokeWidth={stroke}
          strokeLinecap="round"
        />
        {clamped > 0 && (
          <path
            d={`M ${startPoint.x} ${startPoint.y} A ${r} ${r} 0 ${valueSweepDeg > 180 ? 1 : 0} 1 ${valuePoint.x} ${valuePoint.y}`}
            className="mnp-dial-value"
            fill="none"
            strokeWidth={stroke}
            strokeLinecap="round"
          />
        )}
        <circle
          cx={valuePoint.x}
          cy={valuePoint.y}
          r={thumb}
          className="mnp-dial-thumb"
        />
      </svg>
      <div className="mnp-dial-center">{formatCenter(clamped)}</div>
    </div>
  );
}

function VolumeDial({
  value,
  onChange,
  size = 104,
}: {
  value: number;
  onChange: (value: number) => void;
  size?: number;
}) {
  const VolumeIcon =
    value === 0 ? BiVolumeMute : value < 0.5 ? BiVolumeLow : BiVolumeFull;
  return (
    <CircularDial
      value={value}
      onChange={onChange}
      size={size}
      ariaLabel="Volume"
      ariaValueNow={Math.round(value * 100)}
      formatCenter={() => (
        <>
          <VolumeIcon />
          <span>{Math.round(value * 100)}%</span>
        </>
      )}
    />
  );
}

const EQ_GAIN_MIN = -12;
const EQ_GAIN_MAX = 12;
const TONE_WEIGHT_DECAY = 0.7;
const EQ_BAND_COUNT = EQ_BAND_LABELS.length;

const clampEqGain = (gain: number) =>
  Math.round(Math.max(EQ_GAIN_MIN, Math.min(EQ_GAIN_MAX, gain)) * 2) / 2;

const gainToDial = (gain: number) =>
  (clampEqGain(gain) - EQ_GAIN_MIN) / (EQ_GAIN_MAX - EQ_GAIN_MIN);

const dialToGain = (value: number) =>
  clampEqGain(value * (EQ_GAIN_MAX - EQ_GAIN_MIN) + EQ_GAIN_MIN);

const formatGain = (gain: number) =>
  `${gain > 0 ? "+" : ""}${gain.toFixed(gain % 1 === 0 ? 0 : 1)}`;

const toneWeightFromLeft = (index: number) =>
  Math.pow(TONE_WEIGHT_DECAY, index);

const toneWeightFromRight = (index: number) =>
  Math.pow(TONE_WEIGHT_DECAY, EQ_BAND_COUNT - 1 - index);

const readBassGain = (bands: number[]) => clampEqGain(bands[0] ?? 0);

const readTrebleGain = (bands: number[]) =>
  clampEqGain(bands[EQ_BAND_COUNT - 1] ?? 0);

const buildWeightedToneBands = (bassGain: number, trebleGain: number) =>
  Array.from({ length: EQ_BAND_COUNT }, (_, index) =>
    clampEqGain(
      bassGain * toneWeightFromLeft(index) +
        trebleGain * toneWeightFromRight(index),
    ),
  );

const toneVerticalAdjust = {
  step: 0.5,
  toNative: dialToGain,
  fromNative: gainToDial,
  clampNative: clampEqGain,
};

function ToneDial({
  label,
  gain,
  onChange,
  size = 104,
}: {
  label: string;
  gain: number;
  onChange: (gain: number) => void;
  size?: number;
}) {
  return (
    <CircularDial
      value={gainToDial(gain)}
      onChange={(v) => onChange(dialToGain(v))}
      size={size}
      ariaLabel={label}
      ariaValueMin={EQ_GAIN_MIN}
      ariaValueMax={EQ_GAIN_MAX}
      ariaValueNow={Math.round(gain)}
      className="mnp-dial-tone"
      verticalAdjust={toneVerticalAdjust}
      formatCenter={() => (
        <>
          <span className="mnp-dial-label">{label}</span>
          <span>{formatGain(gain)} dB</span>
        </>
      )}
    />
  );
}

export type MobileNowPlayingView = "cover" | "lyrics" | "queue";

interface MobileNowPlayingProps {
  track: Track;
  isPlaying: boolean;
  /** A remote track is waiting on the network. */
  isBuffering: boolean;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  displayPosition: number;
  displayDuration: number;
  onSeekChange: (value: number) => void;
  onSeekCommit: (value: number) => void;
  playbackMode: PlaybackMode;
  canSkip: boolean;
  onPlayPause: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onToggleShuffle: () => void;
  /** Set while a mashup plays: the shuffle button becomes the mashup's
   * reshuffle button. */
  onReshuffleMashup?: () => Promise<void>;
  onCycleRepeat: () => void;
  sleepTimer: SleepTimerStatus;
  onSetSleepTimer: (request: SleepRequest) => void;
  speed: number;
  onSpeedChange: (speed: number) => void;
  closing?: boolean;
  onClose: () => void;
  /** Fired instead of onClose when the page is dismissed by drag (reopen guard). */
  onDragClose?: () => void;
  onOpenArtist: (artist: string) => void;
  onOpenAlbum: (album: string, albumArtist: string | null) => void;
  volumeValue: number;
  onVolumeChange: (value: number) => void;
  hideVolume?: boolean;
  eqSettings: EqSettings;
  onEqEnabledChange: (enabled: boolean) => void;
  onEqBandChange: (index: number, gain: number) => void;
  onEqBandsChange: (bands: number[]) => void;
  onEqPreset: (id: string) => void;
  onEqReset: () => void;
  view: MobileNowPlayingView;
  onViewChange: (view: MobileNowPlayingView) => void;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  queueTracks: Track[];
  queueCurrentIndex: number | null;
  onPlayFromQueue: (index: number) => void;
  onRemoveFromQueue: (index: number) => void;
  onReorderQueue: (from: number, to: number) => void;
  onClearQueue: () => void;
  waveformEnabled: boolean;
  /** Where music plays, for the Devices sheet. */
  devices: ReactNode;
  /** The paired Wave playing in place of this phone, by name. */
  castName: string | null;
  /** The paired Wave playing to this phone, by name. */
  playingFrom: string | null;
}

/** Where the mini player and tabs begin, from the top of the screen. */
const dockTop = () =>
  document.querySelector(".mobile-dock-glass")?.getBoundingClientRect().top ??
  window.innerHeight;

/** How long a finger holds a queue row before it lifts out to be dragged.
 * A mouse lifts it as soon as it moves. */
const HOLD_TO_DRAG_MS = 400;
/** How far a finger may drift during that hold and still count as held. */
const HOLD_SLOP_PX = 12;

export default function MobileNowPlaying({
  track,
  isPlaying,
  isBuffering,
  isFavorite,
  onToggleFavorite,
  displayPosition,
  displayDuration,
  onSeekChange,
  onSeekCommit,
  playbackMode,
  canSkip,
  onPlayPause,
  onPrevious,
  onNext,
  onToggleShuffle,
  onReshuffleMashup,
  onCycleRepeat,
  sleepTimer,
  onSetSleepTimer,
  speed,
  onSpeedChange,
  closing = false,
  onClose,
  onDragClose,
  onOpenArtist,
  onOpenAlbum,
  volumeValue,
  onVolumeChange,
  hideVolume = false,
  eqSettings,
  onEqEnabledChange,
  onEqBandChange,
  onEqBandsChange,
  onEqPreset,
  onEqReset,
  view,
  onViewChange,
  menuOpen,
  onMenuOpenChange,
  queueTracks,
  queueCurrentIndex,
  onPlayFromQueue,
  onRemoveFromQueue,
  onReorderQueue,
  onClearQueue,
  waveformEnabled,
  devices,
  castName,
  playingFrom,
}: MobileNowPlayingProps) {
  const seekSlider = (
    <input
      className="range-slider"
      aria-label="Playback position"
      type="range"
      min="0"
      max={Math.max(displayDuration, 1)}
      step="1"
      value={displayPosition}
      onPointerDown={beginSeekGesture}
      onPointerCancel={endSeekGesture}
      onChange={(e) => onSeekChange(Number(e.target.value))}
      onPointerUp={(e) => onSeekCommit(Number(e.currentTarget.value))}
    />
  );

  const [fullCover, setFullCover] = useState<string | null>(null);
  const [entered, setEntered] = useState(false);
  const [lyricsText, setLyricsText] = useState<string | null>(
    track.lyrics ?? null,
  );
  const lyricsTextRef = useRef(lyricsText);
  useEffect(() => {
    lyricsTextRef.current = lyricsText;
  }, [lyricsText]);
  const [lyricsSource, setLyricsSource] = useState<string | null>(
    track.lyrics_source ?? null,
  );
  const activeLineRef = useRef<HTMLButtonElement>(null);
  const queueListRef = useRef<HTMLDivElement>(null);
  // Queue reordering. `dragIndex` is the row being moved and `overIndex`
  // where it would land; the rows between slide aside to open the gap.
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const dragRef = useRef<{
    from: number;
    over: number;
    startY: number;
    startScroll: number;
    /** Where the row sat on screen when it was lifted. */
    startTop: number;
    rowHeight: number;
    el: HTMLElement;
  } | null>(null);
  const dragMovedRef = useRef(false);
  // A row being held, before the hold turns into a drag.
  const holdRef = useRef<{
    timer: number;
    index: number;
    startX: number;
    startY: number;
    lastY: number;
    pointerId: number;
    el: HTMLElement;
  } | null>(null);
  const [holdingIndex, setHoldingIndex] = useState<number | null>(null);
  // Turns the row transitions off for the frame the new order lands, so
  // nothing slides back from its gap position.
  const [queueSettling, setQueueSettling] = useState(false);
  // The order shown right after a drop, until the new queue comes back.
  const [droppedOrder, setDroppedOrder] = useState<{
    base: Track[];
    order: Track[];
  } | null>(null);
  const shownQueue =
    droppedOrder && droppedOrder.base === queueTracks
      ? droppedOrder.order
      : queueTracks;
  const [sheetMounted, setSheetMounted] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Local flag so drag-dismiss drops pointer-events in the same frame as the
  // gesture (parent `closing` arrives one render later via React state).
  const [pageDismissing, setPageDismissing] = useState(false);
  // How far the contents had been dragged when the drag closed the page,
  // so they stay there while it folds instead of springing back up.
  const [dismissOffset, setDismissOffset] = useState(0);
  const isPageClosing = closing || pageDismissing;

  /** Which sheet the menu shows: volume and EQ, or where music plays. */
  const [sheetKind, setSheetKind] = useState<"playback" | "devices">(
    "playback",
  );
  const closeSheet = () => onMenuOpenChange(false);
  const openSheet = () => {
    setSheetKind("playback");
    onMenuOpenChange(true);
  };
  const openDevices = () => {
    setSheetKind("devices");
    onMenuOpenChange(true);
  };

  /** Step back through sheet → cover → dismiss, matching Android back. */
  const handleHeaderBack = () => {
    if (menuOpen) {
      closeSheet();
      return;
    }
    if (view !== "cover") {
      onViewChange("cover");
      return;
    }
    onClose();
  };

  const pageDismiss = useDragDismiss({
    onDismiss: (offset) => {
      setDismissOffset(offset);
      setPageDismissing(true);
      (onDragClose ?? onClose)();
    },
    enabled: !isPageClosing,
    // The page folds into the mini player, so dragging its top edge down to
    // the bar is as far as it goes; past that the fold would give itself away.
    maxOffset: dockTop,
  });

  const sheetDismiss = useDragDismiss({
    onDismiss: () => {
      // Drop pointer-events immediately (don't wait for menuOpen → effect).
      setSheetOpen(false);
      closeSheet();
    },
    enabled: sheetOpen && !isPageClosing,
    threshold: 80,
    velocityThreshold: 0.4,
  });

  useEffect(() => {
    const id = requestAnimationFrame(() => {
      requestAnimationFrame(() => setEntered(true));
    });
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    if (menuOpen) {
      setSheetMounted(true);
      const id = requestAnimationFrame(() => {
        requestAnimationFrame(() => setSheetOpen(true));
      });
      return () => cancelAnimationFrame(id);
    }
    setSheetOpen(false);
    const timer = window.setTimeout(() => setSheetMounted(false), 300);
    return () => window.clearTimeout(timer);
  }, [menuOpen]);

  useEffect(() => {
    let cancelled = false;
    setFullCover(null);
    setLyricsText(track.lyrics ?? null);
    setLyricsSource(track.lyrics_source ?? null);
    if (!track.path) return;
    void Promise.all([
      getTrackFullCover(track.path),
      getTrackDetails(track.path),
    ]).then(([cover, details]) => {
      if (cancelled) return;
      if (cover) setFullCover(cover);
      // Only adopt stored lyrics when the track doesn't already carry them,
      // so a fetch that landed in the meantime isn't clobbered by a stale
      // details read.
      if (details?.lyrics && lyricsTextRef.current == null) {
        setLyricsText(details.lyrics);
        setLyricsSource(details.lyrics_source ?? null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [track.path]);

  // When the parent finishes fetching, currentTrack gets the lyrics without a
  // path change. Adopt them, but never clear for the same song: the queue is
  // polled with lean rows that carry no lyrics text, so `track.lyrics` often
  // flips back to null mid-song. Clearing here made loaded lyrics vanish until
  // the user switched away and back (which re-ran the path effect above).
  useEffect(() => {
    if (track.lyrics) {
      setLyricsText(track.lyrics);
      setLyricsSource(track.lyrics_source ?? null);
    }
  }, [track.lyrics, track.lyrics_source]);

  // Same Rust parser the desktop panel uses, so LRC, Enhanced LRC, and TTML
  // behave identically on both surfaces.
  const lyricsSheet = useLyricsSheet(lyricsText);
  const timedLyrics = useMemo(
    () =>
      lyricsSheet && lyricsSheet.lines.length > 0 ? lyricsSheet.lines : null,
    [lyricsSheet],
  );

  const activeLyricIndex = useMemo(() => {
    if (!timedLyrics) return -1;
    let idx = -1;
    for (let i = 0; i < timedLyrics.length; i++) {
      if (timedLyrics[i].time <= displayPosition + 0.15) idx = i;
      else break;
    }
    return idx;
  }, [timedLyrics, displayPosition]);

  const lyricsScrollHandlers = useLyricsAutoScroll(
    activeLyricIndex,
    view === "lyrics",
    activeLineRef,
  );

  // Reading lyrics is an intentional, focused mobile activity. Keep the
  // display awake only for this view; cover, queue, and the rest of the app
  // retain the device's normal screen timeout behavior.
  useScreenWakeLock(view === "lyrics");

  // Tapping the cover only leads to lyrics that follow the music.
  const coverOpensLyrics = view === "cover" && !!timedLyrics;

  // Skip a leading blank stamp such as `[00:00.00]`; the verse starts with
  // the first line that has words.
  const firstVerseTime = useMemo(
    () => timedLyrics?.find((line) => line.text.trim())?.time ?? null,
    [timedLyrics],
  );

  // Turn from the cover to the lyrics as the first verse begins. Only
  // playback reaching it counts, not a seek past it, and only once per
  // track, so going back to the cover keeps it there.
  const lastPositionRef = useRef(displayPosition);
  const verseOpenedPathRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = lastPositionRef.current;
    lastPositionRef.current = displayPosition;
    if (firstVerseTime === null || verseOpenedPathRef.current === track.path) {
      return;
    }
    const reachedVerse =
      isPlaying &&
      previous < firstVerseTime &&
      displayPosition >= firstVerseTime &&
      displayPosition - previous < 3;
    if (!reachedVerse) return;
    verseOpenedPathRef.current = track.path;
    if (view === "cover" && !menuOpen && !isPageClosing) {
      onViewChange("lyrics");
    }
  }, [
    displayPosition,
    firstVerseTime,
    track.path,
    isPlaying,
    view,
    menuOpen,
    isPageClosing,
    onViewChange,
  ]);

  const title = getTrackTitle(track);
  const coverLetters = title.slice(0, 2).toUpperCase();

  const autoScrollQueueWhileDragging = (clientY: number) => {
    const scroll = queueListRef.current;
    if (!scroll) return;
    const rect = scroll.getBoundingClientRect();
    const edge = 56;
    if (clientY < rect.top + edge) {
      scroll.scrollTop -= Math.max(8, (rect.top + edge - clientY) * 0.35);
    } else if (clientY > rect.bottom - edge) {
      scroll.scrollTop += Math.max(8, (clientY - (rect.bottom - edge)) * 0.35);
    }
  };

  const cancelQueueHold = () => {
    const hold = holdRef.current;
    if (!hold) return;
    window.clearTimeout(hold.timer);
    holdRef.current = null;
    setHoldingIndex(null);
  };

  /** Lift row `index` so it follows the finger. */
  const startQueueDrag = (
    index: number,
    el: HTMLElement,
    clientY: number,
    pointerId: number,
  ) => {
    cancelQueueHold();
    try {
      el.setPointerCapture(pointerId);
    } catch {
      // The pointer is already gone; the drag still ends on pointerup.
    }
    dragRef.current = {
      from: index,
      over: index,
      startY: clientY,
      startScroll: queueListRef.current?.scrollTop ?? 0,
      startTop: el.getBoundingClientRect().top,
      rowHeight: el.offsetHeight || 64,
      el,
    };
    dragMovedRef.current = true;
    setDragIndex(index);
    setOverIndex(index);
    navigator.vibrate?.(12);
  };

  const moveQueueDrag = (clientY: number) => {
    const drag = dragRef.current;
    if (!drag) return;
    autoScrollQueueWhileDragging(clientY);
    const scroll = queueListRef.current;
    const scrolled = (scroll?.scrollTop ?? 0) - drag.startScroll;
    let offset = clientY - drag.startY + scrolled;
    // The lifted row stays in the queue: no higher than the first slot or
    // lower than the last, and never out of the queue's visible area into
    // the header or the controls.
    offset = Math.min(
      (shownQueue.length - 1 - drag.from) * drag.rowHeight,
      Math.max(-drag.from * drag.rowHeight, offset),
    );
    if (scroll) {
      const box = scroll.getBoundingClientRect();
      const restingTop = drag.startTop - scrolled;
      offset = Math.min(
        box.bottom - drag.rowHeight - restingTop,
        Math.max(box.top - restingTop, offset),
      );
    }
    // Set directly so the lifted row keeps up with the finger without a
    // render on every move. It is not scaled up, which would clip it at
    // the queue's edges; the raised card and shadow mark it instead.
    drag.el.style.transform = `translateY(${offset}px)`;
    const over = Math.min(
      shownQueue.length - 1,
      Math.max(0, drag.from + Math.round(offset / drag.rowHeight)),
    );
    if (over !== drag.over) {
      drag.over = over;
      setOverIndex(over);
    }
  };

  const endQueueDrag = (commit: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    // The lifted row's offset is left for React to clear in the same render
    // that lands the new order, so it never snaps back to its old slot for a
    // frame first. The slides are switched off so nothing moves twice.
    setQueueSettling(true);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => setQueueSettling(false)),
    );
    setDragIndex(null);
    setOverIndex(null);
    if (commit && drag.over !== drag.from) {
      const order = [...shownQueue];
      const [moved] = order.splice(drag.from, 1);
      order.splice(drag.over, 0, moved);
      setDroppedOrder({ base: queueTracks, order });
      onReorderQueue(drag.from, drag.over);
    }
  };

  /** How far row `index` steps aside to open the gap for the lifted row. */
  const queueShift = (index: number): number => {
    const drag = dragRef.current;
    if (dragIndex == null || overIndex == null || !drag) return 0;
    if (index === dragIndex) return 0;
    if (dragIndex < overIndex && index > dragIndex && index <= overIndex) {
      return -drag.rowHeight;
    }
    if (dragIndex > overIndex && index >= overIndex && index < dragIndex) {
      return drag.rowHeight;
    }
    return 0;
  };

  // The touch listeners below are set up once, so they reach the latest
  // handlers through a ref.
  const queueGesture = useRef({ moveQueueDrag, endQueueDrag, cancelQueueHold });
  queueGesture.current = { moveQueueDrag, endQueueDrag, cancelQueueHold };

  // Touch backs up the pointer events. A long press can make the browser
  // cancel the pointer while the finger stays down, so the hold and the drag
  // also follow the plain touch events, which keep coming until the finger
  // lifts. A held or lifted row must not scroll the list either, and pointer
  // events alone cannot stop a scroll once a touch has begun, so touchmove
  // is non-passive.
  useEffect(() => {
    const list = queueListRef.current;
    if (!list) return;
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (dragRef.current) {
        if (event.cancelable) event.preventDefault();
        if (touch) queueGesture.current.moveQueueDrag(touch.clientY);
        return;
      }
      const hold = holdRef.current;
      if (hold && touch) {
        hold.lastY = touch.clientY;
        if (
          Math.hypot(touch.clientX - hold.startX, touch.clientY - hold.startY) >
          HOLD_SLOP_PX
        ) {
          queueGesture.current.cancelQueueHold();
        }
      }
    };
    const onTouchEnd = () => {
      queueGesture.current.cancelQueueHold();
      queueGesture.current.endQueueDrag(true);
    };
    const onTouchCancel = () => {
      queueGesture.current.cancelQueueHold();
      queueGesture.current.endQueueDrag(false);
    };
    // A held row the list starts scrolling under was a scroll after all.
    const onScroll = () => {
      if (!dragRef.current) queueGesture.current.cancelQueueHold();
    };
    list.addEventListener("touchmove", onTouchMove, { passive: false });
    list.addEventListener("touchend", onTouchEnd);
    list.addEventListener("touchcancel", onTouchCancel);
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      list.removeEventListener("touchmove", onTouchMove);
      list.removeEventListener("touchend", onTouchEnd);
      list.removeEventListener("touchcancel", onTouchCancel);
      list.removeEventListener("scroll", onScroll);
    };
  }, []);

  useEffect(() => () => cancelQueueHold(), []);

  const bassGain = readBassGain(eqSettings.bands);
  const trebleGain = readTrebleGain(eqSettings.bands);

  const applyBassGain = (gain: number) => {
    onEqBandsChange(buildWeightedToneBands(gain, trebleGain));
  };

  const applyTrebleGain = (gain: number) => {
    onEqBandsChange(buildWeightedToneBands(bassGain, gain));
  };

  // Dragging lowers the page's top edge toward the mini player, the same
  // cut the close fold ends on, so letting go or reaching the bar carries
  // straight on into the fold with nothing to jump.
  // The contents ride down with the edge and, below the header, fade as they go
  // (`--mnp-drag` and `--mnp-drag-progress` in App.css).
  const dragVars = (offset: number) => ({
    "--mnp-drag": `${offset}px`,
    "--mnp-drag-progress": Math.min(1, offset / Math.max(1, dockTop())),
  });
  const pageDragStyle = (
    !isPageClosing && (pageDismiss.dragging || pageDismiss.offset > 0)
      ? {
          clipPath: `inset(${pageDismiss.offset}px 0 0 0 round ${Math.min(16, pageDismiss.offset / 4)}px)`,
          ...dragVars(pageDismiss.offset),
        }
      : pageDismissing
        ? dragVars(dismissOffset)
        : undefined
  ) as React.CSSProperties | undefined;

  const sheetDragStyle =
    sheetOpen && (sheetDismiss.dragging || sheetDismiss.offset > 0)
      ? { transform: `translateY(${sheetDismiss.offset}px)` }
      : undefined;

  return (
    <div
      className={`mobile-now-playing${entered && !isPageClosing ? " mnp-open" : ""}${isPageClosing ? " mnp-closing" : ""}${view !== "cover" ? " mnp-expanded" : ""}${pageDismiss.dragging ? " mnp-dragging" : ""}`}
      style={pageDragStyle}
    >
      <div className="mnp-header" {...pageDismiss.bind}>
        <button
          className="mnp-icon-btn"
          onClick={handleHeaderBack}
          type="button"
          aria-label={
            menuOpen || view !== "cover" ? "Go back" : "Minimize player"
          }
        >
          <BiChevronDown />
        </button>
        <span className="mnp-header-label">
          {isOnlineSong(track) ? (
            <OnlineLabel />
          ) : (
            isRemote(track) && (
              <BiCloud
                className="mnp-remote"
                title="Playing from another device"
                aria-label="Playing from another device"
              />
            )
          )}
          {castName ? (
            <span className="mnp-cast">
              <BiDevices aria-hidden />
              Playing on {castName}
            </span>
          ) : playingFrom ? (
            <span className="mnp-cast">
              <BiDevices aria-hidden />
              From {playingFrom}
            </span>
          ) : (
            "Now Playing"
          )}
        </span>
        <button
          className={`mnp-icon-btn ${isFavorite ? "active" : ""}`}
          onClick={onToggleFavorite}
          type="button"
          aria-label={isFavorite ? "Remove from Favorites" : "Add to Favorites"}
        >
          {isFavorite ? <BiSolidHeart /> : <BiHeart />}
        </button>
      </div>

      <div className="mnp-body">
        <div
          className={`mnp-layer mnp-cover-wrap ${view === "cover" ? "mnp-layer-active" : ""}`}
          {...(view === "cover" && !menuOpen
            ? {
                ...pageDismiss.bind,
                onClick: (event) => {
                  pageDismiss.bind.onClick?.(event);
                  // Ignore the click that ends a drag-dismiss gesture.
                  if (event.defaultPrevented || !coverOpensLyrics) return;
                  onViewChange("lyrics");
                },
              }
            : undefined)}
          role={coverOpensLyrics ? "button" : undefined}
          tabIndex={coverOpensLyrics ? 0 : undefined}
          aria-label={coverOpensLyrics ? "Open lyrics" : undefined}
          onKeyDown={
            coverOpensLyrics
              ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onViewChange("lyrics");
                  }
                }
              : undefined
          }
        >
          <Artwork
            track={track}
            overrideSrc={fullCover}
            fallback={coverLetters}
            className="mnp-cover"
          />
        </div>

        <div
          className={`mnp-layer mnp-lyrics-scroll ${view === "lyrics" ? "mnp-layer-active" : ""}`}
          onScroll={lyricsScrollHandlers.onLyricsScroll}
          onTouchStart={lyricsScrollHandlers.onLyricsTouchStart}
          onWheel={lyricsScrollHandlers.onLyricsWheel}
        >
          {timedLyrics ? (
            <LyricsLines
              lines={timedLyrics}
              activeIndex={activeLyricIndex}
              position={displayPosition}
              isPlaying={isPlaying}
              onSeekToLine={onSeekCommit}
              activeLineRef={activeLineRef}
            />
          ) : lyricsText ? (
            <pre>{lyricsText}</pre>
          ) : (
            <p className="lyrics-empty">No lyrics available</p>
          )}
          {lyricsText && (
            <p className="lyrics-source">
              {lyricsSource === "lrclib"
                ? "Lyrics provided by LRCLIB"
                : "Lyrics pulled from the file"}
            </p>
          )}
        </div>

        <div
          ref={queueListRef}
          className={`mnp-layer mnp-queue-scroll ${view === "queue" ? "mnp-layer-active" : ""}${dragIndex != null ? " is-reordering" : ""}${queueSettling ? " is-settling" : ""}`}
        >
          <div className="mnp-queue-header">
            <span>Up Next</span>
            {shownQueue.length > 0 && (
              <button
                className="btn-ghost btn-sm"
                onClick={onClearQueue}
                type="button"
              >
                Clear
              </button>
            )}
          </div>
          {shownQueue.length === 0 ? (
            <div className="queue-empty">
              <p>Queue is empty</p>
              <span>Add tracks with "Play Next" or "Add to Queue"</span>
            </div>
          ) : (
            <VirtualizedList
              count={shownQueue.length}
              estimateSize={58}
              overscan={12}
              scrollSelector=".mnp-queue-scroll"
              className="mnp-queue-list"
            >
              {(index) => {
                const qTrack = shownQueue[index];
                if (!qTrack) return null;
                const isCurrent = queueCurrentIndex === index;
                const shift = queueShift(index);
                return (
                  <div
                    data-queue-index={index}
                    className={`queue-item mnp-queue-item${isCurrent ? " active" : ""}${dragIndex === index ? " is-dragging" : ""}${holdingIndex === index ? " is-holding" : ""}`}
                    // The lifted row is moved by hand, so React leaves it be.
                    style={
                      dragIndex === index
                        ? undefined
                        : { transform: shift ? `translateY(${shift}px)` : "" }
                    }
                    onContextMenu={(e) => e.preventDefault()}
                    onPointerDown={(e) => {
                      if (dragRef.current || e.button > 0) return;
                      dragMovedRef.current = false;
                      const el = e.currentTarget;
                      const pointerId = e.pointerId;
                      const hold = {
                        timer: 0,
                        index,
                        startX: e.clientX,
                        startY: e.clientY,
                        lastY: e.clientY,
                        pointerId,
                        el,
                      };
                      hold.timer = window.setTimeout(() => {
                        if (holdRef.current !== hold) return;
                        startQueueDrag(index, el, hold.lastY, pointerId);
                      }, HOLD_TO_DRAG_MS);
                      holdRef.current = hold;
                      setHoldingIndex(index);
                    }}
                    onPointerMove={(e) => {
                      if (dragRef.current) {
                        moveQueueDrag(e.clientY);
                        return;
                      }
                      const hold = holdRef.current;
                      if (!hold || hold.pointerId !== e.pointerId) return;
                      hold.lastY = e.clientY;
                      if (
                        Math.hypot(
                          e.clientX - hold.startX,
                          e.clientY - hold.startY,
                        ) <= HOLD_SLOP_PX
                      ) {
                        return;
                      }
                      // A mouse dragging a row means to move it. A finger
                      // moving before the hold is up is scrolling the list.
                      if (e.pointerType === "mouse") {
                        startQueueDrag(
                          hold.index,
                          hold.el,
                          hold.startY,
                          e.pointerId,
                        );
                        moveQueueDrag(e.clientY);
                      } else {
                        cancelQueueHold();
                      }
                    }}
                    onPointerUp={() => {
                      cancelQueueHold();
                      endQueueDrag(true);
                    }}
                    onPointerCancel={(e) => {
                      // A touch carries on through its touch events, which
                      // end it when the finger lifts.
                      if (e.pointerType === "touch") return;
                      cancelQueueHold();
                      endQueueDrag(false);
                    }}
                    onClick={() => {
                      if (dragMovedRef.current) {
                        dragMovedRef.current = false;
                        return;
                      }
                      onPlayFromQueue(index);
                    }}
                  >
                    <button
                      className="mnp-queue-handle"
                      type="button"
                      title="Drag to reorder"
                      aria-label="Drag to reorder"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        const row =
                          e.currentTarget.closest<HTMLElement>(
                            ".mnp-queue-item",
                          );
                        if (row) {
                          startQueueDrag(index, row, e.clientY, e.pointerId);
                        }
                      }}
                    >
                      <BiGridVertical />
                    </button>
                    <span className="mnp-queue-thumb-wrap">
                      <Artwork
                        track={qTrack}
                        fallback={getTrackTitle(qTrack)
                          .slice(0, 1)
                          .toUpperCase()}
                        className="queue-thumb"
                      />
                      {isCurrent && isPlaying && (
                        <span className="mnp-queue-playing" aria-hidden>
                          <span className="mini-bars">
                            <i />
                            <i />
                            <i />
                          </span>
                        </span>
                      )}
                    </span>
                    <div className="queue-item-info">
                      <div className="queue-item-name">
                        {getTrackTitle(qTrack)}
                      </div>
                      <div className="queue-item-artist">{qTrack.artist}</div>
                    </div>
                    <div className="queue-item-actions">
                      <button
                        className="queue-item-remove"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveFromQueue(index);
                        }}
                        title="Remove from queue"
                        aria-label="Remove from queue"
                        type="button"
                      >
                        <BiX />
                      </button>
                    </div>
                  </div>
                );
              }}
            </VirtualizedList>
          )}
        </div>
      </div>

      <div className="mnp-meta">
        <div className="mnp-title" title={title}>
          {title}
        </div>
        <div className="mnp-meta-row">
          <button
            className="mnp-artist"
            onClick={() => track.artist && onOpenArtist(track.artist)}
            type="button"
            disabled={!track.artist}
          >
            {track.artist || "Unknown artist"}
          </button>
          {track.album && (
            <button
              className="mnp-album"
              onClick={() =>
                onOpenAlbum(track.album, track.album_artist || track.artist)
              }
              type="button"
            >
              {track.album}
            </button>
          )}
        </div>
      </div>

      <div className="mnp-seek-row">
        {waveformEnabled ? (
          <WaveformSeek
            path={track.path}
            position={displayPosition}
            duration={displayDuration}
            playing={isPlaying}
            speed={speed}
            onSeekChange={onSeekChange}
            onSeekCommit={onSeekCommit}
            fallback={seekSlider}
          />
        ) : (
          seekSlider
        )}
        <div className="mnp-seek-times">
          <span>{formatTime(displayPosition)}</span>
          <span>{formatTime(displayDuration)}</span>
        </div>
      </div>

      <div className="mnp-controls">
        {onReshuffleMashup ? (
          <MashupButton onReshuffle={onReshuffleMashup} />
        ) : (
          <button
            className={`control-btn shuffle-btn ${playbackMode.shuffle ? "active" : ""}`}
            onClick={onToggleShuffle}
            type="button"
            title="Shuffle"
          >
            <BiShuffle />
          </button>
        )}
        <button
          className="control-btn"
          onClick={onPrevious}
          disabled={!canSkip}
          type="button"
          title="Previous"
        >
          <BiSkipPrevious />
        </button>
        <button
          className="control-btn play-pause-btn mnp-play-btn"
          onClick={onPlayPause}
          type="button"
          title={isPlaying ? "Pause" : "Play"}
        >
          {isBuffering ? (
            <span
              className="spinner buffering-spinner"
              aria-label="Buffering"
            />
          ) : isPlaying ? (
            <BiPause />
          ) : (
            <BiPlay />
          )}
        </button>
        <button
          className="control-btn"
          onClick={onNext}
          disabled={!canSkip}
          type="button"
          title="Next"
        >
          <BiSkipNext />
        </button>
        <button
          className={`control-btn repeat-btn ${playbackMode.repeat !== "off" ? "active" : ""} ${playbackMode.repeat === "one" ? "repeat-one" : ""}`}
          onClick={onCycleRepeat}
          type="button"
          title="Repeat"
        >
          <BiRepeat />
        </button>
      </div>

      <div className="mnp-actions">
        <button
          className={`mnp-action-btn ${view === "lyrics" ? "active" : ""}`}
          onClick={() => onViewChange(view === "lyrics" ? "cover" : "lyrics")}
          type="button"
          title="Lyrics"
          aria-label="Toggle lyrics"
          aria-pressed={view === "lyrics"}
        >
          <BiAlignLeft />
          <span>Lyrics</span>
        </button>
        <button
          className={`mnp-action-btn ${view === "queue" ? "active" : ""}`}
          onClick={() => onViewChange(view === "queue" ? "cover" : "queue")}
          type="button"
          title="Queue"
          aria-label="Toggle queue"
          aria-pressed={view === "queue"}
        >
          <BiListUl />
          <span>Queue</span>
        </button>
        <SleepTimerButton
          status={sleepTimer}
          onSet={onSetSleepTimer}
          className="mnp-action-btn"
          showLabel
        />
        <button
          className={`mnp-action-btn${castName ? " casting" : ""}${menuOpen && sheetKind === "devices" ? " active" : ""}`}
          onClick={openDevices}
          type="button"
          title="Devices"
          aria-label="Choose where music plays"
        >
          <BiDevices />
          <span>Devices</span>
        </button>
        <button
          className={`mnp-action-btn ${menuOpen && sheetKind === "playback" ? "active" : ""}`}
          onClick={openSheet}
          type="button"
          title="Volume & Equalizer"
          aria-label="Open volume and equalizer"
        >
          <BiSliderAlt />
          <span>Sound</span>
        </button>
      </div>

      {sheetMounted && (
        <>
          <button
            className={`mnp-sheet-backdrop${sheetOpen ? " mnp-sheet-open" : ""}`}
            onClick={closeSheet}
            type="button"
            aria-label="Close menu"
          />
          <div
            className={`mnp-sheet${sheetOpen ? " mnp-sheet-open" : ""}${sheetDismiss.dragging ? " mnp-sheet-dragging" : ""}`}
            role="dialog"
            aria-label={
              sheetKind === "devices" ? "Devices" : "Volume and equalizer"
            }
            style={sheetDragStyle}
          >
            <div className="mnp-sheet-handle" {...sheetDismiss.bind} />
            <div className="mnp-sheet-header" {...sheetDismiss.bind}>
              <h3>{sheetKind === "devices" ? "Devices" : "Playback"}</h3>
              <button
                className="mnp-icon-btn"
                onClick={closeSheet}
                type="button"
                aria-label="Close"
              >
                <BiX />
              </button>
            </div>
            {sheetKind === "devices" ? (
              <div className="mnp-sheet-scroll">{devices}</div>
            ) : (
              <div className="mnp-sheet-scroll">
                <div
                  className={`mnp-volume-section${hideVolume ? " mnp-volume-section--no-volume" : ""}`}
                >
                  <ToneDial
                    label="Bass"
                    gain={bassGain}
                    onChange={applyBassGain}
                    size={hideVolume ? 120 : 104}
                  />
                  {!hideVolume && (
                    <VolumeDial value={volumeValue} onChange={onVolumeChange} />
                  )}
                  <ToneDial
                    label="Treble"
                    gain={trebleGain}
                    onChange={applyTrebleGain}
                    size={hideVolume ? 120 : 104}
                  />
                </div>
                <div className="mnp-speed-section">
                  <SpeedRow
                    id="mnp-speed-range"
                    speed={speed}
                    onChange={onSpeedChange}
                  />
                </div>
                <div className="mnp-eq-section">
                  <div className="mnp-eq-header">
                    <span>Equalizer</span>
                    <label className="eq-enable">
                      <input
                        type="checkbox"
                        checked={eqSettings.enabled}
                        onChange={(e) => onEqEnabledChange(e.target.checked)}
                      />
                      On
                    </label>
                  </div>
                  <Select
                    className="eq-preset-select mnp-eq-preset"
                    value=""
                    placeholder="Presets"
                    options={EQ_PRESETS.map((preset) => ({
                      value: preset.id,
                      label: preset.label,
                    }))}
                    onChange={onEqPreset}
                    aria-label="EQ preset"
                  />
                  <div
                    className={`mnp-eq-bands ${eqSettings.enabled ? "" : "disabled"}`}
                  >
                    {EQ_BAND_LABELS.map((label, index) => (
                      <div className="eq-band" key={label}>
                        <span className="eq-band-gain">
                          {(eqSettings.bands[index] ?? 0) > 0 ? "+" : ""}
                          {(eqSettings.bands[index] ?? 0).toFixed(0)}
                        </span>
                        <input
                          type="range"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={eqSettings.bands[index] ?? 0}
                          onChange={(e) =>
                            onEqBandChange(index, Number(e.target.value))
                          }
                          aria-label={`${label} Hz`}
                        />
                        <span className="eq-band-label">{label}</span>
                      </div>
                    ))}
                  </div>
                  <button
                    className="btn-ghost btn-sm mnp-eq-reset"
                    onClick={onEqReset}
                    type="button"
                  >
                    Reset EQ
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
