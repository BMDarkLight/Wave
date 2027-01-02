import { useEffect, useState } from "react";
import { BiCheck, BiDevices } from "react-icons/bi";
import { safeInvoke } from "../utils/player";

type Routes = [number, [number, string][]];

export default function AndroidAudioOutput() {
  const [routes, setRoutes] = useState<Routes>([0, []]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let stopped = false;
    const refresh = async () => {
      if (document.hidden || busy) return;
      try {
        const next = await safeInvoke<Routes>("android_audio_routes");
        if (!stopped) setRoutes(next);
      } catch {
        if (!stopped) setError("Couldn’t read the connected audio devices.");
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [busy]);
  const select = async (id: number) => {
    setError("");
    setBusy(true);
    try {
      await safeInvoke("select_android_output", { id });
      setRoutes(([, devices]) => [id, devices]);
      window.dispatchEvent(new Event("wave-output-change"));
    } catch {
      setError(
        "Couldn’t switch outputs. Check the Bluetooth connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  const [selected, devices] = routes;
  const choices: Routes[1] = [[0, "System default"], ...devices];
  return (
    <section className="mset-section">
      <h2>
        <BiDevices />
        Audio output
      </h2>
      <div className="mset-card mset-device-list">
        {choices.map(([id, name]) => (
          <button
            key={id}
            type="button"
            aria-pressed={selected === id}
            disabled={busy}
            className={`mset-row mset-device-row ${selected === id ? "active" : ""}`}
            onClick={() => void select(id)}
          >
            <span className="mset-row-value">{name}</span>
            {selected === id && <BiCheck />}
          </button>
        ))}
      </div>
      <p className="mset-hint">
        {error ||
          (devices.length
            ? "Choose a preferred Bluetooth output for this connection. System default follows Android’s media output."
            : "Connect a speaker or earbuds and enable Media audio in Android’s Bluetooth settings.")}
      </p>
    </section>
  );
}
