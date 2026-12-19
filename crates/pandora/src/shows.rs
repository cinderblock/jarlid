//! An artist's upcoming shows, as pandora.com's artist pages list them.
//!
//! **Ask with an anonymous session** ([`Client::anonymous_login`]). The same request made with a
//! signed-in tuner token answers `200` with an empty list, for every artist tried (2026-12-18), so
//! a signed-in caller would conclude that nobody is on tour. See `examples/shows.rs`.
//!
//! Pandora answers with the **three soonest** shows and no more. Nothing in the request changes
//! that: not a count, not an offset, not a location.

use serde::Deserialize;
use serde_json::{json, Value};

use crate::rest::Client;
use crate::Result;

/// The most shows Pandora lists for one artist. A list this long may be missing the rest of a tour; a
/// shorter one is all there is.
pub const MOST: usize = 3;

/// Somebody who can play a show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Artist {
    /// `AR:…`
    pub id: String,
    pub name: String,
}

/// One show. Every field can be missing, as with everything else in this API (see `models`).
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Show {
    /// `tm…` from Ticketmaster, `sk…` from Songkick.
    pub id: String,
    /// The venue's local time, with no offset: `2027-01-28T20:30:00`. Midnight means the time is
    /// not known.
    pub date: String,
    pub venue_name: Option<String>,
    pub city: Option<String>,
    /// Only for some countries, and sometimes a country itself ("NZ").
    pub state: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    /// Where to buy tickets.
    pub url: Option<String>,
    /// "TICKETMASTER" or "SONGKICK".
    pub ticket_source: Option<String>,
}

impl Client {
    /// The artists on a track (`TR:…`).
    pub async fn artists_of_track(&self, track_id: &str) -> Result<Vec<Artist>> {
        let found = self.annotate(&[track_id]).await?;
        let Some(artist) = found[track_id]["artistId"].as_str() else {
            return Ok(Vec::new());
        };
        let details = self.annotate(&[artist]).await?;
        self.members(artist, &details[artist]).await
    }

    /// The artists called exactly `name`, for a song we know only by its words (one a speaker is
    /// playing). Empty when nobody is called that: a near miss is somebody else's tour.
    pub async fn artists_named(&self, name: &str) -> Result<Vec<Artist>> {
        let found = self
            .call(
                "v3/sod/search",
                json!({
                    "query": name,
                    "types": ["AR"],
                    "listener": null,
                    "start": 0,
                    "count": 10,
                    "annotate": true,
                    "searchTime": 0,
                    "annotationRecipe": "CLASS_OF_2019",
                }),
            )
            .await?;
        match named(&found, name) {
            Some(id) => self.members(id, &found["annotations"][id]).await,
            None => Ok(Vec::new()),
        }
    }

    /// Pandora files a collaboration ("Metallica & Queen") as an artist of its own, which never
    /// tours. Its members do.
    async fn members(&self, id: &str, annotation: &Value) -> Result<Vec<Artist>> {
        let members = member_ids(annotation);
        if members.is_empty() {
            return Ok(vec![artist(id, annotation)]);
        }
        let found = self.annotate(&members).await?;
        Ok(members.iter().map(|m| artist(m, &found[*m])).collect())
    }

    /// The artist's next shows, at most three.
    pub async fn shows(&self, artist_id: &str) -> Result<Vec<Show>> {
        let found = self
            .call(
                "v1/mip/getArtistPageConcerts",
                json!({ "pandoraId": artist_id }),
            )
            .await?;
        Ok(serde_json::from_value(found["artistEvents"].clone())?)
    }

    async fn annotate(&self, ids: &[&str]) -> Result<Value> {
        self.call(
            "v4/catalog/annotateObjects",
            json!({ "pandoraIds": ids, "annotateAlbumTracks": false }),
        )
        .await
    }
}

fn member_ids(annotation: &Value) -> Vec<&str> {
    annotation["primaryArtists"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

fn artist(id: &str, annotation: &Value) -> Artist {
    Artist {
        id: id.to_string(),
        name: annotation["name"].as_str().unwrap_or_default().to_string(),
    }
}

/// The best-ranked artist in a search answer whose name is `name`, ignoring case.
fn named<'a>(found: &'a Value, name: &str) -> Option<&'a str> {
    let wanted = name.trim().to_lowercase();
    found["results"]
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .find(|id| {
            found["annotations"][*id]["name"]
                .as_str()
                .is_some_and(|n| n.trim().to_lowercase() == wanted)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn search() -> Value {
        json!({
            "results": ["AR:2", "AR:1", "AR:3"],
            "annotations": {
                "AR:1": { "name": "Metallica", "primaryArtists": [] },
                "AR:2": { "name": "Metallica & Queen", "primaryArtists": ["AR:1", "AR:9"] },
                "AR:3": { "name": "metallica" },
            },
        })
    }

    #[test]
    fn a_name_matches_exactly_or_not_at_all() {
        assert_eq!(named(&search(), "METALLICA "), Some("AR:1"));
        assert_eq!(named(&search(), "Metal"), None);
        assert_eq!(named(&json!({}), "Metallica"), None);
    }

    #[test]
    fn a_collaboration_has_members() {
        let found = search();
        assert_eq!(member_ids(&found["annotations"]["AR:2"]), ["AR:1", "AR:9"]);
        assert!(member_ids(&found["annotations"]["AR:1"]).is_empty());
        assert!(member_ids(&json!({})).is_empty());
    }

    /// As Pandora sent it on 2026-12-18: Songkick's shows outside the US carry no `state`.
    #[test]
    fn reads_a_show_with_fields_missing() {
        let shows: Vec<Show> = serde_json::from_value(json!([{
            "id": "sk43518401",
            "date": "2027-01-10T19:30:00",
            "latitude": 38.76722,
            "longitude": -9.09262,
            "url": "https://www.songkick.com/concerts/43518401-muse-at-meo-arena",
            "ticketSource": "SONGKICK",
            "venueName": "MEO Arena",
            "city": "Lisbon",
            "otherArtistPandoraIds": [],
        }]))
        .unwrap();
        assert_eq!(shows[0].city.as_deref(), Some("Lisbon"));
        assert_eq!(shows[0].state, None);
    }
}
