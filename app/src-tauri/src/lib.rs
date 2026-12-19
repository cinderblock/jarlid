mod autosync;
mod build_info;
mod debug_log;
mod diagnostics;
mod export;
mod focus;
mod import;
mod lyric_flags;
mod lyrics;
mod lyricsfile;
mod native;
mod settings;
mod shows;
#[cfg(windows)]
mod thumbbar;
mod timeline;
mod updates;
mod upnp;
mod visualizer;
#[cfg(windows)]
mod webview_recovery;
mod word_timing;

use tauri::{Emitter, Listener, Manager};

/// Fire-and-forget transport for callers that aren't async (media keys, taskbar toolbar).
///
/// Previously `eval`'d into the injected bridge script; now drives the native engine. Errors are
/// logged rather than returned because these callers are OS callbacks with nowhere to report to.
fn engine_cmd(app: &tauri::AppHandle, cmd: &str) {
    // These callers are OS callbacks with nowhere to report to, so an unknown command would fail
    // completely silently — which is how the play/pause media key ended up doing nothing for a
    // release. Fail loudly in dev, and still log in release.
    debug_assert!(
        native::is_known_command(cmd),
        "media/taskbar dispatcher sent {cmd:?}, which native_cmd does not handle — \
         add an arm and list it in native::COMMANDS"
    );
    if !native::is_known_command(cmd) {
        eprintln!("[native] dispatcher sent unhandled command {cmd:?}");
    }

    let app = app.clone();
    let cmd = cmd.to_string();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<native::NativeEngine>();
        if let Err(e) = native::native_cmd(app.clone(), state, cmd.clone()).await {
            eprintln!("[native] command {cmd:?} failed: {e}");
        }
    });
}

/// Transport, routed to the native engine.
///
/// The name is kept from the webview era so the UI, media keys and taskbar toolbar keep working
/// unchanged — this used to `eval` into an injected bridge script; now it drives our own player.
#[tauri::command]
async fn player_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, native::NativeEngine>,
    cmd: String,
) -> Result<(), String> {
    native::native_cmd(app, state, cmd).await
}

/// Move the playhead within the current track.
///
/// Separate from `player_cmd` because that one carries a bare verb and this needs a
/// destination. Going backwards costs a stream re-open and a rebuffer (the ring buffer
/// only holds audio ahead of the listener), so this is for deliberate jumps — checking a
/// lyric timing, say — and not for scrubbing.
#[tauri::command]
async fn player_seek(
    state: tauri::State<'_, native::NativeEngine>,
    position: f64,
) -> Result<(), String> {
    let to = std::time::Duration::from_secs_f64(position.max(0.0));
    state.engine().await?.seek(to);
    Ok(())
}

/// Transport command for the network (UPnP/DLNA) player shown in remote mode.
#[tauri::command]
async fn remote_cmd(ctl: tauri::State<'_, upnp::RemoteCtl>, cmd: String) -> Result<(), String> {
    let client = upnp::device_client();
    upnp::command(&client, &ctl, &cmd).await
}

/// Does the network renderer have focus? The UI asks once at startup, then follows
/// `remote://focus`.
#[tauri::command]
fn remote_focus() -> bool {
    focus::is_remote()
}

/// The source toggle: point the screen, play button and media keys at the renderer or at
/// this computer. Neither source is started or paused by it.
#[tauri::command]
fn remote_focus_set(app: tauri::AppHandle, remote: bool) {
    focus::choose(&app, remote);
}

/// List the network player's presets (WiiM Home app presets).
#[tauri::command]
async fn remote_presets(
    ctl: tauri::State<'_, upnp::RemoteCtl>,
) -> Result<Vec<upnp::Preset>, String> {
    let client = upnp::device_client();
    upnp::presets(&client, &ctl).await
}

/// Start a Pandora station on the network player. `token` is the tuner station token.
#[tauri::command]
async fn remote_play_station(
    app: tauri::AppHandle,
    ctl: tauri::State<'_, upnp::RemoteCtl>,
    name: String,
    token: String,
) -> Result<(), String> {
    let client = upnp::device_client();
    upnp::play_station(&client, &ctl, &name, &token).await?;
    // Casting is choosing the speaker, even if local is still winding down when it starts.
    focus::choose(&app, true);
    Ok(())
}

/// Native Windows SMTC (media keys, volume-flyout / lock-screen media panel).
/// WebView2 does not bridge the page's MediaSession to Windows, so we own the
/// media session from Rust: bridge events feed metadata/state in, and SMTC
/// button presses drive the engine.
#[cfg(windows)]
fn setup_media_controls(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    use souvlaki::{
        MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition,
        PlatformConfig,
    };
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    let main = app
        .get_webview_window("main")
        .ok_or("main window not found")?;

    // Shared state: the controls live in a cell so the button callback can
    // report the expected playback state to Windows IMMEDIATELY — waiting for
    // motion-derived confirmation leaves the SMTC buttons unresponsive for
    // seconds after each press.
    let cell: Arc<Mutex<Option<MediaControls>>> = Arc::new(Mutex::new(None));
    let playing_now = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let optimistic_until = Arc::new(Mutex::new(Instant::now()));
    // The network player owns SMTC while it has focus (see focus.rs). Each source's last
    // metadata and state are kept so a focus change can show the new owner at once — the
    // renderer only reports on a change, and a paused one never changes.
    let ctl = app.state::<upnp::RemoteCtl>().inner().clone();
    let local_meta: Arc<Mutex<Option<serde_json::Value>>> = Arc::new(Mutex::new(None));
    let local_playing = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let local_pos = Arc::new(Mutex::new(0.0f64));
    let remote_last: Arc<Mutex<Option<serde_json::Value>>> = Arc::new(Mutex::new(None));

    // Thumb state as the bridge reads it off Pandora's own buttons; it drives
    // the taskbar glyphs (filled when set).
    let thumb_up = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let thumb_down = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let bar: Arc<Mutex<Option<thumbbar::Thumbbar>>> = Arc::new(Mutex::new(None));
    let push_bar: Arc<dyn Fn() + Send + Sync> = {
        let bar = bar.clone();
        let playing = playing_now.clone();
        let up = thumb_up.clone();
        let down = thumb_down.clone();
        Arc::new(move || {
            use std::sync::atomic::Ordering;
            if let Some(b) = bar.lock().unwrap().as_ref() {
                b.set_state(thumbbar::State {
                    playing: playing.load(Ordering::Relaxed),
                    thumb_up: up.load(Ordering::Relaxed),
                    thumb_down: down.load(Ordering::Relaxed),
                    remote: focus::is_remote(),
                });
            }
        })
    };

    // Both media surfaces — SMTC (media keys, volume flyout) and the taskbar
    // thumbnail toolbar — funnel through one dispatcher, so they can never
    // drift apart on remote-vs-local routing or optimistic state.
    #[derive(Clone, Copy)]
    enum Action {
        Play,
        Pause,
        Toggle,
        Next,
        Prev,
        ThumbUp,
        ThumbDown,
    }

    let handle = app.handle().clone();
    let cb_cell = cell.clone();
    let cb_playing = playing_now.clone();
    let cb_until = optimistic_until.clone();
    let cb_ctl = ctl.clone();
    let cb_push = push_bar.clone();
    let dispatch: Arc<dyn Fn(Action) + Send + Sync> = Arc::new(move |action| {
        use std::sync::atomic::Ordering;
        let cur = cb_playing.load(Ordering::Relaxed);
        // (engine command, network-player command, expected playing state).
        // An empty remote command means the action has no remote equivalent.
        let (engine_c, remote_c, desired): (&str, &str, Option<bool>) = match action {
            Action::Play => ("play", "play", Some(true)),
            Action::Pause => ("pause", "pause", Some(false)),
            Action::Toggle => ("toggle", if cur { "pause" } else { "play" }, Some(!cur)),
            Action::Next => ("skip", "skip", None),
            Action::Prev => ("replay", "prev", None),
            Action::ThumbUp => ("thumbUp", "", None),
            Action::ThumbDown => ("thumbDown", "", None),
        };
        if focus::is_remote() {
            if remote_c.is_empty() {
                return; // thumbs mean nothing to a DLNA/WiiM renderer
            }
            let ctl2 = cb_ctl.clone();
            let rc = remote_c.to_string();
            tauri::async_runtime::spawn(async move {
                let client = upnp::device_client();
                let _ = upnp::command(&client, &ctl2, &rc).await;
            });
        } else {
            engine_cmd(&handle, engine_c);
        }
        if let Some(p) = desired {
            cb_playing.store(p, Ordering::Relaxed);
            *cb_until.lock().unwrap() = Instant::now() + Duration::from_secs(2);
            // Tell the UI immediately — its icon otherwise waits ~2s for
            // motion-derived confirmation.
            let _ = handle.emit("player://optimistic", serde_json::json!({ "playing": p }));
            if let Some(c) = cb_cell.lock().unwrap().as_mut() {
                let state = if p {
                    MediaPlayback::Playing { progress: None }
                } else {
                    MediaPlayback::Paused { progress: None }
                };
                let _ = c.set_playback(state);
            }
            cb_push();
        }
    });

    // What has to be attached to the main window itself, and so again whenever
    // `webview_recovery` replaces that window. Runs on the main thread: the taskbar
    // buttons subclass the window.
    let attach = {
        let cell = cell.clone();
        let bar = bar.clone();
        let push_bar = push_bar.clone();
        move |window: &tauri::WebviewWindow| -> Result<(), Box<dyn std::error::Error>> {
            let hwnd = window.hwnd()?.0;
            let old = cell.lock().unwrap().take();
            if let Some(mut old) = old {
                let _ = old.detach(); // its window is gone, and maybe the session with it
            }
            let mut controls = MediaControls::new(PlatformConfig {
                dbus_name: "jarlid",
                display_name: "Jarlid",
                hwnd: Some(hwnd),
            })
            .map_err(|e| format!("SMTC init: {e:?}"))?;
            let smtc_dispatch = dispatch.clone();
            controls
                .attach(move |event: MediaControlEvent| {
                    smtc_dispatch(match event {
                        MediaControlEvent::Play => Action::Play,
                        MediaControlEvent::Pause => Action::Pause,
                        MediaControlEvent::Toggle => Action::Toggle,
                        MediaControlEvent::Next => Action::Next,
                        MediaControlEvent::Previous => Action::Prev,
                        MediaControlEvent::Stop => Action::Pause,
                        _ => return,
                    })
                })
                .map_err(|e| format!("SMTC attach: {e:?}"))?;
            *cell.lock().unwrap() = Some(controls);

            // Taskbar thumbnail toolbar — the transport row under the taskbar hover
            // preview. A separate shell API from SMTC (see thumbbar.rs); losing it
            // should never take the rest of the media integration down with it.
            let bar_dispatch = dispatch.clone();
            match thumbbar::install(hwnd as isize, move |button| {
                bar_dispatch(match button {
                    thumbbar::Button::ThumbDown => Action::ThumbDown,
                    thumbbar::Button::Replay => Action::Prev,
                    thumbbar::Button::PlayPause => Action::Toggle,
                    thumbbar::Button::Skip => Action::Next,
                    thumbbar::Button::ThumbUp => Action::ThumbUp,
                })
            }) {
                Ok(installed) => {
                    *bar.lock().unwrap() = Some(installed);
                    push_bar();
                }
                Err(e) => eprintln!("[thumbbar] setup failed: {e}"),
            }
            Ok(())
        }
    };
    attach(&main)?;

    // Thumb state from the bridge → taskbar glyphs.
    {
        let up = thumb_up.clone();
        let down = thumb_down.clone();
        let push = push_bar.clone();
        app.listen_any("engine://thumbs", move |event| {
            use std::sync::atomic::Ordering;
            let Ok(v) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
                return;
            };
            let b = |k: &str| v.get(k).and_then(|x| x.as_bool()).unwrap_or(false);
            up.store(b("thumbUp"), Ordering::Relaxed);
            down.store(b("thumbDown"), Ordering::Relaxed);
            push();
        });
    }

    // Track metadata from the bridge; it owns SMTC while local has focus.
    let set_local_meta: Arc<dyn Fn(&serde_json::Value) + Send + Sync> = {
        let cell = cell.clone();
        Arc::new(move |v| {
            let s = |k: &str| v.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty());
            if let Some(c) = cell.lock().unwrap().as_mut() {
                let _ = c.set_metadata(MediaMetadata {
                    title: s("title"),
                    artist: s("artist"),
                    album: s("album"),
                    cover_url: s("artFallback").or_else(|| s("art")),
                    duration: None,
                });
            }
        })
    };
    {
        let set_local_meta = set_local_meta.clone();
        let local_meta = local_meta.clone();
        app.listen_any("engine://nowplaying", move |event| {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
                return;
            };
            if !focus::is_remote() {
                set_local_meta(&v);
            }
            *local_meta.lock().unwrap() = Some(v);
        });
    }

    // Playback state, motion-derived from the playhead (same logic as the UI:
    // Pandora's DOM and audio elements misreport paused, position motion doesn't).
    // During the optimistic grace window the button-press state wins.
    let c_play = cell.clone();
    let p_now = playing_now.clone();
    let p_until = optimistic_until.clone();
    let p_local_playing = local_playing.clone();
    let p_local_pos = local_pos.clone();
    let p_push = push_bar.clone();
    let motion = Arc::new(Mutex::new((f64::MIN, Instant::now(), Instant::now())));
    app.listen_any("engine://playhead", move |event| {
        use std::sync::atomic::Ordering;
        let Ok(v) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
            return;
        };
        let pos = v.get("position").and_then(|x| x.as_f64()).unwrap_or(0.0);
        let now = Instant::now();
        let mut m = motion.lock().unwrap();
        let (ref mut last_pos, ref mut last_move, ref mut last_sent) = *m;
        let was_playing = p_now.load(Ordering::Relaxed);
        let mut new_playing = was_playing;
        if (pos - *last_pos).abs() > 0.05 {
            *last_pos = pos;
            *last_move = now;
            new_playing = true;
        } else if now.duration_since(*last_move) > Duration::from_millis(1600) {
            new_playing = false;
        }
        // Kept current while the renderer has focus, for the moment it hands focus back.
        p_local_playing.store(
            now.duration_since(*last_move) <= Duration::from_millis(1600),
            Ordering::Relaxed,
        );
        *p_local_pos.lock().unwrap() = pos;
        // While the remote session owns SMTC, local state stays out.
        if focus::is_remote() {
            return;
        }
        if now < *p_until.lock().unwrap() {
            new_playing = was_playing; // grace: don't fight a fresh button press
        }
        // Update SMTC on state change, or every 5s to keep progress fresh.
        if new_playing != was_playing || now.duration_since(*last_sent) > Duration::from_secs(5) {
            p_now.store(new_playing, Ordering::Relaxed);
            p_push();
            *last_sent = now;
            let progress = Some(MediaPosition(Duration::from_secs_f64(pos.max(0.0))));
            let state = if new_playing {
                MediaPlayback::Playing { progress }
            } else {
                MediaPlayback::Paused { progress }
            };
            if let Some(c) = c_play.lock().unwrap().as_mut() {
                let _ = c.set_playback(state);
            }
        }
    });

    // Remote session → SMTC: while the network player has focus, its metadata and state
    // own the Windows media panel. `force` re-sends both regardless of what was last sent,
    // for the moment it takes focus.
    let apply_remote: Arc<dyn Fn(&serde_json::Value, bool) + Send + Sync> = {
        let cell = cell.clone();
        let r_now = playing_now.clone();
        let r_until = optimistic_until.clone();
        let r_push = push_bar.clone();
        let r_last_meta = Mutex::new(String::new());
        let r_last_sent = Mutex::new(Instant::now() - Duration::from_secs(60));
        Arc::new(move |v, force| {
            use std::sync::atomic::Ordering;
            let s = |k: &str| v.get(k).and_then(|x| x.as_str()).unwrap_or("").to_string();
            let playing = v.get("playing").and_then(|x| x.as_bool()).unwrap_or(false);
            let title = s("title");
            let artist = s("artist");
            let album = s("album");
            let art = s("art");
            let meta_key = format!("{title}|{artist}|{album}|{art}");
            {
                let mut lm = r_last_meta.lock().unwrap();
                if force || *lm != meta_key {
                    *lm = meta_key;
                    if let Some(c) = cell.lock().unwrap().as_mut() {
                        fn opt(x: &str) -> Option<&str> {
                            if x.is_empty() {
                                None
                            } else {
                                Some(x)
                            }
                        }
                        let _ = c.set_metadata(MediaMetadata {
                            title: opt(&title),
                            artist: opt(&artist),
                            album: opt(&album),
                            cover_url: opt(&art),
                            duration: None,
                        });
                    }
                }
            }

            let now = Instant::now();
            let was_playing = r_now.load(Ordering::Relaxed);
            if !force && now < *r_until.lock().unwrap() && playing != was_playing {
                return; // optimistic grace after an SMTC button press
            }
            let mut send = force || playing != was_playing;
            {
                let mut ls = r_last_sent.lock().unwrap();
                if now.duration_since(*ls) > Duration::from_secs(5) {
                    send = true;
                }
                if send {
                    *ls = now;
                }
            }
            if send {
                r_now.store(playing, Ordering::Relaxed);
                r_push();
                let pos = v.get("position").and_then(|x| x.as_f64()).unwrap_or(0.0);
                let progress = Some(MediaPosition(Duration::from_secs_f64(pos.max(0.0))));
                let state = if playing {
                    MediaPlayback::Playing { progress }
                } else {
                    MediaPlayback::Paused { progress }
                };
                if let Some(c) = cell.lock().unwrap().as_mut() {
                    let _ = c.set_playback(state);
                }
            }
        })
    };
    {
        let apply_remote = apply_remote.clone();
        let remote_last = remote_last.clone();
        app.listen_any("remote://state", move |event| {
            let Ok(v) = serde_json::from_str::<serde_json::Value>(event.payload()) else {
                return;
            };
            if focus::is_remote() {
                apply_remote(&v, false);
            }
            *remote_last.lock().unwrap() = Some(v);
        });
    }

    // The current owner's metadata and state go to SMTC at once, and the taskbar buttons
    // follow (the Pandora-only ones are inert while the renderer has focus). Reads the focus
    // itself rather than an event's payload, so a late event cannot apply a stale one.
    let show_owner: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        use std::sync::atomic::Ordering;
        if focus::is_remote() {
            let last = remote_last.lock().unwrap().clone();
            if let Some(v) = last {
                apply_remote(&v, true);
            }
        } else {
            let meta = local_meta.lock().unwrap().clone();
            if let Some(v) = meta {
                set_local_meta(&v);
            }
            let playing = local_playing.load(Ordering::Relaxed);
            playing_now.store(playing, Ordering::Relaxed);
            let pos = *local_pos.lock().unwrap();
            let progress = Some(MediaPosition(Duration::from_secs_f64(pos.max(0.0))));
            let state = if playing {
                MediaPlayback::Playing { progress }
            } else {
                MediaPlayback::Paused { progress }
            };
            if let Some(c) = cell.lock().unwrap().as_mut() {
                let _ = c.set_playback(state);
            }
        }
        push_bar();
    });
    // Focus moved.
    {
        let show_owner = show_owner.clone();
        app.listen_any("remote://focus", move |_| show_owner());
    }
    // A new main window starts with a blank media session.
    app.manage(MediaReattach(Box::new(move |window| {
        attach(window).map_err(|e| e.to_string())?;
        show_owner();
        Ok(())
    })));

    Ok(())
}

/// Attach the media session and taskbar buttons to a new main window, as they were on the old.
#[cfg(windows)]
struct MediaReattach(Box<AttachFn>);

#[cfg(windows)]
type AttachFn = dyn Fn(&tauri::WebviewWindow) -> Result<(), String> + Send + Sync;

/// Open the main window again, for `webview_recovery`. Not for the first one, which Tauri
/// builds from its config before `setup` runs.
#[cfg(windows)]
pub(crate) fn open_main(
    app: &tauri::AppHandle,
    focused: bool,
) -> Result<tauri::WebviewWindow, String> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .ok_or("no main window in the config")?;
    let window = tauri::WebviewWindowBuilder::from_config(app, config)
        .and_then(|builder| builder.focused(focused).build())
        .map_err(|e| e.to_string())?;
    webview_recovery::watch(&window)?;
    watch_main(app, &window);

    let (handle, main) = (app.clone(), window.clone());
    app.run_on_main_thread(move || {
        // Absent if the media session could not be set up at launch, which was logged then.
        if let Some(media) = handle.try_state::<MediaReattach>() {
            if let Err(e) = (media.0)(&main) {
                eprintln!("[smtc] could not attach to the new window: {e}");
            }
        }
    })
    .map_err(|e| e.to_string())?;
    Ok(window)
}

/// When the main window was last moved or resized, until that is saved.
#[derive(Default)]
struct GeometryDirty(std::sync::Mutex<Option<std::time::Instant>>);

/// Closing the main (UI) window quits the whole app, whatever other windows are open. Its
/// moves and resizes are noted for [`save_geometry`].
fn watch_main(app: &tauri::AppHandle, main: &tauri::WebviewWindow) {
    let handle = app.clone();
    main.on_window_event(move |event| match event {
        tauri::WindowEvent::CloseRequested { .. } => handle.exit(0),
        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
            *handle.state::<GeometryDirty>().0.lock().unwrap() = Some(std::time::Instant::now());
        }
        _ => {}
    });
}

/// Save window geometry ~1s after any move/resize (debounced): the window-state plugin only
/// writes on clean exit, so without this a kill (installer upgrade, crash) would lose the
/// position.
fn save_geometry(app: &tauri::AppHandle) {
    use std::time::Duration;
    use tauri_plugin_window_state::{AppHandleExt, StateFlags};

    let handle = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        let due = handle
            .state::<GeometryDirty>()
            .0
            .lock()
            .unwrap()
            .take_if(|t| t.elapsed() > Duration::from_millis(800))
            .is_some();
        if due {
            // MUST be marshalled onto the main thread. `save_window_state`
            // holds the plugin's state-cache mutex across `is_maximized()`,
            // `outer_position()` etc.; called from any other thread each of
            // those blocks on a round-trip to the event loop, which may
            // itself be inside the plugin's own Moved/Resized handler
            // waiting for that same mutex — a deadlock that freezes the
            // whole app (diagnosed from a hang dump on v0.6.11).
            // On the main thread tauri-runtime-wry's `send_user_message`
            // short-circuits, so the getters resolve inline and the cache
            // is only ever locked from one thread. `run_on_main_thread`
            // itself only enqueues, so this loop never blocks.
            let save_handle = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let _ = save_handle.save_window_state(StateFlags::all());
            });
        }
    });
}

/// Is a network renderer (WiiM/DLNA) currently driving playback?
pub(crate) fn remote_active() -> bool {
    focus::is_remote()
}

/// Set by the panic hook, drained into diagnostics once the app is up.
static LAST_PANIC: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // HardwareMediaKeyHandling is off so media keys reach our native SMTC session rather than
    // being swallowed by WebView2.
    //
    // The ANGLE/D3D11 backend was needed because pandora.com crashed WebView2's renderer
    // (STATUS_ACCESS_VIOLATION) under the default D3D11on12/GL path. We no longer load that page,
    // so this may well be unnecessary — but it costs nothing, still keeps hardware acceleration,
    // and dropping it is a graphics-stack gamble with no upside. Left deliberately.
    std::env::set_var(
        "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
        "--use-angle=d3d11 --disable-features=HardwareMediaKeyHandling",
    );

    // Panics in background threads otherwise vanish into a stderr nobody sees. Recording them
    // means the next bug report carries the panic that caused the trouble.
    {
        let previous = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            LAST_PANIC
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .replace(info.to_string());
            previous(info);
        }));
    }

    let builder = tauri::Builder::default();
    #[cfg(windows)]
    let builder = builder.manage(webview_recovery::Recovery::default());
    builder
        // MUST be registered first, per the plugin's contract.
        //
        // A second copy is not merely untidy now that Jarlid owns playback itself: both instances
        // grab the audio device and both register their own SMTC session, so a media key or
        // taskbar press lands on whichever one Windows picked while the other keeps playing —
        // which reads as "play/pause is broken". Pandora also permits only one stream per
        // account, so the loser gets STREAM_VIOLATION. Focus the running copy instead.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        // Save dialog for the station-preferences export (driven from Rust).
        .plugin(tauri_plugin_dialog::init())
        .manage(export::ExportCtl::default())
        .manage(updates::UpdateCtl::default())
        .manage(settings::SettingsCtl::default())
        .manage(diagnostics::Diagnostics::default())
        .manage(autosync::AutoSyncCtl::default())
        .manage(timeline::TimelineCtl::default())
        .manage(visualizer::VisualizerCtl::default())
        .manage(shows::ShowsCtl::default())
        .manage(GeometryDirty::default())
        // Remember main-window position/size across launches.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![
            build_info::build_id,
            export::cancel_export,
            export::export_stations,
            import::import_preview,
            player_seek,
            lyrics::fetch_lyrics,
            lyrics::save_lyrics_override,
            lyrics::clear_lyrics_override,
            lyrics::publish_lyrics,
            lyrics::flag_lyrics,
            lyrics::lyrics_candidates,
            lyrics::choose_lyrics,
            lyrics::clear_lyrics_choice,
            lyric_flags::lyric_flags,
            lyric_flags::save_lyric_flags,
            lyric_flags::all_lyric_flags,
            lyric_flags::lyric_flags_reveal,
            native::native_account,
            settings::get_settings,
            settings::set_settings,
            shows::upcoming_shows,
            shows::shows_place,
            shows::shows_use_location,
            shows::shows_key_status,
            shows::shows_set_key,
            shows::shows_clear_key,
            visualizer::visualizer_frame,
            updates::update_action,
            updates::update_status,
            native::native_cmd,
            native::native_is_signed_in,
            native::native_needs_login,
            native::native_latest_state,
            native::native_play_station,
            native::native_sign_in,
            native::native_sign_out,
            native::native_stations,
            native::native_modes,
            native::native_take_over,
            diagnostics::native_report_issue,
            diagnostics::native_record_incident,
            native::native_set_mode,
            native::native_volume,
            native::native_output_devices,
            native::audio_cache_stats,
            native::audio_cache_clear,
            native::saved_songs,
            native::saved_index,
            native::native_rate,
            native::native_play_saved,
            native::native_set_output,
            native::native_output_device,
            debug_log::debug_log_path,
            debug_log::debug_log_reveal,
            autosync::autosync_status,
            autosync::autosync_install,
            autosync::autosync_remove,
            autosync::autosync_aligner_status,
            autosync::autosync_aligner_install,
            autosync::retime::autosync_retime,
            timeline::track_envelope,
            timeline::heard_words,
            player_cmd,
            remote_cmd,
            remote_presets,
            remote_focus,
            remote_focus_set,
            remote_play_station
        ])
        .setup(|app| {
            // First, so the log has everything after it: the engine's start, the device it
            // opens, the first track. Off unless turned on in Settings.
            debug_log::apply(
                app.handle(),
                settings::get(app.handle()).debug_log,
            );
            // The visualizer window, if it was open when the app last closed.
            visualizer::apply(app.handle());

            // The native engine: speaks Pandora's protocol directly and plays audio itself.
            // It emits the same `engine://` events the webview bridge did, so the UI, SMTC
            // session, thumb toolbar and lyrics sync need no changes.
            app.manage(native::NativeEngine::default());
            if let Some(panic) = LAST_PANIC.lock().unwrap_or_else(|e| e.into_inner()).take() {
                app.state::<diagnostics::Diagnostics>()
                    .record("panic", &panic);
            }
            native::init(&app.handle().clone());
            // Auto-synced lyrics: tidy what a previous run left mid-job, and pick up a download
            // that was interrupted when the app last closed.
            autosync::init(app.handle());
            autosync::apply(app.handle(), &settings::get(app.handle()).auto_sync);

            // The engine webview is gone. Pandora's site is no longer loaded, scraped or
            // driven — `native::init` above speaks the protocol directly and plays the audio
            // itself. `engine://needs-login` now means "ask for credentials in our own UI"
            // rather than "reveal the Pandora page".

            // Updates stage themselves in the background and install at a track
            // boundary, so an update never cuts a song in half. See `updates.rs`.
            #[cfg(not(debug_assertions))]
            updates::spawn(&app.handle().clone());

            // Network (UPnP/DLNA) player watcher — feeds remote-mode overlay and
            // SMTC remote routing (must be managed before SMTC setup).
            let remote_ctl = upnp::RemoteCtl::new();
            app.manage(remote_ctl.clone());
            upnp::start(app.handle().clone(), remote_ctl);

            // Native Windows media session (media keys + volume-flyout panel).
            #[cfg(windows)]
            if let Err(e) = setup_media_controls(app) {
                eprintln!("[smtc] setup failed: {e}");
            }

            // (The engine-heartbeat watchdog lived here. It reloaded pandora.com when the
            // scraped page wedged — a failure mode that no longer exists now that playback is
            // native. Recovery for the native engine is a token refresh, which `Client` already
            // does inline.)

            // Dev-only: trace playhead events so the engine→host pipeline is
            // observable in the dev log (every ~5s).
            #[cfg(debug_assertions)]
            {
                use std::sync::atomic::{AtomicU64, Ordering};
                static N: AtomicU64 = AtomicU64::new(0);
                app.listen_any("engine://playhead", move |event| {
                    let n = N.fetch_add(1, Ordering::Relaxed);
                    if n % 10 == 0 {
                        eprintln!("[playhead #{n}] {}", event.payload());
                    }
                });

                // Same idea for the technical readout. Worth its own line rather than trusting
                // the corner of the screen: the BPM is the one value in the app that cannot be
                // checked by looking at it, and a tempo that is confidently half of the real one
                // looks exactly as plausible as a correct one.
                static T: AtomicU64 = AtomicU64::new(0);
                app.listen_any("engine://technical", move |event| {
                    let n = T.fetch_add(1, Ordering::Relaxed);
                    if n % 10 == 0 {
                        eprintln!("[technical #{n}] {}", event.payload());
                    }
                });
            }

            if let Some(main) = app.get_webview_window("main") {
                watch_main(app.handle(), &main);
                save_geometry(app.handle());
                #[cfg(windows)]
                if let Err(e) = webview_recovery::watch(&main) {
                    eprintln!("[webview] main: can't recover if WebView2 fails: {e}");
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(windows)]
            webview_recovery::on_run_event(app, &event);
        });
}
