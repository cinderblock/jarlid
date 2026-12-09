# Visualizer smoothness

## Goal

Worlds move continuously with the music instead of jumping; one scene per song; every world
runs smoothly on a weak GPU.

## Decisions already made

- The user approved (2026-12-08) fixing Cymatics, Audio Matrix, and Laser Show, moving to one scene per song,
  and measuring every world's GPU cost.
- Rule for every world: geometry and motion come from smooth clocks (integrated, monotonic);
  instantaneous audio drives brightness, glow, thickness, and trail length only.
- One scene per song: `engine://nowplaying` with a new track starts the next scene. Next scene
  / N still skips by hand. There's no timer and no setting.
- The user approved (2026-12-09) adaptive render scale plus slimming the heavy worlds.
- Render scale is driven by GPU timestamp queries, not `onSubmittedWorkDone`. Without the
  `timestamp-query` feature the worlds draw at full resolution (logged once as a warning).
- Budget is 12 ms of GPU time per frame; the floor is half resolution (a quarter of the pixels).

## Findings

- Laser Show: beam angle `sweep * bass`, fan width `+ pulse`, sheet height `+ bass`, so geometry
  jumps on every hit. It also flipped its sweep on every strong beat (`* u.layers.w`).
- Audio Matrix: head position `clock * speed(b)`, so a change in `b` rescales a large clock and the
  column teleports. Glyphs re-randomise at 4–17 Hz.
- Cymatics: second layer `chladni(n1+3, k1+2)` switches mode with no crossfade every few
  seconds; the sparkle hash is re-seeded at 12 Hz.
- **`onSubmittedWorkDone` is useless for a controller.** Hex Hive (~7.5 ms real) measured 9–18 ms
  frame to frame, and it can't tell the world's cost from the fixed cost. A controller on it
  pushed every world, light ones included, to the floor and never came back: the upscale pass
  plus the fixed cost (feedback at 720p, particles, about 4–5 ms with trails) made going down cost
  more, not less. Timestamp queries (`timestamp-query` is on this Intel Gen 9, Chrome 158) give
  the world pass and the whole frame separately; the controller models
  `frame(s) = other + world_full * s²` and only drops resolution to save at least 1.5 ms.
- Clean full-resolution cost per world, 1080p, Intel UHD (Gen 9), one frame at a time (before
  any change): Constellation 283 ms, Cyber Lattice 82, Vector Scope 63, Ocean Waves 61, Infinity
  Mirror 47, 3D Torus 45, Hyper-Tunnel 35, Liquid Chrome 34, Laser Show 28; the rest 7.5–25.
- What made the heavy worlds expensive: work that doesn't depend on the pixel done per pixel per
  loop iteration (rotations, palette `switch`), glow and colour worked out for lines and steps
  too far away to show, and Constellation's 64 floats of per-pixel arrays (likely spilled out
  of registers on Intel). Packing them as half floats and a bitmask halved its world pass.
- Cyber Lattice stays heavy (about 19 ms at the floor here): its cost is the 34-step raymarch
  itself. Rays running alongside thin beams take minimum-size steps. Cutting steps or the glow reach would
  change how it looks; left alone.
- Headless `--screenshot` hangs with WebGPU, and `drawImage` of a WebGPU canvas comes back
  black. The bench captures by copying each canvas's texture to a buffer at its own submit.
- The bench and screenshot pages are in the scratchpad (`bench/`), not the repo.

## Results (1080p, Intel UHD Gen 9, GPU ms per frame / chosen scale)

Full resolution: Neon Horizon 5.8, Kaleido Mandala 12.1, Starburst 8.9, Fractal Bloom 8.4,
MilkDrop 5.3, DNA Helix 9.4, Audio Matrix 7.8, Hex Hive 5.8, City Skyline 11.3, Sacred Tiling 8.9.
Scaled to fit ~12 ms: everything else (0.5–0.71), except Cyber Lattice at 18.9 ms at the 0.5 floor.

## Progress

- [x] Scenes: one per song
- [x] Cymatics: mode follows slow spectral centroid, crossfaded along a frequency-ordered mode table
- [x] Audio Matrix: steady rain, spectrum fill per column, slow glyph changes
- [x] Laser Show: clocks move beams, audio lights them
- [x] GPU cost measured
- [x] Render scale from GPU timestamps (`visualizer-scale.ts`, 8 tests), Catmull-Rom upscale
- [x] Slimmed: Constellation, Cyber Lattice, Vector Scope, Ocean Waves, Infinity Mirror, 3D Torus
- [x] Ocean Waves: the band index wrapped with `fract`, a hard seam in the front rows' right side
- [x] Tests (145) and build pass; committed
- [x] Released as v1.30.1 (`29a0e19`; you called these fixes, so patch)
- [ ] Look at it in the running app (only headless renders so far)
