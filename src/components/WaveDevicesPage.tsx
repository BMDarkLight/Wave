/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useBackLayer } from "../utils/backLayers";
import { useState } from "react";
import {
  BiChevronLeft,
  BiDevices,
  BiBluetooth,
  BiSpeaker,
  BiChevronDown,
  BiLibrary,
  BiLink,
  BiPlayCircle,
  BiRefresh,
  BiWifi,
} from "react-icons/bi";
import type { SourceSettings } from "../utils/player";
import {
  answerWaveRequest,
  connectWaveAddress,
  connectWavePeer,
  forgetWavePeer,
  syncWavePeer,
  setWaveShare,
  type PeerEvent,
  type WavePeer,
} from "../utils/peers";
import { formatInvokeError } from "../utils/errors";
import DeletePlaylistDialog from "./dialogs/DeletePlaylistDialog";
import BluetoothDevices from "./BluetoothDevices";
import DeviceSync from "./DeviceSync";
import LibrarySharingRow from "./LibrarySharingRow";

function shareLine(peer: WavePeer): string {
  switch (peer.share) {
    case "everything":
      return "Sees your whole library";
    case "songs":
      return `Sees ${peer.share_count} ${peer.share_count === 1 ? "song" : "songs"} of yours`;
    default:
      return "Sees none of your songs";
  }
}

/**
 * Everything about other Waves in one place: finding them, pairing, what
 * each may see, playing on them, and how this one shows up to them.
 */
export default function WaveDevicesPage({
  peers,
  searching,
  onSearch,
  onChanged,
  onChoose,
  setError,
  sourceSettings,
  onSourceSettingsChange,
  castDeviceId,
  onPlayThere,
  onOpenPlaylist,
  onBack,
}: {
  peers: WavePeer[];
  searching: boolean;
  onSearch: () => void;
  onChanged: () => void;
  /** Open the song picker to choose what `peer` sees; `answering` while
   *  its request still waits. */
  onChoose: (peer: PeerEvent, answering: boolean) => void;
  setError: (message: string | null) => void;
  sourceSettings: SourceSettings;
  onSourceSettingsChange: (next: SourceSettings) => void;
  /** The paired Wave music plays on, if any. */
  castDeviceId: string | null;
  onPlayThere: (peer: WavePeer) => void;
  onOpenPlaylist: (id: string) => void;
  /** Back to the Library tab. Only shown on the phone layout. */
  onBack: () => void;
}) {
  const [mode, setMode] = useState<"wifi" | "bluetooth" | "host">("wifi");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [unpair, setUnpair] = useState<WavePeer | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const on = sourceSettings.remote_sources_enabled;

  useBackLayer(
    on && mode === "wifi" && expanded !== null,
    () => setExpanded(null),
    "page",
  );
  useBackLayer(on && mode === "wifi" && typing, () => setTyping(false), "page");
  useBackLayer(unpair !== null, () => setUnpair(null));
  const run = async (
    id: string,
    work: () => Promise<void>,
    failure: string,
  ) => {
    setBusy(id);
    try {
      await work();
    } catch (err) {
      setError(formatInvokeError(err, failure));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  const byName = (a: WavePeer, b: WavePeer) => a.name.localeCompare(b.name);
  const asking = peers.filter((p) => !p.paired && p.asking).sort(byName);
  const paired = peers
    .filter((p) => p.paired)
    .sort((a, b) => Number(b.online) - Number(a.online) || byName(a, b));
  const nearby = peers.filter((p) => !p.paired && !p.asking).sort(byName);

  return (
    <main className="main-content playlist-page wave-devices-page">
      <div className="hero-copy">
        <div className="hero-top">
          <button
            className="mlib-icon-btn playlist-back-btn"
            onClick={onBack}
            type="button"
            title="Back"
            aria-label="Back to library"
          >
            <BiChevronLeft />
          </button>
          <h1>Devices</h1>
          {on && mode !== "host" && (
            <div className="hero-actions">
              <button
                className={`btn-secondary wdev-search${searching ? " searching" : ""}`}
                onClick={onSearch}
                disabled={searching}
                type="button"
                title={searching ? "Searching…" : "Search again"}
                aria-label={
                  searching ? "Searching for other Waves" : "Search again"
                }
              >
                <BiRefresh aria-hidden />
              </button>
            </div>
          )}
        </div>
        <p>Share songs, choose a player or receive audio here.</p>
      </div>

      <section className="wdev-body">
        <div
          className="device-modes"
          role="group"
          aria-label="Device connection"
        >
          {(
            [
              ["wifi", BiWifi, "Wi-Fi"],
              ["bluetooth", BiBluetooth, "Bluetooth"],
              ["host", BiSpeaker, "Host audio"],
            ] as const
          ).map(([id, Icon, label]) => (
            <button
              type="button"
              key={id}
              aria-pressed={mode === id}
              onClick={() => {
                setMode(id);
                setTyping(false);
                if (on && id === "wifi") onSearch();
              }}
            >
              <Icon aria-hidden />
              <span>{label}</span>
            </button>
          ))}
        </div>
        {mode === "host" && (
          <BluetoothDevices
            key="host"
            mode="host"
            enabled={on}
            onChanged={onChanged}
          />
        )}
        {!on ? (
          <div className="wdev-card wdev-off">
            <BiDevices className="wdev-off-icon" aria-hidden />
            <h2>Devices are off</h2>
            <p>
              Turn on Outside Sourcing to find your other Waves on this network
              and let them find this one. Wave connects to nothing while it is
              off.
            </p>
            <button
              className="btn-primary"
              type="button"
              onClick={() =>
                onSourceSettingsChange({
                  ...sourceSettings,
                  remote_sources_enabled: true,
                })
              }
            >
              Turn on Outside Sourcing
            </button>
          </div>
        ) : (
          <>
            {asking.length > 0 && (
              <>
                <h2 className="wdev-section">Wants to share</h2>
                {asking.map((peer) => (
                  <div key={peer.id} className="wdev-card wdev-asking">
                    <DeviceHead peer={peer} hint="Asks to share libraries" />
                    <div className="wdev-actions">
                      <button
                        className="btn-primary btn-sm"
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            peer.id,
                            () =>
                              answerWaveRequest(peer.id, true, {
                                kind: "everything",
                              }),
                            `Couldn't answer ${peer.name}`,
                          )
                        }
                      >
                        Share everything
                      </button>
                      <button
                        className="btn-ghost btn-sm"
                        type="button"
                        disabled={busy !== null}
                        onClick={() => onChoose(peer, true)}
                      >
                        Choose…
                      </button>
                      <button
                        className="btn-ghost btn-sm"
                        type="button"
                        disabled={busy !== null}
                        onClick={() =>
                          void run(
                            peer.id,
                            () =>
                              answerWaveRequest(peer.id, false, {
                                kind: "nothing",
                              }),
                            `Couldn't answer ${peer.name}`,
                          )
                        }
                      >
                        Not now
                      </button>
                    </div>
                  </div>
                ))}
              </>
            )}

            {mode !== "host" && paired.length > 0 && (
              <>
                <h2 className="wdev-section">Paired · {paired.length}</h2>
                {paired.map((peer) => {
                  const here = castDeviceId === peer.id;
                  return (
                    <div key={peer.id} className="wdev-card paired-wave">
                      <DeviceHead
                        peer={peer}
                        hint={`${peer.online ? "Available" : "Offline"} · ${shareLine(peer)}`}
                        live={
                          here
                            ? "Playing there"
                            : peer.playing_from_me
                              ? "Playing from you"
                              : null
                        }
                      />
                      <button
                        type="button"
                        className="device-options"
                        aria-label={"Manage " + peer.name}
                        aria-expanded={expanded === peer.id}
                        onClick={() =>
                          setExpanded(expanded === peer.id ? null : peer.id)
                        }
                      >
                        <BiChevronDown aria-hidden />
                      </button>
                      <DeviceSync peer={peer} />
                      <div className="wdev-actions">
                        {peer.online && (
                          <button
                            className="btn-primary btn-sm wdev-play"
                            type="button"
                            disabled={here || busy !== null}
                            onClick={() => onPlayThere(peer)}
                          >
                            <BiPlayCircle aria-hidden />
                            {here ? "Playing there" : "Play there"}
                          </button>
                        )}
                        <button
                          className="btn-ghost btn-sm"
                          type="button"
                          disabled={
                            busy !== null || peer.sync_state === "syncing"
                          }
                          onClick={() =>
                            void run(
                              peer.id,
                              () => syncWavePeer(peer.id),
                              "Could not sync this Wave",
                            )
                          }
                        >
                          <BiRefresh aria-hidden />{" "}
                          {busy === peer.id
                            ? "Connecting…"
                            : peer.online
                              ? "Sync now"
                              : "Reconnect"}
                        </button>
                        {peer.playlist_id && (
                          <button
                            className="btn-ghost btn-sm"
                            type="button"
                            onClick={() =>
                              onOpenPlaylist(peer.playlist_id as string)
                            }
                          >
                            <BiLibrary aria-hidden /> Shared songs
                          </button>
                        )}
                      </div>
                      {expanded === peer.id && (
                        <div className="wdev-actions peer-options">
                          <small className="wdev-hint">
                            {peer.address.replace(/^http:\/\//, "")}
                          </small>
                          <button
                            className="btn-ghost btn-sm"
                            type="button"
                            disabled={busy !== null}
                            onClick={() => onChoose(peer, false)}
                          >
                            Choose what it sees
                          </button>
                          {peer.share !== "everything" && (
                            <button
                              className="btn-ghost btn-sm"
                              type="button"
                              disabled={busy !== null}
                              onClick={() =>
                                void run(
                                  peer.id,
                                  () =>
                                    setWaveShare(peer.id, {
                                      kind: "everything",
                                    }),
                                  `Couldn't change what ${peer.name} sees`,
                                )
                              }
                            >
                              Share all
                            </button>
                          )}
                          <button
                            className="btn-ghost btn-sm wave-device-forget"
                            type="button"
                            disabled={busy !== null}
                            onClick={() => setUnpair(peer)}
                          >
                            Unpair
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </>
            )}

            {mode !== "host" && (
              <>
                <div className="wdev-section-row">
                  <h2 className="wdev-section">
                    {mode === "bluetooth" ? "Bluetooth network" : "Nearby"}
                  </h2>
                  {mode === "wifi" && (
                    <button
                      className="btn-ghost btn-sm wdev-address-open"
                      type="button"
                      onClick={() => setTyping(!typing)}
                    >
                      <BiLink aria-hidden />{" "}
                      {typing ? "Close" : "Enter address"}
                    </button>
                  )}
                </div>
                {typing && mode === "wifi" && (
                  <AddressForm
                    onConnected={() => {
                      setTyping(false);
                      onChanged();
                    }}
                    onCancel={() => setTyping(false)}
                  />
                )}
                {nearby.map((peer) => (
                  <div key={peer.id} className="wdev-card">
                    <DeviceHead
                      peer={peer}
                      hint={
                        peer.asked
                          ? "Waiting for it to answer…"
                          : "Not paired yet"
                      }
                    />
                    {!peer.asking && (
                      <div className="wdev-actions">
                        <button
                          className="btn-primary btn-sm"
                          type="button"
                          disabled={busy !== null}
                          onClick={() =>
                            void run(
                              peer.id,
                              () => connectWavePeer(peer.id),
                              `Couldn't reach ${peer.name}`,
                            )
                          }
                        >
                          {peer.asked ? "Retry pairing" : "Share libraries"}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
                {searching ? (
                  <div className="wdev-searching" role="status">
                    <span className="import-spinner" aria-hidden /> Looking for
                    Waves…
                  </div>
                ) : (
                  !nearby.length &&
                  !typing && (
                    <p className="wdev-hint device-empty">
                      {mode === "bluetooth"
                        ? "Connect using the other Wave’s Bluetooth network address below."
                        : "Open Wave on both devices and enable Outside Sourcing. Use Enter address if discovery is blocked."}
                    </p>
                  )
                )}
              </>
            )}
            {mode === "bluetooth" && (
              <BluetoothDevices
                key="bluetooth"
                mode="bluetooth"
                enabled={on}
                onChanged={onChanged}
              />
            )}
            {mode !== "bluetooth" && (
              <>
                <h2 className="wdev-section">This device</h2>
                <div className="wdev-card wdev-self">
                  <LibrarySharingRow
                    sourceSettings={sourceSettings}
                    onSourceSettingsChange={onSourceSettingsChange}
                    idPrefix="wdev-"
                  />
                </div>
              </>
            )}
          </>
        )}
      </section>
      {unpair && (
        <DeletePlaylistDialog
          device
          name={unpair.name}
          onCancel={() => setUnpair(null)}
          onConfirm={() => {
            const peer = unpair;
            setUnpair(null);
            void run(
              peer.id,
              () => forgetWavePeer(peer.id),
              "Could not unpair " + peer.name,
            );
          }}
        />
      )}
    </main>
  );
}

/** Reaches a Wave by the address it shows under This device. */
function AddressForm({
  onConnected,
  onCancel,
}: {
  onConnected: () => void;
  onCancel: () => void;
}) {
  const [address, setAddress] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const connect = async () => {
    setConnecting(true);
    setProblem(null);
    try {
      await connectWaveAddress(address);
      onConnected();
    } catch (err) {
      setProblem(formatInvokeError(err, "Couldn't reach that address"));
    } finally {
      setConnecting(false);
    }
  };

  return (
    <form
      className="wdev-card wdev-address"
      onSubmit={(event) => {
        event.preventDefault();
        if (address.trim() && !connecting) void connect();
      }}
    >
      <label className="wdev-address-label" htmlFor="wdev-address">
        Address of the other Wave
      </label>
      <div className="wdev-address-row">
        <input
          id="wdev-address"
          className="mset-key-input"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          placeholder="192.168.1.20"
          value={address}
          autoFocus
          onChange={(event) => setAddress(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onCancel();
          }}
        />
        <div className="wdev-address-buttons">
          <button
            className="btn-primary btn-sm"
            type="submit"
            disabled={!address.trim() || connecting}
          >
            {connecting ? "Connecting…" : "Connect"}
          </button>
          <button className="btn-ghost btn-sm" type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
      {problem ? (
        <p className="wdev-address-problem" role="alert">
          {problem}
        </p>
      ) : (
        <p className="wdev-hint">
          The other Wave shows it under This device on its Devices page.
        </p>
      )}
    </form>
  );
}

function DeviceHead({
  peer,
  hint,
  live,
}: {
  peer: WavePeer;
  hint: string;
  live?: string | null;
}) {
  return (
    <div className="wdev-head">
      <span className="wdev-icon" aria-hidden>
        <BiDevices />
      </span>
      <span className="wdev-text">
        <span className="wdev-name">
          <span
            className={`wave-device-dot${peer.online ? " online" : ""}`}
            title={peer.online ? "Available" : "Offline"}
            aria-label={peer.online ? "Available" : "Offline"}
          />
          {peer.name}
          {live && <span className="wave-device-live">{live}</span>}
        </span>
        <span className="wdev-hint">{hint}</span>
      </span>
    </div>
  );
}
