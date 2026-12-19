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
- **Keys for other sources, read on the providers' own pages 2026-12-18.** The wish is a key each
  listener gets for themselves, so what matters is whether a private person can have one:
  - Ticketmaster Discovery: **no**. The sign-up form makes you tick "I confirm this request is for
    a business or organization, not a personal, school, or hobby project", and turns away Gmail,
    Outlook, and Yahoo addresses. (An earlier version of this plan called it a free key for
    anyone. That was wrong.)
  - Songkick: **no**. "We are currently not approving API requests for ... hobbyist purposes".
  - Bandsintown: **no**. Artists and the people working for them only.
  - SeatGeek: **no**. Licensed only "for your own lawful business purposes", and an app must make
    its users accept an agreement naming SeatGeek.
  - JamBase: **yes**. Its free Developer plan allows "Hobby and non-commercial applications".
    1,000 calls a month, shows up to 6 months ahead, "Concert data by JamBase" must be shown.
    Calls past 1,000 are **billed at $0.05, not refused**; `GET /v3/quota` is free and says how
    many are left, so the app can stop itself. Two calls per artist: `/v3/artists?artistName=`,
    then `/v3/artists/{id}?expandUpcomingEvents=true`, key as a Bearer token. Not confirmed: that
    the free plan sends coordinates, and whether signing up needs a card.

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
- [ ] Gemini review of the copy and UX. Quota was used up on 2026-12-18. The user is fine with it
  coming after the release; scheduled for 2026-12-19 2:30 PM PST (22:30Z) in the same thread.
- [ ] Windows location tried in the real app. It is the one part not run: it can raise a Windows
  permission prompt, so it is the user's to click.
- [x] Released in v1.32.0 (2026-12-18).
- [ ] Nearest show of the whole tour, with each listener's own key (asked for 2026-12-18). Waits on
  Open question 1.

## Open questions

1. The user asked for the nearest of all planned dates, with a Ticketmaster key each listener gets
   at runtime. Ticketmaster doesn't give listeners keys (see Findings). Recommended: the same
   feature with a JamBase key, with the app stopping itself short of the 1,000 free calls.

## Things not to do

- Don't ask with the signed-in token.
- Don't send listeners to Ticketmaster's sign-up: they would have to say they are a business.
- Don't call the list "all shows" or the headline "the nearest show": it is the nearest of 3.
