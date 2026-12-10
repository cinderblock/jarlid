# Visualizer: land on the beat, not after it

## Goal

The visualizer knows where the song's beats are before they're heard, so things that build up
(a firework's rocket) finish on the beat, and things that hit (every world's pulse) hit on it
rather than a detection-lag after. Every world, not only Fireworks.

## Decisions (approved 2026-12-09)

- Whole-song analysis, not live tempo prediction: decode the playing song once (the lyric
  editor's `timeline::analyse` path, ~1–2 s at 16 kHz) and track its beats with
  `audio::beats::track`. Live prediction can't see a drop coming and drifts with the drummer.
- Not limited to Fireworks: the beat grid drives the shared pulse and a new beat uniform every
  world can read.

## Design

Rust (`app/src-tauri`):
- `timeline.rs` analysis also yields **cues**: each beat with an accent (0..1, how hard it hits
  against the song) and a lift flag (the song gets markedly busier from here: a drop, a chorus).
  A song with no steady tempo gets cues from its strongest onsets instead. Pure maths in
  `crates/audio/src/beats.rs` (`cues`), tested there.
- The visualizer starts that analysis when the playing song changes (only while a visualizer is
  drawing), shared with the lyric editor's cache.
- Song clock per page: the engine publishes position every 50 ms; the analyser runs its own
  clock from frame time and pulls it toward the published one (snaps on seeks and new songs),
  advancing only while audio is fresh (so pause holds it).
- The frame gains a beat block after the waveform: has-map, beat phase, beat length, since last,
  until next, last/next accent, beat count, then the next K cues (until, accent, lift).

Page (`app/src`):
- `pulse` = the grid's pulse (lands on the beat, scaled by accent) or the live onset pulse,
  whichever is higher; off-grid hits still show.
- New uniform `beat`: phase 0..1 to the next beat, beat clock (count + phase), next accent,
  has-map. Worlds can wind up toward the beat.
- New uniform `cues: array<vec4f, 6>`: scheduled launches that pop on upcoming cues
  (`visualizer-beat.ts`, tested). Fireworks draws a shell per slot; other worlds may use them.
- Without a map (first seconds of a song, analysis failed): live pulse as now, cues launched on
  live onsets.

## Findings

- The onset envelope is log level summed over 3 bands, so a beat's accent is
  `exp((rise - full) / 3)`: an amplitude ratio. Taking the plain ratio of rises made a hit 12 dB
  softer read 0.9 of a full one.
- A beat's attack spreads over a few envelope samples; summing the rise over ±20 ms, not taking
  the max, steadies the accent.
- Fireworks today isn't beat-tied at all: six shells loop on `energyClock`, which surges on the
  live pulse, so beats tend to *start* rockets.
- The live pulse lags the heard beat: it reads a 4096-sample FFT (85 ms at 48 kHz) and jumps on a
  rise in the low end over one reference frame.
- `engine.position()` is published every 50 ms (`POLL` in `crates/engine/src/audio_thread.rs`).

## Progress

- [x] `beats::cues` + tests (accent as an amplitude ratio against the song's hardest hits)
- [x] timeline analysis yields cues; `timeline::envelope_of` shared with the visualizer
- [x] visualizer: song clock, beat block in the frame, analysis started on `TrackStarted`
- [x] page: grid pulse, `beat` + `cues` uniforms, `BeatFeed` + tests
- [x] Fireworks pops on cues
- [x] Wind-up toward the beat: Starburst Equalizer, Laser Show, Radar Sweep, Warp Speed
- [x] Headless render of the changed worlds: all compile and draw
- [x] Tests (Rust 149 + 52, frontend 151), build, clippy clean on the new code; committed
- [x] Pushed and released as v1.31.0 (`823ce1d`)
- [ ] Look at it in the running app (headless renders can't show timing; unit tests cover it)
