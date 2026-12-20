//! The playing artist's upcoming shows, and where this computer is, so the page can say how far
//! away each one is. See `plans/upcoming-shows.md`.
//!
//! Pandora gives an artist's three soonest shows (`pandora::shows`). With a JamBase key of the
//! listener's own, the rest of the tour comes from there (`jambase`).
//!
//! The shows and the place are separate commands because they take different times: the shows come back in well
//! under a second, while the first question about location can wait on Windows asking the listener.
//! The distance is worked out in the page (`shows-text.ts`), and the position never leaves this
//! computer.

mod jambase;
mod key;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use pandora::shows::{Show, MOST};
use serde::{Deserialize, Serialize};
use tauri::Emitter;

/// Tour dates change by the day, not by the song; a repeat of an artist costs no request.
const SHOWS_TTL: Duration = Duration::from_secs(6 * 60 * 60);
/// A laptop moves, but not between two songs.
const PLACE_TTL: Duration = Duration::from_secs(30 * 60);
/// The key came or went, so the list on screen is out of date.
const CHANGED: &str = "shows://changed";

/// One artist, as Pandora lists them.
#[derive(Clone, Debug)]
struct Listed {
    artist: String,
    /// Pandora listed as many shows as it ever does, so there may be more.
    cut: bool,
    shows: Vec<ShowRow>,
}

/// The list behind pandora.com's artist pages, read with an anonymous session: the listener's own
/// gets an empty answer (see `pandora::shows`).
#[derive(Default)]
struct PandoraList {
    session: tokio::sync::Mutex<Option<pandora::rest::Client>>,
}

impl PandoraList {
    async fn ask(
        client: &pandora::rest::Client,
        track: Option<&str>,
        artist: &str,
    ) -> pandora::Result<Vec<Listed>> {
        let mut artists = match track {
            Some(id) => client.artists_of_track(id).await?,
            None => Vec::new(),
        };
        if artists.is_empty() {
            artists = client.artists_named(artist).await?;
        }
        let mut listed = Vec::new();
        for a in artists {
            let shows = client.shows(&a.id).await?;
            listed.push(Listed {
                artist: a.name,
                cut: shows.len() >= MOST,
                shows: shows.into_iter().filter_map(row).collect(),
            });
        }
        Ok(listed)
    }

    /// The artists on this song, and their shows. `track` is Pandora's id for it, when we know it (a
    /// speaker tells us only the words); `artist` is the name as shown.
    async fn upcoming(&self, track: Option<&str>, artist: &str) -> Result<Vec<Listed>, String> {
        let mut session = self.session.lock().await;
        if let Some(client) = session.as_ref() {
            match Self::ask(client, track, artist).await {
                Ok(listed) => return Ok(listed),
                // An anonymous session expires, and there is nothing to keep in an old one.
                Err(e) => eprintln!("[shows] asking again with a new session: {e}"),
            }
            *session = None;
        }
        let mut client = pandora::rest::Client::connect()
            .await
            .map_err(|e| e.to_string())?;
        client.anonymous_login().await.map_err(|e| e.to_string())?;
        let listed = Self::ask(&client, track, artist)
            .await
            .map_err(|e| e.to_string())?;
        *session = Some(client);
        Ok(listed)
    }
}

#[derive(Default)]
pub struct ShowsCtl {
    pandora: PandoraList,
    jambase: jambase::JamBase,
    /// What Pandora said, by artist name as shown.
    found: Mutex<HashMap<String, (Instant, Vec<Listed>)>>,
    place: Mutex<Option<(Instant, Place)>>,
}

/// One show, as the page draws it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ShowRow {
    /// `YYYY-MM-DD`, at the venue.
    date: String,
    /// `HH:MM`, at the venue, when it is known.
    time: Option<String>,
    venue: String,
    city: String,
    region: String,
    latitude: Option<f64>,
    longitude: Option<f64>,
    url: String,
    /// Who sells the tickets: "Ticketmaster", "Songkick".
    via: String,
}

/// What the page is told about the artist playing.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Upcoming {
    /// Soonest first. Empty when nothing is listed.
    shows: Vec<ShowRow>,
    /// Nothing was cut off at Pandora's three, so the nearest of these is the nearest there is.
    whole: bool,
    /// Some of these came from JamBase, which must be credited.
    jambase: bool,
    /// The listener has a JamBase key.
    keyed: bool,
    /// Why JamBase couldn't add the rest of the tour.
    problem: Option<String>,
}

/// Where this computer is.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Place {
    latitude: f64,
    longitude: f64,
}

/// The playing artist's upcoming shows.
#[tauri::command]
pub async fn upcoming_shows(
    app: tauri::AppHandle,
    ctl: tauri::State<'_, ShowsCtl>,
    track: Option<String>,
    artist: String,
) -> Result<Upcoming, String> {
    let known = ctl
        .found
        .lock()
        .unwrap()
        .get(&artist)
        .filter(|(at, _)| at.elapsed() < SHOWS_TTL)
        .map(|(_, listed)| listed.clone());
    let listed = match known {
        Some(listed) => listed,
        None => {
            let listed = ctl
                .pandora
                .upcoming(track.as_deref().filter(|t| !t.is_empty()), &artist)
                .await
                .inspect_err(|e| eprintln!("[shows] {artist}: {e}"))?;
            ctl.found
                .lock()
                .unwrap()
                .insert(artist, (Instant::now(), listed.clone()));
            listed
        }
    };

    let mut problem = None;
    let key = key::load().unwrap_or_else(|e| {
        problem = Some(e);
        None
    });
    let (mut shows, mut whole, mut jambase) = (Vec::new(), true, false);
    for of in listed {
        // A list that isn't cut is the whole tour already, and a call saved.
        if !of.cut {
            shows.extend(of.shows);
            continue;
        }
        let tour = match &key {
            Some(key) => {
                let near: Vec<_> = of.shows.iter().map(|s| s.date.as_str()).collect();
                let file = jambase::file(&app)?;
                ctl.jambase
                    .tour(&file, key, &of.artist, &near)
                    .await
                    .unwrap_or_else(|e| {
                        problem = Some(e);
                        None
                    })
            }
            None => None,
        };
        match tour {
            Some(tour) => {
                jambase = true;
                shows.extend(merged(tour, of.shows));
            }
            None => {
                whole = false;
                shows.extend(of.shows);
            }
        }
    }
    if let Some(e) = &problem {
        eprintln!("[shows] the rest of the tour: {e}");
    }
    Ok(Upcoming {
        shows: upcoming(shows, &today()),
        whole,
        jambase,
        keyed: key.is_some(),
        problem,
    })
}

/// The saved JamBase key, as Settings describes it. The key itself stays here.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KeyStatus {
    saved: bool,
    /// Calls used this month, and how many the plan has.
    used: Option<u64>,
    quota: Option<u64>,
    /// Why the saved key can't be used.
    problem: Option<String>,
}

#[tauri::command]
pub async fn shows_key_status(ctl: tauri::State<'_, ShowsCtl>) -> Result<KeyStatus, String> {
    let Some(key) = key::load()? else {
        return Ok(KeyStatus {
            saved: false,
            used: None,
            quota: None,
            problem: None,
        });
    };
    let quota = ctl.jambase.quota(&key).await;
    Ok(KeyStatus {
        saved: true,
        used: quota.as_ref().ok().map(|q| q.used_calls),
        quota: quota.as_ref().ok().and_then(|q| q.quota),
        problem: quota.err(),
    })
}

/// Save a key, once JamBase has accepted it. Checking one costs no calls.
#[tauri::command]
pub async fn shows_set_key(
    app: tauri::AppHandle,
    ctl: tauri::State<'_, ShowsCtl>,
    key: String,
) -> Result<(), String> {
    let key = key.trim();
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err("That doesn't look like a JamBase key.".into());
    }
    ctl.jambase.quota(key).await?;
    key::store(key)?;
    app.emit(CHANGED, ()).map_err(|e| e.to_string())
}

/// Forget the key, and what it fetched.
#[tauri::command]
pub async fn shows_clear_key(
    app: tauri::AppHandle,
    ctl: tauri::State<'_, ShowsCtl>,
) -> Result<(), String> {
    key::clear()?;
    ctl.jambase.forget(&jambase::file(&app)?).await?;
    app.emit(CHANGED, ()).map_err(|e| e.to_string())
}

/// Where this computer is, from Windows. Only called once the listener has asked for distances;
/// the first call can make Windows ask them too.
#[tauri::command]
pub async fn shows_place(ctl: tauri::State<'_, ShowsCtl>) -> Result<Place, String> {
    if let Some((at, place)) = *ctl.place.lock().unwrap() {
        if at.elapsed() < PLACE_TTL {
            return Ok(place);
        }
    }
    // Blocks for as long as Windows takes, so not on the async runtime.
    let place = tokio::task::spawn_blocking(locate)
        .await
        .map_err(|e| e.to_string())?
        .inspect_err(|e| eprintln!("[shows] no location: {e}"))?;
    *ctl.place.lock().unwrap() = Some((Instant::now(), place));
    Ok(place)
}

/// Turn distances on, from the panel's own button. The Settings page has the same switch.
#[tauri::command]
pub fn shows_use_location(app: tauri::AppHandle) -> Result<(), String> {
    crate::settings::update(&app, |s| s.shows.distance = true).map(|_| ())
}

/// Today here, as `YYYY-MM-DD`.
fn today() -> String {
    let now = time::OffsetDateTime::now_local().unwrap_or_else(|_| time::OffsetDateTime::now_utc());
    format!(
        "{:04}-{:02}-{:02}",
        now.year(),
        u8::from(now.month()),
        now.day()
    )
}

/// What the page is given: soonest first, without the shows that are over.
fn upcoming(mut shows: Vec<ShowRow>, today: &str) -> Vec<ShowRow> {
    shows.retain(|s| s.date.as_str() >= today);
    // The dates are ISO, so text order is time order.
    shows.sort_by(|a, b| (&a.date, &a.time).cmp(&(&b.date, &b.time)));
    // Two members of one collaboration can share a bill.
    shows.dedup_by(|a, b| a.date == b.date && a.venue == b.venue);
    shows
}

/// JamBase's list, and any of Pandora's shows it doesn't have.
fn merged(mut tour: Vec<ShowRow>, listed: Vec<ShowRow>) -> Vec<ShowRow> {
    let missing: Vec<_> = listed
        .into_iter()
        .filter(|p| !tour.iter().any(|j| same_show(p, j)))
        .collect();
    tour.extend(missing);
    tour
}

/// Whether Pandora's `p` is JamBase's `j`. Nobody plays two cities in a day, and the two services
/// spell venues differently, so the day settles it; but a festival is listed under its first day by
/// one and the artist's own by the other.
fn same_show(p: &ShowRow, j: &ShowRow) -> bool {
    p.date == j.date
        || (p.url.contains(FESTIVAL)
            && p.city.eq_ignore_ascii_case(&j.city)
            && days_apart(&p.date, &j.date).is_some_and(|n| n <= 4))
}

/// In a Songkick link, when the show is a festival.
const FESTIVAL: &str = "/festivals/";

fn days_apart(a: &str, b: &str) -> Option<i32> {
    let day = |s: &str| {
        let month = s.get(5..7)?.parse::<u8>().ok()?.try_into().ok()?;
        let date = time::Date::from_calendar_date(
            s.get(..4)?.parse().ok()?,
            month,
            s.get(8..10)?.parse().ok()?,
        );
        Some(date.ok()?.to_julian_day())
    };
    Some((day(a)? - day(b)?).abs())
}

/// One of Pandora's shows. `None` without a readable date.
fn row(s: Show) -> Option<ShowRow> {
    let date = s.date.get(..10)?.to_string();
    let url = s.url.unwrap_or_default();
    let time = s
        .date
        .get(11..16)
        // Midnight is how an unknown time is sent, and a festival's is the gates', not this
        // artist's.
        .filter(|t| *t != "00:00" && !url.contains(FESTIVAL))
        .map(str::to_string);
    Some(ShowRow {
        date,
        time,
        venue: s.venue_name.unwrap_or_default(),
        city: s.city.unwrap_or_default(),
        region: s.state.unwrap_or_default(),
        latitude: s.latitude,
        longitude: s.longitude,
        url,
        via: match s.ticket_source.as_deref() {
            Some("TICKETMASTER") => "Ticketmaster".into(),
            Some("SONGKICK") => "Songkick".into(),
            other => other.unwrap_or_default().into(),
        },
    })
}

#[cfg(windows)]
fn locate() -> Result<Place, String> {
    use windows::Devices::Geolocation::{GeolocationAccessStatus, Geolocator};
    use windows::Foundation::TimeSpan;

    /// `TimeSpan` counts in 100 ns.
    const SECOND: i64 = 10_000_000;

    let failed = |e: windows::core::Error| format!("Windows could not say where you are: {e}");
    let access = Geolocator::RequestAccessAsync()
        .and_then(|asked| asked.get())
        .map_err(failed)?;
    if access != GeolocationAccessStatus::Allowed {
        return Err(
            "Windows isn't letting Jarlid use your location. Allow it in Windows Settings > \
             Privacy & security > Location."
                .into(),
        );
    }
    // City accuracy is plenty, and an hour-old fix is as good as a new one.
    let at = Geolocator::new()
        .and_then(|g| {
            g.GetGeopositionAsyncWithAgeAndTimeout(
                TimeSpan {
                    Duration: 3600 * SECOND,
                },
                TimeSpan {
                    Duration: 20 * SECOND,
                },
            )
        })
        .and_then(|asked| asked.get())
        .and_then(|found| found.Coordinate())
        .and_then(|c| c.Point())
        .and_then(|p| p.Position())
        .map_err(failed)?;
    Ok(Place {
        latitude: at.Latitude,
        longitude: at.Longitude,
    })
}

#[cfg(not(windows))]
fn locate() -> Result<Place, String> {
    Err("Distances need Windows' location service.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn show(date: &str, venue: &str, url: &str) -> ShowRow {
        row(Show {
            date: date.into(),
            venue_name: Some(venue.into()),
            city: Some("New Orleans".into()),
            url: Some(url.into()),
            ticket_source: Some("SONGKICK".into()),
            ..Show::default()
        })
        .unwrap()
    }
    fn dates(shows: &[ShowRow]) -> Vec<&str> {
        shows.iter().map(|s| s.date.as_str()).collect()
    }

    #[test]
    fn soonest_first_and_none_that_are_over() {
        let got = upcoming(
            vec![
                show("2027-01-12T19:30:00", "B", ""),
                show("2026-12-18T20:00:00", "A", ""),
                show("2026-12-17T20:00:00", "Old", ""),
                show("2027-01-12T19:30:00", "B", ""),
            ],
            "2026-12-18",
        );
        // Tonight's show is still upcoming, and one both members play is listed once.
        assert_eq!(dates(&got), ["2026-12-18", "2027-01-12"]);
    }

    #[test]
    fn a_time_is_shown_only_when_it_is_the_artists() {
        let time = |date: &str, url: &str| show(date, "", url).time;
        assert_eq!(
            time("2027-01-12T19:30:00", "https://www.songkick.com/concerts/1"),
            Some("19:30".into())
        );
        assert_eq!(time("2027-03-10T00:00:00", ""), None);
        assert_eq!(time("2027-03-10", ""), None);
        assert_eq!(
            time(
                "2027-04-22T03:30:00",
                "https://www.songkick.com/festivals/1-x/id/2"
            ),
            None
        );
    }

    #[test]
    fn a_show_without_a_date_is_dropped() {
        let undated = Show {
            date: "soon".into(),
            ..Show::default()
        };
        assert_eq!(row(undated), None);
    }

    #[test]
    fn a_show_both_services_list_is_listed_once() {
        let tour = vec![
            show("2027-04-18", "Moda Center", "jambase"),
            show("2027-04-20", "Toyota Amphitheatre", "jambase"),
            show("2027-04-24", "Jazz Fest", "jambase"),
        ];
        let listed = vec![
            show("2027-04-18T19:30:00", "Moda Center Portland", "pandora"),
            // The same festival, under its first day.
            show("2027-04-22", "Fair Grounds", "https://x/festivals/1"),
            // One JamBase doesn't have.
            show("2027-04-19", "Roseland", "pandora"),
        ];
        let got = upcoming(merged(tour, listed), "");
        assert_eq!(
            dates(&got),
            ["2027-04-18", "2027-04-19", "2027-04-20", "2027-04-24"]
        );
        assert_eq!(got[0].url, "jambase");
        // Two nights in one city are two shows.
        let nights = merged(
            vec![show("2027-04-18", "A", "")],
            vec![show("2027-04-19", "A", "")],
        );
        assert_eq!(nights.len(), 2);
    }

    /// Windows can ask the person at the screen, so only by hand:
    /// `cargo test windows_says_where_we_are -- --ignored --nocapture`. Prints no coordinates.
    #[cfg(windows)]
    #[test]
    #[ignore = "asks Windows for this computer's location"]
    fn windows_says_where_we_are() {
        let started = Instant::now();
        let at = locate().unwrap();
        println!("found in {:?}", started.elapsed());
        assert!(at.latitude.abs() <= 90.0 && at.longitude.abs() <= 180.0);
        assert!(at.latitude != 0.0 || at.longitude != 0.0);
    }
}
