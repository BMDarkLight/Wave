/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import { useEffect, useState, type CSSProperties } from "react";
import { resolveCoverSrc, type PlaylistInfo } from "../utils/player";

export default function PlaylistPicture({
  playlist,
}: {
  playlist: PlaylistInfo;
}) {
  const { picture, covers, name, id } = playlist;
  const [images, setImages] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    if (!picture) {
      void Promise.all((covers ?? []).map(resolveCoverSrc)).then((urls) => {
        if (live) setImages(urls.filter((url): url is string => !!url));
      });
    }
    return () => {
      live = false;
    };
  }, [covers, picture, id]);
  const sources = picture ? [picture] : images;
  return (
    <span aria-hidden className="playlist-picture">
      {Array.from(name.trim())[0]?.toUpperCase()}
      {sources.map((src, index) => (
        <img
          key={src}
          alt=""
          draggable={false}
          loading="lazy"
          src={src}
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
          style={
            {
              "--turn": "playlist-cover-" + sources.length,
              "--cycle": sources.length * 6 + "s",
              "--offset": index * 6 + "s",
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
