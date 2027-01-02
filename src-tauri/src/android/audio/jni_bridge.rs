// Wave
// Copyright (C) 2025 BMDarkLight
//
// Licensed under the GNU Affero General Public License v3.0 (AGPL-3.0).
// See the LICENSE file in the project root for the full license text
// and additional terms (attribution and fork-marking requirements).
// https://github.com/BMDarkLight/Wave

//! JNI bridge to `app.bmdarklight.wave.audio.WaveExoPlayer`.

#![cfg(target_os = "android")]

use jni::objects::{GlobalRef, JObject, JString, JValue};
use jni::{JNIEnv, JavaVM};
use std::mem::ManuallyDrop;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use crate::android::jni as android_jni;

const PLAYER_CLASS: &str = "app.bmdarklight.wave.audio.WaveExoPlayer";

static EXO_READY: AtomicBool = AtomicBool::new(false);
static EXO_PLAYER: Mutex<Option<ExoHandle>> = Mutex::new(None);
static REMOTE_STREAM_BASE: Mutex<Option<String>> = Mutex::new(None);

struct ExoHandle {
    /// Process JVM. Must not Drop, that would call DestroyJavaVM.
    vm: ManuallyDrop<JavaVM>,
    instance: GlobalRef,
}

// GlobalRef is already Send+Sync via Arc; ManuallyDrop<JavaVM> is a raw pointer.
unsafe impl Send for ExoHandle {}
unsafe impl Sync for ExoHandle {}

impl ExoHandle {
    fn with_env<F, R>(&self, f: F) -> Result<R, String>
    where
        F: FnOnce(&mut JNIEnv) -> Result<R, String>,
    {
        let mut env = self
            .vm
            .attach_current_thread()
            .map_err(|e| format!("AttachCurrentThread: {e}"))?;
        // This thread stays permanently JNI-attached, so local refs made in
        // `f` are only freed when this frame pops.
        env.with_local_frame(16, |env| -> jni::errors::Result<Result<R, String>> {
            let result = f(env);
            // A call in `f` that threw returns Err before its own check runs
            // and leaves the exception pending, which would later surface as
            // an uncaught crash on this thread.
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
            }
            Ok(result)
        })
        .map_err(|e| format!("local frame: {e}"))?
    }

    fn call_void(&self, method: &str, sig: &str, args: &[JValue]) -> Result<(), String> {
        self.with_env(|env| {
            env.call_method(self.instance.as_obj(), method, sig, args)
                .map_err(|e| format!("{method}: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err(format!("{method} threw"));
            }
            Ok(())
        })
    }

    fn call_long_with_string(&self, method: &str, arg: &str) -> Result<i64, String> {
        self.with_env(|env| {
            let j_arg = env
                .new_string(arg)
                .map_err(|e| format!("{method} argument: {e}"))?;
            let result = env
                .call_method(
                    self.instance.as_obj(),
                    method,
                    "(Ljava/lang/String;)J",
                    &[JValue::Object(&j_arg)],
                )
                .map_err(|e| format!("{method}: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err(format!("{method} threw"));
            }
            result.j().map_err(|e| format!("{method} result: {e}"))
        })
    }

    fn call_float(&self, method: &str) -> Result<f32, String> {
        self.with_env(|env| {
            let result = env
                .call_method(self.instance.as_obj(), method, "()F", &[])
                .map_err(|e| format!("{method}: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err(format!("{method} threw"));
            }
            result.f().map_err(|e| format!("{method} result: {e}"))
        })
    }

    fn call_int(&self, method: &str, sig: &str, args: &[JValue]) -> Result<i32, String> {
        self.with_env(|env| {
            let result = env
                .call_method(self.instance.as_obj(), method, sig, args)
                .map_err(|e| format!("{method}: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err(format!("{method} threw"));
            }
            result.i().map_err(|e| format!("{method} result: {e}"))
        })
    }

    fn call_bool(&self, method: &str) -> Result<bool, String> {
        self.with_env(|env| {
            let result = env
                .call_method(self.instance.as_obj(), method, "()Z", &[])
                .map_err(|e| format!("{method}: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err(format!("{method} threw"));
            }
            result.z().map_err(|e| format!("{method} result: {e}"))
        })
    }
}

/// Ensure the Java ExoPlayer singleton exists. Safe to call repeatedly.
pub fn ensure_initialized() -> Result<(), String> {
    if EXO_READY.load(Ordering::Acquire) && EXO_PLAYER.lock().ok().is_some_and(|g| g.is_some()) {
        return Ok(());
    }

    android_jni::ensure_jni_thread_attached();

    let ctx = match std::panic::catch_unwind(ndk_context::android_context) {
        Ok(ctx) => ctx,
        Err(_) => return Err("ndk_context not available".into()),
    };

    let vm = unsafe { JavaVM::from_raw(ctx.vm() as *mut _) }
        .map_err(|e| format!("JavaVM::from_raw: {e}"))?;

    // Scope the AttachGuard so it drops before we wrap `vm` in ManuallyDrop.
    let global = {
        let mut env = vm
            .attach_current_thread()
            .map_err(|e| format!("attach_current_thread: {e}"))?;

        let activity = unsafe { JObject::from_raw(ctx.context() as *mut _) };
        if activity.is_null() {
            return Err("Android activity is null".into());
        }

        let class = load_class(&mut env, &activity, PLAYER_CLASS)?;

        let instance = env
            .call_static_method(
                &class,
                "getOrCreate",
                "(Landroid/content/Context;)Lapp/bmdarklight/wave/audio/WaveExoPlayer;",
                &[JValue::Object(&activity)],
            )
            .map_err(|e| format!("getOrCreate: {e}"))?
            .l()
            .map_err(|e| format!("getOrCreate value: {e}"))?;

        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_describe();
            let _ = env.exception_clear();
            return Err("WaveExoPlayer.getOrCreate threw".into());
        }
        if instance.is_null() {
            return Err("WaveExoPlayer.getOrCreate returned null".into());
        }

        env.new_global_ref(&instance)
            .map_err(|e| format!("new_global_ref: {e}"))?
    };

    let handle = ExoHandle {
        vm: ManuallyDrop::new(vm),
        instance: global,
    };
    let base = REMOTE_STREAM_BASE.lock().ok().and_then(|base| base.clone());
    if let Some(base) = base {
        if let Err(e) = push_remote_stream_base(&handle, &base) {
            tracing::warn!("Could not give ExoPlayer the remote stream address: {e}");
        }
    }
    *EXO_PLAYER
        .lock()
        .map_err(|_| "ExoPlayer mutex poisoned".to_string())? = Some(handle);
    EXO_READY.store(true, Ordering::Release);
    tracing::info!("WaveExoPlayer initialized");
    Ok(())
}

fn load_class<'local>(
    env: &mut JNIEnv<'local>,
    activity: &JObject<'local>,
    binary_name: &str,
) -> Result<jni::objects::JClass<'local>, String> {
    let loader = env
        .call_method(activity, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
        .map_err(|e| format!("getClassLoader: {e}"))?
        .l()
        .map_err(|e| format!("getClassLoader value: {e}"))?;
    if loader.is_null() {
        return Err("ClassLoader is null".into());
    }
    let name = env
        .new_string(binary_name)
        .map_err(|e| format!("new_string: {e}"))?;
    let class_obj = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[(&name).into()],
        )
        .map_err(|e| format!("loadClass({binary_name}): {e}"))?
        .l()
        .map_err(|e| format!("loadClass value: {e}"))?;
    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
        return Err(format!("loadClass threw for {binary_name}"));
    }
    if class_obj.is_null() {
        return Err(format!("loadClass returned null for {binary_name}"));
    }
    Ok(jni::objects::JClass::from(class_obj))
}

fn with_player<F, R>(f: F) -> Result<R, String>
where
    F: FnOnce(&ExoHandle) -> Result<R, String>,
{
    ensure_initialized()?;
    let guard = EXO_PLAYER
        .lock()
        .map_err(|_| "ExoPlayer mutex poisoned".to_string())?;
    let player = guard.as_ref().ok_or("ExoPlayer not initialized")?;
    f(player)
}

/// Play a URI (`content://`, `file://`, or absolute path).
pub fn exo_play_uri(uri: &str) -> Result<(), String> {
    with_player(|p| {
        p.with_env(|env| {
            let j_uri = env
                .new_string(uri)
                .map_err(|e| format!("uri string: {e}"))?;
            env.call_method(
                p.instance.as_obj(),
                "playUri",
                "(Ljava/lang/String;)V",
                &[JValue::Object(&j_uri)],
            )
            .map_err(|e| format!("playUri: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("playUri threw".into());
            }
            Ok(())
        })
    })
}

pub fn exo_prepare_uri_at(uri: &str, position_ms: i64) -> Result<(), String> {
    with_player(|p| {
        p.with_env(|env| {
            let j_uri = env
                .new_string(uri)
                .map_err(|e| format!("uri string: {e}"))?;
            env.call_method(
                p.instance.as_obj(),
                "prepareUriAt",
                "(Ljava/lang/String;J)V",
                &[JValue::Object(&j_uri), JValue::Long(position_ms)],
            )
            .map_err(|e| format!("prepareUriAt: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("prepareUriAt threw".into());
            }
            Ok(())
        })
    })
}

pub fn exo_play() -> Result<(), String> {
    with_player(|p| p.call_void("play", "()V", &[]))
}

pub fn exo_pause() -> Result<(), String> {
    with_player(|p| p.call_void("pause", "()V", &[]))
}

pub fn exo_stop() -> Result<(), String> {
    with_player(|p| p.call_void("stop", "()V", &[]))
}

pub fn exo_seek(position_ms: i64) -> Result<(), String> {
    with_player(|p| p.call_void("seekTo", "(J)V", &[JValue::Long(position_ms)]))
}

pub fn exo_set_volume(volume: f32) -> Result<(), String> {
    with_player(|p| p.call_void("setVolume", "(F)V", &[JValue::Float(volume)]))
}

pub fn exo_set_speed(speed: f32) -> Result<(), String> {
    with_player(|p| p.call_void("setSpeed", "(F)V", &[JValue::Float(speed)]))
}

pub fn exo_set_eq_enabled(enabled: bool) -> Result<(), String> {
    with_player(|p| p.call_void("setEqEnabled", "(Z)V", &[JValue::Bool(enabled as u8)]))
}

pub fn exo_set_eq_bands(bands: &[f32; 10]) -> Result<(), String> {
    with_player(|p| {
        p.with_env(|env| {
            let array = env
                .new_float_array(bands.len() as i32)
                .map_err(|e| format!("new_float_array: {e}"))?;
            env.set_float_array_region(&array, 0, bands)
                .map_err(|e| format!("set_float_array_region: {e}"))?;
            env.call_method(
                p.instance.as_obj(),
                "setEqBands",
                "([F)V",
                &[JValue::Object(&array)],
            )
            .map_err(|e| format!("setEqBands: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("setEqBands threw".into());
            }
            Ok(())
        })
    })
}

pub fn exo_set_crossfade_duration(seconds: f32) -> Result<(), String> {
    with_player(|p| p.call_void("setCrossfadeDuration", "(F)V", &[JValue::Float(seconds)]))
}

pub fn exo_set_gapless_enabled(enabled: bool) -> Result<(), String> {
    with_player(|p| p.call_void("setGaplessEnabled", "(Z)V", &[JValue::Bool(enabled as u8)]))
}

fn new_uri_array<'local>(
    env: &mut JNIEnv<'local>,
    uris: &[String],
) -> Result<jni::objects::JObjectArray<'local>, String> {
    let string_class = env
        .find_class("java/lang/String")
        .map_err(|e| format!("String class: {e}"))?;
    let array = env
        .new_object_array(uris.len() as i32, string_class, JObject::null())
        .map_err(|e| format!("new_object_array: {e}"))?;
    for (i, uri) in uris.iter().enumerate() {
        let j_uri = env
            .new_string(uri)
            .map_err(|e| format!("uri string: {e}"))?;
        env.set_object_array_element(&array, i as i32, &j_uri)
            .map_err(|e| format!("set_object_array_element: {e}"))?;
        // Freed per track so a large queue cannot overflow the local
        // reference table before the frame pops.
        let _ = env.delete_local_ref(j_uri);
    }
    Ok(array)
}

pub fn exo_play_media_items(uris: &[String], start_index: usize) -> Result<(), String> {
    with_player(|p| {
        p.with_env(|env| {
            let array = new_uri_array(env, uris)?;
            env.call_method(
                p.instance.as_obj(),
                "playMediaItems",
                "([Ljava/lang/String;I)V",
                &[JValue::Object(&array), JValue::Int(start_index as i32)],
            )
            .map_err(|e| format!("playMediaItems: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("playMediaItems threw".into());
            }
            Ok(())
        })
    })
}

/// Replace ExoPlayer's items after the playing one. Returns the playing
/// item's index, or `None` when ExoPlayer has no playlist.
pub fn exo_replace_upcoming_media_items(uris: &[String]) -> Result<Option<usize>, String> {
    with_player(|p| {
        p.with_env(|env| {
            let array = new_uri_array(env, uris)?;
            let index = env
                .call_method(
                    p.instance.as_obj(),
                    "replaceUpcomingMediaItems",
                    "([Ljava/lang/String;)I",
                    &[JValue::Object(&array)],
                )
                .map_err(|e| format!("replaceUpcomingMediaItems: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("replaceUpcomingMediaItems threw".into());
            }
            let index = index
                .i()
                .map_err(|e| format!("replaceUpcomingMediaItems: {e}"))?;
            Ok(usize::try_from(index).ok())
        })
    })
}

pub fn exo_set_upcoming_uri(uri: Option<&str>) -> Result<(), String> {
    with_player(|p| {
        p.with_env(|env| {
            match uri {
                Some(uri) => {
                    let j_uri = env
                        .new_string(uri)
                        .map_err(|e| format!("uri string: {e}"))?;
                    env.call_method(
                        p.instance.as_obj(),
                        "setUpcomingUri",
                        "(Ljava/lang/String;)V",
                        &[JValue::Object(&j_uri)],
                    )
                    .map_err(|e| format!("setUpcomingUri: {e}"))?;
                }
                None => {
                    env.call_method(
                        p.instance.as_obj(),
                        "setUpcomingUri",
                        "(Ljava/lang/String;)V",
                        &[JValue::Object(&JObject::null())],
                    )
                    .map_err(|e| format!("setUpcomingUri: {e}"))?;
                }
            }
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("setUpcomingUri threw".into());
            }
            Ok(())
        })
    })
}

pub fn exo_consume_media_index_change() -> Result<Option<i32>, String> {
    with_player(|p| {
        let index = p.call_int("consumeMediaIndexChange", "()I", &[])?;
        if index < 0 {
            Ok(None)
        } else {
            Ok(Some(index))
        }
    })
}

pub fn exo_has_next_media_item() -> Result<bool, String> {
    with_player(|p| p.call_bool("hasNextMediaItem"))
}

pub fn exo_seek_to_next_media_item() -> Result<bool, String> {
    with_player(|p| p.call_bool("seekToNextMediaItem"))
}

pub fn exo_get_current_media_index() -> Result<i32, String> {
    with_player(|p| p.call_int("getCurrentMediaIndex", "()I", &[]))
}

pub fn exo_consume_crossfade_handoff() -> Result<Option<String>, String> {
    with_player(|p| {
        p.with_env(|env| {
            let result = env
                .call_method(
                    p.instance.as_obj(),
                    "consumeCrossfadeHandoff",
                    "()Ljava/lang/String;",
                    &[],
                )
                .map_err(|e| format!("consumeCrossfadeHandoff: {e}"))?;
            if env.exception_check().unwrap_or(false) {
                let _ = env.exception_describe();
                let _ = env.exception_clear();
                return Err("consumeCrossfadeHandoff threw".into());
            }
            let obj = result
                .l()
                .map_err(|e| format!("consumeCrossfadeHandoff value: {e}"))?;
            if obj.is_null() {
                return Ok(None);
            }
            let jstr = JString::from(obj);
            let uri: String = env
                .get_string(&jstr)
                .map_err(|e| format!("consumeCrossfadeHandoff string: {e}"))?
                .into();
            Ok(Some(uri))
        })
    })
}

/// Position of `path` in ms, or `None` while ExoPlayer is on another item
/// (a handoff Rust has not picked up yet) or has nothing loaded.
pub fn exo_position_for(path: &str) -> Result<Option<i64>, String> {
    with_player(|p| p.call_long_with_string("positionFor", path)).map(|ms| (ms >= 0).then_some(ms))
}

/// Duration of `path` in ms, or `None` until ExoPlayer knows it.
pub fn exo_duration_for(path: &str) -> Result<Option<i64>, String> {
    with_player(|p| p.call_long_with_string("durationFor", path)).map(|ms| (ms > 0).then_some(ms))
}

pub fn exo_is_playing() -> Result<bool, String> {
    with_player(|p| p.call_bool("isPlaying"))
}

/// True while ExoPlayer waits for data, such as a remote track streaming in.
pub fn exo_is_buffering() -> Result<bool, String> {
    with_player(|p| p.call_bool("isBuffering"))
}

/// Where ExoPlayer fetches `wave-remote://` tracks from: the loopback
/// server's base URL. It holds the server's secret, so it is never logged.
/// Kept here as well, so a player created later still gets it.
pub fn exo_set_remote_stream_base(base: &str) -> Result<(), String> {
    *REMOTE_STREAM_BASE
        .lock()
        .map_err(|_| "remote stream base mutex poisoned".to_string())? = Some(base.to_string());
    if !is_exo_ready() {
        return Ok(());
    }
    with_player(|p| push_remote_stream_base(p, base))
}

fn push_remote_stream_base(p: &ExoHandle, base: &str) -> Result<(), String> {
    p.with_env(|env| {
        let class = env
            .get_object_class(p.instance.as_obj())
            .map_err(|e| format!("player class: {e}"))?;
        let j_base = env
            .new_string(base)
            .map_err(|e| format!("base string: {e}"))?;
        env.call_static_method(
            &class,
            "setRemoteStreamBase",
            "(Ljava/lang/String;)V",
            &[JValue::Object(&j_base)],
        )
        .map_err(|e| format!("setRemoteStreamBase: {e}"))?;
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_describe();
            let _ = env.exception_clear();
            return Err("setRemoteStreamBase threw".into());
        }
        Ok(())
    })
}

/// True when ExoPlayer reached end-of-media for the current item.
pub fn exo_playback_ended() -> Result<bool, String> {
    with_player(|p| p.call_bool("isEnded"))
}

pub fn is_exo_ready() -> bool {
    EXO_READY.load(Ordering::Acquire) && EXO_PLAYER.lock().ok().is_some_and(|g| g.is_some())
}

pub fn exo_set_track_normalization_gain(gain: f32) -> Result<(), String> {
    with_player(|p| p.call_void("setTrackNormalizationGain", "(F)V", &[JValue::Float(gain)]))
}

pub fn exo_set_incoming_normalization_gain(gain: f32) -> Result<(), String> {
    with_player(|p| {
        p.call_void(
            "setIncomingNormalizationGain",
            "(F)V",
            &[JValue::Float(gain)],
        )
    })
}

/// Returns `(peak, rms)`, both 0.0–1.0.
pub fn exo_analyze_levels(uri: &str) -> Result<(f32, f32), String> {
    let levels = call_peak_analyzer("analyzeLevels", uri)?;
    match levels.as_slice() {
        [peak, rms, ..] => Ok((*peak, *rms)),
        _ => Err("analyzeLevels returned too few values".into()),
    }
}

/// RMS level (0.0 to 1.0) of every short block of the track, for its
/// waveform. Empty when the file cannot be decoded.
pub fn exo_analyze_waveform(uri: &str) -> Result<Vec<f32>, String> {
    let peaks = call_peak_analyzer("analyzeWaveform", uri)?;
    if peaks.is_empty() {
        return Err("analyzeWaveform found no audio".into());
    }
    Ok(peaks)
}

/// Loudness of what ExoPlayer is playing right now, 0.0 to 1.0.
pub fn exo_get_level() -> Result<f32, String> {
    with_player(|p| p.call_float("getLevel"))
}

/// Call a static analysis method on the player class taking
/// `(Context, String)` and returning `float[]`, on the calling thread.
fn call_peak_analyzer(method: &str, uri: &str) -> Result<Vec<f32>, String> {
    ensure_initialized()?;
    android_jni::ensure_jni_thread_attached();

    let ctx = match std::panic::catch_unwind(ndk_context::android_context) {
        Ok(ctx) => ctx,
        Err(_) => return Err("ndk_context not available".into()),
    };

    let vm = unsafe { JavaVM::from_raw(ctx.vm() as *mut _) }
        .map_err(|e| format!("JavaVM::from_raw: {e}"))?;

    let mut env = vm
        .attach_current_thread()
        .map_err(|e| format!("attach_current_thread: {e}"))?;

    let activity = unsafe { JObject::from_raw(ctx.context() as *mut _) };
    if activity.is_null() {
        return Err("Android activity is null".into());
    }

    let class = load_class(&mut env, &activity, PLAYER_CLASS)?;
    let j_uri = env
        .new_string(uri)
        .map_err(|e| format!("uri string: {e}"))?;

    let result = env
        .call_static_method(
            &class,
            method,
            "(Landroid/content/Context;Ljava/lang/String;)[F",
            &[JValue::Object(&activity), JValue::Object(&j_uri)],
        )
        .map_err(|e| format!("{method}: {e}"))?;

    if env.exception_check().unwrap_or(false) {
        let _ = env.exception_describe();
        let _ = env.exception_clear();
        return Err(format!("{method} threw"));
    }

    let array_obj = result.l().map_err(|e| format!("{method} result: {e}"))?;
    if array_obj.is_null() {
        return Err(format!("{method} returned null"));
    }
    let array = jni::objects::JFloatArray::from(array_obj);
    let len = env
        .get_array_length(&array)
        .map_err(|e| format!("{method} array length: {e}"))?;
    let mut values = vec![0f32; len.max(0) as usize];
    env.get_float_array_region(&array, 0, &mut values)
        .map_err(|e| format!("{method} array read: {e}"))?;
    Ok(values)
}

#[tauri::command]
pub async fn android_audio_routes() -> Result<(i32, Vec<(i32, String)>), String> {
    crate::commands::blocking(|| {
        with_player(|p| {
            p.with_env(|env| {
                let value = env
                    .call_method(
                        p.instance.as_obj(),
                        "outputRoutes",
                        "()Ljava/lang/String;",
                        &[],
                    )
                    .and_then(|v| v.l())
                    .map_err(|e| e.to_string())?;
                let raw: String = env
                    .get_string(&JString::from(value))
                    .map_err(|e| e.to_string())?
                    .into();
                serde_json::from_str(&raw).map_err(|e| e.to_string())
            })
        })
    })
    .await
}

#[tauri::command]
pub async fn select_android_output(id: i32) -> Result<(), String> {
    crate::commands::blocking(move || {
        with_player(|p| {
            p.with_env(|env| {
                let applied = env
                    .call_method(
                        p.instance.as_obj(),
                        "selectOutput",
                        "(I)Z",
                        &[JValue::Int(id)],
                    )
                    .and_then(|v| v.z())
                    .map_err(|e| e.to_string())?;
                applied
                    .then_some(())
                    .ok_or_else(|| "That output disconnected. Select a connected device.".into())
            })
        })
    })
    .await
}

pub fn bluetooth_output() -> Result<bool, String> {
    with_player(|p| p.call_bool("bluetoothOutput"))
}

#[tauri::command]
pub async fn calibration_click() -> Result<(), String> {
    crate::commands::blocking(|| with_player(|p| p.call_void("calibrationClick", "()V", &[]))).await
}
