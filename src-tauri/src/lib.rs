// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

mod android;
mod app;
mod audio;
pub mod cli;
mod commands;
mod cover_art;
mod dto;
mod enrichment;
mod error;
mod fingerprint;
mod integrations;
mod library;
mod listen;
pub mod lyrics;
mod metadata;
mod organizer;
mod os_media;
mod path_validation;
mod peers;
pub mod playback_daemon;
mod remote;
pub mod server;
mod share;
mod sources;
mod tag_edit;
mod waveform_service;
pub mod win_console;

#[cfg(desktop)]
use app::launch;
#[cfg(desktop)]
pub use app::open_files;
pub use app::paths as app_paths;
pub use app::settings as app_settings;
pub use app::single_instance;
pub use integrations::gui_tray;
pub use integrations::media_controls;

use app_settings::AppSettingsState;
use commands::{EnrichmentState, LibraryState, ListenState, MediaBridgeState, PlayerState};
use dto::CloseAction;
use listen::ListenTracker;
use tauri::{Emitter, Manager, WindowEvent};
use tracing_subscriber::{layer::SubscriberExt, util::SubscriberInitExt};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Single-instance locking is a desktop concern. On Android, HOME/cwd-based
    // lock paths are unreliable and can abort launch before the UI starts.
    #[cfg(desktop)]
    let _instance = single_instance::try_acquire(single_instance::InstanceMode::Gui)
        .unwrap_or_else(|e| {
            // Launched again while Wave sits hidden in the tray: bring that
            // one up instead of failing.
            if single_instance::gui_is_running() && open_files::hand_off(&[]).is_ok() {
                std::process::exit(0);
            }
            eprintln!("{e}");
            std::process::exit(1);
        });

    tracing_subscriber::registry()
        .with(tracing_subscriber::EnvFilter::from_default_env())
        .with(tracing_subscriber::fmt::layer())
        .init();

    os_media::set_app_user_model_id("app.bmdarklight.wave");

    let builder = tauri::Builder::default();
    // Installs signed desktop releases; Android updates through its own APK flow.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        // No-op on desktop; on Android/iOS owns MediaSession + media notification.
        .plugin(tauri_plugin_media_session::init())
        .setup(|app| {
            // Resolve these while the Activity exists; on Android the lookup
            // cannot run once it has been destroyed.
            app_paths::warm_app_dirs(app.handle());
            #[cfg(target_os = "linux")]
            {
                use gtk::prelude::GtkSettingsExt;
                let left = gtk::Settings::default()
                    .and_then(|settings| settings.gtk_decoration_layout())
                    .and_then(|layout| {
                        layout
                            .split_once(':')
                            .map(|(left, _)| left.contains("close"))
                    })
                    .unwrap_or(false);
                app.manage(commands::LeftWindowControls(left));
            }
            let settings = app_settings::AppSettings::load(app.handle());

            // Previews are session-scoped clips, never library content. Drop
            // any left by the last run rather than accumulating audio the user
            // never chose to keep.
            sources::cache::clear_previews();

            // YouTube breaks old yt-dlp builds within weeks, so check for a
            // newer one once a day, off the startup path.
            sources::youtube::router::init(app.handle());
            if settings.online_play_enabled {
                sources::youtube::commands::check_updates_in_background(app.handle());
            }

            // Defer audio device creation until first playback command. Opening
            // cpal/oboe during setup can panic on Android before JNI is ready.
            // The in-memory player itself is safe to initialize now, allowing
            // persisted volume and EQ values to be restored before first play.
            let mut player = audio::player::AudioPlayer::new_deferred();
            player.set_volume(settings.volume)?;
            player.set_eq_bands(settings.equalizer.bands);
            player.set_eq_enabled(settings.equalizer.enabled);
            player.set_crossfade_duration(settings.equalizer.crossfade_duration);
            player.set_gapless_enabled(settings.gapless_enabled);
            player.set_volume_normalization_enabled(settings.volume_normalization_enabled);

            // Restore playback state from last session.
            if !settings.last_queue.is_empty() {
                player.queue.set_tracks(settings.last_queue.clone());
                if let Some(idx) = settings.last_queue_index {
                    if idx < settings.last_queue.len() {
                        let _ = player.queue.jump(idx);
                    }
                }
                if settings.last_queue_mashup {
                    player.queue.mark_mashup();
                }
                if let Some(source) = &settings.last_queue_source {
                    player
                        .queue
                        .set_source(audio::player::QueueSource::restored(
                            source.playlist_id.clone(),
                            source.in_playlist_order,
                        ));
                }
            }
            player.set_song_couples(settings.active_song_couples());
            // The saved queue is already in its shuffled order.
            if settings.shuffle {
                player.queue.resume_shuffle();
            }
            player.repeat = settings.repeat.clone();

            app.manage(PlayerState(std::sync::Mutex::new(Some(player))));

            if let Some(window) = app.get_webview_window("main") {
                crate::app::theme::apply_at_launch(&window, settings.theme_mode);
            }
            app.manage(AppSettingsState(std::sync::Mutex::new(settings)));
            app.manage(ListenState(std::sync::Mutex::new(ListenTracker::new())));

            let library = app::library_recovery::open_library_or_recover(app.handle());
            let library_db = std::path::PathBuf::from(library.db_path());
            app.manage(LibraryState(std::sync::Mutex::new(library)));

            // Remote sources are optional: if they can't start, the rest of
            // the app runs without them.
            match remote::RemoteRuntime::init_runtime(
                library_db,
                remote::commands::event_sink(app.handle().clone()),
            ) {
                Ok(runtime) => remote::commands::start(app.handle(), runtime),
                Err(e) => tracing::warn!("Remote music is unavailable: {e}"),
            }
            app.manage(EnrichmentState(std::sync::atomic::AtomicBool::new(false)));
            app.manage(app::updater::UpdaterState::default());

            let app_handle = app.handle().clone();

            let waveforms = waveform_service::WaveformService::default();
            let save_handle = app_handle.clone();
            let ready_handle = app_handle.clone();
            waveforms.spawn_worker(
                |path| {
                    // A remote track is analyzed from its finished cache file.
                    let file = remote::stream::local_file_for(path)
                        .ok_or_else(|| "The track has not finished downloading".to_string())?;
                    audio::waveform::compute_waveform(&file).map_err(|e| e.to_string())
                },
                move |path, bins| commands::save_waveform(&save_handle, path, bins),
                move |path| {
                    let _ = ready_handle.emit("waveform-ready", path);
                },
            );
            app.manage(commands::WaveformState(waveforms));

            app.manage(MediaBridgeState(media_controls::MediaBridgeState::new(
                app_handle.clone(),
            )));

            // SMTC requires a valid HWND, so initialize on the UI thread once the window exists.
            if let Some(window) = app.get_webview_window("main") {
                let init_handle = app_handle.clone();
                window.on_window_event(move |event| {
                    if matches!(
                        event,
                        WindowEvent::Focused(true)
                            | WindowEvent::Resized(_)
                            | WindowEvent::ScaleFactorChanged { .. }
                    ) {
                        if let Some(state) = init_handle.try_state::<MediaBridgeState>() {
                            state.0.ensure_initialized_main();
                        }
                    }
                });

                // Schedule init without blocking setup (blocking here deadlocks the UI thread).
                let init_handle = app_handle.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Some(state) = init_handle.try_state::<MediaBridgeState>() {
                        state.0.ensure_initialized_main();
                    }
                });
            } else {
                tracing::warn!("Main window not found; OS media controls will init on first use");
            }

            if let Err(e) = gui_tray::setup(app) {
                tracing::warn!("System tray unavailable: {e}");
            }

            #[cfg(target_os = "macos")]
            {
                let menu = integrations::app_menu::build(app.handle())?;
                app.set_menu(menu)?;
                app.on_menu_event(|app, event| {
                    integrations::app_menu::handle(app, event.id().as_ref())
                });
            }

            // Files opened from the file manager play in the mini player, and
            // the full window stays hidden for them.
            #[cfg(desktop)]
            {
                let handoff_app = app.handle().clone();
                if let Err(e) = open_files::listen(move |files| {
                    if files.is_empty() {
                        let _ = integrations::mini_player::expand(&handoff_app);
                    } else {
                        commands::open_audio_files(&handoff_app, files, true);
                    }
                }) {
                    tracing::warn!("Opening files from a second launch is unavailable: {e}");
                }
                let args: Vec<String> = std::env::args().collect();
                match open_files::audio_files_in_args(&args) {
                    Some(files) => commands::open_audio_files(app.handle(), files, true),
                    None => launch::show_main_window_soon(app.handle()),
                }
            }

            // Auto-advance when the current track ends. The playback daemon
            // does this for headless mode; the GUI needs its own tick,
            // especially on Android, where sink-empty detection via frontend
            // polling alone is unreliable.
            #[cfg(target_os = "android")]
            android::media_bridge::install(app.handle());

            #[cfg(target_os = "android")]
            {
                // Best-effort ExoPlayer warm-up once the Activity exists.
                let exo_app = app_handle.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Err(e) = crate::android::audio::ensure_initialized() {
                        tracing::warn!("ExoPlayer init deferred: {e}");
                    }
                    // ExoPlayer streams remote tracks from this local server.
                    match remote::stream::loopback::start_loopback() {
                        Ok(loopback) => {
                            if let Err(e) =
                                crate::android::audio::exo_set_remote_stream_base(&loopback.base)
                            {
                                tracing::warn!("Could not set the remote stream address: {e}");
                            }
                        }
                        Err(e) => tracing::warn!("Remote stream server did not start: {e}"),
                    }
                    commands::restore_saved_playback(&exo_app);
                });
            }

            #[cfg(not(target_os = "android"))]
            {
                commands::restore_saved_playback(app.handle());
            }

            fingerprint::fill_in_background(app_handle.clone());

            let tick_app = app_handle.clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(400));
                    // A panic in one pass must not end the thread: it drives
                    // auto-advance, and with the UI closed nothing else would.
                    let tick = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        // Media actions are handled by the dedicated worker;
                        // tick only retries JNI install and auto-advances.
                        #[cfg(target_os = "android")]
                        {
                            android::media_bridge::drain_actions(&tick_app);
                            android::lifecycle::tick(&tick_app);
                        }
                        commands::tick_listen_progress(&tick_app);
                        #[cfg(target_os = "android")]
                        commands::tick_media_session(&tick_app);
                        commands::tick_sleep_timer(&tick_app);
                        commands::tick_auto_advance(&tick_app);
                        commands::tick_library_changes(&tick_app);
                        commands::persist_playback_state_throttled(&tick_app);
                    }));
                    if tick.is_err() {
                        tracing::error!("playback tick panicked; continuing");
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::ThemeChanged(shown) = event {
                let mode = window
                    .app_handle()
                    .try_state::<AppSettingsState>()
                    .and_then(|state| state.0.lock().ok().map(|s| s.theme_mode));
                if let (Some(mode), Some(webview)) =
                    (mode, window.app_handle().get_webview_window(window.label()))
                {
                    crate::app::theme::keep_chosen(&webview, mode, *shown);
                }
            }
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == integrations::mini_player::LABEL {
                    api.prevent_close();
                    integrations::mini_player::close(window.app_handle());
                    return;
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();

                // Persist playback state before closing.
                commands::listen_flush_partial(app);
                commands::persist_playback_state(app);

                let action = app
                    .try_state::<AppSettingsState>()
                    .and_then(|state| state.0.lock().ok().map(|s| s.close_action))
                    .unwrap_or(CloseAction::Quit);

                // Sharing in the background outlives the window: quitting
                // would take the server down with it.
                match action {
                    CloseAction::Minimize => {
                        api.prevent_close();
                        #[cfg(desktop)]
                        let _ = window.minimize();
                    }
                    CloseAction::HideWindow => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    CloseAction::Quit if share::in_background(app) => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    // The hidden mini player would otherwise keep Wave running.
                    #[cfg(desktop)]
                    CloseAction::Quit
                        if app
                            .get_webview_window(integrations::mini_player::LABEL)
                            .is_some() =>
                    {
                        app.exit(0);
                    }
                    CloseAction::Quit => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "ios")]
            media_controls::pick_ios_audio,
            commands::play_track,
            commands::play_tracks,
            commands::pause_track,
            commands::resume_track,
            commands::stop_track,
            commands::get_playback_state,
            commands::set_sleep_timer,
            commands::set_playback_speed,
            commands::get_waveform,
            commands::get_playback_level,
            commands::seek_track,
            commands::set_volume,
            commands::add_track_to_playlist,
            commands::remove_track_from_playlist,
            commands::get_playlist,
            commands::clear_playlist,
            commands::add_track_to_favorites,
            commands::remove_track_from_favorites,
            commands::get_favorites,
            commands::is_track_in_favorites,
            commands::is_track_in_playlist,
            commands::toggle_favorite,
            commands::clear_favorites,
            commands::play_track_from_playlist,
            commands::scan_directory,
            commands::list_playlists,
            commands::get_library_database_path,
            commands::get_supported_audio_extensions,
            commands::get_queue,
            commands::play_next,
            commands::play_previous,
            commands::set_shuffle,
            commands::set_repeat,
            commands::get_playback_mode,
            commands::update_media_metadata,
            commands::update_media_position,
            commands::clear_media_session,
            commands::take_open_now_playing,
            commands::create_playlist,
            commands::set_playlist_sync_folder,
            commands::delete_playlist,
            commands::rename_playlist,
            commands::set_playlist_picture,
            commands::get_playlist_tracks_by_id,
            commands::search_library_tracks,
            commands::search_library,
            commands::search_library_collections,
            commands::search_sources,
            commands::stream_source_track,
            commands::download_source_track,
            remote::commands::plex_begin_sign_in,
            remote::commands::plex_poll_sign_in,
            remote::commands::plex_list_servers,
            remote::commands::plex_list_libraries,
            remote::commands::plex_add_source,
            remote::commands::plex_reauthorize_source,
            remote::commands::plex_probe_direct,
            remote::commands::plex_add_direct_source,
            remote::commands::plex_set_direct_token,
            remote::commands::subsonic_add_source,
            remote::commands::webdav_add_source,
            remote::commands::dlna_discover,
            remote::commands::dlna_add_source,
            remote::commands::audius_add_source,
            remote::commands::kodi_add_source,
            remote::commands::get_share_status,
            remote::commands::set_source_password,
            remote::commands::jellyfin_sign_in,
            remote::commands::jellyfin_add_source,
            remote::commands::list_remote_sources,
            remote::commands::remove_remote_source,
            remote::commands::get_remote_status,
            remote::commands::request_library_refresh,
            remote::commands::clear_source_cache,
            remote::commands::get_source_cache_usage,
            remote::commands::download_remote_track,
            commands::parse_lyrics_sheet,
            commands::get_source_settings,
            sources::youtube::commands::online_play_status,
            commands::online_artist,
            commands::online_album,
            commands::online_track_refs,
            sources::youtube::commands::online_play_install,
            sources::youtube::commands::online_play_update,
            sources::youtube::commands::online_play_check_updates,
            sources::youtube::commands::online_play_remove,
            commands::set_source_settings,
            commands::add_track_to_playlist_by_id,
            commands::add_tracks_to_playlist_by_id,
            commands::remove_track_from_playlist_by_id,
            commands::remove_track_from_library,
            commands::clear_playlist_by_id,
            commands::fetch_lyrics_for_track,
            commands::play_track_from_specific_playlist,
            commands::create_album_playlist,
            commands::create_artist_playlist,
            commands::list_albums,
            commands::list_artists,
            commands::get_album_tracks,
            commands::get_artist_tracks,
            commands::get_artist_albums,
            commands::get_track_details,
            commands::get_track_full_cover,
            commands::update_track_metadata,
            commands::organize_tracks,
            organizer::search_releases,
            organizer::release_tracks,
            commands::read_cover_preview,
            commands::check_metadata_write_access,
            commands::add_to_queue,
            commands::queue_insert_next,
            commands::remove_from_queue,
            commands::move_queue_track,
            commands::clear_queue,
            commands::get_queue_tracks,
            commands::play_track_from_queue,
            commands::export_playlist,
            commands::import_playlist,
            commands::export_lyrics,
            commands::import_lyrics,
            commands::list_output_devices,
            commands::set_output_device,
            commands::get_eq_settings,
            commands::set_eq_bands,
            commands::set_eq_enabled,
            commands::export_eq_settings,
            commands::import_eq_settings,
            commands::get_crossfade_duration,
            commands::set_crossfade_duration,
            commands::get_gapless_enabled,
            commands::set_gapless_enabled,
            commands::get_volume_normalization_enabled,
            commands::set_volume_normalization_enabled,
            commands::get_auto_lyrics_download,
            commands::set_auto_lyrics_download,
            commands::get_library_organizer_enabled,
            commands::set_library_organizer_enabled,
            commands::get_waveform_seek_enabled,
            commands::set_waveform_seek_enabled,
            commands::get_song_coupling,
            commands::set_song_coupling_enabled,
            commands::couple_songs,
            commands::uncouple_song,
            commands::get_playlist_mashing_enabled,
            commands::set_playlist_mashing_enabled,
            commands::play_mashup,
            commands::reshuffle_mashup,
            commands::get_glass_effects_enabled,
            commands::set_glass_effects_enabled,
            commands::get_animations_enabled,
            commands::set_animations_enabled,
            commands::get_reduce_motion_enabled,
            commands::set_reduce_motion_enabled,
            commands::get_theme_mode,
            commands::set_theme_mode,
            commands::get_system_theme,
            commands::set_system_bar_theme,
            commands::get_auto_update_enabled,
            commands::set_auto_update_enabled,
            commands::check_for_update,
            commands::download_update,
            commands::install_update,
            commands::open_release_page,
            commands::open_repository,
            commands::open_crash_issue,
            #[cfg(desktop)]
            commands::open_dropped,
            #[cfg(desktop)]
            commands::show_mini_player,
            #[cfg(desktop)]
            commands::expand_mini_player,
            #[cfg(desktop)]
            commands::close_mini_player,
            peers::commands::list_wave_peers,
            peers::commands::sync_wave_peer,
            peers::bluetooth::bluetooth_info,
            peers::bluetooth::bluetooth_receiver,
            peers::commands::connect_wave_peer,
            peers::commands::answer_wave_request,
            peers::commands::set_wave_share,
            peers::commands::get_wave_share_paths,
            peers::commands::dismiss_wave_peer,
            peers::commands::forget_wave_peer,
            peers::commands::cast_to_wave,
            peers::commands::search_wave_peers,
            peers::commands::connect_wave_address,
            peers::commands::stop_casting,
            commands::get_close_action,
            commands::set_close_action,
            commands::toggle_close_action,
            commands::host_os,
            #[cfg(mobile)]
            commands::bluetooth_output,
            #[cfg(target_os = "android")]
            android::audio::calibration_click,
            #[cfg(target_os = "android")]
            android::audio::android_audio_routes,
            #[cfg(target_os = "android")]
            android::audio::select_android_output,
            commands::left_window_controls,
            commands::take_android_crash_report,
            commands::clear_android_crash_report,
            commands::exit_app,
            commands::import_audio_sources,
            commands::list_media_folders,
            commands::save_media_folder,
            commands::remove_media_folder,
            commands::scan_media_folder,
            commands::import_scanned_audio,
            commands::sync_playlist_folder,
            commands::is_folder_setup_dismissed,
            commands::dismiss_folder_setup,
            commands::pick_media_folder,
            commands::scan_saf_folder,
            commands::clear_audio_imports,
            commands::reset_app,
            commands::get_recently_played,
            commands::get_most_played,
            commands::get_favorite_track,
            commands::get_favorite_album,
            commands::get_favorite_artist,
            commands::get_listening_stats,
            commands::get_home_suggestions,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "android")]
            android::lifecycle::on_run_event(_app, &_event);
            // Quitting from the app menu or the dock (no exit code) while
            // sharing in the background only puts the windows away. Quit in
            // the tray menu exits with a code and still ends Wave.
            #[cfg(desktop)]
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = &_event
            {
                if share::in_background(_app) {
                    api.prevent_exit();
                    for window in _app.webview_windows().values() {
                        let _ = window.hide();
                    }
                }
            }
            // A hidden window comes back from a click on the dock icon.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } = &_event
            {
                if let Some(window) = _app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = &_event {
                launch::opened(_app, urls);
            }
            // Say goodbye on the network, so players drop the shared library
            // now rather than when its announcement runs out.
            if let tauri::RunEvent::Exit = _event {
                let _ = peers::bluetooth::stop();
                #[cfg(desktop)]
                open_files::stop_listening();
                // On Android the window can go while the process stays to
                // share in the background, held by its foreground service.
                let sharing_on = cfg!(target_os = "android") && share::in_background(_app);
                if !sharing_on {
                    share::apply(None);
                }
            }
        });
}
