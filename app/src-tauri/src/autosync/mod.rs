//! Auto-synced lyrics: when LRCLIB has a song's words but no timings, work the timings out here.
//!
//! A speech model (Parakeet, in a separately downloaded sidecar) hears the song; the `autosync`
//! crate lines the known words up with what it heard. Nothing is published anywhere: the result
//! is kept on this machine and shown as "auto-synced", and the listener can review it in the
//! timing editor and publish it to LRCLIB from there. See `plans/auto-synced-lyrics.md`.
//!
//! **Drafts.** When LRCLIB has no words at all, what the model heard *is* the lyrics: a draft,
//! shown as one, for the listener to review line by line before it can be published. See
//! `plans/draft-lyrics.md`.
//!
//! **When.** The engine downloads the next song whole while the current one plays (into the song
//! cache, or a transient one when that is off) and says so with `NextDownloaded`. That is the
//! moment to analyse it: the bytes it reads are the bytes that will play, and a typical song
//! leaves three or four minutes to finish before it starts. A song that starts with nothing
//! prepared — the first of a session, or after a skip — is analysed from the playhead onwards
//! instead, and lines appear as each window is heard.

mod component;
pub mod retime;
mod sidecar;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

pub use component::Status;
use sidecar::{JobEvent, Sidecar};

/// Coverage below which a result is not shown as synced. Measured on the 56-track corpus: tracks
/// under it are where the model barely heard the vocals, and their timings are mostly guesses.
const GATE: f64 = 0.6;

/// How long an idle sidecar keeps its model loaded before it is stopped to free the memory.
const IDLE: Duration = Duration::from_secs(90);

/// Don't start on a song that is about to end: its lines would arrive after it had.
const TOO_LATE: Duration = Duration::from_secs(20);

/// Managed state.
#[derive(Default)]
pub struct AutoSyncCtl {
    sidecar: tokio::sync::Mutex<Option<Arc<Sidecar>>>,
    /// Jobs running or queued, by Pandora track id.
    jobs: Mutex<HashMap<String, ()>>,
    installing: AtomicBool,
    stop_install: Arc<AtomicBool>,
    /// The download's progress, or why it failed, while there is one to report.
    status: Mutex<Option<Status>>,
    last_used: Mutex<Option<Instant>>,
    /// The same three for the aligner's download.
    aligner_installing: AtomicBool,
    stop_aligner: Arc<AtomicBool>,
    aligner_status: Mutex<Option<Status>>,
}

/// Start-up: clear what an earlier run left mid-job, and start the idle reaper.
pub fn init(app: &AppHandle) {
    if let Some(dir) = work_dir(app) {
        let _ = std::fs::remove_dir_all(&dir);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            let ctl = app.state::<AutoSyncCtl>();
            let idle = ctl.jobs.lock().unwrap().is_empty()
                && ctl
                    .last_used
                    .lock()
                    .unwrap()
                    .is_none_or(|t| t.elapsed() > IDLE);
            if idle {
                if let Some(s) = ctl.sidecar.lock().await.take() {
                    eprintln!("[autosync] idle; stopping the speech engine");
                    drop(s);
                }
            }
        }
    });
}

/// The setting changed: start or stop accordingly.
pub fn apply(app: &AppHandle, setting: &crate::settings::AutoSync) {
    let ctl = app.state::<AutoSyncCtl>();
    apply_aligner(app, setting);
    if !setting.enabled {
        ctl.stop_install.store(true, Ordering::Relaxed);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            app.state::<AutoSyncCtl>().sidecar.lock().await.take();
        });
        return;
    }
    if component::available() && component::installed(app).is_none() {
        start_install(app);
        return;
    }
    // A changed GPU choice applies from the sidecar's next start, so an idle one can go now.
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let ctl = app.state::<AutoSyncCtl>();
        if ctl.jobs.lock().unwrap().is_empty() {
            ctl.sidecar.lock().await.take();
        }
        kick(&app);
    });
}

/// Whether the engine should fetch the next song whole for us: auto-sync is on and installed.
pub fn wants_next_file(app: &AppHandle, setting: &crate::settings::AutoSync) -> bool {
    setting.enabled && component::installed(app).is_some()
}

/// Stored timings for a track, if they were made from exactly this plain text and passed the
/// quality gate. Called by `lyrics::fetch_lyrics`.
pub fn stored_lrc(app: &AppHandle, key: &str, plain: &str) -> Option<String> {
    current(app, key, plain)?.lrc
}

/// What a stored result was made from, so a flag on auto-synced lyrics can keep it after the
/// cache is gone: with the plain words, it is enough to re-run the aligner on the song without
/// hearing it again.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub engine: String,
    pub aligner: u32,
    pub coverage: f64,
    /// `(text, start, end)`, as [`Stored::heard`].
    pub heard: Vec<(String, f64, f64)>,
}

/// The stored result's evidence for exactly these words, as it is on disk. Never re-times: the
/// flag is about the timings that were shown, and those came from the stored aligner.
pub fn evidence(app: &AppHandle, key: &str, plain: &str) -> Option<Evidence> {
    let s = stored(app, key, plain)?;
    Some(Evidence {
        engine: s.engine,
        aligner: s.aligner,
        coverage: s.coverage,
        heard: s.heard,
    })
}

/// A song started playing.
pub fn on_track_started(app: &AppHandle, track: &pandora::Track) {
    let app = app.clone();
    let track = track.clone();
    tauri::async_runtime::spawn(async move {
        cancel_stale(&app, &track.pandora_id).await;
        ensure(app, track, Source::Playing).await;
    });
}

/// The next song is on disk in full.
pub fn on_next_downloaded(app: &AppHandle, track: pandora::Track, path: PathBuf) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        ensure(app, track, Source::File(path)).await;
    });
}

enum Source {
    /// The song playing now: from its cached file if it has one, else from its stream.
    Playing,
    /// A complete file on disk.
    File(PathBuf),
}

/// Look at the playing and next songs, e.g. right after the engine was installed or turned on.
fn kick(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(engine) = app.state::<crate::native::NativeEngine>().try_engine() else {
            return;
        };
        if let Some(track) = engine.now_playing().await {
            ensure(app.clone(), track, Source::Playing).await;
        }
        if let Some(track) = engine.upcoming().await {
            if let Some(path) = engine.cached_file(&track.pandora_id) {
                ensure(app, track, Source::File(path)).await;
            }
        }
    });
}

/// Cancel jobs for songs that are neither playing nor next: a skip made them moot.
async fn cancel_stale(app: &AppHandle, playing: &str) {
    let ctl = app.state::<AutoSyncCtl>();
    let next = match app.state::<crate::native::NativeEngine>().try_engine() {
        Some(engine) => engine.upcoming().await.map(|t| t.pandora_id),
        None => None,
    };
    let stale: Vec<String> = ctl
        .jobs
        .lock()
        .unwrap()
        .keys()
        .filter(|id| id.as_str() != playing && Some(id.as_str()) != next.as_deref())
        .cloned()
        .collect();
    if stale.is_empty() {
        return;
    }
    let sidecar = ctl.sidecar.lock().await.clone();
    if let Some(s) = sidecar {
        for id in stale {
            s.cancel(&id);
        }
    }
}

/// Make sure `track` gets timings if it needs them and can have them.
async fn ensure(app: AppHandle, track: pandora::Track, source: Source) {
    let setting = crate::settings::get(&app).auto_sync;
    if !setting.enabled || track.pandora_id.is_empty() {
        return;
    }
    let Some(installed) = component::installed(&app) else {
        return;
    };
    {
        let ctl = app.state::<AutoSyncCtl>();
        let mut jobs = ctl.jobs.lock().unwrap();
        if jobs.contains_key(&track.pandora_id) {
            return;
        }
        jobs.insert(track.pandora_id.clone(), ());
    }
    let result = run(&app, &installed, &track, source, &setting).await;
    let ctl = app.state::<AutoSyncCtl>();
    ctl.jobs.lock().unwrap().remove(&track.pandora_id);
    *ctl.last_used.lock().unwrap() = Some(Instant::now());
    if let Err(e) = result {
        eprintln!(
            "[autosync] {} — {}: {e}",
            track.artist_name, track.song_title
        );
        emit_lines(&app, &track, Shown::default(), 0, 0, true, false);
    }
}

/// What a job is for.
enum Job {
    /// Time these words (LRCLIB's plain lyrics).
    Align(String),
    /// LRCLIB has no words: write them.
    Draft,
    /// Timed before, from these words, but a block the lyrics repeat was missed and the music was
    /// never checked for it. Only the audio is needed, not the engine (see `autosync::repeat`).
    Repeats(String, Stored),
    /// The lines are timed (LRCLIB's, or the listener's edit) but not their words: hear the song
    /// and keep what was heard, for `word_timing` to place the words by. With the aligner on,
    /// refine those words too, from the same audio.
    Words,
    /// Heard before (or placeable without hearing), but not yet refined by the aligner for these
    /// lines: just the aligner, no hearing.
    Refine,
}

async fn run(
    app: &AppHandle,
    installed: &component::Installed,
    track: &pandora::Track,
    source: Source,
    setting: &crate::settings::AutoSync,
) -> Result<(), String> {
    let key = crate::lyrics::key_for(
        &track.artist_name,
        &track.song_title,
        Some(&track.album_title),
    );
    let duration = track.track_length as f64;
    let lyrics = crate::lyrics::lookup(
        app,
        track.artist_name.clone(),
        track.song_title.clone(),
        Some(track.album_title.clone()),
        (duration > 0.0).then_some(duration),
        None,
    )
    .await?;
    // Only words without timings, or no words at all: real timings, and the listener's own
    // edits, always win. Their words are placed inside them, once the song has been heard.
    // The aligner, when it is wanted and here.
    let aligner = setting
        .aligner
        .then(|| component::aligner_installed(app))
        .flatten();
    let job = if lyrics.overridden || lyrics.synced.is_some() {
        // Heard once whatever the lines carry: the heard words place words the lyrics don't
        // time, and show where the lyrics leave a line out or were timed to another cut.
        if heard(app, &key).is_none() {
            Job::Words
        } else if aligner.is_some() && wants_refining(app, &key, &lyrics) {
            Job::Refine
        } else {
            return Ok(());
        }
    } else {
        match lyrics.plain.clone() {
            Some(plain) => match current(app, &key, &plain) {
                // Done before for these words — or tried, and failed the gate. Not again until
                // they change, or the aligner does and the song has to be heard again to re-time
                // it.
                Some(s) if s.repeats_checked || !misses_repeats(&plain, &s) => return Ok(()),
                // Results from before missed repeats were looked for: just the music to check.
                Some(s) => Job::Repeats(plain, s),
                None => Job::Align(plain),
            },
            // Drafted before, or found to have nothing worth drafting.
            None if !setting.drafts || current_draft(app, &key).is_some() => return Ok(()),
            None => Job::Draft,
        }
    };

    let engine = app.state::<crate::native::NativeEngine>().try_engine();
    let (src, from) = match source {
        Source::File(path) => (path.to_string_lossy().into_owned(), 0.0),
        Source::Playing => {
            let position = engine.as_ref().map(|e| e.position()).unwrap_or_default();
            if duration > 0.0 && duration - position.as_secs_f64() < TOO_LATE.as_secs_f64() {
                return Ok(());
            }
            let src = engine
                .as_ref()
                .and_then(|e| e.cached_file(&track.pandora_id))
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| track.audio_url.clone());
            (src, position.as_secs_f64())
        }
    };
    eprintln!(
        "[autosync] {} — {}: {} from {from:.0}s",
        track.artist_name,
        track.song_title,
        match job {
            Job::Align(_) => "syncing",
            Job::Draft => "drafting",
            Job::Repeats(..) => "looking for missed repeats",
            Job::Words => "timing words",
            Job::Refine => "sharpening word timings",
        }
    );

    let dir = work_dir(app).ok_or("no cache directory")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let wav = dir.join(format!("{}.wav", file_stem(&track.pandora_id)));
    // The engine reads a WAV; finding missed repeats reads the music's features. A draft has no
    // lyrics to repeat, and a repeats check doesn't run the engine.
    let (wants_wav, wants_features) = (
        !matches!(job, Job::Repeats(..)),
        matches!(job, Job::Align(_) | Job::Repeats(..)),
    );
    let features = {
        let wav = wav.clone();
        tokio::task::spawn_blocking(move || -> Result<_, String> {
            let pcm = decode_16k(&src)?;
            if wants_wav {
                write_wav(&pcm, &wav)?;
            }
            Ok(wants_features.then(|| features_of(&pcm)))
        })
        .await
        .map_err(|e| e.to_string())??
    };

    let job = match job {
        Job::Repeats(plain, mut s) => {
            let heard = heard_of(&s);
            let duration = if s.duration > 0.0 {
                s.duration
            } else {
                duration
            };
            let (lrc, coverage, repeats) =
                time(&plain, &heard, duration, Repeats::Find(features.as_ref()));
            eprintln!(
                "[autosync] {} — {}: {} missed repeat(s) found in the music; {:.0}% of words placed{}",
                track.artist_name,
                track.song_title,
                repeats.len(),
                coverage * 100.0,
                if lrc.is_some() { "" } else { "; below the gate, not shown" }
            );
            let ok = lrc.is_some();
            s.lrc = lrc.clone();
            s.coverage = coverage;
            s.repeats = stored_repeats(&repeats);
            s.repeats_checked = true;
            store(app, &key, &s);
            emit_lines(app, track, Shown { lrc, doubt: None }, 0, 0, true, ok);
            return Ok(());
        }
        other => other,
    };

    let gpu = setting.gpu;
    if let (Job::Refine, Some(aligner)) = (&job, &aligner) {
        let result = refine_words(app, installed, aligner, track, &key, &lyrics, &wav, gpu).await;
        let _ = std::fs::remove_file(&wav);
        return result;
    }
    let result = match &job {
        Job::Align(plain) => {
            let lines: Vec<&str> = plain.lines().collect();
            let shown = |heard: &[autosync::Heard], done: usize, of: usize| {
                let aligned = autosync::align::align(&lines, heard);
                // Partway through, only part of the song has been heard, so judge coverage
                // against that part. Below it, show progress but not timings that are guesses.
                let heard_share = done as f64 / of.max(1) as f64;
                let lrc = (aligned.coverage() >= GATE * heard_share)
                    .then(|| lrc_of(&aligned, &lines, duration))
                    .flatten();
                Shown { lrc, doubt: None }
            };
            hear(app, installed, track, &wav, from, gpu, shown).await
        }
        // The draft so far is shown as it grows; while there isn't one yet, nothing is.
        Job::Draft => {
            let shown = |heard: &[autosync::Heard], _: usize, _: usize| {
                draft_of(heard).map(Shown::from).unwrap_or_default()
            };
            hear(app, installed, track, &wav, from, gpu, shown).await
        }
        // The lines are already shown, timed; nothing to show until the words are placed.
        Job::Words => {
            let shown = |_: &[autosync::Heard], _: usize, _: usize| Shown::default();
            hear(app, installed, track, &wav, from, gpu, shown).await
        }
        Job::Repeats(..) | Job::Refine => unreachable!("handled before the engine runs"),
    };
    // Words heard for word timings: with the aligner on, refine them while the audio is here.
    if let (Job::Words, Ok(Some(heard)), Some(aligner)) = (&job, &result, &aligner) {
        store_words_heard(app, installed, track, &key, heard);
        let refined = refine_words(app, installed, aligner, track, &key, &lyrics, &wav, gpu).await;
        let _ = std::fs::remove_file(&wav);
        return refined;
    }
    let _ = std::fs::remove_file(&wav);
    let Some(heard) = result? else {
        // Cancelled: a skip made it moot. Nothing stored, so it is tried again if it comes back.
        return Ok(());
    };

    let plain = match job {
        Job::Align(plain) => plain,
        Job::Draft => {
            finish_draft(app, installed, track, &key, &heard, duration);
            return Ok(());
        }
        Job::Words => {
            store_words_heard(app, installed, track, &key, &heard);
            return Ok(());
        }
        Job::Repeats(..) | Job::Refine => unreachable!("handled before the engine runs"),
    };
    let (lrc, coverage, repeats) = time(&plain, &heard, duration, Repeats::Find(features.as_ref()));
    let ok = lrc.is_some();
    eprintln!(
        "[autosync] {} — {}: {:.0}% of words heard{}",
        track.artist_name,
        track.song_title,
        coverage * 100.0,
        if ok {
            ""
        } else {
            "; below the gate, not shown"
        }
    );
    store(
        app,
        &key,
        &Stored {
            plain_hash: fnv(&plain),
            lrc: lrc.clone(),
            coverage,
            engine: installed.manifest.version.clone(),
            created: unix_now(),
            aligner: autosync::align::VERSION,
            heard: heard
                .iter()
                .map(|w| (w.text.clone(), w.start, w.end))
                .collect(),
            duration,
            repeats: stored_repeats(&repeats),
            repeats_checked: true,
        },
    );
    emit_lines(app, track, Shown { lrc, doubt: None }, 0, 0, true, ok);
    Ok(())
}

/// Store a finished draft, or why there isn't one, and tell the pane.
fn finish_draft(
    app: &AppHandle,
    installed: &component::Installed,
    track: &pandora::Track,
    key: &str,
    heard: &[autosync::Heard],
    duration: f64,
) {
    let drafted = draft_of(heard);
    eprintln!(
        "[autosync] {} — {}: {}",
        track.artist_name,
        track.song_title,
        match &drafted {
            Ok(d) => format!("drafted {} lines", d.doubt.len()),
            Err(why) => format!("no draft ({why})"),
        }
    );
    let mut stored = StoredDraft {
        lrc: None,
        doubt: Vec::new(),
        timing: Vec::new(),
        none: None,
        engine: installed.manifest.version.clone(),
        created: unix_now(),
        drafter: autosync::draft::VERSION,
        heard: heard
            .iter()
            .map(|w| (w.text.clone(), w.start, w.end, w.p))
            .collect(),
        duration,
    };
    stored.set(drafted.clone());
    store_draft(app, key, &stored);
    let ok = drafted.is_ok();
    let shown = drafted.map(Shown::from).unwrap_or_default();
    emit_lines(app, track, shown, 0, 0, true, ok);
}

/// A draft, as the pane and editor get it.
#[derive(Clone)]
pub struct Draft {
    pub lrc: String,
    /// Per line of `lrc`, the positions of the words the engine was unsure of.
    pub doubt: Vec<Vec<usize>>,
    /// The same lines with each word's start: the engine heard every word, so a draft comes
    /// word-timed. A line whose words don't survive into its text one for one has none.
    pub timing: Vec<crate::lyricsfile::TimedLine>,
}

impl From<Draft> for Shown {
    fn from(d: Draft) -> Self {
        Shown {
            lrc: Some(d.lrc),
            doubt: Some(d.doubt),
        }
    }
}

/// The draft of what was heard, or why there is none: `noSinging` or `unclear`, the names the
/// pane knows.
fn draft_of(heard: &[autosync::Heard]) -> Result<Draft, &'static str> {
    use autosync::draft::{self, NoDraft};
    let params = draft::Params::default();
    let lines = draft::draft_with(heard, &params).map_err(|why| match why {
        NoDraft::NoSinging { .. } => "noSinging",
        NoDraft::Unclear { .. } => "unclear",
    })?;
    Ok(Draft {
        // Without the final newline, which the editor would show as an empty last line.
        lrc: autosync::lrc::format(&draft::to_lrc(&lines))
            .trim_end()
            .to_string(),
        doubt: lines.iter().map(|l| l.doubtful(&params)).collect(),
        timing: timing_of(&lines, params.lead),
    })
}

/// Draft lines with their words' starts. Each word starts `lead` ahead of where the engine
/// heard it, as the line does, kept in order; the first word is the line's own start.
fn timing_of(lines: &[autosync::draft::Line], lead: f64) -> Vec<crate::lyricsfile::TimedLine> {
    use crate::lyricsfile::{TimedLine, TimedWord};
    lines
        .iter()
        .map(|l| {
            let text = l.text();
            let shown: Vec<&str> = text.split_whitespace().collect();
            let mut words = Vec::new();
            if !shown.is_empty() && shown.len() == l.words.len() {
                let mut prev = l.t;
                for (k, (w, heard)) in shown.iter().zip(&l.words).enumerate() {
                    let start = if k == 0 {
                        l.t
                    } else {
                        (heard.start - lead).max(prev + 0.01)
                    };
                    prev = start;
                    words.push(TimedWord {
                        text: w.to_string(),
                        start,
                        end: None,
                    });
                }
            }
            TimedLine {
                text,
                start: l.t,
                end: None,
                words,
            }
        })
        .collect()
}

/// Run the job, showing what `shown` makes of the words so far after every window. Everything
/// heard, in order, or `None` if it was cancelled.
async fn hear(
    app: &AppHandle,
    installed: &component::Installed,
    track: &pandora::Track,
    wav: &Path,
    from: f64,
    gpu: bool,
    shown: impl Fn(&[autosync::Heard], usize, usize) -> Shown,
) -> Result<Option<Vec<autosync::Heard>>, String> {
    let sidecar = sidecar(app, installed, gpu).await?;
    let mut rx = sidecar.transcribe(&track.pandora_id, wav, from)?;
    let mut heard = Vec::new();
    loop {
        match rx.recv().await {
            Some(JobEvent::Words { done, of, words }) => {
                heard.extend(words);
                heard.sort_by(|a: &autosync::Heard, b| a.start.total_cmp(&b.start));
                emit_lines(app, track, shown(&heard, done, of), done, of, false, true);
            }
            Some(JobEvent::Done) => break,
            Some(JobEvent::Cancelled) => return Ok(None),
            Some(JobEvent::Error(e)) => return Err(e),
            Some(JobEvent::Emission { .. }) => {}
            None => return Err("the speech engine went away".into()),
        }
    }
    Ok(Some(heard))
}

/// Where missed repeats come from when timing: the music, or a result that already found them.
enum Repeats<'a> {
    Find(Option<&'a autosync::repeat::Features>),
    Known(&'a [autosync::repeat::Repeat]),
}

/// The timings for `plain` from `heard`, or `None` below the quality gate; the share of the lyric
/// words placed by what was heard or by the music; and the missed repeats the music placed.
fn time(
    plain: &str,
    heard: &[autosync::Heard],
    duration: f64,
    repeats: Repeats,
) -> (Option<String>, f64, Vec<autosync::repeat::Repeat>) {
    let lines: Vec<&str> = plain.lines().collect();
    let mut aligned = autosync::align::align(&lines, heard);
    let found = match repeats {
        Repeats::Find(Some(f)) => autosync::repeat::find(&lines, &aligned, f, duration),
        Repeats::Find(None) => Vec::new(),
        Repeats::Known(r) => r.to_vec(),
    };
    aligned.anchor_repeats(&found);
    let lrc = (aligned.coverage() >= GATE)
        .then(|| lrc_of(&aligned, &lines, duration))
        .flatten();
    (lrc, aligned.coverage(), found)
}

/// Whether a stored result's lyrics repeat a block it missed: then the music is worth checking.
fn misses_repeats(plain: &str, s: &Stored) -> bool {
    let lines: Vec<&str> = plain.lines().collect();
    let aligned = autosync::align::align(&lines, &heard_of(s));
    !autosync::repeat::candidates(&lines, &aligned).is_empty()
}

fn features_of(pcm: &[u8]) -> autosync::repeat::Features {
    let samples: Vec<i16> = pcm
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]))
        .collect();
    autosync::repeat::Features::from_pcm16(&samples, 16_000)
}

fn stored_repeats(r: &[autosync::repeat::Repeat]) -> Vec<(usize, usize, usize, f64)> {
    r.iter()
        .map(|r| (r.reference, r.copy, r.len, r.offset))
        .collect()
}

fn lrc_of(aligned: &autosync::align::Alignment, lines: &[&str], duration: f64) -> Option<String> {
    let timed = aligned.timed(lines, if duration > 0.0 { duration } else { f64::MAX });
    (!timed.is_empty()).then(|| autosync::lrc::format(&timed))
}

/// The running sidecar, starting one if needed.
async fn sidecar(
    app: &AppHandle,
    installed: &component::Installed,
    gpu: bool,
) -> Result<Arc<Sidecar>, String> {
    let ctl = app.state::<AutoSyncCtl>();
    // Held across the start, so two jobs arriving together share one process.
    let mut slot = ctl.sidecar.lock().await;
    if let Some(s) = slot.as_ref().filter(|s| s.alive()) {
        return Ok(s.clone());
    }
    let installed = installed.clone();
    let started = tokio::task::spawn_blocking(move || Sidecar::start(&installed, gpu, threads()))
        .await
        .map_err(|e| e.to_string())??;
    let started = Arc::new(started);
    *slot = Some(started.clone());
    Ok(started)
}

/// One thread for the forced aligner. It runs on every new song, so it is the sidecar's steady
/// load while music plays, and spreading it wider only adds waste: on a 3-minute song (i7-10710U,
/// 2026-11-16, `plans/autosync-cpu.md`) 1 thread took 96–98 CPU-s in ~110 s, while 3 took 114 s
/// on a quiet machine and 186 s on a busy one, ONNX Runtime's pool threads spinning while they
/// wait on each other. One thread has no pool to spin, holds a single core at most, and still
/// finishes a song well before the one playing ends.
pub(crate) const ALIGNER_THREADS: u32 = 1;

/// A quarter of the logical processors, between 1 and 4: enough to stay well ahead of playback
/// (3 threads ran 3.5x realtime on a 15 W laptop chip) without crowding everything else.
fn threads() -> u32 {
    let n = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    (n / 4).clamp(1, 4) as u32
}

/// What the lyrics pane is sent. `lrc` is the whole song's timings so far (every line has one),
/// or `None` while there is nothing worth showing. `doubt` is set for a draft: the words of each
/// line the engine was unsure of.
#[derive(Default)]
struct Shown {
    lrc: Option<String>,
    doubt: Option<Vec<Vec<usize>>>,
}

/// Tell the lyrics pane. `last` marks the end, with `ok` saying whether the result passed the
/// gate (or, for a draft, whether there is one).
fn emit_lines(
    app: &AppHandle,
    track: &pandora::Track,
    shown: Shown,
    done: usize,
    of: usize,
    last: bool,
    ok: bool,
) {
    let _ = app.emit(
        "autosync://lines",
        json!({
            "title": track.song_title,
            "artist": track.artist_name,
            "lrc": shown.lrc,
            "draft": shown.doubt.is_some(),
            "doubt": shown.doubt,
            "done": done,
            "of": of,
            "final": last,
            "ok": ok,
        }),
    );
}

// ---- the speech engine download ----------------------------------------------------------

fn start_install(app: &AppHandle) {
    let ctl = app.state::<AutoSyncCtl>();
    if ctl.installing.swap(true, Ordering::SeqCst) {
        return;
    }
    ctl.stop_install.store(false, Ordering::Relaxed);
    let stop = ctl.stop_install.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let progress_app = app.clone();
        let result = component::install(&app, &stop, |done, total| {
            let status = Status::Downloading { done, total };
            *progress_app.state::<AutoSyncCtl>().status.lock().unwrap() = Some(status.clone());
            if last_emit.elapsed() > Duration::from_millis(250) || done == total {
                last_emit = Instant::now();
                component::emit(&progress_app, &status);
            }
        })
        .await;
        let ctl = app.state::<AutoSyncCtl>();
        ctl.installing.store(false, Ordering::SeqCst);
        let status = match result {
            Ok(_) => {
                *ctl.status.lock().unwrap() = None;
                // The engine can now fetch the next song whole for analysis.
                crate::native::apply_audio_cache(&app, &crate::settings::get(&app));
                // Sharper word timing waits on the engine's manifest to know what to fetch.
                apply_aligner(&app, &crate::settings::get(&app).auto_sync);
                kick(&app);
                component::status(&app)
            }
            Err(_) if stop.load(Ordering::Relaxed) => {
                *ctl.status.lock().unwrap() = None;
                component::status(&app)
            }
            Err(message) => {
                eprintln!("[autosync] download failed: {message}");
                let failed = Status::Failed { message };
                *ctl.status.lock().unwrap() = Some(failed.clone());
                failed
            }
        };
        component::emit(&app, &status);
    });
}

fn current_status(app: &AppHandle) -> Status {
    app.state::<AutoSyncCtl>()
        .status
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| component::status(app))
}

#[tauri::command]
pub fn autosync_status(app: AppHandle) -> Status {
    current_status(&app)
}

/// Download (or resume, or retry) the speech engine.
#[tauri::command]
pub fn autosync_install(app: AppHandle) -> Status {
    if component::available() && component::installed(&app).is_none() {
        start_install(&app);
    }
    current_status(&app)
}

/// Delete the speech engine and everything it made, freeing the disk.
#[tauri::command]
pub async fn autosync_remove(app: AppHandle) -> Result<Status, String> {
    let ctl = app.state::<AutoSyncCtl>();
    ctl.stop_install.store(true, Ordering::Relaxed);
    // The process has to be gone before its files can be deleted.
    ctl.sidecar.lock().await.take();
    for _ in 0..50 {
        if !ctl.installing.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    ctl.stop_aligner.store(true, Ordering::Relaxed);
    component::remove(&app)?;
    for dir in [results_dir(&app), drafts_dir(&app), refined_dir(&app)]
        .into_iter()
        .flatten()
    {
        let _ = std::fs::remove_dir_all(dir);
    }
    *ctl.status.lock().unwrap() = None;
    *ctl.aligner_status.lock().unwrap() = None;
    emit_aligner(&app, &component::aligner_status(&app));
    crate::native::apply_audio_cache(&app, &crate::settings::get(&app));
    let status = component::status(&app);
    component::emit(&app, &status);
    Ok(status)
}

// ---- the aligner download (sharper word timing) ---------------------------------------------

/// The aligner setting or the engine changed: fetch the aligner if it's wanted and missing, or
/// delete it if it's no longer wanted. Turning it off is the way to free its 370 MB.
fn apply_aligner(app: &AppHandle, setting: &crate::settings::AutoSync) {
    let wanted = setting.enabled && setting.aligner;
    let ctl = app.state::<AutoSyncCtl>();
    if wanted {
        if component::aligner_status(app) == Status::NotInstalled {
            start_aligner_install(app);
        }
        return;
    }
    ctl.stop_aligner.store(true, Ordering::Relaxed);
    if setting.aligner || !component::aligner_on_disk(app) {
        // On but auto-sync off: kept, just not used. Or nothing to remove.
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let ctl = app.state::<AutoSyncCtl>();
        // Wait out a download that is stopping, then the sidecar has to let go of the DLL.
        for _ in 0..50 {
            if !ctl.aligner_installing.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        ctl.sidecar.lock().await.take();
        if let Err(e) = component::remove_aligner(&app) {
            eprintln!("[autosync] removing the aligner: {e}");
        }
        if let Some(dir) = refined_dir(&app) {
            let _ = std::fs::remove_dir_all(dir);
        }
        *ctl.aligner_status.lock().unwrap() = None;
        emit_aligner(&app, &component::aligner_status(&app));
    });
}

fn start_aligner_install(app: &AppHandle) {
    let ctl = app.state::<AutoSyncCtl>();
    if ctl.aligner_installing.swap(true, Ordering::SeqCst) {
        return;
    }
    ctl.stop_aligner.store(false, Ordering::Relaxed);
    let stop = ctl.stop_aligner.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let progress_app = app.clone();
        let result = component::install_aligner(&app, &stop, |done, total| {
            let status = Status::Downloading { done, total };
            *progress_app
                .state::<AutoSyncCtl>()
                .aligner_status
                .lock()
                .unwrap() = Some(status.clone());
            if last_emit.elapsed() > Duration::from_millis(250) || done == total {
                last_emit = Instant::now();
                emit_aligner(&progress_app, &status);
            }
        })
        .await;
        let ctl = app.state::<AutoSyncCtl>();
        ctl.aligner_installing.store(false, Ordering::SeqCst);
        let status = match result {
            Ok(_) => {
                *ctl.aligner_status.lock().unwrap() = None;
                kick(&app);
                component::aligner_status(&app)
            }
            Err(_) if stop.load(Ordering::Relaxed) => {
                *ctl.aligner_status.lock().unwrap() = None;
                component::aligner_status(&app)
            }
            Err(message) => {
                eprintln!("[autosync] aligner download failed: {message}");
                let failed = Status::Failed { message };
                *ctl.aligner_status.lock().unwrap() = Some(failed.clone());
                failed
            }
        };
        emit_aligner(&app, &status);
    });
}

fn emit_aligner(app: &AppHandle, status: &Status) {
    let _ = app.emit("autosync://aligner", status);
}

#[tauri::command]
pub fn autosync_aligner_status(app: AppHandle) -> Status {
    app.state::<AutoSyncCtl>()
        .aligner_status
        .lock()
        .unwrap()
        .clone()
        .unwrap_or_else(|| component::aligner_status(&app))
}

/// Retry the aligner's download (after a failure).
#[tauri::command]
pub fn autosync_aligner_install(app: AppHandle) -> Status {
    if component::aligner_status(&app) == Status::NotInstalled {
        start_aligner_install(&app);
    }
    autosync_aligner_status(app)
}

// ---- results --------------------------------------------------------------------------------

/// One song's outcome, kept so a song is heard once per version of its words.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Stored {
    /// Of the plain lyrics the timings were made from: new words mean new timings.
    plain_hash: String,
    /// `None` when the result failed the gate; stored anyway, so it isn't retried every play.
    lrc: Option<String>,
    coverage: f64,
    /// The engine release that made it.
    engine: String,
    created: u64,
    /// The aligner that timed it (`autosync::align::VERSION`); 0 before that was kept.
    #[serde(default)]
    aligner: u32,
    /// What the engine heard, as `(text, start, end)`, so a newer aligner can re-time the song
    /// without hearing it again. Empty in results from before that was kept.
    #[serde(default)]
    heard: Vec<(String, f64, f64)>,
    /// The track's length, which placing lines after the last one heard needs.
    #[serde(default)]
    duration: f64,
    /// Copies of repeated blocks the engine missed and the music placed (`autosync::repeat`), as
    /// `(reference, copy, len, offset)`: re-timing without the audio keeps them.
    #[serde(default)]
    repeats: Vec<(usize, usize, usize, f64)>,
    /// Whether the music was checked for missed repeats. False in results from before that was done.
    #[serde(default)]
    repeats_checked: bool,
}

/// In the cache dir: all of it can be made again.
fn results_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("lyrics-auto"))
}

fn stored(app: &AppHandle, key: &str, plain: &str) -> Option<Stored> {
    let path = crate::lyrics::hashed_file(results_dir(app)?, key)?;
    let mut s: Stored = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    if s.plain_hash == fnv(plain) {
        return Some(s);
    }
    // Made before lyrics came back with lookalike letters made Latin (`autosync::lookalike`):
    // the hash is of the words as they were, and `plain` is them folded. The result is still
    // theirs when its timed lines, folded, are exactly the sung lines of `plain`. Kept as if
    // made from `plain`, so the song isn't heard again for nothing.
    s.lrc = Some(folded_result(s.lrc.as_deref()?, plain)?);
    s.plain_hash = fnv(plain);
    store(app, key, &s);
    Some(s)
}

/// `lrc`, folded, when it was made from `plain` before it was folded: it has lookalike letters,
/// and its timed lines, folded, are exactly the sung lines of `plain`.
fn folded_result(lrc: &str, plain: &str) -> Option<String> {
    if !autosync::lookalike::needs_fold(lrc) {
        return None;
    }
    let lrc = autosync::lookalike::fold(lrc);
    let timed: Vec<String> = autosync::lrc::parse(&lrc)
        .into_iter()
        .map(|l| l.text)
        .collect();
    let sung: Vec<&str> = plain
        .lines()
        .map(str::trim)
        .filter(|l| !autosync::text::words(l).is_empty() && !autosync::text::is_section_label(l))
        .collect();
    (timed == sung).then_some(lrc)
}

/// The stored result for these words, re-timed first if an older aligner made it. `None` when
/// there isn't one, or when it is too old to re-time because the words heard weren't kept: then
/// the song is heard again the next time it plays.
fn current(app: &AppHandle, key: &str, plain: &str) -> Option<Stored> {
    let mut s = stored(app, key, plain)?;
    if s.aligner == autosync::align::VERSION {
        return Some(s);
    }
    if s.heard.is_empty() {
        return None;
    }
    let known: Vec<autosync::repeat::Repeat> = s
        .repeats
        .iter()
        .map(|&(reference, copy, len, offset)| autosync::repeat::Repeat {
            reference,
            copy,
            len,
            offset,
        })
        .collect();
    (s.lrc, s.coverage, _) = time(plain, &heard_of(&s), s.duration, Repeats::Known(&known));
    s.aligner = autosync::align::VERSION;
    store(app, key, &s);
    Some(s)
}

/// What the engine heard, as a stored result kept it.
fn heard_of(s: &Stored) -> Vec<autosync::Heard> {
    s.heard
        .iter()
        .map(|(text, start, end)| autosync::Heard {
            text: text.clone(),
            start: *start,
            end: *end,
            p: 1.0,
        })
        .collect()
}

fn store(app: &AppHandle, key: &str, result: &Stored) {
    let Some(path) = results_dir(app).and_then(|d| crate::lyrics::hashed_file(d, key)) else {
        return;
    };
    if let Ok(json) = serde_json::to_vec_pretty(result) {
        let _ = std::fs::write(path, json);
    }
}

// ---- drafts ---------------------------------------------------------------------------------

/// One song's draft, or why it has none, kept so a song is heard once.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDraft {
    lrc: Option<String>,
    /// Per line of `lrc`, the positions of the words the engine was unsure of.
    doubt: Vec<Vec<usize>>,
    /// Each line's words with their starts (see [`Draft::timing`]).
    #[serde(default)]
    timing: Vec<crate::lyricsfile::TimedLine>,
    /// Why there is no draft, when there isn't: `noSinging` or `unclear`.
    none: Option<String>,
    engine: String,
    created: u64,
    /// The `autosync::draft::VERSION` that wrote it.
    drafter: u32,
    /// Everything heard, as `(text, start, end, p)`, so a newer drafter can redo the draft without
    /// hearing the song again. Unlike [`Stored::heard`] it keeps the confidence: drafting uses it.
    heard: Vec<(String, f64, f64, f32)>,
    duration: f64,
}

impl StoredDraft {
    fn set(&mut self, drafted: Result<Draft, &str>) {
        (self.lrc, self.doubt, self.timing, self.none) = match drafted {
            Ok(d) => (Some(d.lrc), d.doubt, d.timing, None),
            Err(why) => (None, Vec::new(), Vec::new(), Some(why.to_string())),
        };
    }
}

/// Beside the aligned results, in the cache dir: a draft can be made again by hearing the song.
/// The listener's review of one is a saved edit, kept with the other edits instead.
fn drafts_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("lyrics-draft"))
}

/// The stored draft for a track, redone first if an older drafter wrote it.
fn current_draft(app: &AppHandle, key: &str) -> Option<StoredDraft> {
    let path = crate::lyrics::hashed_file(drafts_dir(app)?, key)?;
    let mut s: StoredDraft = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    // Drafts stored before word timings were kept are redone too, from the words they kept.
    if s.drafter == autosync::draft::VERSION && (s.lrc.is_none() || !s.timing.is_empty()) {
        return Some(s);
    }
    let heard: Vec<autosync::Heard> = s
        .heard
        .iter()
        .map(|(text, start, end, p)| autosync::Heard {
            text: text.clone(),
            start: *start,
            end: *end,
            p: *p,
        })
        .collect();
    s.set(draft_of(&heard));
    s.drafter = autosync::draft::VERSION;
    store_draft(app, key, &s);
    Some(s)
}

/// A track's draft, or why it has none; `None` if it hasn't been heard. Called by
/// `lyrics::fetch_lyrics` for tracks LRCLIB has nothing for.
pub fn stored_draft(app: &AppHandle, key: &str) -> Option<Result<Draft, String>> {
    let s = current_draft(app, key)?;
    Some(match s.lrc {
        Some(lrc) => Ok(Draft {
            lrc,
            doubt: s.doubt,
            timing: s.timing,
        }),
        None => Err(s.none.unwrap_or_default()),
    })
}

/// Everything the engine heard in a track, as `(text, start, end, p)`, if it has heard it: from
/// its draft, or from the timings it made for LRCLIB's words (which kept no confidence, so `p`
/// is 1). For the lyric timeline, which shows it under the waveform.
pub fn heard(app: &AppHandle, key: &str) -> Option<Vec<(String, f64, f64, f32)>> {
    if let Some(d) = current_draft(app, key).filter(|d| !d.heard.is_empty()) {
        return Some(d.heard);
    }
    // Whatever words it was timed for: what was heard doesn't depend on them.
    let stored = crate::lyrics::hashed_file(results_dir(app)?, key)
        .and_then(|path| std::fs::read(path).ok())
        .and_then(|json| serde_json::from_slice::<Stored>(&json).ok())
        .filter(|s| !s.heard.is_empty());
    if let Some(s) = stored {
        return Some(
            s.heard
                .into_iter()
                .map(|(text, start, end)| (text, start, end, 1.0))
                .collect(),
        );
    }
    // Heard only for its word timings: the lines were timed already.
    let path = crate::lyrics::hashed_file(heard_dir(app)?, key)?;
    let s: StoredHeard = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    (!s.heard.is_empty()).then_some(s.heard)
}

/// What the engine heard of a song whose lines were already timed (`Job::Words`).
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredHeard {
    engine: String,
    created: u64,
    /// `(text, start, end, p)`, in order.
    heard: Vec<(String, f64, f64, f32)>,
}

/// Beside the aligned results and drafts, in the cache dir: it can be heard again.
fn heard_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("lyrics-heard"))
}

fn store_heard(app: &AppHandle, key: &str, s: &StoredHeard) {
    let Some(path) = heard_dir(app).and_then(|d| crate::lyrics::hashed_file(d, key)) else {
        return;
    };
    if let Ok(json) = serde_json::to_vec(s) {
        let _ = std::fs::write(path, json);
    }
}

/// Keep what was heard of a line-timed song, for its word timings, and tell the lyrics pane.
fn store_words_heard(
    app: &AppHandle,
    installed: &component::Installed,
    track: &pandora::Track,
    key: &str,
    heard: &[autosync::Heard],
) {
    eprintln!(
        "[autosync] {} — {}: {} words heard, for word timings",
        track.artist_name,
        track.song_title,
        heard.len()
    );
    store_heard(
        app,
        key,
        &StoredHeard {
            engine: installed.manifest.version.clone(),
            created: unix_now(),
            heard: heard
                .iter()
                .map(|w| (w.text.clone(), w.start, w.end, w.p))
                .collect(),
        },
    );
    let _ = app.emit(
        "autosync://words",
        json!({ "title": track.song_title, "artist": track.artist_name }),
    );
}

/// Bumped when refining changes enough that stored results should be made again.
const REFINE_VERSION: u32 = 1;

/// A song's word starts as the aligner refined them, line by line.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredRefined {
    version: u32,
    /// The aligner model that made them (its file name).
    model: String,
    created: u64,
    lines: Vec<crate::word_timing::RefinedLine>,
}

/// Beside what was heard, in the cache dir: it can be made again.
fn refined_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("lyrics-refined"))
}

fn stored_refined(app: &AppHandle, key: &str) -> Option<StoredRefined> {
    let path = crate::lyrics::hashed_file(refined_dir(app)?, key)?;
    let mut s: StoredRefined = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    // Lines refined before lyrics came back with lookalike letters made Latin still fit them.
    for line in &mut s.lines {
        if autosync::lookalike::needs_fold(&line.text) {
            line.text = autosync::lookalike::fold(&line.text);
        }
    }
    (s.version == REFINE_VERSION).then_some(s)
}

/// The refined word starts for a song, when sharper word timing is on. For `word_timing::fill`.
pub fn refined_words(app: &AppHandle, key: &str) -> Option<Vec<crate::word_timing::RefinedLine>> {
    if !crate::settings::get(app).auto_sync.aligner {
        return None;
    }
    Some(stored_refined(app, key)?.lines)
}

/// Whether the aligner would refine lines of `lyrics` it hasn't yet: the words can be placed
/// (from what was heard, or the record's own word times), and some line they'd be placed in
/// has no refined starts made for it as it is now.
fn wants_refining(app: &AppHandle, key: &str, lyrics: &crate::lyrics::Lyrics) -> bool {
    let Some(p) = crate::word_timing::placement(lyrics, || heard_words(app, key)) else {
        return false;
    };
    let refined = stored_refined(app, key)
        .map(|s| s.lines)
        .unwrap_or_default();
    !p.refined_by(&refined)
}

/// Refine the word starts of `lyrics`' line-timed lines with the aligner, on the song's audio in
/// `wav`, and keep them. Lines refined before for their current text and start keep theirs.
#[allow(clippy::too_many_arguments)]
async fn refine_words(
    app: &AppHandle,
    installed: &component::Installed,
    aligner: &component::AlignerInstalled,
    track: &pandora::Track,
    key: &str,
    lyrics: &crate::lyrics::Lyrics,
    wav: &Path,
    gpu: bool,
) -> Result<(), String> {
    let heard = heard_words(app, key);
    let Some(p) = crate::word_timing::placement(lyrics, || heard) else {
        return Ok(());
    };
    let lines = p.spans();
    let duration = if track.track_length > 0 {
        track.track_length as f64
    } else {
        0.0
    };
    // Only lines this fills, of more than one word: the rest show no word timing.
    let todo: Vec<usize> = (0..lines.len())
        .filter(|&i| p.fills[i] && lines[i].text.split_whitespace().nth(1).is_some())
        .collect();
    if todo.is_empty() {
        return Ok(());
    }
    let spans: Vec<(f64, f64)> = todo
        .iter()
        .map(|&i| autosync::refine::window(&lines[i], duration))
        .collect();

    let sidecar = sidecar(app, installed, gpu).await?;
    {
        let (s, a) = (sidecar.clone(), aligner.clone());
        tokio::task::spawn_blocking(move || s.load_aligner(&a, ALIGNER_THREADS))
            .await
            .map_err(|e| e.to_string())??;
    }
    let began = Instant::now();
    let mut rx = sidecar.emit(&track.pandora_id, wav, &spans)?;
    let mut emissions: Vec<Option<autosync::refine::LineEmission>> = vec![None; lines.len()];
    loop {
        match rx.recv().await {
            Some(JobEvent::Emission { k, emission }) => {
                if let Some(&i) = todo.get(k) {
                    emissions[i] = emission;
                }
            }
            Some(JobEvent::Done) => break,
            // A skip made it moot; tried again if the song comes back.
            Some(JobEvent::Cancelled) => return Ok(()),
            Some(JobEvent::Error(e)) => return Err(e),
            Some(JobEvent::Words { .. }) => {}
            None => return Err("the speech engine went away".into()),
        }
    }
    let refined = autosync::refine::refine(
        &lines,
        &p.placed,
        &emissions,
        &autosync::refine::Params::default(),
    );
    // Every line, refined or not (too short to align): kept, so the song isn't done again.
    let out: Vec<crate::word_timing::RefinedLine> = todo
        .iter()
        .map(|&i| crate::word_timing::RefinedLine {
            text: lines[i].text.to_string(),
            start: lines[i].start,
            starts: refined[i].starts.clone(),
        })
        .collect();
    eprintln!(
        "[autosync] {} — {}: word timings sharpened on {} of {} lines in {:.0} s",
        track.artist_name,
        track.song_title,
        todo.iter().filter(|&&i| emissions[i].is_some()).count(),
        todo.len(),
        began.elapsed().as_secs_f64()
    );
    if let Some(path) = refined_dir(app).and_then(|d| crate::lyrics::hashed_file(d, key)) {
        let stored = StoredRefined {
            version: REFINE_VERSION,
            model: aligner.part.model.name.clone(),
            created: unix_now(),
            lines: out,
        };
        if let Ok(json) = serde_json::to_vec(&stored) {
            let _ = std::fs::write(path, json);
        }
    }
    let _ = app.emit(
        "autosync://words",
        json!({ "title": track.song_title, "artist": track.artist_name }),
    );
    Ok(())
}

/// [`heard`] as the aligner takes it.
pub fn heard_words(app: &AppHandle, key: &str) -> Option<Vec<autosync::Heard>> {
    Some(
        heard(app, key)?
            .into_iter()
            .map(|(text, start, end, p)| autosync::Heard {
                text,
                start,
                end,
                p,
            })
            .collect(),
    )
}

fn store_draft(app: &AppHandle, key: &str, draft: &StoredDraft) {
    let Some(path) = drafts_dir(app).and_then(|d| crate::lyrics::hashed_file(d, key)) else {
        return;
    };
    if let Ok(json) = serde_json::to_vec_pretty(draft) {
        let _ = std::fs::write(path, json);
    }
}

// ---- audio ----------------------------------------------------------------------------------

/// Where the 16 kHz copies live while a job runs.
fn work_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_cache_dir().ok()?.join("autosync-work"))
}

/// 16 kHz mono 16-bit PCM (from [`decode_16k`]) as the WAV the sidecar reads.
fn write_wav(pcm: &[u8], wav: &Path) -> Result<(), String> {
    let mut out = Vec::with_capacity(44 + pcm.len());
    let len = pcm.len() as u32;
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&16_000u32.to_le_bytes());
    out.extend_from_slice(&32_000u32.to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&len.to_le_bytes());
    out.extend_from_slice(pcm);
    std::fs::write(wav, out).map_err(|e| e.to_string())
}

/// The whole of `src` (a file or a URL) as 16 kHz mono 16-bit little-endian PCM. What the speech
/// engine hears, and what the lyric timeline draws. Media Foundation does the resampling.
pub(crate) fn decode_16k(src: &str) -> Result<Vec<u8>, String> {
    let want = audio::Format {
        sample_rate: 16_000,
        channels: 1,
        bits_per_sample: 16,
    };
    let mut decoder = audio::Decoder::open_at(src, Some(want)).map_err(|e| e.to_string())?;
    if decoder.format() != want {
        return Err(format!(
            "decoder gave {:?}, not 16 kHz mono",
            decoder.format()
        ));
    }
    decoder.decode_all().map_err(|e| e.to_string())
}

/// A file name for a Pandora id like `TR:12345`.
fn file_stem(id: &str) -> String {
    id.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect()
}

fn fnv(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_stems_are_safe() {
        assert_eq!(file_stem("TR:123/../x"), "TR_123____x");
    }

    /// Media Foundation straight to the sidecar's input format. Needs a real song:
    /// `JARLID_AUTOSYNC_TEST_AUDIO=<file.m4a> cargo test -- --ignored decodes_to_16k`.
    #[test]
    #[ignore = "needs an audio file; see the doc comment"]
    fn decodes_to_16k_wav() {
        let src =
            std::env::var("JARLID_AUTOSYNC_TEST_AUDIO").expect("set JARLID_AUTOSYNC_TEST_AUDIO");
        let wav = std::env::temp_dir().join("jarlid-autosync-decode-test.wav");
        write_wav(&decode_16k(&src).unwrap(), &wav).unwrap();
        let bytes = std::fs::read(&wav).unwrap();
        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(
            u32::from_le_bytes(bytes[24..28].try_into().unwrap()),
            16_000
        );
        assert!(
            bytes.len() > 44 + 16_000 * 2 * 10,
            "under ten seconds of audio"
        );
        let _ = std::fs::remove_file(&wav);
    }

    #[test]
    fn results_from_before_the_aligner_was_kept_read_as_too_old() {
        // As v1.13.0 wrote them: no aligner version, no heard words.
        let old = r#"{"plainHash":"c4cc69423559b7d0","lrc":"[00:04.33] Fake faces\n",
            "coverage":0.65,"engine":"0.1.0","created":1792117168}"#;
        let s: Stored = serde_json::from_str(old).unwrap();
        assert_ne!(s.aligner, autosync::align::VERSION);
        assert!(s.heard.is_empty());
    }

    #[test]
    fn a_draft_comes_word_timed_in_order() {
        // Thirty words in three phrases, a second apart, the engine sure of them all.
        let heard: Vec<autosync::Heard> = (0..30)
            .map(|i| {
                let start = 10.0 + i as f64 * 0.3 + (i / 10) as f64;
                autosync::Heard {
                    text: format!("w{i}"),
                    start,
                    end: start + 0.25,
                    p: 0.95,
                }
            })
            .collect();
        let d = draft_of(&heard).unwrap();
        assert_eq!(d.timing.len(), d.lrc.lines().count());
        for line in &d.timing {
            let words: Vec<&str> = line.text.split_whitespace().collect();
            assert_eq!(line.words.len(), words.len(), "{}", line.text);
            assert_eq!(line.words[0].start, line.start);
            assert!(line.words.windows(2).all(|w| w[0].start < w[1].start));
        }
        // Later words lead by what the line does: heard at 10.3, shown from 10.05.
        assert!((d.timing[0].words[1].start - 10.05).abs() < 1e-9);
    }

    #[test]
    fn plain_hash_changes_with_the_words() {
        assert_ne!(fnv("a line"), fnv("a line!"));
        assert_eq!(fnv("same"), fnv("same"));
    }

    #[test]
    fn a_result_made_before_folding_is_kept_folded() {
        // Kept from "Bettеr off" (Cyrillic е), before lyrics came back folded.
        let lrc = "[00:01.00] Bett\u{0435}r off\n[00:03.00] alone";
        let plain = "[Chorus]\nBetter off\n\nalone";
        assert_eq!(
            folded_result(lrc, plain).as_deref(),
            Some("[00:01.00] Better off\n[00:03.00] alone")
        );
        // Other words, or a result that never had lookalikes: not this one.
        assert_eq!(folded_result(lrc, "Better off\nalone now"), None);
        assert_eq!(folded_result("[00:01.00] Better off", "Better off"), None);
    }
}
