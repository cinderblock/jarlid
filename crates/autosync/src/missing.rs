//! Lines the lyrics leave out: runs of words the speech engine heard clearly that no lyric word
//! accounts for. Some LRCLIB records skip a line ("Now on a naughty girl like you"), a repeat of
//! the chorus, or a featured verse; the heard words say where and roughly what.
//!
//! The lyric words are matched to the heard words as [`crate::retime`] matches them, the lines'
//! own times as hints. What's left unmatched, in runs without a long silence inside them, is a
//! candidate. A run inside one line (heard words of the same line on both sides of it) is that
//! line misheard, not a missing one. Short runs are mostly mishearings too ("emotion" for "a
//! notion"), and low-confidence ones are mostly noise in the instrumental, so both are dropped.

use crate::Heard;
use crate::retime::{Hinted, Params, match_hinted};

/// A run of heard words that no lyric line covers.
#[derive(Debug, Clone, PartialEq)]
pub struct Missing {
    /// The words as heard, with the engine's capitals and punctuation.
    pub words: Vec<Heard>,
    /// The last line (by input index) whose time is at or before the run's start: the run goes
    /// after it. `None` before the first timed line.
    pub after: Option<usize>,
}

impl Missing {
    pub fn start(&self) -> f64 {
        self.words[0].start
    }

    /// The words as one line of lyrics: as heard, without a closing full stop.
    pub fn text(&self) -> String {
        let text: Vec<&str> = self.words.iter().map(|w| w.text.as_str()).collect();
        text.join(" ").trim_end_matches('.').to_string()
    }
}

#[derive(Debug, Clone)]
pub struct MissingParams {
    pub retime: Params,
    /// Words a run needs to count as a line.
    pub min_words: usize,
    /// The least mean confidence a run can have.
    pub min_p: f32,
    /// A silence longer than this, seconds, splits a run.
    pub max_gap: f64,
}

impl Default for MissingParams {
    fn default() -> Self {
        Self {
            retime: Params::default(),
            min_words: 5,
            min_p: 0.85,
            max_gap: 1.5,
        }
    }
}

/// Runs of `heard` that none of `lines`' words matched, in time order.
pub fn find(lines: &[Hinted], heard: &[Heard], p: &MissingParams) -> Vec<Missing> {
    let (lyric, pairs) = match_hinted(lines, heard, &p.retime);
    // For each heard word, the line of the lyric word it matched.
    let mut line_of: Vec<Option<usize>> = vec![None; heard.len()];
    for (k, j) in pairs.iter().enumerate() {
        if let Some(j) = *j {
            line_of[j] = Some(lyric[k].0);
        }
    }
    let used: Vec<bool> = line_of.iter().map(Option::is_some).collect();
    let mut runs: Vec<Vec<usize>> = Vec::new();
    for j in (0..heard.len()).filter(|&j| !used[j]) {
        match runs.last_mut() {
            Some(run)
                if *run.last().unwrap() + 1 == j
                    && heard[j].start - heard[j - 1].end <= p.max_gap =>
            {
                run.push(j)
            }
            _ => runs.push(vec![j]),
        }
    }
    runs.into_iter()
        .filter(|run| run.len() >= p.min_words)
        .filter(|run| {
            let before = line_of[..run[0]].iter().rev().find_map(|l| *l);
            let after = line_of[run[run.len() - 1] + 1..].iter().find_map(|l| *l);
            before.is_none() || after.is_none() || before != after
        })
        .filter(|run| run.iter().map(|&j| heard[j].p).sum::<f32>() / run.len() as f32 >= p.min_p)
        .map(|run| {
            let words: Vec<Heard> = run.iter().map(|&j| heard[j].clone()).collect();
            let start = words[0].start;
            let after = lines
                .iter()
                .enumerate()
                .filter(|(_, l)| l.hint.is_some_and(|t| t <= start))
                .map(|(i, _)| i)
                .last();
            Missing { words, after }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heard(words: &str, t0: f64, p: f32) -> Vec<Heard> {
        words
            .split_whitespace()
            .enumerate()
            .map(|(k, w)| Heard {
                text: w.into(),
                start: t0 + k as f64 * 0.4,
                end: t0 + k as f64 * 0.4 + 0.3,
                p,
            })
            .collect()
    }

    fn hinted<'a>(lines: &[(&'a str, f64)]) -> Vec<Hinted<'a>> {
        lines
            .iter()
            .map(|&(text, t)| Hinted {
                text,
                hint: Some(t),
            })
            .collect()
    }

    #[test]
    fn a_line_the_lyrics_skip_is_found_where_it_was_sung() {
        let lines = hinted(&[
            ("Your body's lightin' up the room", 72.35),
            ("There's nothing hotter than a", 78.76),
        ]);
        let mut sung = heard("Your body's lightin' up the room", 72.4, 0.99);
        sung.extend(heard("Now on a naughty girl like you.", 75.6, 0.95));
        sung.extend(heard("There's nothing hotter than a", 78.8, 0.99));
        let found = find(&lines, &sung, &MissingParams::default());
        assert_eq!(found.len(), 1, "{found:?}");
        assert_eq!(found[0].text(), "Now on a naughty girl like you");
        assert_eq!(found[0].after, Some(0));
        assert!((found[0].start() - 75.6).abs() < 1e-9);
    }

    #[test]
    fn mishearings_and_mumbles_are_not_lines() {
        let lines = hinted(&[
            ("I know there's something in the wake of your smile", 13.9),
            ("I get a notion from the look in your eyes", 19.8),
            ("I get a notion from the look in your eyes", 30.0),
        ]);
        let mut sung = heard(
            "I know there's something in the wake of your smile",
            13.9,
            0.99,
        );
        // Two words misheard: too short to be a line.
        sung.extend(heard(
            "I get emotion from the look in your eyes",
            19.8,
            0.99,
        ));
        // Five misheard, but inside the line: "look in your" heard on both sides of them.
        sung.extend(heard(
            "I get a notion from the zoo in the bus very well look in your eyes",
            30.0,
            0.99,
        ));
        // Four words, but the engine wasn't sure of them.
        sung.extend(heard("ooh la da da", 40.0, 0.4));
        assert_eq!(find(&lines, &sung, &MissingParams::default()), vec![]);
    }
}
