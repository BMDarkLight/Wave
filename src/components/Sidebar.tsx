/*
 * Wave
 * Copyright (C) 2025 BMDarkLight
 *
 * Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
 * See the LICENSE file in the project root for the full license text
 * and additional terms (attribution and fork-marking requirements).
 * https://github.com/BMDarkLight/Wave
 */

import {
  BiBarChartAlt2,
  BiCog,
  BiEditAlt,
  BiDevices,
  BiExport,
  BiFolderPlus,
  BiHeart,
  BiHistory,
  BiHomeAlt2,
  BiImport,
  BiLibrary,
  BiPlus,
  BiSidebar,
  BiSolidHeart,
  BiSync,
  BiTrash,
} from "react-icons/bi";
import PlaylistPicture from "./PlaylistPicture";
import trayTemplate from "../../assets/tray-template.svg";
import type { PlaylistInfo } from "../utils/player";

export type MainView =
  | "home"
  | "library"
  | "albums"
  | "artists"
  | "playlist"
  | "recently_played"
  | "most_played"
  | "devices"
  | "stats"
  | "settings";

export default function Sidebar({
  compact,
  onToggleCompact,
  isScanningFolder,
  folderScanIsSync,
  isBrowsing,
  mainView,
  selectedPlaylistId,
  libraryPlaylist,
  favoritesPlaylist,
  userPlaylists,
  onGoHome,
  onGoRecentlyPlayed,
  onGoMostPlayed,
  onGoDevices,
  devicesOnline,
  devicesAsking,
  onSelectPlaylist,
  onImportPlaylist,
  onAddFolder,
  deviceOnline,
  onCreatePlaylist,
  onSyncPlaylist,
  onExportPlaylist,
  onRenamePlaylist,
  onDeletePlaylist,
  onOpenSettings,
}: {
  compact: boolean;
  onToggleCompact: () => void;
  isScanningFolder: boolean;
  folderScanIsSync: boolean;
  /** True while viewing an album/artist page (suppresses sidebar "active" states). */
  isBrowsing: boolean;
  mainView: MainView;
  selectedPlaylistId: string | null;
  libraryPlaylist: PlaylistInfo | null;
  favoritesPlaylist: PlaylistInfo | null;
  userPlaylists: PlaylistInfo[];
  onGoHome: () => void;
  onGoRecentlyPlayed: () => void;
  onGoMostPlayed: () => void;
  /** The Devices page; its entry is hidden while Outside Sourcing is off. */
  onGoDevices: (() => void) | null;
  /** Paired Waves in reach right now. */
  devicesOnline: number;
  /** Waves waiting for an answer to share libraries. */
  devicesAsking: number;
  onSelectPlaylist: (id: string) => void;
  onImportPlaylist: () => void;
  /** Make a playlist from a folder, kept in step with it. */
  onAddFolder: () => void;
  /** Whether each paired device's playlist can play right now, by id. */
  deviceOnline: Record<string, boolean>;
  onCreatePlaylist: () => void;
  onSyncPlaylist: (id: string) => void;
  onExportPlaylist: (id: string, name: string) => void;
  onRenamePlaylist: (id: string, name: string) => void;
  onDeletePlaylist: (id: string) => void;
  onOpenSettings: () => void;
}) {
  return (
    <aside className="sidebar">
      <div className="brand-mark" data-tauri-drag-region>
        <img
          src={trayTemplate}
          alt="Wave"
          className="brand-logo"
          data-tauri-drag-region
        />
        {isScanningFolder ? (
          <span
            className="brand-sync-spinner"
            title={folderScanIsSync ? "Syncing folders…" : "Importing…"}
            aria-label={folderScanIsSync ? "Syncing folders" : "Importing"}
            role="status"
          />
        ) : null}
        <button
          type="button"
          className="sidebar-toggle"
          onClick={onToggleCompact}
          aria-expanded={!compact}
          title={compact ? "Expand sidebar" : "Collapse sidebar"}
        >
          <BiSidebar />
        </button>
      </div>
      <div className="sidebar-pins">
        <button
          className={`sidebar-pin ${!isBrowsing && mainView === "home" ? "active" : ""}`}
          onClick={onGoHome}
          title="Home"
          type="button"
        >
          <span className="sidebar-pin-label">Home</span>
          <span className="sidebar-pin-icon" aria-hidden>
            <BiHomeAlt2 />
          </span>
        </button>
        {libraryPlaylist && (
          <button
            className={`sidebar-pin ${!isBrowsing && mainView === "playlist" && selectedPlaylistId === libraryPlaylist.id ? "active" : ""}`}
            onClick={() => onSelectPlaylist(libraryPlaylist.id)}
            title="Library"
            type="button"
          >
            <span className="sidebar-pin-label">Library</span>
            <span className="sidebar-pin-icon" aria-hidden>
              <BiLibrary />
            </span>
          </button>
        )}
        {favoritesPlaylist && (
          <button
            className={`sidebar-pin ${!isBrowsing && mainView === "playlist" && selectedPlaylistId === favoritesPlaylist.id ? "active" : ""}`}
            onClick={() => onSelectPlaylist(favoritesPlaylist.id)}
            title="Favorites"
            type="button"
          >
            <span className="sidebar-pin-label">Favorites</span>
            {favoritesPlaylist.track_count > 0 && (
              <span className="sidebar-pin-count">
                {favoritesPlaylist.track_count}
              </span>
            )}
            <span className="sidebar-pin-icon" aria-hidden>
              {favoritesPlaylist.track_count > 0 ? (
                <BiSolidHeart />
              ) : (
                <BiHeart />
              )}
            </span>
          </button>
        )}
        <button
          className={`sidebar-pin ${!isBrowsing && mainView === "recently_played" ? "active" : ""}`}
          onClick={onGoRecentlyPlayed}
          title="Recently Played"
          type="button"
        >
          <span className="sidebar-pin-label">Recently Played</span>
          <span className="sidebar-pin-icon" aria-hidden>
            <BiHistory />
          </span>
        </button>
        <button
          className={`sidebar-pin ${!isBrowsing && mainView === "most_played" ? "active" : ""}`}
          onClick={onGoMostPlayed}
          title="Most Played"
          type="button"
        >
          <span className="sidebar-pin-label">Most Played</span>
          <span className="sidebar-pin-icon" aria-hidden>
            <BiBarChartAlt2 />
          </span>
        </button>
        {onGoDevices && (
          <button
            className={`sidebar-pin ${!isBrowsing && mainView === "devices" ? "active" : ""}`}
            onClick={onGoDevices}
            title="Devices"
            type="button"
          >
            <span className="sidebar-pin-label">Devices</span>
            {devicesAsking > 0 ? (
              <span
                className="sidebar-pin-count devices-asking"
                title={`${devicesAsking} waiting for your answer`}
              >
                {devicesAsking}
              </span>
            ) : (
              devicesOnline > 0 && (
                <span
                  className="sidebar-pin-count devices-online"
                  title={`${devicesOnline} in reach`}
                >
                  <span className="wave-device-dot online" aria-hidden />
                  {devicesOnline}
                </span>
              )
            )}
            <span className="sidebar-pin-icon" aria-hidden>
              <BiDevices />
            </span>
          </button>
        )}
      </div>
      <div className="playlist-section">
        <div className="playlist-section-header">
          <p>Playlists</p>
          <button
            className="playlist-add-btn"
            onClick={onImportPlaylist}
            type="button"
            title="Import playlist"
          >
            <BiImport />
          </button>
          <button
            className="playlist-add-btn"
            onClick={onAddFolder}
            type="button"
            title="Add a folder as a playlist"
            aria-label="Add a folder as a playlist"
          >
            <BiFolderPlus />
          </button>
          <button
            className="playlist-add-btn"
            onClick={onCreatePlaylist}
            type="button"
            title="Create playlist"
          >
            <BiPlus />
          </button>
        </div>
        <div className="playlist-list">
          {userPlaylists.length === 0 ? (
            <div className="playlist-empty">
              <p>No playlists yet</p>
              <button
                className="btn-ghost btn-sm"
                onClick={onCreatePlaylist}
                type="button"
              >
                Create one
              </button>
              <button
                className="btn-ghost btn-sm"
                onClick={onAddFolder}
                type="button"
              >
                Add a folder
              </button>
            </div>
          ) : (
            userPlaylists.map((pl) => (
              <div
                key={pl.id}
                className={`playlist-item ${!isBrowsing && mainView === "playlist" && selectedPlaylistId === pl.id ? "active" : ""}`}
                onClick={() => onSelectPlaylist(pl.id)}
              >
                <button
                  className="playlist-item-name"
                  title={pl.name}
                  aria-label={pl.name}
                  type="button"
                >
                  <PlaylistPicture playlist={pl} />
                  {pl.peer_source_id && (
                    <BiDevices
                      className="playlist-device-icon"
                      aria-label="A paired device's songs"
                    />
                  )}
                  {pl.sync_folder &&
                  !(
                    isScanningFolder &&
                    folderScanIsSync &&
                    selectedPlaylistId === pl.id
                  ) ? (
                    <BiSync
                      className="playlist-sync-icon"
                      title="Click to sync with folder"
                      aria-label="Click to sync with folder"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSyncPlaylist(pl.id);
                      }}
                    />
                  ) : isScanningFolder &&
                    folderScanIsSync &&
                    pl.sync_folder &&
                    selectedPlaylistId === pl.id ? (
                    <BiSync
                      className="playlist-sync-icon playlist-sync-spin"
                      title="Syncing with folder"
                      aria-label="Syncing with folder"
                    />
                  ) : pl.sync_folder ? (
                    <BiSync
                      className="playlist-sync-icon"
                      title="Synced with a folder"
                      aria-label="Synced with a folder"
                    />
                  ) : null}
                  <span className="playlist-item-label">{pl.name}</span>
                  {pl.peer_source_id && (
                    <span
                      className={`device-status-dot${deviceOnline[pl.id] ? " online" : ""}`}
                      title={deviceOnline[pl.id] ? "Available" : "Offline"}
                      aria-label={deviceOnline[pl.id] ? "Available" : "Offline"}
                    />
                  )}
                </button>
                <span className="playlist-item-count">{pl.track_count}</span>
                <div className="playlist-item-actions">
                  <button
                    className="playlist-export-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onExportPlaylist(pl.id, pl.name);
                    }}
                    title={`Export`}
                    type="button"
                  >
                    <BiExport />
                  </button>
                  <button
                    className="playlist-rename-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRenamePlaylist(pl.id, pl.name);
                    }}
                    title="Rename playlist"
                    type="button"
                  >
                    <BiEditAlt />
                  </button>
                  <button
                    className="playlist-delete-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeletePlaylist(pl.id);
                    }}
                    title="Delete playlist"
                    type="button"
                  >
                    <BiTrash />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      <button
        className={`sidebar-settings-btn${mainView === "settings" && !isBrowsing ? " active" : ""}`}
        title="Settings"
        aria-label="Settings"
        onClick={onOpenSettings}
        type="button"
      >
        <BiCog /> <span>Settings</span>
      </button>
    </aside>
  );
}
