# Upcoming shows — Living Plan

Plan path: `plans/upcoming-shows.md`

## Goal

User request (2026-12-18): look up and show the playing band's next live shows, and/or link to
their tour dates, ideally filtered to near me, or nearest to me.

## Decisions

- **Source: Pandora's own concert list** (`v1/mip/getArtistPageConcerts`), which pandora.com shows
  on artist pages. It carries Ticketmaster and Songkick shows with coordinates and ticket links,
  and needs no new account or key. `app/src-tauri/src/shows.rs` has a `Source` trait with this one
  implementation behind it, so a second source can be added.
- **Asked anonymously**, not with the listener's account (see Findings).
- **Location: Windows' own location service**, only after it is asked for. The position stays on
  the computer; no third-party geolocation.
- **One line in the gap under artist · album**, which opens a small panel. It takes no height of
  its own, so the album art never changes size from song to song.
- The line shows the soonest show, or the nearest of the listed ones once the location is known.

## Findings

- Pandora returns **only the 3 soonest shows**. `limit`, `count`, `pageSize`, `offset`, `page`,
  `latitude`/`longitude` and `zipCode` change nothing, and pandora.com's own client sends only
  the artist id. So "nearest" means nearest of those 3: Iron Maiden's list stops at Portland on
  2027-04-18, two days before Wheatland, CA. Hence the link to all dates, and Open question 1.
- The request body must say `pandoraId`. `artistPandoraId` and the rest answer `200` with an
  empty list.
- **A signed-in (tuner) token also answers `200` with an empty list**, for artists whose shows the
  anonymous token gets. Cause unknown.
- 20 artists tried: 11 had shows, 27 in all, every one with coordinates, venue, city, and link.
- `date` is venue-local with no offset. Midnight means unknown. A festival's time is not the
  band's (Khruangbin at Jazz Fest: `03:30`), so festivals show the date only.
- A collaboration is its own artist with no shows; its `primaryArtists` have them.
- Other sources, none usable without an account: Ticketmaster Discovery (free key, 5,000 calls a
  day), Bandsintown (`app_id` by approval), SeatGeek (client id), JamBase (key; free plan is
  1,000 calls a month, non-commercial, overage billed).

- The line is out of the flow in the 26px above the progress bar. The narrow layout had cut that
  gap to 16px, which the line overlapped; it is 26px there too now, and the art's height budget
  in that layout gives the 10px back (`22px`, was `32px`).
- In a short window the panel ran off the top, so it opens down when only that side has room, and
  scrolls if neither does.

## Progress

- [x] Sources compared, endpoint proven (`cargo run -p pandora --example shows -- "Iron Maiden"`).
- [x] Rust: `crates/pandora/src/shows.rs`, `app/src-tauri/src/shows.rs`, `settings::Shows`.
- [x] UI: `app/src/shows.ts` (line and panel), `shows-text.ts` (wording, distance), Settings
  section.
- [x] Verified: Rust and `bun` tests, and 38 headless checks of the built page with a mocked
  bridge, at 1100x820, 1000x620, 1600x900, 1600x620, 720x900, and 720x560.
- [x] README.
- [ ] Gemini review of the copy and UX. Tried 2026-12-18: Antigravity quota used up, resets about 23 h later.
- [ ] Windows location tried in the real app. It is the one part not run: it can raise a Windows
  permission prompt, so it is the user's to click.
- [ ] Released.

## Open questions

1. True "nearest to me" across a whole tour needs a second source. Recommended: Ticketmaster
   Discovery with a free key, which searches an artist's shows by distance.

## Things not to do

- Don't ask with the signed-in token.
- Don't call the list "all shows" or the headline "the nearest show": it is the nearest of 3.
