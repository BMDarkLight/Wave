import Select from "./Select";
import { useEffect, useState } from "react";
import { BiRefresh } from "react-icons/bi";
import {
  safeInvoke,
  listOutputDevices,
  setOutputDevice,
} from "../utils/player";
import { connectWaveAddress } from "../utils/peers";

interface Endpoint {
  id: string;
  name: string;
}
interface BluetoothInfo {
  addresses: string[];
  receiver: string | null;
  active: string | null;
  inputs: Endpoint[];
  outputs: Endpoint[];
  problem: string | null;
}

export default function BluetoothDevices({
  mode,
  enabled,
  onChanged,
}: {
  mode: "bluetooth" | "host";
  enabled: boolean;
  onChanged: () => void;
}) {
  const host = mode === "host";
  const [info, setInfo] = useState<BluetoothInfo | null>(null);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [speakers, setSpeakers] = useState<string[]>([]);
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const load = async () => {
    const next = await safeInvoke<BluetoothInfo>("bluetooth_info");
    setInfo(next);
    setInput(next.inputs[0]?.id ?? "");
    setOutput("");
    setSpeakers(await listOutputDevices().catch(() => []));
  };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const receiver = async (id: string | null) => {
    await safeInvoke("bluetooth_receiver", {
      input: id,
      output: output || null,
    });
    await load();
  };
  useEffect(() => {
    const start = setTimeout(() => {
      void run(load);
    }, 0);
    return () => clearTimeout(start);
  }, []);
  return (
    <div className="wdev-card bt-panel">
      <div className="bt-content">
        <div className="bt-line">
          <strong>
            {host ? "Use this device as a speaker" : "Connect over Bluetooth"}
          </strong>
          <button
            type="button"
            className="btn-ghost btn-sm"
            disabled={busy}
            onClick={() => void run(load)}
          >
            <BiRefresh /> Refresh
          </button>
        </div>
        {!host && enabled && (
          <>
            <p>
              Pair in Bluetooth settings and enable a personal area network
              (PAN) or tethering. Connect using the address on the other Wave to
              share songs and play in either direction.
            </p>
            {info && (
              <p>
                {info.addresses.length
                  ? "This Wave · " + info.addresses.join(", ")
                  : "No Bluetooth network address detected. You can also enter the other device’s address manually."}
              </p>
            )}
            <form
              className="bt-line"
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  await connectWaveAddress(address);
                  setStatus(
                    "Connected. Choose the device below to share or play there.",
                  );
                  onChanged();
                });
              }}
            >
              <input
                className="modal-input"
                aria-label="Other Wave Bluetooth network address"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Other Wave’s IP:port"
              />
              <button
                className="btn-primary btn-sm"
                disabled={busy || !address.trim()}
              >
                Connect
              </button>
            </form>
          </>
        )}
        {host && enabled && (
          <>
            <p>
              On the other Wave, select this device and choose Play there. Use
              Wi-Fi or a Bluetooth network. Wave plays through the output you
              select here.
            </p>
            {speakers.length > 0 && (
              <label>
                Play incoming Wave songs on
                <Select
                  aria-label="Wave speaker"
                  placeholder="Choose playback device…"
                  value={speaker}
                  disabled={busy}
                  allowDeselect
                  onChange={(name) =>
                    void run(async () => {
                      await setOutputDevice(name);
                      setSpeaker(name);
                      setStatus(
                        name
                          ? "Wave output · " + name
                          : "Wave output · Default",
                      );
                    })
                  }
                  options={speakers.map((name) => ({
                    label: name,
                    value: name,
                  }))}
                />
              </label>
            )}
          </>
        )}
        {host && info?.receiver && (
          <>
            <strong>Receive Bluetooth audio from another app</strong>
            <p>
              Pair the phone or computer in system settings and refresh. Choose
              this device as its media output.{" "}
              {info.outputs.length === 0 &&
                "Audio plays through your system output."}
            </p>
            {info.active ? (
              <div className="bt-line">
                <span>Receiving from {info.active}</span>
                <button
                  className="btn-ghost btn-sm"
                  disabled={busy}
                  onClick={() => void run(() => receiver(null))}
                >
                  Disconnect
                </button>
              </div>
            ) : (
              <>
                <Select
                  aria-label="Bluetooth audio source"
                  placeholder="No Bluetooth media sources detected"
                  value={input}
                  disabled={busy || !info.inputs.length}
                  onChange={setInput}
                  options={info.inputs.map((item) => ({
                    label: item.name,
                    value: item.id,
                  }))}
                />
                {info.outputs.length > 0 && (
                  <Select
                    aria-label="Speaker output"
                    value={output}
                    onChange={setOutput}
                    options={[
                      { label: "Default output", value: "" },
                      ...info.outputs.map((item) => ({
                        label: item.name,
                        value: item.id,
                      })),
                    ]}
                  />
                )}
                <button
                  disabled={busy || !input}
                  className="btn-primary btn-sm"
                  onClick={() => void run(() => receiver(input))}
                >
                  Receive audio
                </button>
              </>
            )}
          </>
        )}
        {host && info?.problem && <p className="modal-error">{info.problem}</p>}
        {error && (
          <p className="modal-error" role="alert">
            {error}
          </p>
        )}
        <span role="status">{busy ? "Connecting…" : status}</span>
      </div>
    </div>
  );
}
