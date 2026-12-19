//! A whole tour, from JamBase, with a key the listener got for themselves. Pandora lists an artist's
//! three soonest shows and no more, so the nearest of a tour is often not among them.
//!
//! **Every call past the free ones costs the listener money** ($0.05, see
//! `plans/upcoming-shows.md`), and JamBase doesn't stop at the limit by itself. So the quota is read
//! before each lookup, which is free, and nothing is asked when little is left or it can't be read;
//! and answers are kept on disk, so a restart costs nothing.
//!
//! JamBase's terms ask for a visible credit, and for each show to link where its answer says. The
//! page does both.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use super::ShowRow;

const BASE: &str = "https://api.data.jambase.com/v3";
/// How long a tour is believed, in seconds: two days.
const KEEP: i64 = 2 * 24 * 60 * 60;
/// Calls left alone at the end of the month. One lookup is at most `1 + 1 + MAX_PAGES`, and the count
/// JamBase gives may lag behind what was just used.
const RESERVE: u64 = 50;
/// The most JamBase puts on one page.
const PER_PAGE: &str = "100";
const MAX_PAGES: u64 = 3;

pub struct JamBase {
    http: reqwest::Client,
    /// What is on disk, once read. Held through a lookup, so that two songs by one artist make one,
    /// and lookups go one at a time, as JamBase asks.
    kept: tokio::sync::Mutex<Option<Kept>>,
}

type Kept = HashMap<String, Tour>;

/// One artist's answer.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Tour {
    /// Unix seconds.
    at: i64,
    /// `None` when JamBase doesn't know them, or can't say which of several they are.
    shows: Option<Vec<ShowRow>>,
}

/// What the listener's key has left this month.
#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Quota {
    pub quota: Option<u64>,
    pub used_calls: u64,
    remaining_calls: Option<u64>,
    no_monthly_cap: bool,
}

impl Quota {
    /// Whether another lookup is sure to be free.
    fn allows(&self) -> bool {
        self.no_monthly_cap || self.remaining_calls.is_some_and(|left| left > RESERVE)
    }
}

impl Default for JamBase {
    fn default() -> Self {
        Self {
            http: reqwest::Client::builder()
                .user_agent(concat!("Jarlid/", env!("CARGO_PKG_VERSION")))
                .timeout(Duration::from_secs(20))
                .build()
                .expect("the TLS backend is compiled in"),
            kept: Default::default(),
        }
    }
}

impl JamBase {
    /// The artist's shows, as far ahead as the key's plan looks. `near` are the dates Pandora gave,
    /// which tell two artists of one name apart. `None` when JamBase has nothing to add.
    pub async fn tour(
        &self,
        file: &Path,
        key: &str,
        artist: &str,
        near: &[&str],
    ) -> Result<Option<Vec<ShowRow>>, String> {
        let mut guard = self.kept.lock().await;
        let kept = guard.get_or_insert_with(|| read(file));
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        if let Some(tour) = kept.get(artist).filter(|t| now - t.at < KEEP) {
            return Ok(tour.shows.clone());
        }
        if !self.quota(key).await?.allows() {
            return Err(format!(
                "Jarlid stopped {RESERVE} calls short of your JamBase limit, so you aren't charged."
            ));
        }
        let shows = self.ask(key, artist, near).await?;
        kept.retain(|_, t| now - t.at < KEEP);
        kept.insert(
            artist.to_string(),
            Tour {
                at: now,
                shows: shows.clone(),
            },
        );
        write(file, kept);
        Ok(shows)
    }

    /// What the key has left. Costs nothing, and fails for a key JamBase doesn't take.
    pub async fn quota(&self, key: &str) -> Result<Quota, String> {
        let answer = self.get(key, "quota", &[]).await?;
        serde_json::from_value(answer)
            .map_err(|e| format!("JamBase's count of calls couldn't be read: {e}"))
    }

    /// Drop everything JamBase told us, which its terms ask for once the key is gone.
    pub async fn forget(&self, file: &Path) -> Result<(), String> {
        *self.kept.lock().await = Some(Kept::new());
        match std::fs::remove_file(file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(format!("Couldn't delete {}: {e}", file.display()))
            }
            _ => Ok(()),
        }
    }

    async fn ask(
        &self,
        key: &str,
        artist: &str,
        near: &[&str],
    ) -> Result<Option<Vec<ShowRow>>, String> {
        // `|` separates names in a query.
        let name = artist.replace('|', " ");
        let first = self
            .get(
                key,
                "events",
                &[("artistName", name.as_str()), ("perPage", PER_PAGE)],
            )
            .await?;
        // The name is a keyword search: "Queen" finds Queensrÿche too. Usually everyone fits on
        // one page. When not, ask again for exactly the artists of this name.
        let events = if pages(&first) <= 1 {
            list(&first, "events")
        } else {
            let mut ids = ids_named(&list(&first, "events"), artist);
            if ids.is_empty() {
                let found = self
                    .get(
                        key,
                        "artists",
                        &[
                            ("artistName", name.as_str()),
                            ("artistHasUpcomingEvents", "true"),
                            ("perPage", PER_PAGE),
                        ],
                    )
                    .await?;
                ids = list(&found, "artists")
                    .iter()
                    .filter(|a| same_name(a["name"].as_str(), artist))
                    .filter_map(|a| a["identifier"].as_str().map(str::to_string))
                    .collect();
            }
            if ids.is_empty() {
                return Ok(None);
            }
            self.events_of(key, &ids.join("|")).await?
        };
        Ok(who(&events, artist, near)
            .map(|id| events.iter().filter_map(|event| row(event, &id)).collect()))
    }

    async fn events_of(&self, key: &str, ids: &str) -> Result<Vec<Value>, String> {
        let mut events = Vec::new();
        for page in 1..=MAX_PAGES {
            let number = page.to_string();
            let answer = self
                .get(
                    key,
                    "events",
                    &[
                        ("artistId", ids),
                        ("perPage", PER_PAGE),
                        ("page", number.as_str()),
                    ],
                )
                .await?;
            events.extend(list(&answer, "events"));
            if page >= pages(&answer) {
                break;
            }
        }
        Ok(events)
    }

    async fn get(&self, key: &str, path: &str, query: &[(&str, &str)]) -> Result<Value, String> {
        let response = self
            .http
            .get(format!("{BASE}/{path}"))
            .query(query)
            .bearer_auth(key)
            .header("Accept", "application/json")
            .send()
            .await
            .map_err(|e| format!("Couldn't reach JamBase: {}", e.without_url()))?;
        let status = response.status();
        let text = response
            .text()
            .await
            .map_err(|e| format!("JamBase's answer was cut off: {}", e.without_url()))?;
        if !status.is_success() {
            let body = serde_json::from_str(&text).unwrap_or(Value::Null);
            return Err(refusal(status.as_u16(), &body));
        }
        serde_json::from_str(&text).map_err(|e| format!("JamBase's answer couldn't be read: {e}"))
    }
}

/// Why JamBase said no, for the listener. Errors are `application/problem+json`, whose `type` ends
/// in a code.
fn refusal(status: u16, body: &Value) -> String {
    let code = body["code"]
        .as_str()
        .or_else(|| body["type"].as_str()?.rsplit('/').next())
        .unwrap_or_default();
    match (status, code) {
        (_, "trial-expired") => {
            "Your JamBase trial has ended. Its Developer plan gives you a new key to save in Settings.".into()
        }
        (_, "quota-exceeded" | "quota-hard-cap") => {
            "Your free JamBase calls are used up.".into()
        }
        (_, "subscription-inactive" | "subscription-required" | "subscription-not-found") => {
            "That JamBase key has no active plan.".into()
        }
        (401, _) => "JamBase doesn't accept that key.".into(),
        (429, _) => "JamBase is getting too many requests. It should pass in a minute.".into(),
        _ => match body["detail"].as_str() {
            Some(detail) => format!("JamBase said no ({status}): {detail}"),
            None => format!("JamBase said no ({status})."),
        },
    }
}

/// What was kept from before. It is only a cache, so a file that can't be read is an empty one.
fn read(file: &Path) -> Kept {
    match std::fs::read_to_string(file) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            eprintln!("[shows] ignoring {}: {e}", file.display());
            Kept::new()
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Kept::new(),
        Err(e) => {
            eprintln!("[shows] couldn't read {}: {e}", file.display());
            Kept::new()
        }
    }
}

fn write(file: &Path, kept: &Kept) {
    let saved = serde_json::to_string(kept)
        .map_err(std::io::Error::from)
        .and_then(|text| {
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir)?;
            }
            std::fs::write(file, text)
        });
    if let Err(e) = saved {
        eprintln!("[shows] couldn't keep {}: {e}", file.display());
    }
}

/// Where answers are kept.
pub fn file(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("jambase-shows.json"))
}

fn pages(answer: &Value) -> u64 {
    answer["pagination"]["totalPages"].as_u64().unwrap_or(1)
}

fn list(answer: &Value, of: &str) -> Vec<Value> {
    answer[of].as_array().cloned().unwrap_or_default()
}

/// An artist's name with everything two services might spell differently taken out: case, accents,
/// punctuation, "&" for "and", and a leading "The".
fn fold(name: &str) -> String {
    let plain: String = name
        .replace('&', " and ")
        .nfkd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    let words: Vec<_> = plain.split_whitespace().collect();
    let words = match words.as_slice() {
        ["the", rest @ ..] if !rest.is_empty() => rest,
        all => all,
    };
    if words.is_empty() {
        // "!!!" is a band.
        return name.trim().to_lowercase();
    }
    words.concat()
}

fn same_name(name: Option<&str>, artist: &str) -> bool {
    name.is_some_and(|n| fold(n) == fold(artist))
}

fn performers(event: &Value) -> impl Iterator<Item = &Value> {
    event["performer"].as_array().into_iter().flatten()
}

/// The ids of everyone on these bills who is called `artist`.
fn ids_named(events: &[Value], artist: &str) -> Vec<String> {
    let mut ids: Vec<String> = events
        .iter()
        .flat_map(performers)
        .filter(|p| same_name(p["name"].as_str(), artist))
        .filter_map(|p| p["identifier"].as_str().map(str::to_string))
        .collect();
    ids.sort();
    ids.dedup();
    ids
}

/// Which artist of this name is the one playing. When there are several, it is the one who plays on
/// the dates Pandora gave; if that doesn't settle it, nobody, as a wrong tour is worse than three
/// right dates.
fn who(events: &[Value], artist: &str, near: &[&str]) -> Option<String> {
    let mut shared: BTreeMap<String, usize> = ids_named(events, artist)
        .into_iter()
        .map(|id| (id, 0))
        .collect();
    if shared.len() > 1 {
        for event in events {
            let on = event["startDate"].as_str().and_then(|d| d.get(..10));
            if !on.is_some_and(|d| near.contains(&d)) {
                continue;
            }
            for p in performers(event) {
                if let Some(n) = p["identifier"].as_str().and_then(|id| shared.get_mut(id)) {
                    *n += 1;
                }
            }
        }
        let most = *shared.values().max()?;
        shared.retain(|_, n| *n == most && most > 0);
    }
    match shared.len() {
        1 => shared.into_keys().next(),
        _ => None,
    }
}

/// One event as the page draws it. `None` for one this artist isn't on, or that isn't happening.
fn row(event: &Value, artist_id: &str) -> Option<ShowRow> {
    let me = performers(event).find(|p| p["identifier"].as_str() == Some(artist_id))?;
    if matches!(
        event["eventStatus"].as_str(),
        Some("cancelled" | "postponed")
    ) || event["eventAttendanceMode"].as_str() == Some("online")
    {
        return None;
    }
    let festival = event["@type"].as_str() == Some("Festival");
    let starts = event["startDate"].as_str()?;
    // A festival runs for days; this artist plays one of them, when that is settled.
    let date = me["x-performanceDate"]
        .as_str()
        .filter(|_| festival && me["x-dateIsConfirmed"].as_bool() == Some(true))
        .unwrap_or(starts)
        .get(..10)?
        .to_string();
    let venue = &event["location"];
    let address = &venue["address"];
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let tickets =
        event["offers"].as_array().into_iter().flatten().find(|o| {
            o["category"].as_str() == Some("ticketingLinkPrimary") && o["url"].is_string()
        });
    Some(ShowRow {
        date,
        time: starts
            .get(11..16)
            .filter(|t| !festival && *t != "00:00")
            .map(str::to_string),
        // A festival's name says more than the field it is in.
        venue: text(if festival {
            &event["name"]
        } else {
            &venue["name"]
        }),
        city: text(&address["addressLocality"]),
        region: address["addressRegion"]["alternateName"]
            .as_str()
            .or_else(|| {
                // Only the US, Canada, and Australia have regions here.
                address["addressCountry"]["name"]
                    .as_str()
                    .filter(|_| address["addressCountry"]["identifier"].as_str() != Some("US"))
            })
            .unwrap_or_default()
            .to_string(),
        latitude: venue["geo"]["latitude"].as_f64(),
        longitude: venue["geo"]["longitude"].as_f64(),
        url: text(tickets.map_or(&event["url"], |o| &o["url"])),
        via: tickets
            .and_then(|o| o["seller"]["name"].as_str())
            .unwrap_or("JamBase")
            .to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn event(date: &str, performers: &[(&str, &str)]) -> Value {
        json!({
            "@type": "Concert",
            "name": "A Show",
            "url": "https://www.jambase.com/show/x",
            "eventStatus": "scheduled",
            "startDate": date,
            "location": {
                "name": "Moda Center",
                "address": {
                    "addressLocality": "Portland",
                    "addressRegion": { "identifier": "US-OR", "alternateName": "OR" },
                    "addressCountry": { "identifier": "US", "name": "United States" },
                },
                "geo": { "latitude": 45.5316, "longitude": -122.6668 },
            },
            "performer": performers
                .iter()
                .map(|(id, name)| json!({ "identifier": id, "name": name }))
                .collect::<Vec<_>>(),
            "offers": [
                { "category": "ticketingLinkSecondary", "url": "https://resale.example/x",
                  "seller": { "name": "Resale" } },
                { "category": "ticketingLinkPrimary", "url": "https://tickets.example/x",
                  "seller": { "name": "Ticketmaster" } },
            ],
        })
    }

    #[test]
    fn reads_a_concert() {
        let got = row(
            &event("2027-04-18T19:30:00", &[("jb:1", "Iron Maiden")]),
            "jb:1",
        )
        .unwrap();
        assert_eq!(got.date, "2027-04-18");
        assert_eq!(got.time.as_deref(), Some("19:30"));
        assert_eq!((got.city.as_str(), got.region.as_str()), ("Portland", "OR"));
        assert_eq!(got.venue, "Moda Center");
        assert_eq!(got.latitude, Some(45.5316));
        // The official seller, not the first one listed.
        assert_eq!(got.url, "https://tickets.example/x");
        assert_eq!(got.via, "Ticketmaster");
    }

    #[test]
    fn without_tickets_it_links_to_jambase() {
        let mut e = event("2027-04-18", &[("jb:1", "Iron Maiden")]);
        e["offers"] = json!([]);
        let got = row(&e, "jb:1").unwrap();
        assert_eq!(got.url, "https://www.jambase.com/show/x");
        assert_eq!(got.via, "JamBase");
        assert_eq!(got.time, None);
    }

    #[test]
    fn a_show_abroad_names_the_country() {
        let mut e = event("2027-04-18", &[("jb:1", "Muse")]);
        e["location"]["address"] = json!({
            "addressLocality": "Birmingham",
            "addressCountry": { "identifier": "GB", "name": "United Kingdom" },
        });
        assert_eq!(row(&e, "jb:1").unwrap().region, "United Kingdom");
    }

    #[test]
    fn a_festival_gives_the_artists_own_day_and_no_time() {
        let mut e = event("2027-04-09T12:00:00", &[("jb:1", "Muse")]);
        e["@type"] = json!("Festival");
        e["name"] = json!("Big Fest");
        e["performer"][0]["x-performanceDate"] = json!("2027-04-11");
        // Not settled yet, so it is the festival's first day.
        assert_eq!(row(&e, "jb:1").unwrap().date, "2027-04-09");
        e["performer"][0]["x-dateIsConfirmed"] = json!(true);
        let got = row(&e, "jb:1").unwrap();
        assert_eq!(got.date, "2027-04-11");
        assert_eq!(got.time, None);
        assert_eq!(got.venue, "Big Fest");
    }

    #[test]
    fn leaves_out_what_is_not_happening() {
        for status in ["cancelled", "postponed"] {
            let mut e = event("2027-04-18", &[("jb:1", "Muse")]);
            e["eventStatus"] = json!(status);
            assert!(row(&e, "jb:1").is_none(), "{status}");
        }
        assert!(row(&event("2027-04-18", &[("jb:2", "Muse")]), "jb:1").is_none());
    }

    #[test]
    fn names_match_across_spellings_but_not_across_bands() {
        for (a, b) in [
            ("Beyoncé", "BEYONCE"),
            ("AC/DC", "AC-DC"),
            ("The Black Keys", "Black Keys"),
            ("Earth, Wind & Fire", "Earth Wind and Fire"),
        ] {
            assert_eq!(fold(a), fold(b), "{a} / {b}");
        }
        assert_ne!(fold("Queen"), fold("Queensrÿche"));
        assert_ne!(fold("Iron Maiden"), fold("The Iron Maidens"));
        assert_ne!(fold("!!!"), fold("???"));
        assert_eq!(fold("The The"), "the");
    }

    #[test]
    fn two_artists_of_one_name_are_told_apart_by_the_dates() {
        let events = [
            event("2027-01-02T20:00:00", &[("jb:1", "Nirvana")]),
            event("2027-01-05T20:00:00", &[("jb:2", "Nirvana")]),
            event("2027-01-06T20:00:00", &[("jb:3", "Nirvana Tribute")]),
        ];
        assert_eq!(
            who(&events, "Nirvana", &["2027-01-05"]).as_deref(),
            Some("jb:2")
        );
        assert_eq!(who(&events, "Nirvana", &["2027-03-01"]), None);
        assert_eq!(who(&events[..1], "Nirvana", &[]).as_deref(), Some("jb:1"));
        assert_eq!(who(&events, "Muse", &[]), None);
    }

    #[test]
    fn stops_before_the_calls_cost_money() {
        let quota = |left: Value, uncapped: bool| -> Quota {
            serde_json::from_value(json!({
                "quota": 1000, "usedCalls": 1, "remainingCalls": left, "noMonthlyCap": uncapped,
            }))
            .unwrap()
        };
        assert!(quota(json!(999), false).allows());
        assert!(!quota(json!(RESERVE), false).allows());
        assert!(!quota(json!(0), false).allows());
        // Not knowing is not permission.
        assert!(!quota(Value::Null, false).allows());
        assert!(quota(Value::Null, true).allows());
    }

    #[test]
    fn says_why_a_key_was_refused() {
        // As JamBase answered on 2026-12-18.
        let body = json!({
            "type": "https://api.data.jambase.com/errors/unauthorized",
            "title": "Unauthorized", "status": 401, "detail": "Missing Authorization header.",
        });
        assert_eq!(refusal(401, &body), "JamBase doesn't accept that key.");
        let body = json!({ "type": "https://api.data.jambase.com/errors/trial-expired" });
        assert!(refusal(401, &body).starts_with("Your JamBase trial has ended."));
        assert_eq!(refusal(500, &Value::Null), "JamBase said no (500).");
    }

    /// The real thing, with the key saved in Settings. Spends at most five of its calls:
    /// `JAMBASE_ARTIST="Iron Maiden" cargo test jambase_answers -- --ignored --nocapture`
    #[tokio::test]
    #[ignore = "spends calls of the saved JamBase key"]
    async fn jambase_answers() {
        let key = super::super::key::load().unwrap().expect("no key saved");
        let artist = std::env::var("JAMBASE_ARTIST").expect("set JAMBASE_ARTIST");
        let api = JamBase::default();
        println!("{:?}", api.quota(&key).await.unwrap());
        let shows = api.ask(&key, &artist, &[]).await.unwrap();
        for s in shows.iter().flatten() {
            println!("{s:?}");
        }
        println!("{:?} shows", shows.map(|s| s.len()));
        println!("{:?}", api.quota(&key).await.unwrap());
    }
}
