# Visualizer: recover when the GPU comes back

## Goal

The main window's visualizer showed "The visualizer needs WebGPU, and the graphics driver
wouldn't provide it (Error: no GPU adapter)" while the visualizer's own window drew fine.

## Findings

- WebView2's GPU process was killed by its watchdog four times on 2026-12-07 (8:57–11:57 PM
  PST); dumps in `EBWebView\Crashpad\reports`, logged in `ISSUES.md`. Each kill loses every
  WebGPU device.
- On device loss each view rebuilt at once. Just after a GPU process reset Chromium refuses
  adapters for a while, so `requestAdapter()` returned null, and that latched: `core` kept the
  rejected promise and the view set `failed`, for the life of the page. A window opened later
  started clean, hence "own window works".

## Fix

- A failed GPU start is forgotten (`getCore`), so the next attempt starts over.
- A view refused a GPU shows the reason and asks again while shown: 1 s, doubling, at most
  30 s. Success hides the reason. Only a crash while drawing still stops for good.

## Progress

- [x] Fix in `app/src/visualizer-render.ts`; tsc and bun test (127) pass
- [x] Shipped in v1.29.2 (2026-12-08 5:40 PM PST): https://github.com/cinderblock/jarlid/releases/tag/v1.29.2
- [ ] Seen recovering in the running app after a GPU process reset (not reproduced here)
- [ ] Why the GPU process hangs: `ISSUES.md`, not this plan
