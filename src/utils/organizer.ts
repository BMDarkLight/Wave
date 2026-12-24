import {
  safeInvoke,
  type MetadataEditResult,
  type TagEdit,
  type Track,
} from "./player";

export interface Release {
  id: string;
  title: string;
  artist: string;
  date?: string | null;
  country?: string | null;
  count?: number | null;
  edition?: string | null;
}

export interface Position {
  title: string;
  artist: string;
  number: number;
  disc: number;
  seconds?: number | null;
}

export interface Change {
  id: string;
  path: string;
  edit: TagEdit;
}

export const searchReleases = (album: string, artist: string, song = "") =>
  safeInvoke<Release[]>("search_releases", { album, artist, song });

export const releaseTracks = (id: string) =>
  safeInvoke<Position[]>("release_tracks", { id });

export const organizeTracks = (changes: Change[]) =>
  safeInvoke<MetadataEditResult>("organize_tracks", { changes });

const normalize = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim();

export function incomplete(track: Track) {
  return (
    !track.year ||
    !track.track_number ||
    [track.title, track.artist, track.album].some(
      (value) =>
        !value.trim() ||
        /^unknown( artist| album| title)?$/i.test(value.trim()),
    )
  );
}

// Leave ambiguous matches unassigned. Never give two files the same slot.
export function matchTracks(tracks: Track[], positions: Position[]) {
  const byTitle = new Map<string, number[]>();
  positions.forEach((position, index) => {
    const key = normalize(position.title);
    if (!key) return;
    const entries = byTitle.get(key) ?? [];
    entries.push(index);
    byTitle.set(key, entries);
  });
  const matches = new Map<string, number>();
  const claimed = new Set<number>();
  const conflicts = new Set<number>();
  for (const track of tracks) {
    const choices = byTitle.get(normalize(track.title))?.filter((index) => {
      const row = positions[index];
      return (
        !row.seconds ||
        !track.duration_seconds ||
        Math.abs(row.seconds - track.duration_seconds) <= 5
      );
    });
    if (choices?.length !== 1) continue;
    const [index] = choices;
    if (claimed.has(index)) conflicts.add(index);
    claimed.add(index);
    matches.set(track.id, index);
  }
  for (const [id, index] of matches) {
    if (conflicts.has(index)) matches.delete(id);
  }
  return matches;
}

export function releaseEdit(
  track: Track,
  release: Release,
  row: Position,
): TagEdit {
  const year = release.date?.match(/^[1-9]\d{3}/)?.[0];
  const proposed: TagEdit = {
    title: row.title,
    artist: row.artist || undefined,
    album: release.title,
    album_artist: release.artist || undefined,
    year,
    disc_number: String(row.disc),
    track_number: String(row.number),
  };
  const edit: TagEdit = {};
  for (const key of Object.keys(proposed) as (keyof Omit<TagEdit, "cover">)[]) {
    const value = proposed[key];
    if (value && value !== String(track[key] ?? "")) edit[key] = value;
  }
  return edit;
}
