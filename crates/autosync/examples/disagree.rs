//! How far each stored LRCLIB record's line times are from what the engine heard
//! ([`autosync::retime::disagreement`]): the corpus check for the app's "Retime" offer.
//!
//! Run: cargo run --release -p autosync --example disagree -- <cache dir>
//! (`%LOCALAPPDATA%\com.camer.pandora-desktop`: every `lyrics-heard\<hash>.json` that has a
//! `lyrics\<hash>.json` with synced lines). Prints one row per song, the flagged ones marked.

use autosync::Heard;
use autosync::retime::{Hinted, Params, disagreement};
use serde_json::Value;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [dir] = &args[..] else {
        eprintln!("usage: disagree <cache dir>");
        std::process::exit(2);
    };
    let dir = Path::new(dir);
    let mut rows = Vec::new();
    for entry in std::fs::read_dir(dir.join("lyrics-heard")).unwrap() {
        let path = entry.unwrap().path();
        let Some(name) = path.file_name() else {
            continue;
        };
        let Ok(record) = std::fs::read_to_string(dir.join("lyrics").join(name)) else {
            continue;
        };
        let record: Value = serde_json::from_str(&record).unwrap();
        let Some(synced) = record["synced"].as_str() else {
            continue;
        };
        let heard: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        let heard: Vec<Heard> = heard["heard"]
            .as_array()
            .unwrap()
            .iter()
            .map(|w| Heard {
                text: w[0].as_str().unwrap().into(),
                start: w[1].as_f64().unwrap(),
                end: w[2].as_f64().unwrap(),
                p: w[3].as_f64().unwrap_or(1.0) as f32,
            })
            .collect();
        let lines: Vec<(f64, String)> = autosync::lrc::parse(&autosync::lookalike::fold(synced))
            .into_iter()
            .map(|l| (l.t, l.text))
            .collect();
        let hinted: Vec<Hinted> = lines
            .iter()
            .map(|(t, text)| Hinted {
                text,
                hint: Some(*t),
            })
            .collect();
        let duration = record["duration"].as_f64().unwrap_or(0.0);
        let d = disagreement(&hinted, &heard, duration, &Params::default());
        let title = format!(
            "{} — {}",
            record["artistName"].as_str().unwrap_or("?"),
            record["trackName"].as_str().unwrap_or("?")
        );
        rows.push((d, title));
    }
    rows.sort_by(|a, b| b.0.median.total_cmp(&a.0.median));
    let flagged = rows.iter().filter(|(d, _)| d.is_off()).count();
    for (d, title) in &rows {
        println!(
            "{} {:>3}/{:<3} off, median {:6.2} s  {}",
            if d.is_off() { "OFF" } else { "   " },
            d.off,
            d.compared,
            d.median,
            title
        );
    }
    println!("{flagged} of {} flagged", rows.len());
}
