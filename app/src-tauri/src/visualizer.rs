//! The visualizer's analysis: what is being heard, as a spectrum, once per frame drawn.
//!
//! The page has no audio of its own (playback is all in Rust), so it cannot use Web Audio's
//! analyser. Instead this reads the player's [`audio::Scope`], the last moments of mixed audio
//! as heard, and answers the page with a frame of numbers to draw on the GPU:
//!
//! - [`BANDS`] spectrum bands, log-spaced from 30 Hz to 16 kHz, each 0..1;
//! - the overall level, 0..1;
//! - the low end (kick and bass), 0..1;
//! - an onset pulse that jumps on a sharp rise in the low end and decays;
//! - [`WAVE`] points of the waveform itself, the last ~20 ms, scaled to the song's recent peak
//!   so a quiet song's wave is as tall as a loud one's;
//! - where the song's beats are, before and after the moment heard ([`BEAT_LEN`] values): the
//!   song is decoded and its beats tracked once it starts (the lyric editor's analysis,
//!   [`crate::timeline::envelope_of`]), so the page can land things on a beat rather than
//!   react a moment after it.
//!
//! The page asks with [`visualizer_frame`] once per animation frame, the way a Web Audio page
//! polls its analyser. So frames come at the display's own rate (144 a second on a 144 Hz
//! screen) and in step with it, and none are made while nothing is drawn: a hidden or minimised
//! window has no animation frames. Each webview has an [`Analyser`] of its own, since its
//! easing depends on how often that page asks; it goes when its window does.
//!
//! The visualizer's own window ([`WINDOW`]) is opened and closed from its setting by [`apply`].
//!
//! Levels are relative to the song's own loudest recent moment rather than to full scale, so a
//! quiet acoustic track fills the picture as well as a loud master does. Band power is summed
//! over each band, so music, which is roughly pink, comes out roughly level across the bands.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use rustfft::num_complex::Complex32;
use rustfft::FftPlanner;
use tauri::ipc::Response;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use crate::native::NativeEngine;
use crate::settings;

/// The visualizer window's label, and its page (a second Vite entry).
pub const WINDOW: &str = "visualizer";
const WINDOW_PAGE: &str = "visualizer.html";

pub const BANDS: usize = 64;
const FFT_LEN: usize = 4096;
const LOW_HZ: f32 = 30.0;
const HIGH_HZ: f32 = 16_000.0;
/// The frame the tuning below was set at. Easing and fading are per this long, scaled to the
/// time actually between frames, so a 144 Hz screen moves at the same pace as a 60 Hz one.
const REF_FRAME_S: f32 = 1.0 / 60.0;
/// The longest step one frame takes: after a pause in drawing, ease on from where it was
/// rather than jump.
const MAX_DT_S: f32 = 0.1;
/// How long the audio may stand still before it counts as nothing playing. Shorter gaps are a
/// frame asked for before the device took more, and hold the last picture.
const HOLD_S: f64 = 0.1;
/// How far below the recent peak a band reads as empty.
const RANGE_DB: f32 = 54.0;
/// How fast the recent peak forgets a loud moment, per second.
const PEAK_FALL_DB_PER_S: f32 = 3.0;
/// The quietest peak that counts as music, so silence is drawn as silence rather than having
/// its noise floor turned up to fill the picture.
const PEAK_FLOOR_DB: f32 = -70.0;
/// Bands that make up "the low end": up to about 150 Hz.
const LOW_BANDS: usize = 16;
/// Waveform points per frame, each the mean of [`WAVE_STEP`] samples.
pub const WAVE: usize = 256;
const WAVE_STEP: usize = 4;
/// How fast the waveform's scale forgets a loud moment, per second (as a factor).
const WAVE_PEAK_FALL_PER_S: f32 = 0.5;
/// Upcoming cues sent each frame.
pub const CUES_AHEAD: usize = 6;
/// The beat block: whether the song's beats are known, seconds since the last cue, its accent,
/// whether it was a lift, the cue count (index of the last plus the way to the next), then for
/// each of the next [`CUES_AHEAD`]: seconds until it, its accent, whether it is a lift.
pub const BEAT_LEN: usize = 5 + 3 * CUES_AHEAD;
/// Floats per frame sent to the page.
pub const FRAME_LEN: usize = BANDS + 3 + WAVE + BEAT_LEN;
/// How long the song clock takes to settle onto the engine's position, in seconds.
const SONG_CLOCK_EASE_S: f64 = 0.5;
/// The engine's position is a reading from up to one of its polls ago (50 ms): on average half
/// that behind.
const POSITION_LAG_S: f64 = 0.025;
/// Further than this from the engine's position is a seek or a new song: jump, don't ease.
const SONG_CLOCK_SNAP_S: f64 = 0.25;
/// Stands in for "no cue" in the seconds sent: far enough that nothing waits on it.
const FAR_S: f32 = 1000.0;

/// Each webview's analysis, by its label, and the playing song's beats, shared.
#[derive(Default)]
pub struct VisualizerCtl {
    pages: Mutex<HashMap<String, Arc<Mutex<Analyser>>>>,
    song: Arc<Mutex<Song>>,
}

/// The song playing, and its beats once they're worked out.
#[derive(Default)]
struct Song {
    track: Option<pandora::Track>,
    /// Asked for already, so it is worked out once.
    asked: bool,
    cues: Option<Arc<crate::timeline::Envelope>>,
}

/// A new song has started: its beats are worked out once a visualizer asks for a frame.
pub fn track_started(app: &tauri::AppHandle, track: &pandora::Track) {
    let ctl = app.state::<VisualizerCtl>();
    let mut song = ctl.song.lock().unwrap_or_else(|e| e.into_inner());
    *song = Song {
        track: Some(track.clone()),
        ..Song::default()
    };
}

/// The playing song's cues, once known. The first ask starts working them out.
fn song_cues(
    app: &tauri::AppHandle,
    ctl: &VisualizerCtl,
) -> Option<Arc<crate::timeline::Envelope>> {
    let mut song = ctl.song.lock().unwrap_or_else(|e| e.into_inner());
    if song.cues.is_some() || song.asked {
        return song.cues.clone();
    }
    let track = song.track.clone()?;
    song.asked = true;
    let (app, slot) = (app.clone(), Arc::clone(&ctl.song));
    tauri::async_runtime::spawn(async move {
        let Some(engine) = app.state::<NativeEngine>().try_engine() else {
            return;
        };
        match crate::timeline::envelope_of(&app, &engine, &track).await {
            Ok(env) => {
                let mut song = slot.lock().unwrap_or_else(|e| e.into_inner());
                // Still the same song: a skip while it was worked out leaves the new one alone.
                if song
                    .track
                    .as_ref()
                    .is_some_and(|t| t.pandora_id == track.pandora_id)
                {
                    song.cues = Some(env);
                }
            }
            Err(e) => eprintln!(
                "[visualizer] could not find the beats of {}: {e}",
                track.song_title
            ),
        }
    });
    None
}

/// The next frame for the asking webview: [`FRAME_LEN`] little-endian `f32`s. Async so it runs
/// off the main thread.
#[tauri::command]
pub async fn visualizer_frame(
    webview: tauri::Webview,
    ctl: tauri::State<'_, VisualizerCtl>,
    native: tauri::State<'_, NativeEngine>,
) -> Result<Response, String> {
    let analyser = {
        let mut all = ctl.pages.lock().map_err(|e| e.to_string())?;
        let one = all
            .entry(webview.label().to_string())
            .or_insert_with(|| Arc::new(Mutex::new(Analyser::new())));
        Arc::clone(one)
    };
    let engine = native.try_engine();
    let scope = engine.as_ref().and_then(|e| e.scope());
    let env = song_cues(webview.app_handle(), &ctl);
    let song = env
        .as_deref()
        .zip(engine.as_ref())
        .map(|(env, e)| (env.cues.as_slice(), e.position().as_secs_f64()));
    let out =
        analyser
            .lock()
            .map_err(|e| e.to_string())?
            .next(scope.as_deref(), song, Instant::now());
    Ok(Response::new(
        out.iter()
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<u8>>(),
    ))
}

/// Drop the analysis of the webview `label`, if any.
fn forget(ctl: &VisualizerCtl, label: &str) {
    ctl.pages
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

/// Opening and closing the window, one change at a time.
static WINDOW_LOCK: Mutex<()> = Mutex::new(());

/// Open or close the visualizer window to match the setting. Built off the calling thread:
/// building a window from a synchronous command, which runs on the main thread, deadlocks on
/// Windows. The task reads the setting when it runs, not when it was asked for, and holds
/// [`WINDOW_LOCK`], so of several quick changes the last one wins and a window is never built
/// twice.
pub fn apply(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { reconcile(&app) });
}

fn reconcile(app: &tauri::AppHandle) {
    let opened = {
        let _one_at_a_time = WINDOW_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        match (
            settings::get(app).visualizer.window,
            app.get_webview_window(WINDOW),
        ) {
            (true, None) => open_window(app, true).map(|_| ()),
            (false, Some(window)) => {
                if let Err(e) = window.destroy() {
                    eprintln!("[visualizer] could not close its window: {e}");
                }
                Ok(())
            }
            (true, Some(_)) | (false, None) => Ok(()),
        }
    };
    if let Err(e) = opened {
        eprintln!("[visualizer] could not open its window: {e}");
        // The switch goes back off rather than claiming a window that isn't there.
        if let Err(e) = settings::update(app, |s| s.visualizer.window = false) {
            eprintln!("[visualizer] could not turn its window setting off: {e}");
        }
    }
}

pub(crate) fn open_window(
    app: &tauri::AppHandle,
    focused: bool,
) -> tauri::Result<tauri::WebviewWindow> {
    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App(WINDOW_PAGE.into()))
        .title("Jarlid Visualizer")
        .inner_size(960.0, 540.0)
        .min_inner_size(320.0, 180.0)
        // Black from the first frame, not a white flash before the page paints.
        .background_color(tauri::window::Color(0, 0, 0, 255))
        .focused(focused)
        .build()?;
    #[cfg(windows)]
    if let Err(e) = crate::webview_recovery::watch(&window) {
        eprintln!("[visualizer] can't recover if WebView2 fails: {e}");
    }
    let handle = app.clone();
    window.on_window_event(move |event| match event {
        // Closed by the listener: the setting follows. Quitting the app destroys the window
        // without asking, so one left open comes back at the next launch.
        tauri::WindowEvent::CloseRequested { .. } => {
            if let Err(e) = settings::update(&handle, |s| s.visualizer.window = false) {
                eprintln!("[visualizer] could not save the window being closed: {e}");
            }
        }
        // Its analysis goes with it.
        tauri::WindowEvent::Destroyed => forget(&handle.state::<VisualizerCtl>(), WINDOW),
        _ => {}
    });
    Ok(window)
}

struct Analyser {
    fft: Arc<dyn rustfft::Fft<f32>>,
    window: Vec<f32>,
    samples: Vec<f32>,
    buf: Vec<Complex32>,
    scratch: Vec<Complex32>,
    power: Vec<f32>,
    /// Per band, per bin: how much of the bin falls in the band. Built for one sample rate.
    weights: Vec<Vec<(usize, f32)>>,
    weights_rate: u32,
    peak_db: f32,
    bands: [f32; BANDS],
    level: f32,
    low: f32,
    /// The low end's recent levels, oldest first, by [`clock`](Self::clock): enough to look one
    /// reference frame back.
    low_history: VecDeque<(f64, f32)>,
    pulse: f32,
    /// What the last fresh audio measured: bands, level, low end. Held through short gaps.
    target: ([f32; BANDS], f32, f32),
    /// Seconds of frames asked for, and when the last one was.
    clock: f64,
    last_frame: Option<Instant>,
    /// Where the last read of the scope reached, and the [`clock`](Self::clock) when it moved.
    last_read: Option<u64>,
    fresh_at: f64,
    wave: [f32; WAVE],
    wave_peak: f32,
    /// Where in the song the listener is, by this page's frames, held to the engine's position.
    song_at: Option<f64>,
}

impl Analyser {
    fn new() -> Self {
        let fft = FftPlanner::<f32>::new().plan_fft_forward(FFT_LEN);
        let scratch = vec![Complex32::default(); fft.get_inplace_scratch_len()];
        // Hann, normalised so a full-scale sine reads 1.0 in its bin.
        let sum: f32 = (0..FFT_LEN).map(hann).sum();
        let window = (0..FFT_LEN).map(|i| hann(i) * 2.0 / sum).collect();
        Self {
            fft,
            window,
            samples: vec![0.0; FFT_LEN],
            buf: vec![Complex32::default(); FFT_LEN],
            scratch,
            power: vec![0.0; FFT_LEN / 2],
            weights: Vec::new(),
            weights_rate: 0,
            peak_db: PEAK_FLOOR_DB,
            bands: [0.0; BANDS],
            level: 0.0,
            low: 0.0,
            low_history: VecDeque::new(),
            pulse: 0.0,
            target: ([0.0; BANDS], 0.0, 0.0),
            clock: 0.0,
            last_frame: None,
            last_read: None,
            fresh_at: f64::NEG_INFINITY,
            wave: [0.0; WAVE],
            wave_peak: 0.0,
            song_at: None,
        }
    }

    /// The frame for `now`, from `scope` if anything is playing, with `song`'s cues and the
    /// engine's position in it when they're known.
    fn next(
        &mut self,
        scope: Option<&audio::Scope>,
        song: Option<(&[audio::beats::Cue], f64)>,
        now: Instant,
    ) -> [f32; FRAME_LEN] {
        let dt = self.last_frame.map_or(REF_FRAME_S, |t| {
            now.saturating_duration_since(t).as_secs_f32().min(MAX_DT_S)
        });
        self.last_frame = Some(now);
        self.clock += f64::from(dt);
        let fresh = scope.and_then(|s| {
            let reached = s.read_heard(&mut self.samples, now);
            (self.last_read != Some(reached)).then(|| {
                self.last_read = Some(reached);
                s.sample_rate()
            })
        });
        let mut out = self.frame(fresh, dt);
        let playing = self.clock - self.fresh_at < HOLD_S;
        let beat = match song {
            Some((cues, position)) if playing && !cues.is_empty() => {
                beat_block(cues, self.song_clock(position, f64::from(dt)))
            }
            _ => {
                self.song_at = None;
                no_beats()
            }
        };
        out[FRAME_LEN - BEAT_LEN..].copy_from_slice(&beat);
        out
    }

    /// Where the listener is in the song: this page's own clock, which moves smoothly with its
    /// frames, eased onto the engine's `position` (which moves in 50 ms steps).
    fn song_clock(&mut self, position: f64, dt: f64) -> f64 {
        let target = position + POSITION_LAG_S;
        let at = match self.song_at {
            Some(at) if (at + dt - target).abs() < SONG_CLOCK_SNAP_S => {
                let at = at + dt;
                at + (target - at) * (1.0 - (-dt / SONG_CLOCK_EASE_S).exp())
            }
            _ => target,
        };
        self.song_at = Some(at);
        at
    }

    /// One frame of output, `dt` seconds after the last. `fresh` is the sample rate when new
    /// audio was read since the last frame, `None` when not; once that has lasted [`HOLD_S`],
    /// nothing is playing and everything falls away.
    fn frame(&mut self, fresh: Option<u32>, dt: f32) -> [f32; FRAME_LEN] {
        let steps = dt / REF_FRAME_S;
        let (bands, level, low, onset) = match fresh {
            Some(rate) => {
                self.fresh_at = self.clock;
                self.trace(dt);
                let (bands, level, low, onset) = self.measure(rate, dt);
                self.target = (bands, level, low);
                (bands, level, low, onset)
            }
            // Asked again before the device took more: the same picture, and no second hit.
            None if self.clock - self.fresh_at < HOLD_S => {
                let (bands, level, low) = self.target;
                (bands, level, low, 0.0)
            }
            // The low end's last level stays: a gap (a long output period, or the engine busy
            // for a moment) must not make the next frame look like a hit from silence.
            None => {
                let fade = 0.8f32.powf(steps);
                self.wave.iter_mut().for_each(|w| *w *= fade);
                ([0.0; BANDS], 0.0, 0.0, 0.0)
            }
        };
        for (shown, want) in self.bands.iter_mut().zip(bands) {
            *shown = ease(*shown, want, steps);
        }
        self.level = ease(self.level, level, steps);
        self.low = ease(self.low, low, steps);
        self.pulse = (self.pulse * (-dt / 0.18).exp()).max(onset);

        let mut out = [0.0; FRAME_LEN];
        out[..BANDS].copy_from_slice(&self.bands);
        out[BANDS] = self.level;
        out[BANDS + 1] = self.low;
        out[BANDS + 2] = self.pulse;
        out[BANDS + 3..BANDS + 3 + WAVE].copy_from_slice(&self.wave);
        out[FRAME_LEN - BEAT_LEN..].copy_from_slice(&no_beats());
        out
    }

    /// The newest stretch of the waveform, smoothed a little by averaging, and scaled to the
    /// recent peak.
    fn trace(&mut self, dt: f32) {
        let tail = &self.samples[FFT_LEN - WAVE * WAVE_STEP..];
        let mut loudest = 0.0f32;
        for (w, chunk) in self.wave.iter_mut().zip(tail.as_chunks::<WAVE_STEP>().0) {
            *w = chunk.iter().sum::<f32>() / WAVE_STEP as f32;
            loudest = loudest.max(w.abs());
        }
        // Silence stays flat rather than having its noise blown up to full height.
        self.wave_peak = (self.wave_peak * WAVE_PEAK_FALL_PER_S.powf(dt))
            .max(loudest)
            .max(0.02);
        let scale = 1.0 / self.wave_peak;
        self.wave.iter_mut().for_each(|w| *w *= scale);
    }

    fn measure(&mut self, rate: u32, dt: f32) -> ([f32; BANDS], f32, f32, f32) {
        if rate != self.weights_rate {
            self.weights = band_weights(rate);
            self.weights_rate = rate;
        }
        for ((slot, s), w) in self.buf.iter_mut().zip(&self.samples).zip(&self.window) {
            *slot = Complex32::new(s * w, 0.0);
        }
        self.fft
            .process_with_scratch(&mut self.buf, &mut self.scratch);
        for (p, c) in self.power.iter_mut().zip(&self.buf) {
            *p = c.norm_sqr();
        }

        let mut db = [0.0f32; BANDS];
        for (d, weights) in db.iter_mut().zip(&self.weights) {
            let p: f32 = weights.iter().map(|&(k, w)| self.power[k] * w).sum();
            *d = to_db(p);
        }
        let mean_square = self.samples.iter().map(|s| s * s).sum::<f32>() / FFT_LEN as f32;
        let level_db = to_db(mean_square);
        let low_db = to_db(
            self.weights[..LOW_BANDS]
                .iter()
                .flat_map(|w| w.iter().map(|&(k, w)| self.power[k] * w))
                .sum(),
        );

        let loudest = db.iter().copied().fold(f32::MIN, f32::max);
        self.peak_db = (self.peak_db - PEAK_FALL_DB_PER_S * dt)
            .max(loudest)
            .max(PEAK_FLOOR_DB);
        let scale = |d: f32| ((d - (self.peak_db - RANGE_DB)) / RANGE_DB).clamp(0.0, 1.0);

        let mut bands = [0.0; BANDS];
        for (b, d) in bands.iter_mut().zip(db) {
            *b = scale(d);
        }
        // The overall level sits below the loudest band by roughly the spread of the spectrum;
        // 12 dB of headroom puts a full mix near the top without pinning it there.
        let level = scale(level_db + 12.0);
        let low = scale(low_db);
        // A rise of 6 dB or more in the low end within one reference frame is a hit.
        let onset = ((low_db - self.low_before(low_db) - 3.0) / 6.0).clamp(0.0, 1.0) * low;
        (bands, level, low, onset)
    }

    /// The low end as it was about one reference frame ago, remembering `now_db` for later.
    /// The newest level at least ¾ of a frame old: at 60 Hz the last frame's, at 144 Hz the
    /// one two frames back. Before there is one, the oldest there is.
    fn low_before(&mut self, now_db: f32) -> f32 {
        let old_enough = |t: f64| self.clock - t >= 0.75 * f64::from(REF_FRAME_S);
        while self.low_history.get(1).is_some_and(|&(t, _)| old_enough(t)) {
            self.low_history.pop_front();
        }
        let before = self
            .low_history
            .front()
            .map_or(PEAK_FLOOR_DB - RANGE_DB, |&(_, db)| db);
        self.low_history.push_back((self.clock, now_db));
        before
    }
}

/// The beat block (see [`BEAT_LEN`]) for the moment `at` seconds into a song with `cues`.
fn beat_block(cues: &[audio::beats::Cue], at: f64) -> [f32; BEAT_LEN] {
    let mut out = no_beats();
    let next = cues.partition_point(|c| c.at <= at);
    out[0] = 1.0;
    if let Some(i) = next.checked_sub(1) {
        let last = &cues[i];
        out[1] = (at - last.at) as f32;
        out[2] = last.accent;
        out[3] = f32::from(u8::from(last.lift));
        let way = cues
            .get(next)
            .map_or(0.0, |n| ((at - last.at) / (n.at - last.at)).clamp(0.0, 1.0));
        out[4] = (i as f64 + way) as f32;
    }
    for (k, c) in cues[next..].iter().take(CUES_AHEAD).enumerate() {
        out[5 + 3 * k] = (c.at - at) as f32;
        out[6 + 3 * k] = c.accent;
        out[7 + 3 * k] = f32::from(u8::from(c.lift));
    }
    out
}

/// The beat block when the song's beats aren't known: nothing behind, nothing ahead.
fn no_beats() -> [f32; BEAT_LEN] {
    let mut out = [0.0; BEAT_LEN];
    out[1] = FAR_S;
    out[4] = -1.0;
    for k in 0..CUES_AHEAD {
        out[5 + 3 * k] = FAR_S;
    }
    out
}

fn hann(i: usize) -> f32 {
    let x = i as f32 / FFT_LEN as f32;
    0.5 - 0.5 * (std::f32::consts::TAU * x).cos()
}

fn to_db(power: f32) -> f32 {
    10.0 * power.max(1e-15).log10()
}

/// Up quickly, down gently: hits read as hits and the picture doesn't flicker. The rates are
/// per reference frame; `steps` is how many of those this frame is.
fn ease(shown: f32, want: f32, steps: f32) -> f32 {
    let k = if want > shown { 0.55f32 } else { 0.12 };
    shown + (want - shown) * (1.0 - (1.0 - k).powf(steps))
}

/// For each band, which FFT bins it covers and by how much. A bin covers `[k − ½, k + ½]` bin
/// widths; a band narrower than a bin (the lowest ones are) takes its share of that bin, so
/// band power stays proportional to band width and pink noise reads level.
fn band_weights(rate: u32) -> Vec<Vec<(usize, f32)>> {
    let bin_hz = rate as f32 / FFT_LEN as f32;
    let high = HIGH_HZ.min(rate as f32 / 2.0 - bin_hz);
    let ratio = (high / LOW_HZ).powf(1.0 / BANDS as f32);
    (0..BANDS)
        .map(|b| {
            let lo = LOW_HZ * ratio.powi(b as i32) / bin_hz;
            let hi = LOW_HZ * ratio.powi(b as i32 + 1) / bin_hz;
            let first = (lo + 0.5).floor().max(1.0) as usize;
            let last = ((hi + 0.5).ceil() as usize).min(FFT_LEN / 2 - 1);
            (first..=last)
                .filter_map(|k| {
                    let overlap = (hi.min(k as f32 + 0.5) - lo.max(k as f32 - 0.5)).max(0.0);
                    (overlap > 0.0).then_some((k, overlap))
                })
                .collect()
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(hz: f32, rate: u32, amp: f32) -> Vec<f32> {
        (0..FFT_LEN)
            .map(|i| amp * (std::f32::consts::TAU * hz * i as f32 / rate as f32).sin())
            .collect()
    }

    fn band_of(hz: f32, rate: u32) -> usize {
        let bin = hz * FFT_LEN as f32 / rate as f32;
        band_weights(rate)
            .iter()
            .position(|w| w.iter().any(|&(k, _)| (k as f32 - bin).abs() < 0.5))
            .expect("in range")
    }

    #[test]
    fn every_bin_in_range_is_counted_once() {
        let weights = band_weights(48_000);
        let bin_hz = 48_000.0 / FFT_LEN as f32;
        let first = (LOW_HZ / bin_hz + 0.5).floor() as usize + 1;
        let last = (HIGH_HZ / bin_hz).floor() as usize - 1;
        for k in first..last {
            let total: f32 = weights
                .iter()
                .flat_map(|w| w.iter())
                .filter(|&&(bin, _)| bin == k)
                .map(|&(_, w)| w)
                .sum();
            assert!((total - 1.0).abs() < 1e-3, "bin {k} counted {total}");
        }
    }

    #[test]
    fn a_tone_lights_its_own_band() {
        let rate = 48_000;
        let mut a = Analyser::new();
        a.samples = sine(1000.0, rate, 0.5);
        let (bands, ..) = a.measure(rate, REF_FRAME_S);
        let peak = (0..BANDS)
            .max_by(|&x, &y| bands[x].total_cmp(&bands[y]))
            .unwrap();
        assert_eq!(peak, band_of(1000.0, rate));
        assert!(bands[peak] > 0.95, "{bands:?}");
        assert!(bands[band_of(100.0, rate)] < 0.2, "{bands:?}");
    }

    fn cue(at: f64, accent: f32, lift: bool) -> audio::beats::Cue {
        audio::beats::Cue { at, accent, lift }
    }

    #[test]
    fn the_beat_block_looks_both_ways() {
        let cues = [
            cue(1.0, 0.5, false),
            cue(1.5, 1.0, true),
            cue(2.0, 0.2, false),
        ];
        let b = beat_block(&cues, 1.25);
        assert_eq!(b[0], 1.0);
        assert!((b[1] - 0.25).abs() < 1e-6, "since {}", b[1]);
        assert_eq!((b[2], b[3]), (0.5, 0.0));
        assert!((b[4] - 0.5).abs() < 1e-6, "count {}", b[4]);
        assert!(
            (b[5] - 0.25).abs() < 1e-6 && b[6] == 1.0 && b[7] == 1.0,
            "{b:?}"
        );
        assert!(
            (b[8] - 0.75).abs() < 1e-6 && b[9] == 0.2 && b[10] == 0.0,
            "{b:?}"
        );
        // Past the song's cues, nothing waits.
        assert_eq!(b[11], FAR_S);

        let before = beat_block(&cues, 0.5);
        assert_eq!((before[1], before[4]), (FAR_S, -1.0));
        assert!((before[5] - 0.5).abs() < 1e-6);
    }

    /// The engine's position moves in 50 ms steps; the song clock moves with the frames and
    /// stays within a few milliseconds of the truth.
    #[test]
    fn the_song_clock_is_smooth_and_true() {
        let mut a = Analyser::new();
        let dt = 1.0 / 144.0;
        let mut worst_step = 0.0f64;
        let mut worst_error = 0.0f64;
        let mut last: Option<f64> = None;
        for frame in 0..(144 * 10) {
            let truth = 30.0 + frame as f64 * dt;
            // Published at each 50 ms poll, held in between.
            let published = 30.0 + ((truth - 30.0) / 0.05).floor() * 0.05;
            let at = a.song_clock(published, dt);
            if let Some(prev) = last {
                worst_step = worst_step.max((at - prev - dt).abs());
            }
            if frame > 144 * 3 {
                worst_error = worst_error.max((at - truth).abs());
            }
            last = Some(at);
        }
        assert!(
            worst_step < 0.002,
            "a frame stepped {worst_step:.4} s off its own length"
        );
        assert!(worst_error < 0.01, "{worst_error:.4} s from the truth");

        // A seek jumps straight there.
        let at = a.song_clock(100.0, dt);
        assert!((at - 100.0 - POSITION_LAG_S).abs() < 1e-9);
    }

    #[test]
    fn silence_draws_nothing() {
        let mut a = Analyser::new();
        a.samples = vec![0.0; FFT_LEN];
        let (bands, level, low, onset) = a.measure(48_000, REF_FRAME_S);
        assert!(bands.iter().all(|b| *b == 0.0));
        assert_eq!((level, low, onset), (0.0, 0.0, 0.0));
    }

    #[test]
    fn a_kick_after_quiet_is_a_pulse() {
        let rate = 48_000;
        let mut a = Analyser::new();
        a.samples = sine(60.0, rate, 0.01);
        a.measure(rate, REF_FRAME_S);
        a.samples = sine(60.0, rate, 0.8);
        let (.., onset) = a.measure(rate, REF_FRAME_S);
        assert!(onset > 0.9, "onset {onset}");
    }

    #[test]
    fn the_wave_is_scaled_to_its_peak() {
        let rate = 48_000;
        let mut a = Analyser::new();
        a.samples = sine(375.0, rate, 0.1);
        a.trace(REF_FRAME_S);
        let top = a.wave.iter().fold(0.0f32, |m, w| m.max(w.abs()));
        assert!((top - 1.0).abs() < 1e-3, "{top}");
        // Silence is flat, however long it lasts.
        a.samples = vec![0.0; FFT_LEN];
        for _ in 0..600 {
            a.trace(REF_FRAME_S);
        }
        assert!(a.wave.iter().all(|w| *w == 0.0));
    }

    #[test]
    fn a_frame_without_new_audio_holds_the_picture() {
        let mut a = Analyser::new();
        a.samples = sine(1000.0, 48_000, 0.5);
        for _ in 0..30 {
            a.frame(Some(48_000), REF_FRAME_S);
        }
        let before = a.bands;
        a.frame(None, REF_FRAME_S);
        // Still easing toward the same picture, not falling away.
        assert!(
            a.bands.iter().zip(before).all(|(now, was)| *now >= was),
            "{:?}",
            a.bands
        );
    }

    #[test]
    fn easing_keeps_pace_at_any_frame_rate() {
        let at_60 = ease(0.0, 1.0, 1.0);
        let at_120 = ease(ease(0.0, 1.0, 0.5), 1.0, 0.5);
        assert!((at_60 - at_120).abs() < 1e-6, "{at_60} {at_120}");
    }

    #[test]
    fn a_kick_reads_as_a_hit_at_144_hz() {
        let rate = 48_000;
        let mut a = Analyser::new();
        let dt = 1.0 / 144.0;
        a.samples = sine(60.0, rate, 0.01);
        for _ in 0..10 {
            a.clock += f64::from(dt);
            a.measure(rate, dt);
        }
        // The kick lands over two short frames, 6 dB each: neither alone is a hit.
        a.samples = sine(60.0, rate, 0.02);
        a.clock += f64::from(dt);
        a.measure(rate, dt);
        a.samples = sine(60.0, rate, 0.04);
        a.clock += f64::from(dt);
        let (.., onset) = a.measure(rate, dt);
        assert!(onset > 0.9, "onset {onset}");
    }

    #[test]
    fn nothing_playing_falls_away() {
        let mut a = Analyser::new();
        a.bands = [1.0; BANDS];
        for _ in 0..120 {
            a.frame(None, REF_FRAME_S);
        }
        assert!(a.bands.iter().all(|b| *b < 1e-3));
    }
}
