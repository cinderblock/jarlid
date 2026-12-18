//! The playing artist's upcoming shows, and where this computer is, so the page can say how far
//! away each one is. See `plans/upcoming-shows.md`.
//!
//! The two are separate commands because they take different times: the shows come back in well
//! under a second, while the first question about location can wait on Windows asking the listener.
//! The distance is worked out in the page (`shows-text.ts`), and the position never leaves this
//! computer.

use std::collections::HashMap;
use std::future::Future;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use pandora::shows::Show;
use serde::Serialize;

/// Tour dates change by the day, not by the song; a repeat of an artist costs no request.
const SHOWS_TTL: Duration = Duration::from_secs(6 * 60 * 60);
/// A laptop moves, but not between two songs.
const PLACE_TTL: Duration = Duration::from_secs(30 * 60);

/// Somewhere that knows about shows. Pandora is the one there is.
trait Source {
    /// The shows of whoever plays this song. `track` is Pandora's id for it, when we know it (a
    /// speaker tells us only the words); `artist` is the name as shown.
    fn upcoming(
        &self,
        track: Option<&str>,
        artist: &str,
    ) -> impl Future<Output = Result<Vec<Show>, String>> + Send;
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
    ) -> pandora::Result<Vec<Show>> {
        let mut artists = match track {
            Some(id) => client.artists_of_track(id).await?,
            None => Vec::new(),
        };
        if artists.is_empty() {
            artists = client.artists_named(artist).await?;
        }
        let mut shows = Vec::new();
        for id in artists {
            shows.extend(client.shows(&id).await?);
        }
        Ok(shows)
    }
}

impl Source for PandoraList {
    async fn upcoming(&self, track: Option<&str>, artist: &str) -> Result<Vec<Show>, String> {
        let mut session = self.session.lock().await;
        if let Some(client) = session.as_ref() {
            match Self::ask(client, track, artist).await {
                Ok(shows) => return Ok(shows),
                // An anonymous session expires, and there is nothing to keep in an old one.
                Err(e) => eprintln!("[shows] asking again with a new session: {e}"),
            }
            *session = None;
        }
        let mut client = pandora::rest::Client::connect()
            .await
            .map_err(|e| e.to_string())?;
        client.anonymous_login().await.map_err(|e| e.to_string())?;
        let shows = Self::ask(&client, track, artist)
            .await
            .map_err(|e| e.to_string())?;
        *session = Some(client);
        Ok(shows)
    }
}

#[derive(Default)]
pub struct ShowsCtl {
    source: PandoraList,
    /// By artist name, as shown.
    found: Mutex<HashMap<String, (Instant, Vec<Show>)>>,
    place: Mutex<Option<(Instant, Place)>>,
}

/// One show, as the page draws it.
#[derive(Serialize, Clone, Debug, PartialEq)]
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

/// Where this computer is.
#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
pub struct Place {
    latitude: f64,
    longitude: f64,
}

/// The playing artist's next shows, soonest first. Empty when nothing is listed.
#[tauri::command]
pub async fn upcoming_shows(
    ctl: tauri::State<'_, ShowsCtl>,
    track: Option<String>,
    artist: String,
) -> Result<Vec<ShowRow>, String> {
    let known = ctl
        .found
        .lock()
        .unwrap()
        .get(&artist)
        .filter(|(at, _)| at.elapsed() < SHOWS_TTL)
        .map(|(_, shows)| shows.clone());
    let shows = match known {
        Some(shows) => shows,
        None => {
            let shows = ctl
                .source
                .upcoming(track.as_deref().filter(|t| !t.is_empty()), &artist)
                .await
                .inspect_err(|e| eprintln!("[shows] {artist}: {e}"))?;
            ctl.found
                .lock()
                .unwrap()
                .insert(artist, (Instant::now(), shows.clone()));
            shows
        }
    };
    Ok(rows(shows, &today()))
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
fn rows(mut shows: Vec<Show>, today: &str) -> Vec<ShowRow> {
    // The dates are ISO, so text order is time order.
    shows.sort_by(|a, b| a.date.cmp(&b.date));
    // Two members of one collaboration can share a bill.
    shows.dedup_by(|a, b| a.id == b.id);
    shows
        .into_iter()
        .filter_map(|s| {
            let date = s.date.get(..10).filter(|d| *d >= today)?.to_string();
            let url = s.url.unwrap_or_default();
            let time = s
                .date
                .get(11..16)
                // Midnight is how an unknown time is sent, and a festival's is the gates', not
                // this artist's.
                .filter(|t| *t != "00:00" && !url.contains("/festivals/"))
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
        })
        .collect()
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
            "Windows isn't letting Jarlid use your location. Allow it in Windows Settings, \
             Privacy & security, Location."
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

    fn show(id: &str, date: &str, url: &str) -> Show {
        Show {
            id: id.into(),
            date: date.into(),
            url: Some(url.into()),
            ticket_source: Some("SONGKICK".into()),
            ..Show::default()
        }
    }

    #[test]
    fn soonest_first_and_none_that_are_over() {
        let got = rows(
            vec![
                show("b", "2027-01-12T19:30:00", ""),
                show("a", "2026-12-18T20:00:00", ""),
                show("old", "2026-12-17T20:00:00", ""),
                show("b", "2027-01-12T19:30:00", ""),
            ],
            "2026-12-18",
        );
        let dates: Vec<_> = got.iter().map(|r| r.date.as_str()).collect();
        // Tonight's show is still upcoming, and one both members play is listed once.
        assert_eq!(dates, ["2026-12-18", "2027-01-12"]);
    }

    #[test]
    fn a_time_is_shown_only_when_it_is_the_artists() {
        let time = |date: &str, url: &str| rows(vec![show("x", date, url)], "")[0].time.clone();
        assert_eq!(
            time("2027-01-12T19:30:00", "https://www.songkick.com/concerts/1"),
            Some("19:30".into())
        );
        assert_eq!(time("2027-03-10T00:00:00", ""), None);
        assert_eq!(
            time(
                "2027-04-22T03:30:00",
                "https://www.songkick.com/festivals/1-x/id/2"
            ),
            None
        );
    }

    #[test]
    fn a_malformed_date_drops_that_show_only() {
        let got = rows(
            vec![show("a", "soon", ""), show("b", "2027-01-12", "")],
            "2026-12-18",
        );
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].time, None);
    }
}
