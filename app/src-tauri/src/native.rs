//! The native Pandora engine, wired into the app in place of the engine webview.
//!
//! This emits **exactly the same `engine://` events** the injected `bridge.js` used to emit, so
//! the UI, SMTC session, taskbar thumb toolbar and lyrics sync all keep working untouched. The
//! webview is replaced; nothing downstream of it is.
//!
//! One thing genuinely improves: the old playhead had to *infer* paused state, because Pandora's
//! DOM and audio elements misreported it. Here we own the player, so `paused` is authoritative.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use engine::{Engine, Event};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

/// How often to publish playback position. The UI drives synced lyrics off this, so it wants to
/// be smooth without flooding the event bus.
const PLAYHEAD_INTERVAL: Duration = Duration::from_millis(250);

/// How often to publish the technical readout. Deliberately far slower than the playhead: it
/// feeds a corner of the screen a person glances at, not a lyric highlight, and a buffer depth
/// that twitches four times a second is harder to read than one that does not.
const TECHNICAL_INTERVAL: Duration = Duration::from_secs(1);

/// The engine's own view of the blend settings.
///
/// `crates/engine` cannot depend on this crate — the dependency runs the other way — so the two
/// shapes are mirrored rather than shared, and this is the one place they meet.
fn blend_of(blend: &crate::settings::Blend) -> engine::BlendConfig {
    use crate::settings::BlendMode;
    engine::BlendConfig {
        enabled: blend.overlaps(),
        beat_match: matches!(blend.mode, BlendMode::BeatMatched),
        seconds: blend.seconds(),
        max_pull: blend.max_pull(),
    }
}

/// Push blend settings at a running engine, if there is one.
///
/// Not signed in means there is nothing to tell; the setting is still saved, and `attach` applies
/// it as soon as an engine exists.
pub fn apply_blend(app: &AppHandle, blend: &crate::settings::Blend) {
    let Some(engine) = app.state::<NativeEngine>().try_engine() else {
        return;
    };
    engine.set_blend(blend_of(blend));
}

/// Where cached songs live. The cache dir rather than the data dir: everything in it can be
/// downloaded again, and Windows' disk cleanup is entitled to throw it away.
fn audio_cache_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("audio"))
}

/// Where the next song is downloaded for auto-sync when the song cache is off. Holds the song
/// playing and the one after it at most, and nothing once auto-sync is off.
fn transient_audio_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("audio-next"))
}

/// The engine's view of the cache: the song cache when it is on. When it is off but auto-sync is
/// ready, a transient one instead, sized to nothing, so eviction keeps only the song playing and
/// the one about to play. That way the next song is still downloaded whole, and the analysis
/// reads the very file that will play rather than fetching the song a second time. Otherwise
/// `None`.
fn cache_of(app: &AppHandle, settings: &crate::settings::Settings) -> Option<engine::CacheConfig> {
    if settings.audio_cache.enabled {
        return Some(engine::CacheConfig {
            dir: audio_cache_dir(app)?,
            max_bytes: settings.audio_cache.max_bytes(),
        });
    }
    if crate::autosync::wants_next_file(app, &settings.auto_sync) {
        return Some(engine::CacheConfig {
            dir: transient_audio_dir(app)?,
            max_bytes: 0,
        });
    }
    None
}

/// Push the cache setting at a running engine, if there is one. Same shape as [`apply_blend`].
///
/// Also empties the transient directory whenever it is not the one in use: songs kept only for
/// auto-sync are not the listener's to keep.
pub fn apply_audio_cache(app: &AppHandle, settings: &crate::settings::Settings) {
    let config = cache_of(app, settings);
    if let Some(dir) = transient_audio_dir(app) {
        if config.as_ref().map(|c| &c.dir) != Some(&dir) {
            engine::cache::clear(&dir);
        }
    }
    let Some(engine) = app.state::<NativeEngine>().try_engine() else {
        return;
    };
    engine.set_audio_cache(config);
}

/// How much the song cache holds, for the Settings page. Works signed out, and with the cache
/// turned off, since songs kept before it was turned off are still on disk.
#[tauri::command]
pub fn audio_cache_stats(app: AppHandle) -> engine::CacheStats {
    audio_cache_dir(&app)
        .map(|dir| engine::cache::stats(&dir))
        .unwrap_or_default()
}

/// Delete every cached song. Returns what is left, which is only ever the song playing now:
/// Windows won't delete a file that is open.
#[tauri::command]
pub fn audio_cache_clear(app: AppHandle) -> engine::CacheStats {
    audio_cache_dir(&app)
        .map(|dir| engine::cache::clear(&dir))
        .unwrap_or_default()
}

/// One saved song as the UI sees it. `stations` is only for the play history, which has to know
/// which station a song can be played on; the Find a song panel ignores it.
fn saved_song_json(listed: engine::cache::Listed) -> serde_json::Value {
    let song = listed.song;
    let art = |min: u32| {
        song.art
            .iter()
            .filter(|a| a.size >= min)
            .min_by_key(|a| a.size)
            .or_else(|| song.art.iter().max_by_key(|a| a.size))
            .map(|a| a.url.clone())
            .unwrap_or_default()
    };
    let played = listed
        .played
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    json!({
        "id": song.id,
        "title": song.title,
        "artist": song.artist,
        "album": song.album,
        "length": song.length,
        "art": art(130),
        "thumbUp": song.rating > 0,
        "trackToken": song.track_token,
        "playedAt": played,
        "stations": song.stations,
    })
}

/// The saved songs known on the station playing now, for the Find a song panel.
///
/// `enabled: false` when Saved songs is off in Settings. The engine may still hold a cache then
/// (the transient one auto-sync uses), but Settings promises that turning saving off stops songs
/// being played from disk, and the transient one is not the listener's to browse anyway.
#[tauri::command]
pub async fn saved_songs(
    app: AppHandle,
    state: tauri::State<'_, NativeEngine>,
) -> Result<serde_json::Value, String> {
    if !crate::settings::get(&app).audio_cache.enabled {
        return Ok(json!({ "enabled": false, "songs": [] }));
    }
    let songs = state.get().await?.saved_songs().await;
    let songs: Vec<_> = songs.into_iter().map(saved_song_json).collect();
    Ok(json!({ "enabled": true, "songs": songs }))
}

/// Every saved song on every station, for the play history to tell which of its songs can be
/// played again, and on which station. `enabled: false` when Saved songs is off, as above.
#[tauri::command]
pub async fn saved_index(
    app: AppHandle,
    state: tauri::State<'_, NativeEngine>,
) -> Result<serde_json::Value, String> {
    if !crate::settings::get(&app).audio_cache.enabled {
        return Ok(json!({ "enabled": false, "songs": [] }));
    }
    let engine = state.get().await?;
    // Off the async runtime: the first listing reads every sidecar from disk, which takes
    // seconds when they are not in the file cache.
    let songs = tokio::task::spawn_blocking(move || {
        engine
            .all_saved_songs()
            .into_iter()
            .map(saved_song_json)
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(json!({ "enabled": true, "songs": songs }))
}

/// Rate a track that is not necessarily playing: thumbs on the play history's card.
///
/// `station_token` and `track_token` are what the history recorded when the song played, or what
/// its saved sidecar kept. Whether Pandora still takes a track token from an earlier session is
/// not known, so a refusal is passed back for the card to show.
#[tauri::command]
pub async fn native_rate(
    state: tauri::State<'_, NativeEngine>,
    station_token: String,
    track_token: String,
    positive: bool,
) -> Result<(), String> {
    state
        .get()
        .await?
        .rate_track(&station_token, &track_token, positive)
        .await
        .map_err(|e| e.to_string())
}

/// Jump to a saved song. The station carries on afterwards.
///
/// With no station, the song must be saved on the station playing now. With `from_station`, it
/// was saved on that one and plays here anyway, its thumbs going to `from_station`. With a
/// station name and token, the engine switches to that station first, and it is remembered as
/// the station to resume, as picking a station is. The last two are the play history's.
#[tauri::command]
pub async fn native_play_saved(
    app: AppHandle,
    state: tauri::State<'_, NativeEngine>,
    id: String,
    station_name: Option<String>,
    station_token: Option<String>,
    from_station: Option<String>,
) -> Result<(), String> {
    if !crate::settings::get(&app).audio_cache.enabled {
        return Err("Saved songs is off in Settings".into());
    }
    let engine = state.get().await?;
    if let Some(from) = from_station {
        return engine
            .play_saved_from(&from, &id)
            .await
            .map_err(|e| e.to_string());
    }
    match (station_name, station_token) {
        (Some(name), Some(token)) => {
            engine
                .play_saved_on(&name, &token, &id)
                .await
                .map_err(|e| e.to_string())?;
            save_last_station(&app, &name, &token);
            Ok(())
        }
        _ => engine.play_saved(&id).await.map_err(|e| e.to_string()),
    }
}

/// Where the last-played station is remembered, so launching resumes what you were listening to
/// rather than whatever happens to sort first.
fn last_station_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    let dir = app.path().app_config_dir().ok()?;
    std::fs::create_dir_all(&dir).ok()?;
    Some(dir.join("last-station.json"))
}

/// Remember the station we are on, and tell the UI which one it is.
///
/// Both callers — switching stations, and resuming one at launch — pass through here, which
/// makes it the one place that knows the *token* of what is playing. The `nowplaying` event
/// carries only the station's name, and a name is not unique: two stations can share one, so
/// anything the UI keys per-station (its play tally, when it was last on) has to key on the
/// token or quietly merge them.
fn save_last_station(app: &AppHandle, name: &str, token: &str) {
    emit_state(
        app,
        "engine://station-active",
        json!({ "name": name, "token": token }),
    );
    let Some(path) = last_station_path(app) else {
        return;
    };
    let blob = json!({ "name": name, "token": token });
    if let Ok(text) = serde_json::to_string(&blob) {
        let _ = std::fs::write(path, text);
    }
}

fn load_last_station(app: &AppHandle) -> Option<(String, String)> {
    let text = std::fs::read_to_string(last_station_path(app)?).ok()?;
    let blob: serde_json::Value = serde_json::from_str(&text).ok()?;
    let name = blob.get("name")?.as_str()?.to_string();
    let token = blob.get("token")?.as_str()?.to_string();
    Some((name, token))
}

/// Shape the UI's station list expects. One place, so the picker, the Stations page and
/// the `native_stations` command can never disagree about it.
fn station_payload(stations: &[pandora::TunerStation]) -> serde_json::Value {
    serde_json::Value::Array(
        stations
            .iter()
            .map(|s| {
                json!({
                    "name": s.station_name,
                    "token": s.station_token,
                    "isQuickMix": s.is_quick_mix,
                    "isGenreStation": s.is_genre_station,
                    "isThumbprint": s.is_thumbprint,
                    // Both can be absent: the art is empty for stations Pandora has no cover
                    // for, and the date is null on anything whose `dateCreated` we could not
                    // read. The list sorts around that rather than showing a gap.
                    "artUrl": s.art_url,
                    "dateCreated": s.date_created,
                })
            })
            .collect::<Vec<_>>(),
    )
}

/// Managed app state. `engine` is `None` until sign-in succeeds.
#[derive(Clone, Default)]
pub struct NativeEngine {
    engine: Arc<Mutex<Option<Arc<Engine>>>>,
    /// Latched "there are no usable credentials, so the UI must ask for some".
    ///
    /// The `engine://needs-login` event alone was not enough. On a fresh install
    /// [`Engine::start_from_saved`] fails on an empty credential store in microseconds — a keyring
    /// miss, no network — so the event was emitted long before the webview had evaluated
    /// `main.ts` and registered its listener. A Tauri emit has no replay: the event went nowhere,
    /// the sign-in card stayed hidden, and there was no way to log in at all. This latch lets the
    /// UI *ask* on startup instead of only listening.
    needs_login: Arc<AtomicBool>,
    /// The last payload of each event that says how things *are* — what is playing, its thumbs,
    /// the mode, the station and the station list — for a window that wasn't listening yet.
    ///
    /// The same trap as `needs_login`, one step later. Those events are sent once each, when
    /// they change, and an engine that comes up fast sends them before the webview has
    /// registered a listener. Resuming after an update does exactly that: the song was playing
    /// a second after launch, and the window stayed blank, all but the Stations button, until
    /// the next song. See [`emit_state`] and [`native_latest_state`].
    latest: Arc<std::sync::Mutex<HashMap<&'static str, serde_json::Value>>>,
}

impl NativeEngine {
    async fn get(&self) -> Result<Arc<Engine>, String> {
        self.engine
            .lock()
            .await
            .clone()
            .ok_or_else(|| "not signed in".to_string())
    }

    /// The running engine, for code outside this module (the export walk).
    pub async fn engine(&self) -> Result<Arc<Engine>, String> {
        self.get().await
    }

    /// Best-effort access without awaiting, for shutdown paths.
    ///
    /// `on_before_exit` in the updater is a plain `Fn()`, so there is nowhere to await the
    /// tokio mutex. `try_lock` is the honest option: if it is momentarily contended we skip
    /// stopping the audio rather than block the handover, and the process exit stops it a
    /// beat later anyway.
    pub fn try_engine(&self) -> Option<Arc<Engine>> {
        self.engine.try_lock().ok().and_then(|g| g.clone())
    }
}

/// Latch "we need credentials" and tell the UI.
///
/// Both halves are load-bearing. The event drives a UI that is already listening; the latch
/// answers [`native_needs_login`] for one that is not yet. Emitting without latching is what made
/// a fresh install unusable — see [`NativeEngine::needs_login`].
fn require_login(app: &AppHandle) {
    let state = app.state::<NativeEngine>();
    state.needs_login.store(true, Ordering::Relaxed);
    // Nothing is playing for a window that opens now; it shows the sign-in card.
    state.latest.lock().unwrap().clear();
    let _ = app.emit("engine://needs-login", json!({}));
}

/// Send an event that says how things are now, and keep it for a window that opens, or
/// reloads, after it was sent.
fn emit_state(app: &AppHandle, event: &'static str, payload: serde_json::Value) {
    app.state::<NativeEngine>()
        .latest
        .lock()
        .unwrap()
        .insert(event, payload.clone());
    let _ = app.emit(event, payload);
}

/// Start the engine from saved credentials at launch, or ask the UI for a login.
pub fn init(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Read once per launch, and unconditionally — a marker left by an update that
        // installed while nobody was signed in still belongs to this launch, and consuming
        // it here is what stops it leaking into a later manual sign-in.
        let resume_paused = crate::updates::take_resume_paused(&app);
        match Engine::start_from_saved().await {
            Ok((started, events)) => attach(&app, started, events, resume_paused).await,
            Err(engine::Error::NotSignedIn) => {
                // Normal first run — not an error worth logging as one.
                require_login(&app);
            }
            Err(e) => {
                eprintln!("[native] could not start from saved credentials: {e}");
                require_login(&app);
            }
        }
    });
}

/// Take ownership of a started engine: publish its events, drive the radio, tick the playhead.
/// `resume_paused` comes from the updater's marker and is only ever true on the launch path:
/// signing in by hand is a request for music, not a restoration of a paused session.
async fn attach(
    app: &AppHandle,
    started: Engine,
    mut events: tokio::sync::mpsc::UnboundedReceiver<Event>,
    resume_paused: bool,
) {
    let engine = Arc::new(started);
    {
        let state = app.state::<NativeEngine>();
        *state.engine.lock().await = Some(Arc::clone(&engine));
        // Whatever we were asking for, we have it now.
        state.needs_login.store(false, Ordering::Relaxed);
    }

    // The saved level and endpoint, applied before anything can be heard. The engine starts
    // every player at unity on the default device, so without this a restart — including the one
    // an update performs between songs — would come back at full volume on the wrong speakers.
    let saved = crate::settings::get(app);
    engine.set_volume(saved.volume.amplitude());
    engine.set_output(output_of(saved.output_device.as_deref()));
    engine.set_blend(blend_of(&saved.blend));
    engine.set_audio_cache(cache_of(app, &saved));

    // Station list for the picker and the Stations page. Tokens go with it (switching
    // station and exporting one both need the token), and so do Pandora's special-station
    // flags — the Stations page marks them, because a QuickMix has no seeds or thumbs of
    // its own and would otherwise look like a broken export.
    if let Ok(stations) = engine.station_list().await {
        emit_state(
            app,
            "engine://stations",
            json!({ "stations": station_payload(&stations) }),
        );
    }

    // Engine events -> the `engine://` events the rest of the app already listens for.
    {
        let app = app.clone();
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            let mut station = String::new();
            while let Some(event) = events.recv().await {
                match event {
                    Event::StationChanged(name) => station = name,
                    Event::ModeChanged(name) => {
                        emit_state(&app, "engine://mode", json!({ "mode": name }));
                    }
                    Event::TrackStarted(track) => {
                        crate::visualizer::track_started(&app, &track);
                        // The UI wants a big image and a smaller fallback, exactly as before.
                        let art = |min: u32| {
                            pandora::models::art_at_least(track.art(), min)
                                .map(|a| a.url.clone())
                                .unwrap_or_default()
                        };
                        // On QuickMix (and other blends) the track comes from one of the
                        // contributing stations. Naming it answers "what am I actually listening
                        // to?" — invisible otherwise. `None` on an ordinary station, where it
                        // would just repeat the station name.
                        let source = engine.source_station().await.unwrap_or_default();
                        // The token as well as the name, for the play history. The
                        // `station-active` event says the same, but it is sent once a switch has
                        // returned, which can be after this track's event.
                        let station_token = engine.station_token().await.unwrap_or_default();
                        // Where a thumb on this track goes, and the token it is given with, so
                        // the history can rate it after it has stopped playing.
                        let thumb_station = engine.thumb_target().await.unwrap_or_default();

                        emit_state(
                            &app,
                            "engine://nowplaying",
                            json!({
                                // For the play history, which matches what it recorded against
                                // the songs saved on disk. Names alone are ambiguous.
                                "id": track.pandora_id,
                                "title": track.song_title,
                                "artist": track.artist_name,
                                "album": track.album_title,
                                "station": station,
                                "stationToken": station_token,
                                "trackToken": track.track_token,
                                "thumbStation": thumb_station,
                                "sourceStation": source,
                                "art": art(1080),
                                "artFallback": art(500),
                                // Pandora's own recorded feedback, not a guess. This is what
                                // reconciles an optimistic thumb: if the click didn't register,
                                // the next play of that track shows the truth.
                                "thumbUp": track.is_thumbed_up(),
                                // Thumbed-down tracks are simply not served, so a track we're
                                // playing is never thumbed down.
                                "thumbDown": false,
                            }),
                        );
                        emit_state(
                            &app,
                            "engine://thumbs",
                            json!({ "thumbUp": track.is_thumbed_up(), "thumbDown": false }),
                        );
                        crate::autosync::on_track_started(&app, &track);
                    }
                    Event::NextDownloaded(track, path) => {
                        crate::autosync::on_next_downloaded(&app, *track, path);
                    }
                    Event::StreamTaken => {
                        // Its own event, not a generic error: this one is recoverable and has an
                        // obvious action, so the UI offers to claim the stream instead of just
                        // reporting a failure.
                        let _ = app.emit(
                            "engine://stream-taken",
                            json!({
                                "message": "Pandora is playing on another device.",
                            }),
                        );
                    }
                    Event::Error(message) => {
                        // Keep it for the next bug report, not just for this toast.
                        app.state::<crate::diagnostics::Diagnostics>()
                            .record("engine", &message);
                        let _ = app.emit("engine://error", json!({ "message": message }));
                    }
                    // The gap between songs is the one moment an update can install
                    // without cutting anything off. Nothing happens unless one is staged.
                    Event::TrackEnded => crate::updates::on_track_boundary(&app),
                    Event::Paused(_) => {}
                }
            }
            drop(engine);
        });
    }

    // Playhead ticker. Position comes from frames delivered to the audio device, so it is the
    // correct clock for lyric sync even though decoding runs seconds ahead.
    {
        let app = app.clone();
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(PLAYHEAD_INTERVAL).await;
                let duration = engine
                    .now_playing()
                    .await
                    .map(|t| t.track_length as f64)
                    .unwrap_or(0.0);
                let position = engine.position().as_secs_f64();
                let _ = app.emit(
                    "engine://playhead",
                    json!({
                        "position": position,
                        "duration": duration,
                        // Authoritative, unlike the DOM-scraping era's guesswork.
                        "paused": engine.is_paused(),
                        "volume": 1.0,
                    }),
                );
                crate::focus::local_playhead(&app, position);
            }
        });
    }

    // Technical readout. Everything here was already measured somewhere in the pipeline and,
    // until now, only ever reached a bug report — the corner of the UI it feeds is the first
    // place a person can see whether playback is actually healthy.
    {
        let app = app.clone();
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(TECHNICAL_INTERVAL).await;
                let source = engine.source();
                let tempo = engine.tempo();
                let _ = app.emit(
                    "engine://technical",
                    json!({
                        // Measured from the audio, because Pandora sends no tempo of any kind.
                        // Null until enough of the track has been heard to say.
                        "bpm": tempo.map(|t| t.bpm),
                        "bpmConfidence": tempo.map(|t| t.confidence),
                        // What the container really holds, not what the playlist labelled it.
                        "codec": source.as_ref().map(|s| s.codec.clone()),
                        "bitrateKbps": source.as_ref().map(|s| s.bitrate_kbps),
                        "sourceRate": source.as_ref().map(|s| s.sample_rate),
                        "channels": source.as_ref().map(|s| s.channels),
                        // The device's rate. Where it differs from `sourceRate`, that gap is
                        // Media Foundation resampling — the thing that keeps pitch correct.
                        "outputRate": engine.output_rate(),
                        // Health. `drift` is audio lost outright, `starved` is audio that
                        // arrived too late to play; both should sit at zero forever.
                        "buffered": engine.buffered().as_secs_f64(),
                        "drift": engine.drift().as_secs_f64(),
                        "starved": engine.starved().as_secs_f64(),
                        // The other buffer: audio Windows holds between the output callback and
                        // the speaker. Small by default and grown when the machine is too busy
                        // for it; `underruns` is the crackle that grows it. Milliseconds, and
                        // zero before anything has opened. `pending` is a new size the next
                        // player will get, null when there is none.
                        "deviceBufferMs": engine.device_buffer().as_secs_f64() * 1000.0,
                        "pendingDeviceBufferMs": engine
                            .pending_device_buffer()
                            .map(|d| d.as_secs_f64() * 1000.0),
                        "underruns": engine.device_underruns(),
                    }),
                );
            }
        });
    }

    // Drive auto-advance between tracks.
    {
        let engine = Arc::clone(&engine);
        tauri::async_runtime::spawn(async move { engine.run().await });
    }

    // Resume the station you were last listening to. Falling back to the first station only
    // happens on a genuinely fresh install.
    let resume = match load_last_station(app) {
        // Confirm the saved station still exists — it may have been deleted elsewhere, and
        // playing a dead token just fails confusingly.
        Some((name, token)) => match engine.station_list().await {
            Ok(stations) => stations
                .iter()
                .find(|s| s.station_token == token)
                .map(|s| (s.station_name.clone(), s.station_token.clone()))
                .or_else(|| {
                    eprintln!("[native] saved station {name:?} no longer exists; using the first");
                    stations
                        .first()
                        .map(|s| (s.station_name.clone(), s.station_token.clone()))
                }),
            // Can't confirm it still exists, but a saved token is better than nothing.
            Err(_) => Some((name, token)),
        },
        None => engine.station_list().await.ok().and_then(|stations| {
            stations
                .first()
                .map(|s| (s.station_name.clone(), s.station_token.clone()))
        }),
    };

    if let Some((name, token)) = resume {
        // An update that installed itself while the music was paused has to come back
        // paused, or the restart starts music at someone who deliberately stopped it.
        let started = if resume_paused {
            engine.play_station_paused(&name, &token).await
        } else {
            engine.play_station(&name, &token).await
        };
        if let Err(e) = started {
            eprintln!("[native] could not start playback: {e}");
        } else {
            save_last_station(app, &name, &token);
        }
    }
}

#[tauri::command]
pub async fn native_sign_in(
    app: AppHandle,
    username: String,
    password: String,
) -> Result<(), String> {
    // sign_in only persists credentials once a login actually succeeds, so a typo can't be saved.
    let (started, events) = Engine::sign_in(&username, &password)
        .await
        .map_err(|e| e.to_string())?;
    attach(&app, started, events, false).await;
    Ok(())
}

#[tauri::command]
pub async fn native_sign_out(
    app: AppHandle,
    state: tauri::State<'_, NativeEngine>,
) -> Result<(), String> {
    engine::credentials::clear().map_err(|e| e.to_string())?;
    *state.engine.lock().await = None;
    // Bring the sign-in card straight back rather than leaving a signed-out app looking like a
    // signed-in one that has stopped working. The UI is listening by now, but latch it too so a
    // restart before signing back in still lands on the card.
    require_login(&app);
    Ok(())
}

#[tauri::command]
pub async fn native_is_signed_in() -> Result<bool, String> {
    Ok(engine::credentials::exists())
}

/// Whether the UI should be showing the sign-in card, asked rather than waited for.
///
/// `false` while startup is still in flight — the engine may yet come up from saved credentials,
/// and the `engine://needs-login` event covers the case where it does not. The startup query and
/// the event are deliberately redundant: whichever happens second is a no-op.
#[tauri::command]
pub async fn native_needs_login(state: tauri::State<'_, NativeEngine>) -> Result<bool, String> {
    Ok(state.needs_login.load(Ordering::Relaxed))
}

/// The latest of each state event (see `NativeEngine::latest`), for a window to catch up on after
/// registering its listeners. Listen first, then ask: anything sent between the two arrives as an
/// event, and replaying the latest copy of it again is harmless.
#[tauri::command]
pub fn native_latest_state(
    state: tauri::State<'_, NativeEngine>,
) -> HashMap<&'static str, serde_json::Value> {
    state.latest.lock().unwrap().clone()
}

/// Station list for the picker: name plus the token playback needs.
#[tauri::command]
pub async fn native_stations(
    state: tauri::State<'_, NativeEngine>,
) -> Result<serde_json::Value, String> {
    let stations = state
        .get()
        .await?
        .station_list()
        .await
        .map_err(|e| e.to_string())?;
    Ok(station_payload(&stations))
}

/// Which Pandora account is signed in, for the Settings page. `None` when nothing is
/// stored. Returns only the username — the password never leaves the credential store.
#[tauri::command]
pub async fn native_account() -> Result<Option<String>, String> {
    match engine::credentials::load() {
        Ok(saved) => Ok(saved.map(|c| c.username)),
        Err(e) => Err(e.to_string()),
    }
}

/// Modes for the station currently playing ("My Station", "Crowd Faves", "Deep Cuts", …).
///
/// Returns an empty list rather than an error when nothing is playing yet, so the UI can call
/// this freely without special-casing startup.
/// Claim the account's single stream for this device, then resume.
#[tauri::command]
pub async fn native_take_over(state: tauri::State<'_, NativeEngine>) -> Result<(), String> {
    state
        .get()
        .await?
        .take_over()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn native_modes(
    state: tauri::State<'_, NativeEngine>,
) -> Result<Vec<pandora::Mode>, String> {
    match state.get().await?.modes().await {
        Ok(modes) => Ok(modes),
        Err(engine::Error::NoStation) => Ok(Vec::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn native_set_mode(
    state: tauri::State<'_, NativeEngine>,
    mode_id: i64,
) -> Result<(), String> {
    state
        .get()
        .await?
        .set_mode(mode_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn native_play_station(
    app: AppHandle,
    state: tauri::State<'_, NativeEngine>,
    name: String,
    token: String,
) -> Result<(), String> {
    state
        .get()
        .await?
        .play_station(&name, &token)
        .await
        .map_err(|e| e.to_string())?;
    // Only remember it once playback actually started, so a failed switch doesn't become the
    // station we resume into next launch.
    save_last_station(&app, &name, &token);
    Ok(())
}

/// Transport, matching the command vocabulary the UI and media keys already use.
/// Callers use several spellings: the UI sends "playpause", the media-key/taskbar dispatcher
/// sends camelCase ("thumbDown") and its own verbs ("toggle"). Normalise rather than making
/// every caller agree.
pub fn normalize_command(cmd: &str) -> String {
    cmd.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

/// Every command [`native_cmd`] understands, normalised.
///
/// Exists so the dispatchers can be checked against the handler in a test. A command that only
/// one side knows about fails *silently* — `engine_cmd` is called from OS callbacks with nowhere
/// to report to, so it can only log. That is exactly how the play/pause media key ended up doing
/// nothing: the dispatcher sent "toggle" and the handler only knew "playpause".
pub const COMMANDS: &[&str] = &[
    "play",
    "pause",
    "playpause",
    "toggle",
    "skip",
    "next",
    "prev",
    "previous",
    "replay",
    "thumbup",
    "thumbdown",
];

pub fn is_known_command(cmd: &str) -> bool {
    COMMANDS.contains(&normalize_command(cmd).as_str())
}

#[tauri::command]
pub async fn native_cmd(
    app: AppHandle,
    state: tauri::State<'_, NativeEngine>,
    cmd: String,
) -> Result<(), String> {
    let engine = state.get().await?;

    let normalized = normalize_command(&cmd);

    match normalized.as_str() {
        "play" => engine.set_paused(false),
        "pause" => engine.set_paused(true),
        // "toggle" is what the media-key and taskbar dispatcher sends (Action::Toggle); the UI
        // sends "playpause". Both must work — omitting "toggle" made the play/pause media key
        // and the taskbar play/pause button silently do nothing, since engine_cmd only logs the
        // resulting "unknown command" and has no way to report it.
        "playpause" | "toggle" => engine.toggle_pause(),
        // Pandora radio has no previous-track; the media Previous key restarts the song, which is
        // what the transport's replay button does too.
        "prev" | "previous" => engine.replay().await.map_err(|e| e.to_string())?,
        "skip" | "next" => engine.skip().await.map_err(|e| e.to_string())?,
        // Thumbs are optimistic so the button responds instantly, but they reconcile: on failure
        // we roll the UI back immediately, and the next time Pandora serves the track its real
        // `songRating` overrides whatever we assumed.
        "thumbup" => {
            emit_state(
                &app,
                "engine://thumbs",
                json!({ "thumbUp": true, "thumbDown": false }),
            );
            if let Err(e) = engine.thumb_up().await {
                emit_state(
                    &app,
                    "engine://thumbs",
                    json!({ "thumbUp": false, "thumbDown": false }),
                );
                return Err(e.to_string());
            }
        }
        "thumbdown" => {
            emit_state(
                &app,
                "engine://thumbs",
                json!({ "thumbUp": false, "thumbDown": true }),
            );
            if let Err(e) = engine.thumb_down().await {
                emit_state(
                    &app,
                    "engine://thumbs",
                    json!({ "thumbUp": false, "thumbDown": false }),
                );
                return Err(e.to_string());
            }
            // Pandora moves on after a thumbs down, and so should we.
            engine.skip().await.map_err(|e| e.to_string())?;
        }
        "replay" => engine.replay().await.map_err(|e| e.to_string())?,
        other => return Err(format!("unknown command {other:?}")),
    }
    Ok(())
}

/// Apply a volume without saving it, so a slider can be dragged without writing the settings
/// file on every pixel. The UI persists the value it settles on through `set_settings`.
///
/// Takes the percentage the user sees rather than a gain, so the taper is defined in exactly
/// one place ([`crate::settings::Volume::amplitude`]) instead of being reimplemented in
/// TypeScript and drifting.
#[tauri::command]
pub async fn native_volume(
    state: tauri::State<'_, NativeEngine>,
    percent: u8,
) -> Result<(), String> {
    state
        .get()
        .await?
        .set_volume(crate::settings::Volume::new(percent).amplitude());
    Ok(())
}

/// A stored device name to the engine's choice. `None`, and any name that is blank, means
/// follow the Windows default.
fn output_of(name: Option<&str>) -> engine::Output {
    match name {
        Some(n) if !n.is_empty() => engine::Output::Named(n.to_string()),
        _ => engine::Output::Default,
    }
}

/// Every output endpoint present right now, for the Settings page to list.
///
/// Free of the engine on purpose: the list is worth showing before anyone signs in, and
/// enumeration asks Windows rather than the player.
#[tauri::command]
pub fn native_output_devices() -> Vec<String> {
    engine::output_devices()
}

/// Play on a chosen endpoint, or follow the Windows default when `device` is `None`.
///
/// Applied without saving, exactly like [`native_volume`] — the UI persists through
/// `set_settings` — so that picking a device is heard immediately and can be undone by
/// picking another rather than by a failed write.
#[tauri::command]
pub async fn native_set_output(
    state: tauri::State<'_, NativeEngine>,
    device: Option<String>,
) -> Result<(), String> {
    state.get().await?.set_output(output_of(device.as_deref()));
    Ok(())
}

/// The endpoint audio is actually going to, or `None` when nothing is playing.
///
/// The Settings page shows this next to the choice because the two genuinely differ: a chosen
/// device that is unplugged falls back to the default, and "following the default" says
/// nothing about *which* device that currently is.
#[tauri::command]
pub async fn native_output_device(
    state: tauri::State<'_, NativeEngine>,
) -> Result<Option<String>, String> {
    Ok(state.get().await?.output_device())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The exact strings `setup_media_controls`' dispatcher sends for each `Action`, plus the
    /// taskbar toolbar's buttons, which route through the same actions.
    ///
    /// If someone adds an Action and forgets the handler arm, this fails instead of the feature
    /// quietly doing nothing.
    #[test]
    fn every_dispatched_command_is_handled() {
        for cmd in [
            "play",      // Action::Play
            "pause",     // Action::Pause
            "toggle",    // Action::Toggle  <- media play/pause key, taskbar play/pause
            "skip",      // Action::Next
            "replay",    // Action::Prev
            "thumbUp",   // Action::ThumbUp   (camelCase on purpose)
            "thumbDown", // Action::ThumbDown (camelCase on purpose)
            "playpause", // the UI's spelling
        ] {
            assert!(is_known_command(cmd), "no handler arm for {cmd:?}");
        }
    }

    #[test]
    fn normalizes_case_and_punctuation() {
        assert_eq!(normalize_command("thumbDown"), "thumbdown");
        assert_eq!(normalize_command("play-pause"), "playpause");
        assert_eq!(normalize_command("PLAY"), "play");
    }

    /// A genuinely unknown command must stay unknown, or the test above proves nothing.
    #[test]
    fn rejects_unknown_commands() {
        assert!(!is_known_command("frobnicate"));
        assert!(!is_known_command(""));
    }
}
