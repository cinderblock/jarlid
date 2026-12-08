# Visualizer performance

## Goal

Make the visualizer cheaper on CPU and GPU without changing how it looks, and keep its data in
step with the display at any refresh rate.

## Decisions already made

- Fix all five findings (2026-12-07): feed while hidden, frame size over Tauri's inline
  threshold, full-resolution feedback, 60 Hz data on high-refresh displays, backdrop blur over
  the background visualizer.
- Data comes at the display's rate rather than drawing being capped at 60.

## Plan

1. Pull, not push: the page asks Rust for a frame on each animation frame
   (`visualizer_frame`, async, raw `Response`). Replaces the 60 Hz thread and its Channel.
   - Hidden pages stop asking (rAF stops), so nothing runs while minimised (finding 1).
   - One IPC round trip per frame whatever its size (finding 2 moot).
   - Matches the display's rate and is in phase with vsync (finding 4).
   - Analysis made rate-independent: dt-based easing, onset measured against the low end
     one 60 Hz frame ago, a short hold before "nothing playing".
2. Scope reads interpolate between output callbacks by wall clock, so the picture advances
   every frame rather than in device-period steps.
3. Feedback textures capped at 1280×720 worth of pixels, upscaled in the present pass
   (finding 3).
4. No backdrop blur on near-opaque panels while the background visualizer shows (finding 5).
5. Small: ResizeObserver (device-pixel-content-box) for canvas size; cached texture views.

## Findings / gotchas

- Tauri 2.11 `Channel::send` inlines raw payloads only under 1024 bytes
  (`tauri-2.11.5/src/ipc/channel.rs:163`); the 1292-byte frame went eval + fetch every frame.
- `bun run build`/clippy: `cargo clippy -D warnings` in `app/src-tauri` already fails on
  import.rs, settings.rs, lyrics.rs, upnp.rs, lib.rs, autosync (not this work; already in
  ISSUES.md).
- Duplicate FFT per window left alone: each window needs its own eased state, and the FFT is
  tens of µs.

## Progress

- [x] 1 pull
- [x] 2 scope interpolation
- [x] 3 feedback cap
- [x] 4 backdrop blur
- [x] 5 small
- [x] checks: cargo test (audio 49, app visualizer 9), clippy clean on touched files (app has
  pre-existing `-D warnings` failures elsewhere), tsc, bun test 127, vite build
- [x] Shipped in v1.29.1 (2026-12-07 9:31 PM PST): https://github.com/cinderblock/Pandora/releases/tag/v1.29.1
- [ ] Look at it in the running app: smoothness at 144 Hz, wave line sharpness at the 720p cap
