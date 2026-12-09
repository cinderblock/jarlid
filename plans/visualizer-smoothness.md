# Visualizer smoothness

## Goal

Worlds move continuously with the music instead of jumping; one scene per song.

## Decisions already made

- The user approved (2026-12-08) fixing Cymatics, Audio Matrix, and Laser Show, moving to one scene per song,
  and measuring every world's GPU cost.
- Rule for every world: geometry and motion come from smooth clocks (integrated, monotonic);
  instantaneous audio drives brightness, glow, thickness, and trail length only.
- One scene per song: `engine://nowplaying` with a new track starts the next scene. Next scene
  / N still skips by hand. There's no timer and no setting.

## Findings

- It isn't performance: the worlds are WebGPU fragment shaders, and the CPU only uploads ~400 floats a frame.
- Laser Show: beam angle `sweep * bass`, fan width `+ pulse`, sheet height `+ bass`, so geometry jumps on every hit.
- Audio Matrix: head position `clock * speed(b)`, so a change in `b` rescales a large clock and the
  column teleports. Glyphs re-randomise at 4–17 Hz.
- Cymatics: second layer `chladni(n1+3, k1+2)` switches mode with no crossfade every few
  seconds; the sparkle hash is re-seeded at 12 Hz.

- Laser Show also flipped its sweep on every strong beat (`* u.layers.w`, the beat sign).
- **Performance does matter on this machine's Intel UHD iGPU.** Headless GPU time per frame at
  1080p (submit to `onSubmittedWorkDone`, one frame per 50 ms): Vector Scope and 3D Torus take
  more than 50 ms per frame (the queue backs up to 0.8–1.7 s). Laser Show takes about 35 ms, and Cymatics
  and Audio Matrix 15–23 ms. Neon Horizon takes 3–12 ms. Fps counting with vsync off was too noisy to rank the
  rest (the same world measured 42 and 193 fps): a heavy world's backlog bleeds into the next
  one in the same Chrome. The bench is in the scratchpad (`bench/`), not the repo.

## Progress

- [x] Scenes: one per song
- [x] Cymatics: mode follows slow spectral centroid, crossfaded along a frequency-ordered mode table
- [x] Audio Matrix: steady rain, spectrum fill per column, slow glyph changes
- [x] Laser Show: clocks move beams, audio lights them
- [x] GPU cost measured: some worlds are too heavy for an iGPU (see Findings)
- [x] Tests (137) and build pass; committed

## Open questions

1. Performance: add adaptive render scale (draw the worlds at a resolution chosen from measured
   GPU frame time, upscale in the present pass), plus slim Vector Scope and 3D Torus?
   Recommendation: yes. It's the standard fix, and it covers every world on any GPU.
