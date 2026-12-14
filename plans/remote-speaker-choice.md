# Following the right network speaker — Living Plan

Plan path: `plans/remote-speaker-choice.md`

## Goal

User report (2026-12-14): Jarlid picks up the wrong network speaker, and lyrics for what the
warehouse WiiM plays don't show.

## Cause (from `%LOCALAPPDATA%\com.camer.pandora-desktop\logs\jarlid.log`)

- Two renderers answer SSDP: **Warehouse Speakers 🔊** (WiiM, LinkPlay, `10.255.14.34`) and
  **Warehouse TV 📺** (generic AVTransport, `10.255.11.11`).
- `upnp::start` discovered only while it had *no* target. When the WiiM blipped
  (`2026-12-10 18:03:39 [remote] Warehouse Speakers 🔊 unreachable — rediscovering`), the
  rescan found only the TV, took it, and kept it for as long as the TV answered: the WiiM
  was never looked for again. Its track never reached the screen, so neither did lyrics.
- Separate bug, same symptom for some songs: `undouble()` in `lyrics.rs` slices
  `&t[..n / k]` by bytes and panics mid-character
  (`end byte index 10 is not a char boundary; it is inside 'à'`), killing that lookup.

## Fix

- Discovery runs in its own task, every 30 s and at once when the followed device goes
  unreachable, and re-ranks every renderer that answers:
  playing (or, for the one already followed, holding a track) > LinkPlay > "wiim"/"speaker"
  in the name; ties keep the current device. The poll loop only polls the chosen one, so a
  3 s SSDP search never stalls it.
- `undouble` skips a split that is not on a char boundary.

## Known trade-off

- A generic renderer that is already followed and holds a track (e.g. the TV paused on a DLNA
  stream) outranks an *idle* WiiM; a *playing* WiiM still takes over. A manual device picker
  would settle ties for good, but is a new UI surface: not built without a yes.

## Progress

- [x] Cause found in the debug log.
- [x] `undouble` char-boundary fix + test.
- [x] Discovery rework; `cargo check`, `cargo clippy`, tests pass.
- [ ] Verify on hardware: with the TV and WiiM both on, the WiiM is followed; power-cycle the
      WiiM and within ~30 s of it coming back Jarlid follows it again; lyrics show.
- [x] Released as v1.31.1: Release workflow succeeded; installer, signature and `latest.json` attached.
