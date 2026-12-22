# Jarlid

**Jarlid** (the lid of the jar — in the original myth, Pandora opened a *pithos*) is an
unofficial desktop client for a **paid Pandora account**, built after Pandora discontinued their
official desktop app. It is a **reimplementation of Pandora's client protocol**: it speaks
Pandora's own APIs directly, decodes and plays the audio itself, and puts the current song's
**album art and synced lyrics front and center**. There is no browser and no embedded web player
anywhere in it.

## Features

- **Synced (karaoke-style) lyrics** from [LRCLIB](https://lrclib.net), with version matching by
  title, album and duration. When it picks the wrong version, the versions button lists every
  record LRCLIB found and lets you try each one live against the song, then keep the right one
  for that track. Records that carry every line in two languages (a translation, or a bilingual
  version) show both, the second as a subtitle, with a chip to swap them or show one.
  Also an on-disk cache (lyrics are rechecked daily in the background, and a miss
  is remembered for two hours), and per-track sync nudging (`[` / `]`, ±0.25 s).
  A lookup that cannot reach LRCLIB is retried while the song plays, and is never reported as
  "no lyrics found".
  Lyrics with no timestamps still follow the song: the pane drifts through them in proportion to
  the elapsed time, and holds still while you scroll it yourself.
- **Auto-synced lyrics** *(opt-in)*: when LRCLIB has a song's words but not their timings,
  Jarlid works them out on your computer. A speech model
  ([Parakeet v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3), run by whisper.cpp) hears
  the song, and the known words are lined up against what it heard. Only timings are added: the
  words, and their order, are LRCLIB's exactly, however the model misheard them. Lines it
  didn't hear at all are placed from the song's line pace and its stanzas. When the model hears
  a chorus once but misses a later copy, Jarlid finds that copy in the music and gives it the
  timings of the copy it heard. It matches the music of the heard copy against the stretch where
  the missed one must be, and does so only where the match is clear. The next song is
  worked on while the current one plays, so it is usually ready when it starts; a song that
  starts with nothing prepared fills in from the playhead as it is heard. Across 56 test songs,
  counting every line shown, 74% of lines land within 0.3 s of LRCLIB's hand-synced timings, 90%
  within 1 s and 96% within 3 s, on songs where the model heard enough of the vocals to pass
  the quality check. The engine is about 700 MB and is
  downloaded only when you turn this on in Settings; every file is checked against a hash this
  build was released with. Nothing is published on its own: auto-synced lyrics are marked as
  such, and once you've watched them line up, **Looks right? Publish** beside the lyrics (or the
  timing editor, to fix them first) sends them to LRCLIB after asking.
- **Draft lyrics for songs with none** *(with auto-sync)*: when LRCLIB has no lyrics for a song
  at all, the same speech engine writes a timed draft from what it heard, broken into lines at
  the singer's pauses. A draft is never passed off as lyrics: it shows in italics, with the
  words the engine wasn't sure of underlined, and the status line says it is a draft. Across
  the 56 test songs, 81% of drafted words are right, 72% of lines start within 1 s of where they
  should, and the underlines catch 63% of the wrong words. Songs with no singing, or singing too
  unclear to be worth a draft, say so instead. The pencil opens it for review: read along as the
  playing line is marked, fix what's wrong, and tick each line once it's right. Publish stays locked until every line
  is ticked, and a review saved partway carries on next time. Drafts come timed word by word,
  from when the engine heard each word.
- **Editing lyrics as text**: the pencil turns the lyrics into one text to edit. The arrow
  keys move between lines, a selection can run across lines, and Enter, Backspace, Delete,
  cut, copy, paste and undo (Ctrl+Z, Ctrl+Y) work as in any text editor. Each line keeps its
  start and word times through edits: a word you didn't touch keeps its time, and lines cut and
  pasted elsewhere move with their timings. Pasted LRC text keeps its timestamps too.
- **A waveform under every line**: in the editor, each timed line has a strip of the song under
  its words, covering just that line, with each word placed where it starts. The strip shows
  the vocal range only (the kick, bass and cymbals filtered out), so the bumps are mostly the
  singing, and the song's beats are ticked along it; its tempo shows in the editor's bar. Drag a
  word's tick onto its bump: it snaps to where the vocals get louder, to a word the speech
  engine heard, or to a beat (hold Alt to move freely). Click anywhere else on it to play from
  there.
- **Timeline for timing lyrics**: in the editor, the **Timeline** button shows the song's
  waveform with the lyrics laid on it, and under it the words the speech engine heard. Each
  line is a block: drag its left edge to where it starts and its right edge to where it ends.
  Dragged short of the next line, the end becomes a pause, so the end of a verse clears the
  display until the next one. The selected line's words each have a handle, to time it word by
  word. Edges snap to the heard words (hold Alt to move freely); click to seek, drag the
  background to scroll, Ctrl+wheel to zoom.
- **Time the rest** *(with auto-sync)*: in the editor, one button times every line and word
  from what the speech engine heard, for lyrics you've fixed and timed only partly. Your own
  line times are strong hints: they pick which chorus is which, they stay where the singing
  roughly agrees, and they move only when the heard words clearly put the line elsewhere. Lines
  it times by ear follow your own stamping (how far ahead of the voice you tap). Words are
  sharpened by the forced aligner when it's on. The result is an ordinary edit, to check, undo
  or save.
- **Off by N s? Retime** *(with auto-sync)*: shown beside LRCLIB's lyrics when their line
  times disagree with where the speech engine heard the same lines, usually because they were
  timed to another cut of the song (a remix, a sped-up cover, a radio edit). It opens the editor
  with every line timed by ear, ignoring LRCLIB's times, for you to check and save.
- **N lines missing? Add** *(with auto-sync)*: shown when the speech engine clearly heard
  singing that LRCLIB's lyrics leave out (a skipped line, an extra chorus, a spoken part). It
  opens the editor with those lines added where they were sung, word-timed, in the words the
  engine heard: fix them, delete any that aren't lyrics, and save. Every song with synced
  lyrics is heard once for this, even when LRCLIB already has its word timings.
- **Lookalike letters**: some lyrics, LRCLIB's included, carry Cyrillic or Greek letters drawn
  like Latin ones (a Cyrillic `е` in "mе"), or invisible characters. They are made plain Latin
  wherever lyrics are read or saved, so the words match what is sung. Real Cyrillic and Greek
  lyrics are left as they are.
- **Word-by-word lyrics**: where lyrics are timed word by word, from LRCLIB, a draft or the
  timeline, the playing line lights each word as it is sung. They are published to LRCLIB as a
  [Lyricsfile](https://github.com/tranxuanthang/lyricsfile), LRCLIB's format for word timing.
  LRCLIB derives ordinary line-synced lyrics from it, so players that don't know word timing
  still get the lines, pauses included. Lyrics timed only line by line get their words placed
  too: from the record's own word times, or, with auto-sync, from what the speech engine heard.
  **Sharper word timing** *(opt-in, a further ~370 MB)* refines those with a forced aligner
  (Meta's MMS model, CC BY-NC 4.0) that finds each known word in the singing: on the test songs,
  words starting within 0.1 s of where they're sung go from 56% to 67%. It works on the song
  playing and the next one, on a single CPU thread: about 1.5 CPU-minutes a song, never more
  than one core.
- **Song sections**: labels such as `Chorus:`, `[Verse 2: Artist]` or `(Bridge)` in a song's
  lyrics show as quiet section headings over the lines they introduce, never as sung lines.
  Synced lyrics take their headings from the plain lyrics, lined up line by line. Labels are
  never timed: auto-sync skips them, the editor's timing pass steps over them, and saving or
  publishing keeps them in the plain lyrics only. That is where the Lyricsfile spec puts them.
- **Flag lyrics as wrong**: press `F` while a song plays to flag the line being sung, without
  stopping anything (the line before comes too if this one has only just started). The flag
  button above the lyrics opens flag mode: click a line to flag it, shift-click to flag a
  stretch, flag the whole song, and say what's wrong (timing, words, wrong version, a note).
  Flagged lines get a wavy underline. Pandora won't replay a song on request, so Settings lists
  every flagged song. Flags stay on your computer, and each keeps a copy of the lyrics it was
  made on. For auto-synced lyrics it also keeps what the speech engine heard, so the song can
  be re-timed later without hearing it again.
- **A music visualizer** *(Settings → Visualizer)*, drawn on the graphics card (WebGPU) in
  the manner of MilkDrop and the old iTunes visualizer: each frame flows on from the last,
  zooming, turning, and rippling with the beat, the waveform drawn fresh into it, and each
  new song drifts into a new scene. The spectrum and waveform are taken from
  what the speaker is playing, in time with it. When a song starts, its beats are worked out
  up front, so hits land on the beat, not late. Every scene marks the beat: grid lines reach
  you, rings leave the center, and fireworks burst. The visualizer can run in three places:
  - in the lyrics pane when a song has no lyrics (on by default);
  - behind the whole window, dimmed under the UI;
  - in a window of its own, for another screen: double-click or F11 for full screen. It can
    show the synced lyrics over the picture, like subtitles, a line at a time or one big word
    at a time (`L` cycles them).

  The footer, beside the version, cycles where it shows (off, songs without lyrics, behind the
  window, its own window) and has a **Next scene** button while it is on screen (`N` in its
  window).

  Not in speaker mode, where the audio never passes through Jarlid.
- **Upcoming shows**: when the artist playing has live dates coming up, a line under their name
  gives the next one. Click it for the dates, venues, and ticket links. The list is Pandora's own,
  from Ticketmaster and Songkick, and stops at an artist's next three shows, so the panel also
  links to a search for the artist on Songkick. It can say how far away each show is, and lead with
  the nearest of those listed; that is off until you ask for it, because it asks Windows where you
  are. Your location never leaves your computer. To find the closest date of a whole tour, save a
  [JamBase](https://data.jambase.com/pricing) API key of your own in Settings, where the steps are.
  JamBase has a 14-day trial that needs no card, and a free plan for personal use that shows up to
  six months ahead and needs a card on file. It can charge for calls past 1,000 a month, so Jarlid
  stops 50 short.
- **Native Windows media integration**: hardware media keys and the volume-flyout / lock-screen
  media panel (title, artist, album art, live state) via a real SMTC session, fed from the player
  itself rather than inferred from a page. Plus a **taskbar thumbnail toolbar** (thumbs down ·
  replay · play/pause · skip · thumbs up) under the taskbar hover preview, drawn with the same
  artwork as the in-app transport and following the system light/dark theme.
- **Transport & stations**: play/pause (Space), skip, thumbs, replay, searchable station
  picker, recently-played art gallery that scrolls back through your history, with a per-track
  card that can play the song again.
- **Station Modes**: switch a station between My Station, Crowd Faves, Discovery, Deep Cuts,
  Newly Released, Artist Only, Energy Boost and Relax, with Pandora's own description of each
  shown inline. The mode is part of the station button in the top bar,
  `STATION NAME | Crowd Faves ▾`, because it qualifies the station rather than being a place
  of its own. Switching clears the queued tracks so the change is audible within a song or two.
- **QuickMix shows its source**: QuickMix blends dozens of your stations, and each track says
  which one it came from — otherwise there's no way to tell what you're actually listening to.
- **Network player (UPnP/DLNA + WiiM) remote mode**: a **This computer | speaker** toggle in
  the top bar, always on screen once a renderer is found, picks which source the screen, the
  play button (and Space) and the media keys drive; a dot marks whichever is audibly playing.
  On a narrow window the toggle gives way after the station name: " · idle" goes, then the
  speaker's name shortens, then it shows an icon per side, with the words in a tooltip. Whichever
  source *starts* playing takes over on its own (the speaker only while local is idle), and
  pausing never moves it — so Play resumes whatever you paused. With the speaker chosen,
  Jarlid is its display: art, synced lyrics, and (on a WiiM) the Pandora station it is on,
  marked in the Stations list. The source *not* on screen shows as a **mini player** while it
  plays, with its own play/pause; click it to switch. WiiM devices use the native LinkPlay
  API, so metadata works for the WiiM's own sources too,
  and every row on the Stations page gets a cast button that starts that station directly on
  the device over its PlayQueue service (any station, not only saved presets), plus
  play/pause/skip control. When more than one renderer answers (a WiiM and a TV, say), Jarlid
  follows the one playing a track, and between idle ones the WiiM; it looks again every 30 s,
  so a speaker that drops off the network for a moment is picked up again when it returns.
- **Native audio**: 128 kbit/s MP3 (double Pandora's 64 kbit/s default), decoded and resampled to
  the output device's rate, streamed with a lock-free ring buffer. Playback position is measured
  from frames actually delivered to the device, which is what keeps synced lyrics honest — decoding
  runs several seconds ahead of what you hear.
- **Holds up on a busy machine**: both audio threads register with Windows' multimedia scheduler
  (MMCSS) — the decoder as `Audio`, and the output callback as `Pro Audio`, because the audio
  library it runs on (cpal 0.16) means to raise that thread itself but passes a thread id where
  a handle belongs, and leaves it at normal priority. The debug log is how that was found: every
  underrun was the callback waiting 30–40 ms for a CPU, with the callback itself taking a tenth
  of a millisecond. And the device buffer adapts. It starts at 30 ms, too short to notice on a pause, and when the
  machine is busy enough for the sound card to run dry twice in a minute, it doubles, up to
  240 ms. After ten quiet minutes it shrinks back. Growing mid-song reopens only the stream to
  the device, keeping the decoder and the seconds of audio already decoded, so it costs a few
  tens of milliseconds rather than a reconnect; the same move follows the default output when
  Windows changes it. The playhead accounts for audio still waiting in that buffer, so synced
  lyrics stay on time at any size, and the end of a song plays out of it before the next one
  starts rather than being cut off with it. The current size is in the technical readout. Both
  kinds of dropout are counted there and in the issue report: silence from decoding falling
  behind, and underruns from the output being late. With the debug log on, each underrun is
  logged with how long the output callback waited before it, which tells whether the callback
  was late or the device had nothing left anyway.
- **Saved songs (opt-in)**: Pandora repeats songs, and each repeat would otherwise be downloaded
  again. Turn this on and pick a size in Settings (each size shows roughly how many songs it
  holds). The next song is fetched whole while the current one plays and saved, so a first play
  uses no more data than streaming would, and a repeat plays from disk. The songs played longest
  ago make room when it fills. Adverts are never saved. Off by default, because Pandora's terms
  don't generally allow keeping their audio outside their own offline feature.
- **Find a song**: the magnifier in the top bar (or Ctrl+F) searches the songs saved for the
  station playing now, by title, artist or album, and plays the one you pick straight from disk.
  When it ends the station carries on with what it had lined up. Only songs saved while on this
  station are listed, because thumbs go to the station playing. Needs Saved songs on; songs saved
  by a version before this one appear once they come round again.
- **Play it again**: the recently-played strip under the art keeps the last 1,000 songs as a
  Cover Flow, the newest in front with the older ones stacked behind it. Point along it to thumb
  through the covers, and turn the wheel (or drag, on a touch screen) to go further back. Click a cover
  for its card: a song saved on this computer has a Play button there. A song saved on another
  station offers both **Play here**, which keeps the station playing and what it had lined up,
  and **Play on** *that station*, which switches to it first. Either way its thumbs go to the
  station it was saved on. One that isn't saved says so. Needs Saved songs on.
- **Playback that survives being left alone**: a long pause releases the stream and the audio
  device rather than sitting on a connection that the far end will quietly drop, and pressing play
  re-opens the track and seeks back to the second you paused on. The same watchdog covers a stream
  that stalls mid-song or an output device that disappears (headphones unplugged, monitor asleep):
  it rebuilds where you were instead of going silent until you hit skip. Because it watches the
  *decoder* rather than the playhead, a stalled read is caught with the whole ring buffer still in
  hand — the re-open usually finishes before there is anything to hear. Pause for long enough that
  Pandora's signed stream URLs have expired and play moves straight on to a fresh song — it does
  not try the stale ones queued behind it one by one, and an advance it makes on its own never
  overrides a pause you just pressed.
- **Stations page**: the whole collection on one screen — search it, click to play, or switch to
  Select mode to pick stations for export. QuickMix, Thumbprint and genre stations are tagged,
  which matters because a QuickMix is a shuffle *over* other stations and so has no seeds or
  thumbs of its own.
- **Export your station preferences**: save any or all stations' thumbs up/down, seed artists &
  songs, and per-station settings to a single versioned JSON file. Your listening history lives
  only in your Pandora account and has no official export; this gives you a copy you own. The
  walk is deliberately serial and paced, and stops rather than retrying if Pandora pushes back.
  Re-importing is not built yet — and note Pandora only accepts a thumb for a track it has just
  served you, so thumbs will only ever be restorable opportunistically; seeds and stations
  restore cleanly.
- **Its own volume**: a level for Jarlid alone, separate from the Windows one, so the radio
  can sit *under* the rest of the machine — turn Windows up and notifications, calls and
  video land above the music instead of competing with it. It is a constant-dB fader over a
  60 dB range, so every 1% of travel is the same 0.6 dB and the slider feels identical
  wherever you grab it — a power law, by contrast, is imperceptible at the top and twitchy at
  the bottom. The gain is applied in floating point before the samples are quantised, so
  turning down costs no resolution at all, and every change is ramped over ~15 ms so a
  dragged slider is never heard as a click. Windows' per-app mixer can do something similar,
  but it is three dialogs away, invisible from here, and forgets itself when the output
  device changes.
- **Output device**: play on whatever Windows currently calls the default *and keep following
  it* — change the default mid-song and playback moves within a second, rather than carrying
  on to the speakers you just switched away from. Or pin Jarlid to one device and leave it
  there. A chosen device that gets unplugged falls back to the default without forgetting the
  choice, so plugging it back in restores it.
- **Technical readout, including the song's BPM**: a faint line in the bottom-left corner,
  opposite the version badge — tempo, what is actually being decoded, and whether it is being
  decoded well. **Pandora sends no tempo of any kind**, so the BPM is *measured*, from the same
  samples that reach the speakers: a three-band onset envelope, autocorrelated and comb-filtered,
  with no FFT and no new dependency. It takes about ten seconds to appear, because decoding is
  deliberately throttled to roughly playback speed and there is genuinely no more to go on. A
  reading it isn't sure of is marked `~`, and music with no steady pulse — spoken word, rubato
  piano — gets no number rather than an invented one. The codec and bitrate beside it are read
  from the container rather than from Pandora's `audioEncoding` label, which describes the
  stream we *didn't* ask for; where the source and device rates differ, both are shown, because
  that gap is the resampling that keeps pitch honest. Then the two buffers: decoded audio in
  hand (`buf 4.9 s`) and the device buffer (`out 30 ms`), which shows `out 30 → 60 ms` when it
  has just grown under load and the next song (or a reopen, if the underruns go on) will pick
  that up. The three fault counters —
  audio lost, audio that arrived too late to play, and device underruns — appear only when they
  are non-zero, so a line that stays quiet means what it says.
- **Blending between songs** *(experimental, off by default)*: overlap the end of one track with
  the start of the next, and — in Beat-matched mode — pull the incoming song's tempo onto the
  outgoing one so the beats land together. The pull is a **pitch fader**, exactly as a DJ's is:
  speed and pitch move together, and the limit is set as a percentage because ±6% is the same
  musical stretch at 90 BPM as at 160. That limit doubles as the decision to blend at all — two
  songs further apart than it allows get an ordinary transition, because no blend beats a bad
  one. Half and double time count as already matched, so a 64 BPM track lines up with a 128 BPM
  one without either being touched.

  It works by pulling the next track's opening into memory ahead of time — decoding is about 120×
  realtime when nothing throttles it, so that costs well under a second — measuring its tempo
  there, and then, when the fade finishes, re-pointing the live stream underneath the audio that
  is already playing rather than opening a new one. That last part is what keeps it gapless: a
  fresh stream would take a couple of hundred milliseconds to open and seek, which is unnoticeable
  between songs and very noticeable in the middle of one.

  **Known issue:** the window can go blank after a blend hands over. That is why it ships off.
- **Settings**: light, dark, or follow Windows (the window frame follows too, and "system"
  keeps following when Windows switches at sunset); Jarlid's own volume; which account is
  signed in and a way to sign out (which clears the saved password from the Windows
  Credential Manager); and how updates should arrive. Every control on the page is drawn by
  the app rather than by the platform, so the dropdowns, radios and sliders belong to the
  same UI as everything else.
- **Debug log (opt-in)**: a switch under Troubleshooting in Settings writes everything Jarlid
  logs to `%LOCALAPPDATA%\com.camer.pandora-desktop\logs\jarlid.log`, stamped with the local
  time to the millisecond. That covers each song starting and ending, the audio device and buffer
  size opened, every device underrun and starved stretch with where in the song it happened, the
  buffer growing, stalls being recovered, errors and panics. Off by default; once on it stays on
  across restarts and updates. A release build has no console, so without it all of that is
  thrown away. It captures stderr itself, so nothing that logs needs to know about it. Capped at
  two 8 MB files.
- **Updates that never interrupt anything**: the installer is downloaded and
  signature-verified in the background, then installed at a moment that costs you nothing.
  If the music is paused it goes in immediately and silently, and Jarlid comes back *still
  paused* — you would only know from the version number. Signed out, sitting on the login
  card, there is nothing to protect at all, so it just gets on with it and comes back ready
  to sign in. Otherwise it waits for the gap
  *after* a track rather than cutting through the middle of one, restarts, and picks the
  station back up, so an update costs a slightly longer pause between songs. You choose the
  behaviour — install after the current song (default), install immediately, download but
  ask first, or just be told a version exists — and how often to look, from every 30 minutes
  to once a day at a wall-clock hour you are not listening at. It will not restart during a
  station export. If a network player is doing the playing, that is the easiest moment of all
  — Jarlid only watches a WiiM rather than streaming to it, so the speaker plays straight
  through the restart; Jarlid comes back quiet so it never starts a second stream over the top.
- Full station collection searchable in the picker; Cover-Flow-style recently-played gallery;
  WiiM volume slider in remote mode; window position/size persist across launches (kill-safe).

## Why this approach

Jarlid began as a wrapper around Pandora's web player in an embedded WebView2, scraping its DOM
for metadata and clicking its buttons to control playback. That worked, but it meant shipping a
whole browser to play a 128 kbit/s stream, and every piece of state was inferred from obfuscated
React markup that could change at any time.

It is now a genuine client. The protocol was reverse-engineered from Pandora's own traffic and
verified against a live account:

- **No DRM to contend with.** The audio is plain MP4/AAC or MP3 over signed, expiring HTTPS URLs.
  Not one of `pssh`/`sinf`/`schm`/`tenc` appears in the container — verified structurally, not
  assumed.
- **Better audio than the web player's default.** The standard stream is 64 kbit/s HE-AAC;
  requesting `HTTP_128_MP3` yields **128 kbit/s**, measured from the file rather than read off a
  label.
- **Authoritative state.** Because we own the player, "paused" and playback position are facts
  rather than inferences from DOM motion.

The trade-off, stated plainly: this is against Pandora's Terms of Use, which prohibit third-party
clients. It requires your own paid account, redistributes nothing, and circumvents no DRM — but
it is not sanctioned. See `plans/pandora-native-client.md` for the full protocol research,
measurements, and the living task list.

## Architecture

A Tauri app whose only webview is our own UI. Three library crates do the real work:

- **`crates/pandora`** — the protocol. Login over the tuner API (Blowfish-encrypted, and the only
  endpoint not behind PerimeterX bot detection), then Pandora's modern REST API for the station
  collection, and the tuner API for playlists, audio and feedback. Portable, no platform code.
- **`crates/audio`** — decoding and playback. Windows Media Foundation decodes HE-AAC *with SBR*
  (Symphonia implements neither SBR nor PS, and would silently decode at half the sample rate),
  resampling to the output device's rate; a lock-free ring buffer feeds cpal. Tempo is measured
  on the decode thread as the samples go past — it is the one thread that sees every sample in
  order and is allowed to think, unlike the output callback, where a lock once caused continuous
  scratchiness.
- **`crates/engine`** — the radio. Queue refill, auto-advance, transport, thumbs, station Modes,
  the adaptive device-buffer policy, the opt-in song cache (`cache.rs`, keyed by `pandora_id`),
  and credentials in the Windows Credential Manager.

Auto-synced lyrics add two more, kept apart so the large speech engine is never in the installer:

- **`crates/autosync`** — pure Rust. Lines up a lyric's words with timed words a speech model
  heard (a sequence alignment over normalised words, in which lyric words the model missed still
  need time to be sung), cuts a song into the overlapping windows the model is fed, and scores
  results against known-good synced lyrics. When there are no words to line up, `draft` turns the
  heard words themselves into timed lines. Its `bench` and `draft` examples and `engine`'s
  `autosync-corpus` example are the measurement harness behind every number in
  `plans/auto-synced-lyrics.md`, `plans/autosync-lyrics-first.md` and `plans/draft-lyrics.md`.
- **`crates/autosync-sidecar`** — `jarlid-autosync.exe`, the downloadable sidecar. It loads
  whisper.cpp's Parakeet runtime from DLLs at run time and answers a JSON-lines protocol on stdio
  with timed words, a window at a time. `build-engine.ps1` builds the DLLs from a pinned
  whisper.cpp release, with every CPU instruction-set level and Vulkan selected at run time;
  `package.ps1` writes the manifest of file hashes; an `autosync-v*` tag publishes it all.
  `app/src-tauri/src/autosync/` downloads and verifies it, runs it at below-normal priority, and
  does the aligning, so aligner fixes ship with ordinary app updates.

`app/src-tauri/src/native.rs` drives the engine and emits the same `engine://` events the old
bridge script did, so the UI, media integration and lyrics needed no changes when the webview was
removed. Lyrics still come from [LRCLIB](https://lrclib.net) via a Rust command.

State flows engine → Rust events → UI. Controls flow UI → Rust → engine — direct method calls
rather than `eval`-ing JavaScript into someone else's page.

Three more Rust-side services complete the picture: a native Windows SMTC session (`souvlaki`)
fed by the same engine events; the taskbar thumbnail toolbar (`app/src-tauri/src/thumbbar.rs`) —
a separate shell API that SMTC knows nothing about, so it registers its own buttons and
subclasses the window to receive their clicks; and a network-player watcher
(`app/src-tauri/src/upnp.rs`) that discovers renderers via SSDP, follows the best one
(`Target::rank`), and reads it directly — LinkPlay/WiiM native HTTP API first, generic DLNA
AVTransport as fallback.

Both media surfaces route through one shared action dispatcher, so a press behaves identically
whether it came from a media key or the taskbar. The toolbar's glyphs are extracted from
`app/index.html` by `build.rs`, keeping them in lockstep with the in-app transport icons.

WebView2 runs in processes of its own, and they can crash. Because Rust handles playback, the
music keeps going. Instead of leaving a dead white window, `app/src-tauri/src/webview_recovery.rs`
reloads a page when its renderer process dies, and recreates every open window at its old position
and size when WebView2's browser process crashes.

## Develop

```sh
cd app
bun install
bun run tauri dev
```

Frontend unit tests: `bun run test` in `app/`. Rust: `cargo test` in `app/src-tauri/` and in
`crates/`.

Auto-synced lyrics are offered only by builds that pin an engine release (`MANIFEST_SHA256` in
`app/src-tauri/src/autosync/component.rs`). To try them in a dev build before that, build the
engine and sidecar locally and point the app at a manifest of local files:

```sh
pwsh crates/autosync-sidecar/build-engine.ps1 -Out C:/tmp/engine
cargo build --release -p autosync-sidecar --manifest-path crates/Cargo.toml
cp crates/target/release/jarlid-autosync.exe C:/tmp/engine/
pwsh crates/autosync-sidecar/package.ps1 -Dist C:/tmp/engine -BaseUrl file:///C:/tmp/engine
JARLID_AUTOSYNC_MANIFEST=C:/tmp/engine/autosync-manifest.json bun run tauri dev
```

Requirements: Rust, Bun, and the WebView2 runtime (WebView2 renders Jarlid's own UI; it no longer
loads pandora.com). First launch: sign in with your Pandora account — the password goes to the
Windows Credential Manager, encrypted for your user.

**Build with the Tauri CLI, not bare `cargo build`.** Only the CLI embeds the built frontend; a
plain `cargo build --release` produces a binary that tries to load the dev server and fails with
`ERR_CONNECTION_REFUSED`.

In a dev build the version bar bottom-right names the commit it is really running, because the
version number alone only identifies a *release*: `v1.5.3 · master@f15dc14`, with a trailing `*`
when the tree is dirty. Sitting clean on the matching `vX.Y.Z` tag it shows just the version, as
a release does. Updates are disabled in a dev build — the background loop is compiled out and
the bar will not install one — so **clicking it copies the full commit sha** instead, which is
the part you cannot read off the short hash on screen. That works on the tag too, where the bar
is showing only the version.

`scripts/stress-window-move.ps1` is a regression test for the window-state saver deadlock fixed
in v0.6.12 — it hammers the window with moves timed to collide with the debounced state save.
Worth running against a release build after touching window-state or event-loop code:

```sh
pwsh scripts/stress-window-move.ps1 -Exe app/src-tauri/target/release/jarlid.exe
```

The app icon, a glass mason jar with its lid popped off and a note breaking free, is drawn by
`app/src-tauri/icons/source/jarlid-art.py`. It models the jar in 3D and writes two SVGs:
`jarlid.svg` for 40 px and up, and `jarlid-small.svg`, a heavier version for the 16–32 px sizes
the taskbar actually shows. Don't edit the SVGs or the PNG/ICO/ICNS files; change the script and
regenerate the whole set (needs Pillow):

```sh
python scripts/build-icons.py
```

## Install

Grab `Jarlid_<version>_x64-setup.exe` from the
[latest release](https://github.com/cinderblock/jarlid/releases/latest) and run it. The app
keeps itself up to date from there. First launch: sign in with your Pandora account; the
credentials persist across updates.

To build locally instead: `cd app && bun run tauri build` (requires Rust, Bun, WebView2;
releases are built by `.github/workflows/release.yml` on version tags).

## Status

Daily-driver ready. Remaining ideas are tracked in `plans/pandora-desktop-app.md`.

Station-preferences export is newly built. Its API layer is verified against a live account
(`cargo run -p engine --example dump-station-shape`) and the Stations/Settings pages render
correctly, but the export button has not yet been clicked end-to-end in the app — select,
export, save dialog, file on disk. Import is not started. See `plans/station-prefs-export.md`.

## Disclaimer

Jarlid is an unofficial, personal project. It is not affiliated with, endorsed by, or supported
by Pandora Media or SiriusXM; "Pandora" is used only to identify the service this client
connects to. It provides no content itself and requires your own valid (paid) Pandora account.

It circumvents no DRM, because Pandora applies none to this audio — the streams are unencrypted
and the only protection is a signed, expiring URL, which Jarlid uses exactly as intended rather
than working around. It does, however, access Pandora through a client they did not write, which
their Terms of Use prohibit. That is a real risk to your account, knowingly taken.

## License

[MIT](LICENSE) © Cameron Tacklind
