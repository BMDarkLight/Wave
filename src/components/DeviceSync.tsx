import type { WavePeer } from "../utils/peers";

/** Used on the device and on its managed playlist, even before page one. */
export default function DeviceSync({ peer }: { peer: WavePeer }) {
  const [done, total] = peer.sync_progress ?? [0, null];
  if (peer.sync_state === "syncing") {
    return (
      <span className="device-sync" role="status">
        <progress
          aria-label="Songs synced"
          value={total ? done : undefined}
          max={total || 1}
        />
        {total
          ? `Syncing ${done.toLocaleString()} of ${total.toLocaleString()} songs`
          : done
            ? `Syncing · ${done.toLocaleString()} songs`
            : "Reading shared library…"}
      </span>
    );
  }
  if (peer.sync_error)
    return (
      <span className="device-sync modal-error" role="status">
        {peer.sync_error}
      </span>
    );
  return (
    <span className="device-sync">
      {peer.song_count
        ? `${peer.song_count.toLocaleString()} shared songs`
        : peer.online
          ? "No songs shared with you yet"
          : "Waiting for connection"}
    </span>
  );
}
