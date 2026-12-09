# Spotify support — investigation

Status: **investigation done, no code yet. Waiting on a direction (Open questions 1–2).**

## Goal

Make Jarlid's experience (synced lyrics, editor, flags, auto-sync, visualizer, SMTC, remote
mode) work when the music comes from Cameron's Spotify Premium account.

## Findings (2026-12-09)

### Ways to get Spotify audio, and what blocks each

1. **librespot (Rust reimplementation, the Jarlid-style route): dead.** Spotify refuses audio
   decryption keys (`error audio key 0 1`) for accounts not used on an eSDK v1 device in the last
   year, and says it is phasing those devices out: "these devices are being phased out for
   security reasons … new accounts can unfortunately no longer be enabled." Maintainers locked
   [librespot#1649](https://github.com/librespot-org/librespot/issues/1649) with "No workaround
   is currently known". Also a reverse-engineered client, against Spotify's terms.
2. **Web Playback SDK in the webview: no.** Needs Widevine; Spotify doesn't support embedded
   Chromium hosts (Electron reports 500s from the license endpoint); nothing shows it working in
   WebView2. Also breaks Jarlid's "no embedded web player" principle.
3. **Spotify Soloist (official headless client): works technically.**
   [Docs](https://developer.spotify.com/documentation/soloist), [repo](https://github.com/spotify/soloist)
   (created 2026-07-30, v2.0.0.x, active).
   - Windows x86_64 build. WebSocket API: play(URI), pause, skip, seek, volume, queue; events
     `track_changed`, `position_sync` (position_ms + timestamp_ms + speed), metadata with art.
   - Audio goes to the **default WASAPI device only**: no device choice, no PCM pipe.
   - Each user generates their own API key (Premium); pairing once from a Spotify app on the LAN.
   - **Builds expire after 90 days** and must not be redistributed: the user downloads it.
   - Open Windows bug [soloist#39](https://github.com/spotify/soloist/issues/39): mDNS crash when
     the host has more than 8 IPv4 addresses (Hyper-V/VLAN machines).
4. **Web API** (for browsing; no audio): Development Mode, owner must be Premium, 5 users, one
   Client ID. PKCE with `http://127.0.0.1:<any port>/callback` works. Still available:
   `/me/playlists`, `/playlists/{id}/items`, `/me/tracks`, `PUT /me/library` (the heart), search
   (max 10 results), all `/me/player` endpoints. Recommendations are gone for new apps; batch
   track/album endpoints and `/browse` are removed.
   [Changelog](https://developer.spotify.com/documentation/web-api/references/changes/february-2026).

### The policy problem: anything on the Spotify Platform forbids Jarlid's core features

[Developer Policy](https://developer.spotify.com/policy) §III (version effective 2027-01-07)
covers every app using the Web API or Soloist:

- "Do not analyze the Spotify Content or the Spotify Service for any purpose" (visualizer,
  auto-sync, waveform, beats).
- "use … any Spotify Content to train a machine learning or AI model" (and the Parakeet/MMS
  pipeline ingests it).
- "Do not synchronize any sound recordings with any visual media"; "integrated with streams or
  any other content from another service, including but not limited to song lyrics" (LRCLIB
  synced lyrics, the headline feature).
- "Do not build products … that mimic, or replicate or attempt to replace a core user experience
  of Spotify."
- Developer Terms IV 3.2: "Do not locally cache any Spotify Content" (Saved songs, auto-sync
  WAVs).

The risk is Spotify revoking the Client ID / Soloist key, and possibly action on the account.
Enforcement against a one-user Development Mode app is unlikely, but it is the account at stake.

### Route that avoids the Spotify Platform entirely: companion mode

Jarlid follows the **official Spotify desktop app** with Windows' own APIs, never Spotify's:

- **Now playing + control:** Windows SMTC
  (`GlobalSystemMediaTransportControlsSessionManager`, `Windows.Media.Control`): title, artist,
  album, art, timeline position, play/pause/skip. Spotify desktop publishes an SMTC session.
- **PCM for visualizer and live auto-sync:** WASAPI **process loopback**
  (`ActivateAudioInterfaceAsync` + `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`, include
  process tree, Spotify.exe's PID; Windows 10 20348+ / 11). Captures only Spotify's audio,
  in memory, never written to disk.
- Not Spotify-specific: the same code follows Apple Music, YouTube Music, a browser, anything
  that publishes SMTC.
- Spotify Connect on the WiiM already works today through remote mode (lyrics, art, position).

### What each Jarlid feature becomes

Companion (SMTC + loopback) vs full client (Soloist + Web API):

- Synced lyrics, editor, flags, publish: both work (metadata-only, keyed `artist|title|album`).
- Lyric sync accuracy: companion depends on how often Spotify updates the SMTC timeline (spike);
  Soloist gives `position_sync` timestamps.
- Visualizer: both via process loopback (policy issue on the Soloist route).
- Auto-sync: live-only ("fills in from the playhead as heard"); no preparing the next song
  ahead, because there is no file to decode. Captured audio stays in memory.
- Saved songs, Find a song, play-from-disk: not possible on either (no audio file; caching
  forbidden). Play it again: companion can't; Soloist could replay by URI.
- Thumbs: Spotify has only the heart (`PUT /me/library`, Web API); no thumbs-down. Companion
  has none unless the Web API is added for that alone.
- Stations, Modes, QuickMix: no Spotify equivalent. Soloist route would browse playlists,
  albums, Liked Songs instead.
- SMTC/taskbar/media keys: companion leaves them to Spotify; Soloist route has Jarlid own them.

### Codebase coupling (where the seam goes)

- No service trait today. `engine::State` holds `pandora::Client` (`crates/engine/src/lib.rs:186`);
  `Event::TrackStarted(Box<pandora::Track>)` (`:133`); the state machine is station-based.
- Audio layer is service-neutral: `AudioThread::play(url)`, Media Foundation decode (MP3/AAC
  only, no Vorbis); `mixer::Pcm` trait and `Player::blend_in` already take in-memory PCM.
- ~15 of 62 Tauri commands are Pandora-specific (`app/src-tauri/src/lib.rs:581-644`); ~10–12% of
  the TS frontend (stations page, modes, thumbs, history rating).
- Lyrics, flags, overrides already key on `artist|title|album`; audio cache, auto-sync jobs and
  timeline key on `pandora_id`; history on `pandora_id` with a by-name fallback.
- Remote mode (`upnp.rs`) is already a "now playing from elsewhere" source with no PCM: the
  companion source is the same shape plus a PCM tap.

## Proposed architecture (companion route)

Seam: a **now-playing source** abstraction the UI follows, which today has two hard-coded
implementations (local engine, UPnP/WiiM renderer):

- `trait NowPlayingSource`: metadata, position (with timestamp for interpolation), state,
  transport commands, optional `PcmTap`.
- `trait PcmTap`: today `audio::Scope` from the player; new: process-loopback capture.
- Real backend added behind it: **SMTC + process loopback** (`windows` crate).
- The source toggle (`This computer | speaker`) gains the SMTC app as a third source.
- Auto-sync and timeline take a PCM stream instead of re-opening `track.audio_url` for this
  source; track ids become `{source, id}` instead of `pandora_id`.

A full Spotify client would instead need a `MusicService` trait in `crates/engine` (sign-in,
collections, play, rate, track events) with Pandora refactored behind it first, plus a Soloist
backend and Web API browsing. Much larger, and policy-blocked for the features that matter.

## Plan

1. Spike (≈1 session): read Spotify's SMTC session on this machine; measure how often its
   timeline position updates and how far it drifts; capture Spotify's audio with process
   loopback into the visualizer. Decides lyric-sync quality.
2. Introduce `NowPlayingSource`/`PcmTap`, moving local and remote behind it (no behavior change).
3. SMTC source + loopback tap; source toggle; lyrics/flags/editor on it.
4. Live-only auto-sync from the tap (memory only).
5. README section.

## Open questions

1. **Which route?** Recommend **companion mode** (SMTC + loopback): no Spotify developer
   platform, no key to revoke, works for any player app. The full client (Soloist + Web API) is
   possible but every headline feature breaks Spotify's Developer Policy.
2. Do you also want the heart (Liked Songs) in companion mode? It needs a Web API Client ID
   (Development Mode), which brings that app under the Developer Policy. Recommend no, at first.

## Things not to do

- Don't use librespot or any reverse-engineered Spotify protocol.
- Don't write Spotify audio to disk (no saved songs, no auto-sync WAVs for this source).
- Don't embed the Web Playback SDK.
