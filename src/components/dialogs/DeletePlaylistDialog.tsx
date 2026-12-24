/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

export default function DeletePlaylistDialog({
  name,
  device = false,
  onCancel,
  onConfirm,
}: {
  name: string;
  device?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div
        className="modal-dialog confirm-dialog"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
        }}
      >
        <div className="modal-header">
          <h2>{device ? "Unpair device?" : "Delete playlist?"}</h2>
        </div>
        <p className="confirm-text">
          {device ? (
            <>
              Unpairing “{name}” removes its shared playlist and streamed songs
              from your library and every playlist that uses them. Local files
              and downloads stay on this device.
            </>
          ) : (
            <>
              This will permanently delete "{name}". This action cannot be
              undone.
            </>
          )}
        </p>
        <div className="modal-actions">
          <button className="btn-ghost" onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="btn-danger" onClick={onConfirm} type="button">
            {device ? "Unpair device" : "Delete"}
          </button>
        </div>
      </div>
    </div>
  );
}
