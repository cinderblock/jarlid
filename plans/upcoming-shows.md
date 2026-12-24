# Upcoming shows — Living Plan

Plan path: `plans/upcoming-shows.md`

## Goal

User request (2026-12-18): look up and show the playing band's next live shows, and/or link to
their tour dates, ideally filtered to near me, or nearest to me.

## Decisions

- **The whole tour comes from JamBase, with a key each listener gets themselves** (approved
  2026-12-18, after Ticketmaster turned out not to give hobbyists one). Saved from Settings into
  Windows Credential Manager; the page never gets it back. `app/src-tauri/src/shows/jambase.rs`.
  - Asked only when Pandora's list is full at three. A shorter list is the whole tour already.
  - Never spends money: reads `/v3/quota` (free) before each lookup, stops with 50 calls left, and
    doesn't ask if the count can't be read. Answers are kept on disk for two days.
  - Several artists of one name: the one who plays on Pandora's dates, else none.
  - "Nearest show" is said only when the list wasn't cut short and the location is known.
- **First source: Pandora's own concert list** (`v1/mip/getArtistPageConcerts`), which pandora.com shows
  on artist pages. It carries Ticketmaster and Songkick shows with coordinates and ticket links,
  and needs no new account or key. Read in `crates/pandora/src/shows.rs`.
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
  2027-04-18, two days before Wheatland, CA. Hence the link to all dates, and JamBase.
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
    many are left, so the app can stop itself. The plan **needs a card on file**; the 14-day trial
    doesn't, and stops at 1,000 calls. One call finds most artists: `/v3/events?artistName=`, key
    as a Bearer token. The name is a keyword search, so results are filtered by exact name.
    The free plan sends coordinates and ticket links, by the table on their pricing page.
    A trial key (`jbd_trial_…`) stops after 14 days or 1,000 calls; the Developer plan then
    issues a **new** key. Direct pages: `/checkout/api/trial`, `/checkout/api/developer/monthly`,
    `/account/api-keys` (asks for a sign-in first, then goes there).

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
- [x] Setup steps with links in Settings, shown until a key is saved. Shipped in v1.33.1.
- [x] Verified: Rust and `bun` tests, and 38 headless checks of the built page with a mocked
  bridge, at 1100x820, 1000x620, 1600x900, 1600x620, 720x900, and 720x560.
- [x] README.
- [x] Gemini review of the copy and UX (2026-12-19). Wording fixed throughout, "calls" everywhere
  as JamBase says it, the panel covers the artist line, and its buttons fit one row. Not released yet.
- [x] Windows location: answered in 0.24 s on the development machine, 2026-12-18
  (`cargo test windows_says_where_we_are -- --ignored --nocapture`).
- [x] Released in v1.32.0 (2026-12-18).
- [x] Whole tour from JamBase written, with tests against its published API spec.
- [x] Released in v1.33.0 (2026-12-18), at the user's word, before a try with a real key.
- [ ] Tried with a real key. `JAMBASE_ARTIST="Iron Maiden" cargo test jambase_answers -- --ignored
  --nocapture` uses the saved one. Check the coordinates, names, and links it sends.

## Open questions

From the Gemini review, waiting for the user's word:

1. A saved key that has stopped working (an ended trial) is a dead end: Settings hides the steps
   and the key field until "Remove key" is pressed, and the panel hides its button to Settings.
   Recommended: show the steps and field again whenever there is a problem with the key, and keep
   the panel's button then.
2. Smaller ones: a fade under a list that scrolls (at 720x560 even the third show's time and venue
   are cut off with no sign of it); a hint that the line can be clicked (a faint
   pill or a chevron); errors on a line of their own in the panel; the key's status under its field;
   a narrower key section in wide windows.
3. "On tour" isn't quite true of a one-off festival date. Gemini suggests "Live in Tacoma, WA · …".

## Things not to do

- Don't ask with the signed-in token.
- Don't send listeners to Ticketmaster's sign-up: they would have to say they are a business.
- Don't call the headline "nearest show" when Pandora's list was cut: it is the nearest of 3.
