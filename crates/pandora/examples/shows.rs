//! What Pandora knows about an artist's upcoming shows, asked the way the app asks: with an
//! anonymous session, so it needs no account and cannot disturb one.
//!
//! Takes artist names, or track ids (`TR:…`).
//!
//! Run: cargo run -p pandora --example shows -- "Iron Maiden" "Metallica & Queen" TR:48058172

use pandora::rest;

#[tokio::main]
async fn main() -> pandora::Result<()> {
    let mut client = rest::Client::connect().await?;
    client.anonymous_login().await?;

    for who in std::env::args().skip(1) {
        let artists = if who.starts_with("TR:") {
            client.artists_of_track(&who).await?
        } else {
            client.artists_named(&who).await?
        };
        println!("{who}: {artists:?}");
        for artist in artists {
            for s in client.shows(&artist.id).await? {
                println!(
                    "  {} · {} · {} · {} {}",
                    artist.name,
                    s.date,
                    s.venue_name.unwrap_or_default(),
                    s.city.unwrap_or_default(),
                    s.state.unwrap_or_default()
                );
            }
        }
    }
    Ok(())
}
