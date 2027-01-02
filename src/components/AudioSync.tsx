import { useEffect, useRef, useState } from "react";
import { BiTime } from "react-icons/bi";
import { saveDelay, useSavedDelay } from "../utils/audioSync";
import { safeInvoke } from "../utils/player";
import { isMobileHost } from "../utils/platform";

export default function AudioSync({
  android,
  output,
}: {
  android: boolean;
  output: string;
}) {
  const delay = useSavedDelay(output);
  const [mobile, setMobile] = useState(false);
  const [running, setRunning] = useState(false);
  const [flash, setFlash] = useState(false);
  const [error, setError] = useState("");
  const delayRef = useRef(delay);
  const audio = useRef<AudioContext | null>(null);
  useEffect(() => {
    void isMobileHost().then(setMobile);
  }, []);
  useEffect(() => {
    delayRef.current = delay;
  }, [delay]);
  useEffect(() => {
    if (!running) return;
    const context = audio.current;
    let light = 0,
      dim = 0;
    let stopped = false;
    const fail = () => {
      if (stopped) return;
      setError("Couldn’t play the click. Check your audio output.");
      setRunning(false);
    };
    const tick = () => {
      if (android) void safeInvoke("calibration_click").catch(fail);
      else if (context) {
        const time = context.currentTime;
        const tone = context.createOscillator(),
          gain = context.createGain();
        tone.frequency.value = 1000;
        gain.gain.setValueAtTime(0.15, time);
        gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.03);
        tone.connect(gain).connect(context.destination);
        tone.start(time);
        tone.stop(time + 0.035);
      }
      light = window.setTimeout(() => {
        setFlash(true);
        dim = window.setTimeout(() => setFlash(false), 105);
      }, delayRef.current);
    };
    const hide = () => {
      if (document.hidden) setRunning(false);
    };
    document.addEventListener("visibilitychange", hide);
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(light);
      clearTimeout(dim);
      setFlash(false);
      document.removeEventListener("visibilitychange", hide);
      if (context) void context.close();
      audio.current = null;
    };
  }, [running, android]);
  const toggle = () => {
    if (running) {
      setRunning(false);
      return;
    }
    setError("");
    if (!android) {
      try {
        const ctx = new AudioContext();
        audio.current = ctx;
        void ctx.resume().catch(() => {
          if (audio.current === ctx) {
            setError("Audio is unavailable.");
            setRunning(false);
          }
        });
      } catch {
        setError("Audio is unavailable.");
        return;
      }
    }
    setRunning(true);
  };
  return (
    <section className="mset-section">
      <h2>
        <BiTime />
        Bluetooth sync
      </h2>
      <div className="mset-card sync-card">
        <div className="mset-row">
          <div className="sync-signal">
            <span aria-hidden className={flash ? "is-lit" : ""} />
            Metronome
          </div>
          <button
            type="button"
            className="btn-secondary btn-sm"
            aria-pressed={running}
            onClick={toggle}
          >
            {running ? "Stop" : "Start"} test
          </button>
        </div>
        <div className="mset-row sync-adjust">
          <label htmlFor="sync-delay">
            Visual delay <output>{delay} ms</output>
          </label>
          <input
            id="sync-delay"
            type="range"
            min="0"
            max="600"
            step="5"
            value={delay}
            aria-valuetext={delay + " milliseconds"}
            onChange={(event) => saveDelay(output, Number(event.target.value))}
          />
          <div>
            <button
              type="button"
              onClick={() => saveDelay(output, Math.max(0, delay - 5))}
              disabled={!delay}
            >
              −5 ms
            </button>
            <button
              type="button"
              onClick={() => saveDelay(output, 0)}
              disabled={!delay}
            >
              Reset
            </button>
            <button
              type="button"
              onClick={() => saveDelay(output, Math.min(600, delay + 5))}
              disabled={delay >= 600}
            >
              +5 ms
            </button>
          </div>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <p className="mset-hint">
        Start the test and move the slider until the flash matches the click.
        Wave saves the delay for lyrics, waveform and progress.{" "}
        {mobile
          ? "It applies only on Bluetooth."
          : "The setting follows the selected Wave output."}
      </p>
    </section>
  );
}
