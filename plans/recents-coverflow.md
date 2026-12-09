# Recently-played strip: real Cover Flow, smooth art flight

## Goal

Asked 2026-12-08:

1. The outgoing song's art flying down into the strip is choppy.
2. The strip's tilt should centre on the newest song (at whichever end it is): the newest barely
   skewed, older ones looking "behind" newer ones.
3. Thumbing through with the mouse: an iTunes-style animation that moves the others out of the
   way and brings the pointed-at cover forward, flat.

## Decisions

- The strip is no longer a native scroller. Every cover is absolutely placed and moved by a
  transform from JS (`flowLayout` in `main.ts`, arithmetic in `coverflow.ts`), eased towards a
  target each animation frame. Writes only, no layout reads per frame.
- At rest the focus is the newest cover, parked at the newest end. With a mouse over the strip,
  the cover that sat under the pointer at rest becomes the focus and stays where it sat; the rest
  part around it. Integer focus, so one cover is flat at a time.
- Wheel (either axis) and touch drag move the resting focus one cover per 50px / 15px.
- The flight animates `transform` and `opacity` only (compositor), at the art's size scaled down;
  radius and shadow are a separate main-thread animation so they cannot pull the transform off
  the compositor. The ghost is decoded before it is shown.

## Findings

- Old flight animated `left/top/width/height`: layout every frame, plus the strip's smooth
  scroll ran a `getBoundingClientRect` per cover per scroll event at the same moment.
- `translateZ` after `rotateY` pushes along the turned normal, shoving side covers outwards (big
  gaps beside the focus). Depth goes before the turn.
- Landing checked headless (mocked Tauri IPC, flight paused at its last frame): ghost and cover
  rects equal to the pixel, both strip directions.

## Progress

- [x] `coverflow.ts` + tests; strip rewrite; flight rewrite; CSS; README
- [x] tsc, bun test (136 pass), headless screenshots of rest / hover / wheel / flight
- [ ] Try in the running app (feel of `FLOW_EASE_MS`, `FLOW_STACK`, wheel speed)
- [ ] Ships in the next minor release (after v1.29.2), per 2026-12-08; pushed to master, no bump
