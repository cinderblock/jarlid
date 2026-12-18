//! Bringing the windows back when WebView2 dies.
//!
//! WebView2 runs outside this process: one browser process for the whole app, and renderer, GPU
//! and utility processes under it. When one of them dies WebView2 says so with a `ProcessFailed`
//! event, and neither Tauri nor wry listens for it:
//!
//! - **The browser process.** Every webview in the app is closed for good. The window stays up,
//!   white, and reloading does nothing because nothing is left to reload. The only way back is
//!   new webviews, so [`rebuild`] replaces the windows.
//! - **A page's renderer.** The webview survives and shows an error page; a reload is enough.
//! - **Anything else** (GPU, utility) WebView2 restarts by itself. Those are only logged.
//!
//! Playback is all in Rust, so the music plays through either. The page asks for its state when
//! it loads, so a new one picks up where things are.
//!
//! The whole window is replaced rather than the webview inside it: Tauri only offers the latter
//! behind its `unstable` feature, which also changes how every webview gets focus and is resized.
//! So whatever is tied to the old window's handle (the media session and taskbar buttons) has to
//! be attached again, which `crate::open_main` does.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, RunEvent, WebviewWindow};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2ProcessFailedEventArgs, ICoreWebView2ProcessFailedEventArgs2,
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_REASON,
};
use webview2_com::ProcessFailedEventHandler;
use windows::core::Interface;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindow, SetForegroundWindow, SetWindowPos, GW_HWNDPREV, SWP_NOACTIVATE,
    SWP_NOMOVE, SWP_NOSIZE,
};

use crate::visualizer;

/// The windows there can be, in the order they come back.
const WINDOWS: [&str; 2] = ["main", visualizer::WINDOW];
/// A failure this soon after the last recovery means it didn't hold: wait before the next one.
const SETTLED: Duration = Duration::from_secs(60);
const FIRST_WAIT: Duration = Duration::from_secs(1);
const MAX_WAIT: Duration = Duration::from_secs(30);
/// How long the old windows may take to go. They are plain windows by now, so this is instant
/// unless something is badly wrong.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Recovery {
    /// Which browser process the current windows belong to, counted up as each one dies. Every
    /// window reports the same death, and only the first report may act on it.
    generation: AtomicU64,
    /// The old windows are going and the new ones aren't up yet.
    rebuilding: AtomicBool,
    /// One rebuild at a time: the new browser process can die while its windows are being built.
    one_at_a_time: tokio::sync::Mutex<()>,
    browser: Mutex<Pace>,
    pages: Mutex<HashMap<String, Pace>>,
}

/// How long to wait before recovering again: not at all after a quiet spell, longer and longer
/// while failures keep coming, so a page that dies on load can't spin.
#[derive(Default)]
struct Pace {
    /// When the last recovery was due, and how long it waited.
    last: Option<(Instant, Duration)>,
}

impl Pace {
    fn next(&mut self, now: Instant) -> Duration {
        let wait = match self.last {
            Some((at, waited)) if now.saturating_duration_since(at) < SETTLED => {
                (waited * 2).clamp(FIRST_WAIT, MAX_WAIT)
            }
            _ => Duration::ZERO,
        };
        self.last = Some((now + wait, wait));
        wait
    }
}

/// Recover `window` when the processes behind it die. Fails if the window has no webview, which
/// is how a window that Tauri could not really create shows itself: it logs that and returns
/// `Ok` from the builder.
pub fn watch(window: &WebviewWindow) -> Result<(), String> {
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    let generation = app.state::<Recovery>().generation.load(Ordering::SeqCst);
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .with_webview(move |webview| {
            let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                if let Some(args) = args {
                    failed(&app, &label, generation, &args);
                }
                Ok(())
            }));
            let mut token = 0;
            let added = unsafe {
                webview
                    .controller()
                    .CoreWebView2()
                    .and_then(|core| core.add_ProcessFailed(&handler, &mut token))
            };
            let _ = tx.send(added.map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())?;
    rx.recv()
        .map_err(|_| "the window has no webview".to_string())?
}

/// A process died. Runs inside WebView2's own callback on the main thread, so the work is handed
/// off: a webview can't be replaced from inside its own event.
fn failed(
    app: &AppHandle,
    label: &str,
    generation: u64,
    args: &ICoreWebView2ProcessFailedEventArgs,
) {
    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
    if let Err(e) = unsafe { args.ProcessFailedKind(&mut kind) } {
        eprintln!("[webview] {label}: a process failed, and WebView2 won't say which: {e}");
        return;
    }
    // The numbers are WebView2's `COREWEBVIEW2_PROCESS_FAILED_KIND` and `_REASON`.
    let (reason, exit_code) = details(args);
    let what = match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "the browser process died",
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "the page's process died",
        _ => "a process failed",
    };
    let message = format!(
        "{label}: {what} (kind {}, reason {reason}, exit code {exit_code:#x})",
        kind.0
    );
    eprintln!("[webview] {message}");

    let recovery = app.state::<Recovery>();
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => {
            let first = recovery
                .generation
                .compare_exchange(
                    generation,
                    generation + 1,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                )
                .is_ok();
            if first {
                record(app, &message);
                let wait = lock(&recovery.browser).next(Instant::now());
                tauri::async_runtime::spawn(rebuild(app.clone(), wait));
            }
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => {
            record(app, &message);
            let wait = lock(&recovery.pages)
                .entry(label.to_string())
                .or_default()
                .next(Instant::now());
            tauri::async_runtime::spawn(reload(app.clone(), label.to_string(), wait));
        }
        _ => {}
    }
}

/// Why it failed and what it exited with, where this WebView2 can say.
fn details(args: &ICoreWebView2ProcessFailedEventArgs) -> (i32, i32) {
    let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON(-1);
    let mut exit_code = 0;
    if let Ok(args) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
        unsafe {
            let _ = args.Reason(&mut reason);
            let _ = args.ExitCode(&mut exit_code);
        }
    }
    (reason.0, exit_code)
}

/// For the next problem report.
fn record(app: &AppHandle, message: &str) {
    app.state::<crate::diagnostics::Diagnostics>()
        .record("webview", message);
}

async fn reload(app: AppHandle, label: String, wait: Duration) {
    tokio::time::sleep(wait).await;
    let Some(window) = app.get_webview_window(&label) else {
        return; // closed meanwhile
    };
    match window.reload() {
        Ok(()) => eprintln!("[webview] {label}: reloaded"),
        Err(e) => eprintln!("[webview] {label}: could not reload: {e}"),
    }
}

/// How a window sat on the screen, beyond what the window-state plugin remembers. A crash is
/// nothing the listener did, so its recovery must not jump in front of what they are doing.
#[derive(Clone, Copy)]
pub struct Placement {
    pub focused: bool,
    minimized: bool,
    /// The window just above it, and the one in use, as raw handles.
    above: Option<isize>,
    foreground: isize,
}

impl Placement {
    fn of(window: &WebviewWindow) -> Self {
        Self {
            focused: window.is_focused().unwrap_or(false),
            minimized: window.is_minimized().unwrap_or(false),
            above: window
                .hwnd()
                .ok()
                .and_then(|hwnd| unsafe { GetWindow(hwnd, GW_HWNDPREV) }.ok())
                .map(|above| above.0 as isize),
            foreground: unsafe { GetForegroundWindow() }.0 as isize,
        }
    }

    fn apply(self, window: &WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        // It opens without taking the focus, but the window-state plugin then maximizes it or
        // fills the screen with it if the old one was, and that does.
        if !self.focused && unsafe { GetForegroundWindow() } == hwnd {
            let _ = unsafe { SetForegroundWindow(HWND(self.foreground as _)) };
        }
        if self.minimized {
            let _ = window.minimize();
        } else if let (false, Some(above)) = (self.focused, self.above) {
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
            // Fails if that window has closed, which leaves this one where it opened.
            let _ = unsafe { SetWindowPos(hwnd, Some(HWND(above as _)), 0, 0, 0, 0, flags) };
        }
    }
}

/// Replace every window with a new one in the same place.
async fn rebuild(app: AppHandle, wait: Duration) {
    let recovery = app.state::<Recovery>();
    let _one_at_a_time = recovery.one_at_a_time.lock().await;
    tokio::time::sleep(wait).await;

    recovery.rebuilding.store(true, Ordering::SeqCst);
    let rebuilt = replace_windows(&app).await;
    recovery.rebuilding.store(false, Ordering::SeqCst);

    match rebuilt {
        Ok(()) => eprintln!("[webview] windows rebuilt"),
        // With no window there is nothing to see and nothing to quit with, and Tauri keeps the
        // label of a window it failed to create, so trying again in this process can't work.
        Err(e) => {
            eprintln!("[webview] could not rebuild the windows, restarting the app: {e}");
            crate::updates::keep_quiet_over_restart(&app);
            app.request_restart();
        }
    }
}

async fn replace_windows(app: &AppHandle) -> Result<(), String> {
    let placements = close_windows(app).await?;
    let deadline = Instant::now() + CLOSE_TIMEOUT;
    while WINDOWS.iter().any(|w| app.get_webview_window(w).is_some()) {
        if Instant::now() > deadline {
            return Err("the old windows would not close".into());
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    for (label, placement) in placements {
        let window = if label == visualizer::WINDOW {
            match visualizer::open_window(app, placement.focused) {
                Ok(window) => window,
                Err(e) => {
                    // Not worth a restart: its switch in Settings opens it again.
                    eprintln!("[webview] {label}: could not open it again: {e}");
                    continue;
                }
            }
        } else {
            crate::open_main(app, placement.focused)?
        };
        placement.apply(&window);
    }
    Ok(())
}

/// Save where the windows are and destroy them, on the main thread (see the geometry saver in
/// `lib.rs` for why saving has to be there).
async fn close_windows(app: &AppHandle) -> Result<Vec<(&'static str, Placement)>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let windows: Vec<_> = WINDOWS
            .iter()
            .filter_map(|&label| Some((label, handle.get_webview_window(label)?)))
            .collect();
        let placements = windows
            .iter()
            .map(|(label, window)| (*label, Placement::of(window)))
            .collect();
        // Hidden before saving: the plugin brings a window it remembers as visible to the front
        // and gives it the keyboard.
        for (label, window) in &windows {
            if let Err(e) = window.hide() {
                eprintln!("[webview] {label}: could not hide the dead window: {e}");
            }
        }
        if let Err(e) = handle.save_window_state(StateFlags::all()) {
            eprintln!("[webview] could not save where the windows were: {e}");
        }
        let closed = windows
            .iter()
            .try_for_each(|(label, window)| {
                window
                    .destroy()
                    .map_err(|e| format!("could not close {label}: {e}"))
            })
            .map(|()| placements);
        let _ = tx.send(closed);
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "the main thread went away".to_string())?
}

/// Keep the app alive while it has no windows: Tauri quits when the last one goes.
pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    if let RunEvent::ExitRequested {
        code: None, api, ..
    } = event
    {
        if app.state::<Recovery>().rebuilding.load(Ordering::SeqCst) {
            api.prevent_exit();
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_failure_recovers_at_once() {
        assert_eq!(Pace::default().next(Instant::now()), Duration::ZERO);
    }

    #[test]
    fn failures_that_keep_coming_wait_longer_up_to_a_limit() {
        let mut pace = Pace::default();
        let mut now = Instant::now();
        let mut waits = Vec::new();
        for _ in 0..8 {
            let wait = pace.next(now);
            waits.push(wait.as_secs());
            now += wait + Duration::from_secs(1); // dies again a second after it came back
        }
        assert_eq!(waits, [0, 1, 2, 4, 8, 16, 30, 30]);
    }

    #[test]
    fn a_recovery_that_held_starts_over() {
        let mut pace = Pace::default();
        let now = Instant::now();
        pace.next(now);
        let again = now + Duration::from_secs(5);
        assert_eq!(pace.next(again), FIRST_WAIT);
        assert_eq!(
            pace.next(again + FIRST_WAIT + SETTLED),
            Duration::ZERO,
            "a minute without a failure"
        );
    }
}
