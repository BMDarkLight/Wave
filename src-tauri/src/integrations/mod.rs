// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

#[cfg(target_os = "macos")]
pub mod app_menu;
pub mod gui_tray;
#[cfg_attr(target_os = "ios", path = "ios_media.rs")]
pub mod media_controls;
#[cfg(desktop)]
pub mod mini_player;
