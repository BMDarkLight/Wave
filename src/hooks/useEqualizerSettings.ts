/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useEffect, useRef, useState } from "react";
import {
  EQ_PRESETS,
  getAnimationsEnabled,
  getAutoLyricsDownload,
  getLibraryOrganizerEnabled,
  getGlassEffectsEnabled,
  getReduceMotionEnabled,
  getWaveformSeekEnabled,
  getCrossfadeDuration,
  getEqSettings,
  getGaplessEnabled,
  getVolumeNormalizationEnabled,
  setAnimationsEnabled,
  setAutoLyricsDownload,
  setLibraryOrganizerEnabled,
  setGlassEffectsEnabled,
  setReduceMotionEnabled,
  setWaveformSeekEnabled,
  setCrossfadeDuration,
  setEqBands,
  setEqEnabled,
  setGaplessEnabled,
  setVolumeNormalizationEnabled,
  type EqSettings,
} from "../utils/player";
import { applyGlassEffects, applyMotion } from "../utils/appearance";
import { formatInvokeError } from "../utils/errors";

export function useEqualizerSettings(
  setError: (message: string | null) => void,
) {
  const [showEqPanel, setShowEqPanel] = useState(false);
  const [eqSettings, setEqSettings] = useState<EqSettings>({
    bands: Array(10).fill(0),
    enabled: false,
  });
  const [crossfadeDuration, setCrossfadeDurationState] = useState(0.0);
  const crossfadeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [gaplessEnabled, setGaplessEnabledState] = useState(true);
  const [volumeNormalizationEnabled, setVolumeNormalizationEnabledState] =
    useState(false);
  const [organizerEnabled, setOrganizerEnabled] = useState(false);
  const [autoLyricsDownload, setAutoLyricsDownloadState] = useState(true);
  // Off until the saved value arrives, so a launch never starts analysing a
  // track for someone who turned the waveform off.
  const [waveformSeekEnabled, setWaveformSeekEnabledState] = useState(false);
  const [glassEffectsEnabled, setGlassEffectsEnabledState] = useState(true);
  const [animationsEnabled, setAnimationsEnabledState] = useState(true);
  const [reduceMotionEnabled, setReduceMotionEnabledState] = useState(false);
  // The seek bar, the glass and the motion are on screen from the start, so
  // read these at launch rather than waiting for the panels that load the rest.
  useEffect(() => {
    getWaveformSeekEnabled()
      .then(setWaveformSeekEnabledState)
      .catch(() => {});
    getGlassEffectsEnabled()
      .then(setGlassEffectsEnabledState)
      .catch(() => {});
    getAnimationsEnabled()
      .then(setAnimationsEnabledState)
      .catch(() => {});
    getReduceMotionEnabled()
      .then(setReduceMotionEnabledState)
      .catch(() => {});
  }, []);
  useEffect(
    () => applyGlassEffects(glassEffectsEnabled),
    [glassEffectsEnabled],
  );
  useEffect(
    () => applyMotion(animationsEnabled, reduceMotionEnabled),
    [animationsEnabled, reduceMotionEnabled],
  );
  const [eqAnchor, setEqAnchor] = useState<{
    bottom: number;
    right: number;
  } | null>(null);
  const volumeIconRef = useRef<HTMLButtonElement>(null);

  const loadEqSettings = async () => {
    try {
      const settings = await getEqSettings();
      const bands = Array.from(
        { length: 10 },
        (_, i) => settings.bands[i] ?? 0,
      );
      setEqSettings({ bands, enabled: settings.enabled });
      const crossfade = await getCrossfadeDuration();
      setCrossfadeDurationState(crossfade);
      const gapless = await getGaplessEnabled();
      setGaplessEnabledState(gapless);
      const volumeNormalization = await getVolumeNormalizationEnabled();
      setVolumeNormalizationEnabledState(volumeNormalization);
      const autoLyrics = await getAutoLyricsDownload();
      setAutoLyricsDownloadState(autoLyrics);
      setOrganizerEnabled(await getLibraryOrganizerEnabled());
      setWaveformSeekEnabledState(await getWaveformSeekEnabled());
      setGlassEffectsEnabledState(await getGlassEffectsEnabled());
      setAnimationsEnabledState(await getAnimationsEnabled());
      setReduceMotionEnabledState(await getReduceMotionEnabled());
    } catch (err) {
      console.error("Failed to load EQ settings", err);
    }
  };

  const handleToggleEqPanel = async () => {
    if (showEqPanel) {
      setShowEqPanel(false);
      setEqAnchor(null);
      return;
    }
    await loadEqSettings();
    if (volumeIconRef.current) {
      const rect = volumeIconRef.current.getBoundingClientRect();
      setEqAnchor({
        bottom: window.innerHeight - rect.top + 8,
        right: Math.max(12, window.innerWidth - rect.right),
      });
    }
    setShowEqPanel(true);
  };

  const handleEqEnabled = async (enabled: boolean) => {
    const previous = eqSettings;
    setEqSettings((s) => ({ ...s, enabled }));
    try {
      await setEqEnabled(enabled);
    } catch (err) {
      setEqSettings(previous);
      setError(formatInvokeError(err, "Failed to toggle equalizer"));
    }
  };

  const handleEqBandChange = async (index: number, gain: number) => {
    const bands = eqSettings.bands.map((value, i) =>
      i === index ? gain : value,
    );
    setEqSettings((s) => ({ ...s, bands, enabled: true }));
    try {
      await setEqBands(bands);
      if (!eqSettings.enabled) await setEqEnabled(true);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to update EQ band"));
      await loadEqSettings();
    }
  };

  const handleEqBandsChange = async (bands: number[]) => {
    setEqSettings((s) => ({ ...s, bands, enabled: true }));
    try {
      await setEqBands(bands);
      if (!eqSettings.enabled) await setEqEnabled(true);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to update equalizer"));
      await loadEqSettings();
    }
  };

  const handleEqPreset = async (presetId: string) => {
    const preset = EQ_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const bands = [...preset.bands];
    setEqSettings({ bands, enabled: true });
    try {
      await setEqBands(bands);
      await setEqEnabled(true);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to apply EQ preset"));
      await loadEqSettings();
    }
  };

  const handleEqReset = async () => {
    await handleEqPreset("flat");
  };

  const handleCrossfadeChange = (duration: number) => {
    const clamped = Math.max(0, Math.min(8, duration));
    setCrossfadeDurationState(clamped);
    if (crossfadeSaveTimer.current) {
      clearTimeout(crossfadeSaveTimer.current);
    }
    crossfadeSaveTimer.current = setTimeout(() => {
      setCrossfadeDuration(clamped).catch(async (err) => {
        setError(formatInvokeError(err, "Failed to set crossfade duration"));
        await loadEqSettings();
      });
    }, 120);
  };

  const handleGaplessChange = async (enabled: boolean) => {
    setGaplessEnabledState(enabled);
    try {
      await setGaplessEnabled(enabled);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to set gapless playback"));
      const gapless = await getGaplessEnabled();
      setGaplessEnabledState(gapless);
    }
  };

  const handleVolumeNormalizationChange = async (enabled: boolean) => {
    setVolumeNormalizationEnabledState(enabled);
    try {
      await setVolumeNormalizationEnabled(enabled);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to set volume normalization"));
      const volumeNormalization = await getVolumeNormalizationEnabled();
      setVolumeNormalizationEnabledState(volumeNormalization);
    }
  };

  const handleOrganizerChange = async (enabled: boolean) => {
    try {
      await setLibraryOrganizerEnabled(enabled);
      setOrganizerEnabled(enabled);
    } catch (err) {
      setError(
        formatInvokeError(err, "Could not save library organizer preference"),
      );
    }
  };

  const handleAutoLyricsDownloadChange = async (enabled: boolean) => {
    setAutoLyricsDownloadState(enabled);
    try {
      await setAutoLyricsDownload(enabled);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to update auto lyric download"));
      const autoLyrics = await getAutoLyricsDownload();
      setAutoLyricsDownloadState(autoLyrics);
    }
  };

  const handleWaveformSeekChange = async (enabled: boolean) => {
    setWaveformSeekEnabledState(enabled);
    try {
      await setWaveformSeekEnabled(enabled);
    } catch (err) {
      setError(
        formatInvokeError(err, "Failed to update the waveform seek bar"),
      );
      setWaveformSeekEnabledState(await getWaveformSeekEnabled());
    }
  };

  const handleGlassEffectsChange = async (enabled: boolean) => {
    setGlassEffectsEnabledState(enabled);
    try {
      await setGlassEffectsEnabled(enabled);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to update the glass effect"));
      setGlassEffectsEnabledState(await getGlassEffectsEnabled());
    }
  };

  const handleAnimationsChange = async (enabled: boolean) => {
    setAnimationsEnabledState(enabled);
    try {
      await setAnimationsEnabled(enabled);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to update animations"));
      setAnimationsEnabledState(await getAnimationsEnabled());
    }
  };

  const handleReduceMotionChange = async (enabled: boolean) => {
    setReduceMotionEnabledState(enabled);
    try {
      await setReduceMotionEnabled(enabled);
    } catch (err) {
      setError(formatInvokeError(err, "Failed to update reduce motion"));
      setReduceMotionEnabledState(await getReduceMotionEnabled());
    }
  };

  return {
    showEqPanel,
    setShowEqPanel,
    eqSettings,
    crossfadeDuration,
    gaplessEnabled,
    volumeNormalizationEnabled,
    autoLyricsDownload,
    organizerEnabled,
    handleOrganizerChange,
    waveformSeekEnabled,
    glassEffectsEnabled,
    animationsEnabled,
    reduceMotionEnabled,
    eqAnchor,
    setEqAnchor,
    volumeIconRef,
    loadEqSettings,
    handleToggleEqPanel,
    handleEqEnabled,
    handleEqBandChange,
    handleEqBandsChange,
    handleEqPreset,
    handleEqReset,
    handleCrossfadeChange,
    handleGaplessChange,
    handleVolumeNormalizationChange,
    handleAutoLyricsDownloadChange,
    handleWaveformSeekChange,
    handleGlassEffectsChange,
    handleAnimationsChange,
    handleReduceMotionChange,
  };
}
