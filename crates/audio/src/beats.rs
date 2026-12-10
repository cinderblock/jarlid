//! Where every beat of a whole song falls.
//!
//! [`crate::TempoTracker`] says how fast a song is and where one beat sits, which is all a live
//! readout needs. Laying a grid from those two numbers across a whole song does not work: the
//! tempo is good to a fraction of a BPM, and 0.5 BPM out at 120 is 4 ms a beat, most of a
//! second by the end of a four-minute song. Live drummers drift further than that on their own.
//!
//! So this tracks the beats instead, the way Ellis does ("Beat Tracking by Dynamic Programming",
//! 2007): every moment gets a score — how strong the onset there is, plus the best score of an
//! earlier beat about one period back, less a penalty for how far that gap is from the period.
//! Following the best chain back from the end gives beats that sit on the onsets and keep to the
//! tempo between them, bending with the song where it bends.

/// How hard a gap away from the period is penalised, against an onset's (normalised) strength.
/// Ellis's value: high enough that the grid holds through bars with nothing on the beat, low
/// enough to follow a drifting tempo.
const TIGHTNESS: f64 = 100.0;

/// Half-width of the moving mean taken off the onset envelope, in seconds, as the tempo tracker
/// does: a song getting louder is not a beat.
const ADAPT_HALF_SECONDS: f64 = 0.5;

/// Beat times in seconds, from an onset envelope (`rate` values per second, as
/// [`crate::TempoTracker::history`] gives it) and the song's tempo.
pub fn track(onset: &[f32], rate: f64, bpm: f64) -> Vec<f64> {
    let n = onset.len();
    if n == 0 || !(bpm > 0.0) || !(rate > 0.0) {
        return Vec::new();
    }
    let period = rate * 60.0 / bpm;
    if period < 2.0 || (n as f64) < 2.0 * period {
        return Vec::new();
    }
    let Some(detail) = detail(onset, rate) else {
        return Vec::new();
    };

    // score[t]: the best chain of beats ending in a beat at t. back[t]: the beat before it.
    let reach_lo = (period / 2.0).round().max(1.0) as usize;
    let reach_hi = (period * 2.0).round() as usize;
    let mut score = vec![0.0f64; n];
    let mut back = vec![usize::MAX; n];
    for t in 0..n {
        let mut best = 0.0;
        let mut from = usize::MAX;
        if t >= reach_lo {
            let first = t.saturating_sub(reach_hi);
            for tau in first..=t - reach_lo {
                let gap = (t - tau) as f64 / period;
                let s = score[tau] - TIGHTNESS * gap.ln().powi(2);
                if from == usize::MAX || s > best {
                    best = s;
                    from = tau;
                }
            }
        }
        // A chain may also start here, from nothing.
        if best < 0.0 {
            best = 0.0;
            from = usize::MAX;
        }
        score[t] = detail[t] + best;
        back[t] = from;
    }

    // End on the best beat in the last period, then walk back.
    let tail = n.saturating_sub(period.ceil() as usize);
    let mut at = (tail..n)
        .max_by(|&a, &b| score[a].total_cmp(&score[b]))
        .unwrap_or(n - 1);
    let mut beats = vec![at];
    while back[at] != usize::MAX {
        at = back[at];
        beats.push(at);
    }
    beats.reverse();
    beats.into_iter().map(|i| i as f64 / rate).collect()
}

/// What rises above the local average of the onset envelope, in the envelope's own units: the
/// rise in log level (nats), summed over its bands.
fn rise(onset: &[f32], rate: f64) -> Vec<f64> {
    let n = onset.len();
    let prefix = prefix_sums(onset);
    let half = (ADAPT_HALF_SECONDS * rate) as usize;
    (0..n)
        .map(|i| {
            let lo = i.saturating_sub(half);
            let hi = (i + half + 1).min(n);
            (onset[i] as f64 - (prefix[hi] - prefix[lo]) / (hi - lo) as f64).max(0.0)
        })
        .collect()
}

/// [`rise`] scaled to unit spread, so a threshold means the same in a quiet song as a loud one.
/// `None` when nothing rises at all.
fn detail(onset: &[f32], rate: f64) -> Option<Vec<f64>> {
    let n = onset.len();
    if n == 0 {
        return None;
    }
    let mut detail = rise(onset, rate);
    let mean = detail.iter().sum::<f64>() / n as f64;
    let spread = (detail.iter().map(|d| (d - mean).powi(2)).sum::<f64>() / n as f64).sqrt();
    if spread <= f64::EPSILON {
        return None;
    }
    for d in &mut detail {
        *d /= spread;
    }
    Some(detail)
}

fn prefix_sums(onset: &[f32]) -> Vec<f64> {
    let mut prefix = vec![0.0f64; onset.len() + 1];
    for (i, &v) in onset.iter().enumerate() {
        prefix[i + 1] = prefix[i] + v as f64;
    }
    prefix
}

/// A moment in a song worth landing something on: a beat, or in a song with no steady tempo, a
/// strong hit.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cue {
    /// Seconds from the start of the song.
    pub at: f64,
    /// How hard it hits against the song's hardest hits, as an amplitude ratio, 0..1: a hit
    /// 12 dB softer is 0.25, a beat with nothing on it near 0.
    pub accent: f32,
    /// The song gets markedly busier from here: a drop, a chorus coming in.
    pub lift: bool,
}

/// How far either side of a beat its hit may land, in seconds: the tracker places beats to an
/// envelope sample, and a kick's attack spreads over a few, so its rise is summed over them.
const HIT_REACH_SECONDS: f64 = 0.02;
/// The accent that counts as full: this share of the song's hits are at or below it.
const ACCENT_FULL_QUANTILE: f64 = 0.9;
/// How long either side of a moment is compared to call it a lift, in seconds.
const LIFT_WINDOW_SECONDS: f64 = 4.0;
/// How much busier the window after a moment must be than the one before for a lift.
const LIFT_RATIO: f64 = 1.8;
/// Lifts closer than this are one change of section, not two.
const LIFT_MIN_GAP_SECONDS: f64 = 8.0;
/// Without a tempo: how far above the spread a hit must rise, and how far apart two must be.
const HIT_THRESHOLD: f64 = 2.0;
const HIT_MIN_GAP_SECONDS: f64 = 0.2;

/// The moments to land on, from an onset envelope (`rate` values per second, as
/// [`crate::TempoTracker::history`] gives it) and the song's tracked `beats` (from [`track`]).
/// With no beats, the song's strongest hits stand in for them.
pub fn cues(onset: &[f32], rate: f64, beats: &[f64]) -> Vec<Cue> {
    let n = onset.len();
    let Some(detail) = detail(onset, rate).filter(|_| rate > 0.0) else {
        return Vec::new();
    };
    let at_index = |t: f64| ((t * rate).round().max(0.0) as usize).min(n - 1);

    // Where each cue falls, and how hard it hits there.
    let rise = rise(onset, rate);
    let reach = (HIT_REACH_SECONDS * rate).round() as usize;
    let strength_at = |i: usize| {
        rise[i.saturating_sub(reach)..(i + reach + 1).min(n)]
            .iter()
            .sum::<f64>()
    };
    let moments: Vec<(f64, f64)> = if beats.is_empty() {
        let gap = (HIT_MIN_GAP_SECONDS * rate).round() as usize;
        let mut hits: Vec<(f64, f64)> = Vec::new();
        for i in 0..n {
            let d = detail[i];
            let lo = i.saturating_sub(gap);
            let hi = (i + gap + 1).min(n);
            // The first of equal peaks wins, so a flat top gives one hit.
            let peak =
                detail[lo..i].iter().all(|&e| e < d) && detail[i + 1..hi].iter().all(|&e| e <= d);
            if d >= HIT_THRESHOLD && peak {
                hits.push((i as f64 / rate, rise[i]));
            }
        }
        hits
    } else {
        beats
            .iter()
            .map(|&t| (t, strength_at(at_index(t))))
            .collect()
    };
    if moments.is_empty() {
        return Vec::new();
    }

    let mut sorted: Vec<f64> = moments.iter().map(|m| m.1).collect();
    sorted.sort_by(f64::total_cmp);
    let full = sorted[((sorted.len() - 1) as f64 * ACCENT_FULL_QUANTILE).round() as usize];

    // How busy the song is before and after each moment, against the song as a whole.
    let prefix = prefix_sums(onset);
    let window = (LIFT_WINDOW_SECONDS * rate).round() as usize;
    let busy = |lo: usize, hi: usize| (prefix[hi] - prefix[lo]) / (hi - lo).max(1) as f64;
    let overall = busy(0, n);
    let ratio: Vec<f64> = moments
        .iter()
        .map(|&(t, _)| {
            let i = at_index(t);
            if i < window || i + window > n {
                return 0.0;
            }
            let after = busy(i, i + window);
            if after < overall {
                return 0.0;
            }
            after / busy(i - window, i).max(overall * 0.05)
        })
        .collect();
    let mut last_lift = f64::NEG_INFINITY;
    moments
        .iter()
        .enumerate()
        .map(|(k, &(at, strength))| {
            // The biggest change within the gap either side is the one moment the section turns.
            let strongest = moments
                .iter()
                .zip(&ratio)
                .filter(|((t, _), _)| (t - at).abs() < LIFT_MIN_GAP_SECONDS)
                .all(|((t, _), &r)| r < ratio[k] || (r == ratio[k] && *t >= at));
            let lift =
                ratio[k] >= LIFT_RATIO && strongest && at - last_lift >= LIFT_MIN_GAP_SECONDS;
            if lift {
                last_lift = at;
            }
            Cue {
                at,
                // The envelope is the rise in log level summed over the tracker's bands, so a
                // difference in it, per band, is a log amplitude ratio.
                accent: ((strength - full) / crate::tempo::BANDS as f64)
                    .min(0.0)
                    .exp() as f32,
                lift,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::TempoTracker;

    const RATE: u32 = 16_000;

    /// A click (a short burst of noise) at each of `times`, `seconds` long, mono.
    fn clicks(times: &[f64], seconds: f64) -> Vec<i16> {
        let mut pcm = vec![0i16; (seconds * RATE as f64) as usize];
        let mut seed = 0x1234_5678u32;
        for &t in times {
            let at = (t * RATE as f64) as usize;
            for s in pcm.iter_mut().skip(at).take(RATE as usize / 50) {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                *s = ((seed >> 16) as i16) / 2;
            }
        }
        pcm
    }

    fn beats_of(pcm: &[i16]) -> (f32, Vec<f64>) {
        let mut tracker = TempoTracker::new(RATE, 1).keep_history();
        tracker.push(pcm);
        let bpm = tracker.tempo().expect("a tempo").bpm;
        (
            bpm,
            track(tracker.history(), tracker.envelope_rate(), bpm as f64),
        )
    }

    /// How far the nearest found beat is from each true one, worst case, over the middle of the
    /// song (the first and last beats can fall either side of the ends).
    fn worst_miss(truth: &[f64], found: &[f64]) -> f64 {
        truth[2..truth.len() - 2]
            .iter()
            .map(|t| {
                found
                    .iter()
                    .map(|f| (f - t).abs())
                    .fold(f64::INFINITY, f64::min)
            })
            .fold(0.0, f64::max)
    }

    #[test]
    fn a_steady_pulse_is_found_beat_for_beat() {
        let truth: Vec<f64> = (0..120).map(|k| 0.37 + k as f64 * 0.5).collect();
        let (bpm, found) = beats_of(&clicks(&truth, 61.0));
        assert!((bpm - 120.0).abs() < 1.0, "{bpm}");
        let miss = worst_miss(&truth, &found);
        assert!(miss < 0.015, "worst miss {miss:.3} s");
        // One found beat per true beat, give or take the ends.
        assert!(
            (found.len() as i64 - truth.len() as i64).abs() <= 2,
            "{}",
            found.len()
        );
    }

    /// A band speeding up from 116 to 124 BPM over two minutes. A grid laid from one tempo and
    /// phase would be most of a beat out by the end; tracked beats stay on the clicks.
    #[test]
    fn a_drifting_tempo_is_followed() {
        let mut truth = vec![0.2];
        while *truth.last().unwrap() < 118.0 {
            let t = *truth.last().unwrap();
            let bpm = 116.0 + 8.0 * t / 120.0;
            truth.push(t + 60.0 / bpm);
        }
        let (_, found) = beats_of(&clicks(&truth, 120.0));
        let miss = worst_miss(&truth, &found);
        assert!(miss < 0.02, "worst miss {miss:.3} s");
    }

    /// Bars with nothing on the beat (a break) keep the grid going at the tempo.
    #[test]
    fn a_gap_in_the_drums_keeps_the_grid() {
        let all: Vec<f64> = (0..100).map(|k| 0.1 + k as f64 * 0.6).collect();
        let played: Vec<f64> = all
            .iter()
            .copied()
            .filter(|t| !(25.0..31.0).contains(t))
            .collect();
        let (_, found) = beats_of(&clicks(&played, 60.5));
        let in_gap: Vec<_> = found.iter().filter(|t| (25.0..31.0).contains(*t)).collect();
        assert!((9..=11).contains(&in_gap.len()), "{in_gap:?}");
        let miss = worst_miss(&all, &found);
        assert!(miss < 0.03, "worst miss {miss:.3} s");
    }

    /// A click: when, and how loud (0..1 of the usual click).
    type Hit<'a> = &'a (f64, f32);

    /// Clicks at `times`, each at its own loudness (0..1 of the usual click).
    fn clicks_at(hits: &[(f64, f32)], seconds: f64) -> Vec<i16> {
        let mut pcm = vec![0i16; (seconds * RATE as f64) as usize];
        let mut seed = 0x1234_5678u32;
        for &(t, gain) in hits {
            let at = (t * RATE as f64) as usize;
            for s in pcm.iter_mut().skip(at).take(RATE as usize / 50) {
                seed ^= seed << 13;
                seed ^= seed >> 17;
                seed ^= seed << 5;
                *s = (((seed >> 16) as i16) as f32 * 0.5 * gain) as i16;
            }
        }
        pcm
    }

    fn cues_of(pcm: &[i16]) -> Vec<Cue> {
        let mut tracker = TempoTracker::new(RATE, 1).keep_history();
        tracker.push(pcm);
        let beats = tracker.tempo().map_or_else(Vec::new, |t| {
            track(tracker.history(), tracker.envelope_rate(), t.bpm as f64)
        });
        cues(tracker.history(), tracker.envelope_rate(), &beats)
    }

    /// Every fourth beat loud, the rest soft: the loud ones carry the accent.
    #[test]
    fn the_downbeats_carry_the_accent() {
        let hits: Vec<(f64, f32)> = (0..120)
            .map(|k| (0.3 + k as f64 * 0.5, if k % 4 == 0 { 1.0 } else { 0.25 }))
            .collect();
        let found = cues_of(&clicks_at(&hits, 61.0));
        let accent_near = |t: f64| {
            found
                .iter()
                .min_by(|a, b| (a.at - t).abs().total_cmp(&(b.at - t).abs()))
                .unwrap()
                .accent
        };
        let (loud, soft): (Vec<Hit>, Vec<Hit>) = hits[4..116].iter().partition(|h| h.1 == 1.0);
        let loud_min = loud.iter().map(|h| accent_near(h.0)).fold(1.0, f32::min);
        let soft_max = soft.iter().map(|h| accent_near(h.0)).fold(0.0, f32::max);
        assert!(loud_min > 0.75, "loud {loud_min}");
        assert!(soft_max < 0.4, "soft {soft_max} against loud {loud_min}");
    }

    /// Half a minute of a kick on every other beat, then every beat with eighths between: one
    /// lift, where the busier part comes in.
    #[test]
    fn a_busier_section_is_one_lift() {
        let mut hits: Vec<(f64, f32)> = (0..30).map(|k| (0.2 + k as f64 * 1.0, 1.0)).collect();
        hits.extend((0..120).map(|k| (30.2 + k as f64 * 0.25, if k % 2 == 0 { 1.0 } else { 0.6 })));
        let found = cues_of(&clicks_at(&hits, 61.0));
        let lifts: Vec<f64> = found.iter().filter(|c| c.lift).map(|c| c.at).collect();
        assert_eq!(lifts.len(), 1, "{lifts:?}");
        assert!((lifts[0] - 30.2).abs() < 0.6, "{lifts:?}");
    }

    /// No steady tempo: the hits themselves are the cues.
    #[test]
    fn without_a_tempo_the_hits_are_the_cues() {
        let truth = [1.1, 2.9, 3.4, 7.8, 9.05, 13.3];
        let hits: Vec<(f64, f32)> = truth.iter().map(|&t| (t, 1.0)).collect();
        let pcm = clicks_at(&hits, 15.0);
        let mut tracker = TempoTracker::new(RATE, 1).keep_history();
        tracker.push(&pcm);
        let found = cues(tracker.history(), tracker.envelope_rate(), &[]);
        assert_eq!(found.len(), truth.len(), "{found:?}");
        for (c, t) in found.iter().zip(truth) {
            assert!((c.at - t).abs() < 0.03, "{c:?} against {t}");
        }
    }

    #[test]
    fn nothing_to_track_gives_no_beats() {
        assert!(cues(&[], 200.0, &[]).is_empty());
        assert!(cues(&[0.0; 4000], 200.0, &[1.0, 2.0]).is_empty());
        assert!(track(&[], 200.0, 120.0).is_empty());
        assert!(track(&[0.0; 4000], 200.0, 120.0).is_empty());
        assert!(track(&[1.0; 4000], 200.0, 0.0).is_empty());
    }
}
