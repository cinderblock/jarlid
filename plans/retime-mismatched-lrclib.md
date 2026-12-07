# Retime LRCLIB lyrics whose timings don't match the recording

## Goal

Cameron, 2026-12-07: a song "had timings, but they were wildly off", and the app neither
re-timed it nor offered a way to. When LRCLIB's line timings are for a different cut of the
song, Jarlid should notice and offer to fix them from what the speech engine heard.

## Environment / context

- Example: Nightcore — Listen To Your Heart, played 2026-12-07 11:51–11:54 AM PST on noook.
  LRCLIB record id 4181826 (album "Welcome to the Club", duration 183 s), cached at
  `%LOCALAPPDATA%\com.camer.pandora-desktop\lyrics\35414a48b285b7b7.json`; heard words at
  `lyrics-heard\35414a48b285b7b7.json` (engine 0.2.0, 135 words).
- `autosync::run` (`app/src-tauri/src/autosync/mod.rs`): a record with `synced` only ever gets
  `Job::Words` / `Job::Refine`; its line starts are trusted as-is. Those heard words are the
  evidence the detector uses, so it needs no extra engine run.

## Decisions already made (don't re-ask)

- **Offer a button, not an automatic retime** (Cameron, 2026-12-07).
- The button opens the lyric editor with every sung line retimed from the heard words (the
  existing "Time the rest" path with the line hints dropped); the listener checks and saves.
  Nothing is saved or published by the button itself.

## Design (as built)

- `autosync::retime::disagreement` (`crates/autosync/src/retime.rs`): retimes the lines with no
  hints, compares each heard line's start with its stamp. `Disagreement::is_off`: ≥ 4 lines
  compared, ≥ 3 and ≥ a third of them more than 2 s off (`OFF_BY`), median > 1 s.
- `fetch_lyrics` sets output-only `Lyrics.timing_off` (`{compared, off, median}`) for LRCLIB
  lyrics (not a local edit, auto-synced or a draft) whose heard words disagree
  (`app/src-tauri/src/autosync/retime.rs::timing_off`).
- Pane: chip `#lyrics-retime` "Off by N s? Retime" beside the status (`refreshRetimeChip` in
  `main.ts`, refreshed with the publish chip). Click: opens the editor, then
  `lyricEditor.retimeFromScratch()` = `autoTime(true)`: sung lines go to `autosync_retime` with
  no time; blank lines keep theirs (kept only while inside a gap the singing left).

## Findings

- Nightcore record vs heard (seconds, LRCLIB → heard): verse 1 24.3 → 13.9; first chorus
  43.6 → 35.8; verse 2 80.8 → 97.4; second chorus 103.8 → 119.2. Not a constant offset or
  scale: a different arrangement. The LRC's last line is at 215 s on a 183.5 s track.
- Corpus check (`cargo run --release -p autosync --example disagree -- <cache dir>`), 375
  songs on noook: 6 flagged — Nightcore (23/23 off, median 14.8 s), AViVA — Runaway (26/26,
  69 s), Sam Sparro — Black & Gold (39/39, 35 s), Black Gryph0n — Mask (55/61, 6.4 s),
  Jet — Are You Gonna Be My Girl (12/33, 1.9 s). Highest unflagged median 1.56 s (3/34 off);
  nearly all songs sit at 0.06–0.5 s.
- Not this feature: My Darkest Days — Porn Star Dancing (2026-12-07). Its LRCLIB record is
  *missing lines* (e.g. "Now on a naughty girl like you", which Cameron added by hand). The
  record carries its own word timings, so the engine never heard it (no `lyrics-heard` file).
- Issue #3 (ResizeObserver loop while editing) is a duplicate of #2, fixed in `b67fec0`
  (unreleased at the time; reported from 1.28.1). Closed as duplicate.

## Progress

- [x] Diagnosed the Nightcore case.
- [x] Decision: button.
- [x] Detector + tests + corpus example (`crates/autosync`).
- [x] `fetch_lyrics` `timingOff`, chip, editor retime-from-scratch, README.
- [x] Commit (tests: autosync retime 5 pass, bun 124 pass, tsc and cargo check clean).
- [ ] Cameron tries it on a flagged song (Nightcore — Listen To Your Heart).

## Open questions

1. Detect lines LRCLIB's record is missing (heard singing that no line covers) and offer to add
   them? Needs the song heard even when the record has its own word timings. Not started;
   awaiting a yes.

## Things not to do

- Don't bump versions or release unasked.
- Don't auto-publish corrected timings to LRCLIB.
