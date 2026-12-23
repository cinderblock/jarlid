# Recover when WebView2 dies

## Goal

Jarlid's window went white and Ctrl+R did nothing (seen 2026-12-16). The app should get its
window back by itself, without stopping the music.

## Findings

- At 2026-12-16 10:04 AM PST (18:04Z) WebView2's *browser* process crashed: breakpoint exception
  `0x80000003` in `msedge.dll`, which is how Chromium ends itself on purpose. Runtime
  158.0.4370.61, up 1 day 19 hours. The dump has no message and msedge has no public symbols, so
  the reason isn't known. The GPU process had been crashing in the days around it (`ISSUES.md`).
- The Rust side kept running and logging. There was no WebView2 process left under `jarlid.exe`,
  so there was nothing to reload.
- WebView2 reports this with `ProcessFailed`. Tauri 2.11 and wry 0.55 don't listen for it.
- Replacing only the webview inside the window needs Tauri's `unstable` feature. That turns every
  webview into a child webview, and wry forwards focus and resizing from the window only for
  webviews that aren't children. So the whole window is replaced.
- A window Tauri could not create still returns `Ok` from the builder (the runtime only logs the
  error), and its label stays taken. So a failed rebuild can't be retried in the same process.
- The window-state plugin shows and focuses any window it remembers as visible. Hiding the dead
  window before saving stops a recovery from taking the keyboard. Maximizing or going full screen
  also takes the focus, so it is given back afterwards.
- WebView2 can't attach to a window on another desktop (`0x80070578`, invalid window handle), so a
  hidden desktop can't be used to test it. Use invisible windows.

## Decisions

- Browser process died: rebuild every open window in place (position, size, minimized, and
  stacking order), attach the media session and taskbar buttons to the new main window.
- A page's process died: reload that page.
- GPU and utility processes: WebView2 restarts them itself; logged only.
- Failures within a minute of the last recovery wait 1 s, doubling, at most 30 s.
- A rebuild that fails restarts the app, paused if nothing was playing here.

Code: `app/src-tauri/src/webview_recovery.rs`, and `open_main` in `lib.rs`.

## Progress

- [x] Written
- [x] Unit tests (158 pass); clippy has no new kinds of warning
- [x] Tested 2026-12-18 in a signed-out copy of the app (own identifier, WebView2 159.0.4402.55),
  main and visualizer windows open: browser process killed, `Browser.crash` (exit code
  `0x80000003`, as in the real crash), killed again soon after, page processes killed, killed
  while minimized, then closed. Windows came back in 0.4-0.6 s with the page talking to Rust, in
  the same place, minimized if they were, and never took the focus
- [x] Same copy, main maximized and visualizer full screen with another app in use: both came back
  that way and the other app kept the focus. Windows lists the media session, with its song, after
  the rebuild
- [x] Same copy, rebuild made to fail: the app restarted itself in 0.6 s with a working page
- [x] Tested 2026-12-22 in a signed-in copy of v1.33.2 (the saved Pandora login, volume 0, speaker
  discovery off), music playing, another window in use: browser process killed, window back in
  0.1 s, the song kept going (3.8 s of song in 3.7 s), and the media session stayed Playing. After
  the rebuild, play/pause through the media session (what a media key does) and through the
  taskbar button (the `THBN_CLICKED` message the shell sends) each paused and resumed, the media
  session following. The focus never moved. The taskbar button was not clicked with a mouse
- [x] Shipped in v1.32.0 (2026-12-18), together with upcoming shows

## Findings from the signed-in test

- An unregistered test exe's media session reports an empty title and artist to other apps, even
  though `set_metadata` returns `Ok` and before any crash. The installed app's session (registered
  as `com.camer.pandora-desktop`) shows its song, so this is the test setup, not the app.
- The test copy shares the real app's Pandora login (same credential store entry). Pandora allows
  one stream per account, so test music claims it from the real app.
