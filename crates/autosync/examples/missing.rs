//! Runs of heard words that no line of a stored LRCLIB record covers
//! ([`autosync::missing::find`]): the corpus check for the app's "missing lines" offer.
//!
//! Run: cargo run --release -p autosync --example missing -- <cache dir>
//! (`%LOCALAPPDATA%\com.camer.pandora-desktop`: every `lyrics-heard\<hash>.json` that has a
//! `lyrics\<hash>.json` with synced lines). Prints each song's runs, with time and confidence.

use autosync::Heard;
use autosync::missing::{MissingParams, find};
use autosync::retime::Hinted;
use serde_json::Value;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [dir] = &args[..] else {
        eprintln!("usage: missing <cache dir>");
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
        let found = find(&hinted, &heard, &MissingParams::default());
        let title = format!(
            "{} — {}",
            record["artistName"].as_str().unwrap_or("?"),
            record["trackName"].as_str().unwrap_or("?")
        );
        rows.push((found, title));
    }
    rows.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then(a.1.cmp(&b.1)));
    let with = rows.iter().filter(|(f, _)| !f.is_empty()).count();
    for (found, title) in rows.iter().filter(|(f, _)| !f.is_empty()) {
        println!("{title}");
        for m in found {
            let p = m.words.iter().map(|w| w.p).sum::<f32>() / m.words.len() as f32;
            println!(
                "  {:7.2}  p {:.2}  after {:?}  {}",
                m.start(),
                p,
                m.after,
                m.text()
            );
        }
    }
    println!("{with} of {} songs with runs", rows.len());
}
