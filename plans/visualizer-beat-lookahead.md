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

# Round two: every world moves on the beat (2026-12-21)

The user asked for a beat-dependent element in almost every world, Neon Horizon's grid lines
hitting on the beat, and no lines running backwards.

- **Beat clock** (`BeatFeed.runClock`, `u.beat.y`): a whole number on every beat. It never jumps or
  runs back; seeks, new songs, and beats becoming known are caught up by running up to half as
  fast or slow again. Gaps over about 1.35 s are cut into steps so motion doesn't crawl. Without
  known beats it free-runs at 1.8 a second.
- Shader helpers: `beat_flash`, `beat_notch`, `beat_turn`, `beat_line`. `u.slow.z` is how hard the
  last beat hit (0 when paused).
- Neon Horizon: a ground line reaches the bottom of the picture on each beat. The bar that ran
  toward the horizon is gone, and the sun's stripes run down, not up.
- Infinity Mirror's highlight ran against its frames; now every fourth frame is bright and
  carries its light with it.
- Worlds that scroll by the beat clock ignore the scene's `speed`: the song sets the pace.

- Radar Sweep's arm no longer follows the beat clock (2026-12-23): the user saw its speed change
  and said it shouldn't. It turns once every 4 s on a steady clock (`u.slow.w`); only its glow
  follows the music.
- Radar Sweep's targets are the song's notes (2026-12-23, the user's idea: "polar wrapped sheet
  music of dots"). `NoteFeed` (`visualizer-notes.ts`) finds bands that jump above their recent
  level; the arm writes a dot for each as it is heard: angle is time, distance is pitch, one turn
  is the last 4 s. The rings are two five-line staves. On four real songs: 60 to 80 dots a turn
  when busy, about 13 on an ambient track. Pitch is by band (about 1.7 semitones), so drums write
  dots too. The arm's trail had been drawn ahead of it; it's behind now.

Gotchas: mixing a free clock with the beat count while `known` eased in spun the radar through many
turns. Killing headless Chrome by its launcher PID leaves its children holding the profile, and
the next launch then does nothing.

- [x] Beat clock + tests, 31 worlds changed (Fireworks already burst on beats), beat sparks too
- [x] Headless render of all 32 at five points of a beat: no GPU errors, grid line lands
- [x] Tests (168) and build pass; committed
- [ ] See it with real music in the running app
- [x] Pushed and released as v1.33.2 (`252e6aa`; the user chose a patch)

# Round three: steady beats, seams, and names (2026-12-23)

The user's reports: hard walls of colour, Ocean Waves far too fast, and BPM that should hold still because songs keep one tempo. Also asked for: the scene's name on screen, linking to its source.

- **The song's tempo was read from its last 20 seconds.** `TempoTracker::push` analysed once per call, and `timeline::analyse` pushes the whole song in one call. On 40 of 64 cached songs that was more than 4% from the tempo of the whole song. `push` now splits what it is given.
- **Beats are tracked stiffly**: the period is fitted to the whole song, `TIGHTNESS` is 1000 (was 100), and beats are evened over 8 neighbours either side. Typical change in speed from beat to beat: 5% before, 0.1% now. Drift from 116 to 124 BPM is still followed (test).
- Tried and dropped for the live BPM readout: needing 25% more confidence to change tempo (kept wrong readings from sparse intros on about 10 of 64 songs), and voting by confidence cubed (no steadier). The footer can still change its mind early in a song.
- **Colour walls** came from `band_at(fract(x))` (treble straight to bass), palettes that didn't close, and a hue clock wrapping at 1. Use `band_fold`, `band_round`, and `wave_ring`; never `fract` into a band or the waveform.
- **Ocean Waves** multiplied the clock by a rate that changed with depth, so it got faster the longer the app was open. Never multiply a clock by something that changes over time.
- Hyper-Tunnel: steady roll, walls widest on the beat, flashes rise over about 30 ms (`u.view.w`).
- The name links to the running release's tag, or to master in a dev build.

- [x] Tests (Rust 54 + 168, frontend 175) and build pass; all 32 worlds compile and render headless; label and link checked in the built pages with Tauri mocked
- [ ] See it with real music in the running app
- [x] Release as v1.33.4: the user chose a patch, and chose not to wait for the Gemini review of the new wording (out of quota until about 2026-12-26)
