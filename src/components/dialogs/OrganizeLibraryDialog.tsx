import Select from "../Select";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BiX } from "react-icons/bi";
import { useBackLayer } from "../../utils/backLayers";
import {
  getPlaylistTracksById,
  type Track,
  type PlaylistInfo,
} from "../../utils/player";
import { isRemote } from "../../utils/remote";
import AddFromLibraryDialog from "./AddFromLibraryDialog";
import {
  matchTracks,
  organizeTracks,
  releaseEdit,
  releaseTracks,
  searchReleases,
  type Change,
  type Position,
  type Release,
} from "../../utils/organizer";
import EditMetadataDialog from "./EditMetadataDialog";

const source = (track: Track) =>
  isRemote(track)
    ? "Server"
    : track.source_state === "downloaded"
      ? "Download"
      : "Local";

interface Props {
  tracks: Track[];
  libraryId: string;
  playlists: PlaylistInfo[];
  online: boolean;
  onClose: () => void;
  onUpdated: (paths: string[]) => Promise<void>;
}

export default function OrganizeLibraryDialog({
  tracks,
  libraryId,
  playlists,
  online,
  onClose,
  onUpdated,
}: Props) {
  const [rows, setRows] = useState(tracks);
  const [selected, setSelected] = useState<Track[]>([]);
  const [stage, setStage] = useState<"library" | "lookup" | "edit">("library");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const close = () => {
    if (saving) return;
    if (stage === "library") onClose();
    else setStage("library");
  };
  useBackLayer(stage !== "edit", close);

  const save = async (changes: Change[]) => {
    setSaving(true);
    setErrors([]);
    setMessage("");
    try {
      const result = await organizeTracks(changes);
      const failures = new Map(result.failed.map((f) => [f.path, f.reason]));
      const issues = selected
        .filter((t) => failures.has(t.path))
        .map((t) => t.name + " · " + failures.get(t.path));
      setMessage(`Saved ${result.updated} of ${changes.length} tracks.`);
      setStage("library");
      setSelected(selected.filter((track) => failures.has(track.path)));
      if (result.updated) {
        try {
          const fresh = await getPlaylistTracksById(libraryId);
          setRows(fresh);
          await onUpdated(
            changes.filter((c) => !failures.has(c.path)).map((c) => c.path),
          );
        } catch (e) {
          issues.push("Could not refresh the library. " + String(e));
        }
      }
      setErrors(issues);
    } finally {
      setSaving(false);
    }
  };

  if (stage === "edit")
    return (
      <EditMetadataDialog
        tracks={selected}
        onClose={close}
        organizer
        onSave={(edit) =>
          save(selected.map(({ id, path }) => ({ id, path, edit })))
        }
      />
    );

  if (stage === "library") {
    return (
      <AddFromLibraryDialog
        targetName="Library"
        libraryPlaylistId={libraryId}
        playlists={playlists}
        targetPlaylistId={libraryId}
        existingPaths={new Set()}
        adding={saving}
        onClose={close}
        initialPaths={selected.map((t) => t.path)}
        organizer={{
          tracks: rows,
          online,
          onEdit: (picks) => {
            setSelected(picks);
            setStage("edit");
          },
          onLookup: (picks) => {
            setSelected(picks);
            setStage("lookup");
          },
          feedback: (
            <>
              {message && (
                <span className="song-picker-count" role="status">
                  {message}
                </span>
              )}
              {!!errors.length && (
                <details className="modal-error">
                  <summary>View errors ({errors.length})</summary>
                  {errors.map((error, i) => (
                    <p key={i}>{error}</p>
                  ))}
                </details>
              )}
            </>
          ),
        }}
      />
    );
  }

  return (
    <div className="modal-backdrop song-picker-backdrop" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Match a release"
        className="modal-dialog song-picker organizer"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
      >
        <div className="modal-header">
          <h2 className="song-picker-heading">
            Match a release<span>{selected.length} selected</span>
          </h2>
          <button
            type="button"
            className="modal-close-btn"
            aria-label="Close"
            disabled={saving}
            onClick={close}
          >
            <BiX />
          </button>
        </div>
        <ReleaseLookup
          tracks={selected}
          onSave={save}
          onBack={close}
          saving={saving}
        />
      </div>
    </div>
  );
}

function ReleaseLookup({
  tracks,
  onSave,
  onBack,
  saving,
}: {
  tracks: Track[];
  onSave: (changes: Change[]) => Promise<void>;
  onBack: () => void;
  saving: boolean;
}) {
  type Lookup = {
    song: string;
    artist: string;
    album: string;
    byAlbum?: boolean;
    results?: Release[];
    release?: Release;
    positions?: Position[];
    match?: number;
    error?: string;
    busy?: boolean;
  };
  const [index, setIndex] = useState(0);
  const [jobs, setJobs] = useState<Lookup[]>(() =>
    tracks.map((track) => ({
      song: track.title || track.name,
      artist: /^unknown( artist)?$/i.test(track.artist) ? "" : track.artist,
      album: "",
    })),
  );
  const [failure, setFailure] = useState("");
  const [paused, setPaused] = useState(false);
  const [editions] = useState(() => new Map<string, Position[]>());
  const current = jobs[index];
  const track = tracks[index];
  const searched = jobs.filter(
    (j) => j.results !== undefined || j.error,
  ).length;
  const next = paused
    ? -1
    : jobs.findIndex(
        (j) => !j.busy && !j.results && !j.error && (j.album || j.song).trim(),
      );
  const update = useCallback((i: number, patch: Partial<Lookup>) => {
    setJobs((state) => {
      const updated = state.slice();
      updated[i] = { ...updated[i], ...patch };
      return updated;
    });
  }, []);

  // Keep the queue independent of the currently displayed song. A failed
  // request is retryable without stopping later searches or losing a match.
  const nextSong = jobs[next]?.song;
  const nextArtist = jobs[next]?.artist;
  const nextAlbum = jobs[next]?.album;
  useEffect(() => {
    if (next < 0 || (!nextSong && !nextAlbum)) return;
    let cancelled = false;
    const start = window.setTimeout(() => {
      searchReleases(nextAlbum, nextArtist, nextSong)
        .then((results) => {
          if (!cancelled) update(next, { results, error: undefined });
        })
        .catch((e) => {
          if (!cancelled) update(next, { error: String(e) });
        });
    }, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(start);
    };
  }, [next, nextAlbum, nextSong, nextArtist, update]);

  const choose = async (hit: Release) => {
    update(index, { busy: true, error: undefined });
    try {
      const list = editions.get(hit.id) ?? (await releaseTracks(hit.id));
      editions.set(hit.id, list);
      update(index, {
        positions: list,
        match: matchTracks([track], list).get(track.id),
        release: hit,
        busy: false,
      });
    } catch (e) {
      update(index, { busy: false, error: String(e) });
    }
  };

  const changes = useMemo(
    () =>
      jobs.flatMap((job, i) => {
        if (!job.release || job.match === undefined || !job.positions)
          return [];
        const song = tracks[i];
        const edit = releaseEdit(song, job.release, job.positions[job.match]);
        return Object.keys(edit).length
          ? [{ id: song.id, path: song.path, edit }]
          : [];
      }),
    [jobs, tracks],
  );
  const release = current.release;
  const row = current.match == null ? null : current.positions?.[current.match];
  const edit = release && row ? releaseEdit(track, release, row) : null;
  const pending = !current.results && !current.error;
  const server = tracks.some(isRemote);
  return (
    <>
      <div className="organizer-tools">
        <button
          className="btn-ghost btn-sm"
          aria-label="Previous song"
          disabled={!index || saving}
          onClick={() => setIndex(index - 1)}
        >
          ‹
        </button>
        <Select
          aria-label="Review selected song"
          value={String(index)}
          disabled={saving}
          onChange={(value) => setIndex(Number(value))}
          options={tracks.map((t, i) => ({
            value: String(i),
            label: `${i + 1} / ${tracks.length} · ${t.title} · ${t.artist} · ${jobs[i].match !== undefined ? "Matched" : jobs[i].error ? "Error" : jobs[i].results?.length === 0 ? "No results" : jobs[i].results ? "Review" : "Pending"}`,
          }))}
        />
        <button
          className="btn-ghost btn-sm"
          aria-label="Next song"
          disabled={index + 1 === tracks.length || saving}
          onClick={() => setIndex(index + 1)}
        >
          ›
        </button>
      </div>
      <div className="organizer-tools" role="status">
        <progress
          value={searched}
          max={tracks.length}
          aria-label="Search progress"
        />
        <small>
          {searched} of {tracks.length} searched
        </small>
        {searched < tracks.length && (
          <button
            className="btn-ghost btn-sm"
            onClick={() => setPaused(!paused)}
          >
            {paused ? "Resume" : "Pause"}
          </button>
        )}
      </div>
      <div className="song-picker-scroll organizer-results" key={index}>
        <strong>
          {track.title} · {track.artist}
        </strong>
        <p className="modal-hint">
          {source(track)} · {track.album} · {track.name}
        </p>
        {!release ? (
          <>
            <form
              className="organizer-tools"
              onSubmit={(event) => {
                event.preventDefault();
                setPaused(false);
                update(index, { results: undefined, error: undefined });
              }}
            >
              <input
                aria-label="Song title or album"
                className="modal-input"
                placeholder="Song title or album"
                value={current.song || current.album}
                disabled={current.busy || (!paused && pending)}
                onChange={(e) =>
                  update(
                    index,
                    current.byAlbum
                      ? { album: e.target.value }
                      : { song: e.target.value },
                  )
                }
              />
              <input
                aria-label="Artist"
                className="modal-input"
                value={current.artist}
                placeholder="Artist (optional)"
                disabled={current.busy || (!paused && pending)}
                onChange={(e) => update(index, { artist: e.target.value })}
              />
              <button
                className="btn-primary"
                disabled={
                  current.busy ||
                  (!paused && pending) ||
                  !(current.album || current.song).trim()
                }
              >
                Search
              </button>
            </form>
            <button
              className="btn-ghost btn-sm"
              disabled={current.busy}
              onClick={() => {
                setPaused(true);
                update(
                  index,
                  current.byAlbum
                    ? {
                        byAlbum: false,
                        album: "",
                        song: track.title || track.name,
                        artist: track.artist,
                      }
                    : {
                        byAlbum: true,
                        album: track.album,
                        song: "",
                        artist: track.album_artist || track.artist,
                      },
                );
              }}
            >
              {current.byAlbum
                ? "Search by song instead"
                : "Search by album instead"}
            </button>
            <p className="modal-hint">
              MusicBrainz searches each song by title and artist. Choose a
              release to preview its tags.
            </p>
            {pending && (
              <p role="status">
                {paused
                  ? "Paused"
                  : index === next
                    ? "Searching…"
                    : "Waiting for search…"}
              </p>
            )}
            {current.results?.length === 0 && (
              <p className="modal-hint">
                No releases found. Try a different spelling or the album name.
              </p>
            )}
            {current.results?.map((hit) => (
              <button
                type="button"
                className="organizer-row"
                key={hit.id}
                disabled={current.busy || saving}
                onClick={() => void choose(hit)}
              >
                <span>
                  <strong>
                    {hit.title} {hit.artist && " · " + hit.artist}
                  </strong>
                  <small>
                    {[
                      hit.date,
                      hit.country,
                      hit.count && hit.count + " tracks",
                      hit.edition,
                    ]
                      .filter(Boolean)
                      .join(" · ") || hit.id}
                  </small>
                </span>
              </button>
            ))}
          </>
        ) : (
          <>
            <div className="organizer-tools">
              <strong>
                {release.title} · {release.artist} {release.date}
              </strong>
              <button
                className="btn-ghost"
                disabled={saving}
                onClick={() =>
                  update(index, { release: undefined, match: undefined })
                }
              >
                Change release
              </button>
            </div>
            <Select
              aria-label="Release track"
              value={String(current.match ?? "")}
              disabled={saving}
              onChange={(value) =>
                update(index, {
                  match: value === "" ? undefined : Number(value),
                })
              }
              options={[
                { value: "", label: "Skip" },
                ...(current.positions ?? []).map((t, i) => ({
                  value: String(i),
                  label: [
                    t.disc + "." + t.number,
                    t.title,
                    t.artist,
                    t.seconds && Math.round(t.seconds) + "s",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                })),
              ]}
            />
            {edit &&
              (Object.keys(edit).length ? (
                Object.entries(edit).map(([field, value]) => (
                  <div key={field} className="organizer-row">
                    <small>{field.replace("_", " ")}</small>
                    <span>
                      {String(track[field as keyof Track] ?? "—")} →{" "}
                      <strong>{value}</strong>
                    </span>
                  </div>
                ))
              ) : (
                <p className="modal-hint">Tags already match.</p>
              ))}
            {!row && (
              <p className="modal-hint">
                Choose the recording manually or leave this song unchanged.
              </p>
            )}
          </>
        )}
        {current.busy && <p role="status">Reading track list…</p>}
        {current.error && (
          <p role="alert" className="modal-error">
            {current.error}
          </p>
        )}
        {failure && (
          <p role="alert" className="modal-error">
            {failure}
          </p>
        )}
      </div>
      <div className="song-picker-footer">
        <p className="modal-hint">
          Only reviewed matches with changes are saved. Local files and
          downloads receive file tags.{" "}
          {server && "Server corrections stay in Wave."}
        </p>
        <div className="song-picker-actions">
          <button className="btn-ghost" disabled={saving} onClick={onBack}>
            Back
          </button>
          <button
            className="btn-primary"
            disabled={saving || !changes.length}
            onClick={() => {
              setPaused(true);
              void onSave(changes).catch((e) => setFailure(String(e)));
            }}
          >
            {saving ? "Saving…" : `Save changes (${changes.length})`}
          </button>
        </div>
      </div>
    </>
  );
}
