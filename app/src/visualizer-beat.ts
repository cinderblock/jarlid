// The song's beats, ahead of time, for the visualizer.
//
// Rust works out where every beat of the playing song falls (visualizer.rs, from the lyric
// editor's whole-song analysis) and sends, each frame, how long since the last beat and how long
// until the next few. This turns that into what the worlds draw with:
//
// - a pulse that peaks on the beat itself, as hard as the beat hits, rather than a detection-lag
//   after it;
// - a beat uniform: the way to the next beat (0..1), a beat clock, how hard the next one hits,
//   and how far the beats are known (easing in over a moment, so a world switching from its own
//   timing to the song's glides rather than jumps);
// - cue slots: launches timed so that whatever a world sends up (a firework's rocket) arrives
//   on a beat. Each slot is (seconds since its pop, negative while on its way; how long the way
//   is; a seed; its strength). Strength is the accent, 0..0.999, plus 1 when the song lifts there
//   (a drop, a chorus coming in).
//
// Until the song's beats are known (its first second or two, or a song that could not be
// decoded), the live onset pulse stands in, and cues launch on its hits and pop late.

/** Upcoming cues per frame, from Rust (`CUES_AHEAD` in visualizer.rs). */
export const CUES_AHEAD = 6;
/** The beat block's length in the frame (`BEAT_LEN` in visualizer.rs). */
export const BEAT_LEN = 5 + 3 * CUES_AHEAD;
/** Cue slots drawn at once. */
export const CUE_SLOTS = 6;

/** How long a launch takes to reach its pop, in seconds. */
export const RISE_S = 0.55;
/** How long a slot is busy after its pop, in seconds. */
export const LIFE_S = 1.9;
/** Shorter than this until a cue and there's no time to show a launch: let it go. */
const MIN_RISE_S = 0.12;
/** Two pops closer than this are the same cue, seen again on a later frame. */
const SAME_CUE_S = 0.06;
/** Beats softer than this launch nothing, unless nothing has launched for [`IDLE_S`]. */
const MIN_ACCENT = 0.3;
/** The longest the sky stays empty while the song plays. */
const IDLE_S = 1.2;
/** How fast a pulse dies away, in seconds (as Rust's live pulse does). */
const PULSE_DECAY_S = 0.18;
/** How long the switch to the song's own timing takes, once its beats are known, in seconds. */
const KNOWN_EASE_S = 0.6;
/** A slot never used, or long finished: as far from a pop as anything gets. */
const IDLE_AGE = -1000;

interface Slot {
  /** Page time of the pop, in seconds. */
  pop: number;
  rise: number;
  seed: number;
  strength: number;
}

export interface BeatFrame {
  /** 0..1, peaking on each beat. */
  pulse: number;
  /** The beat uniform: way to the next beat (0..1), beat clock, next accent, known (0..1). */
  beat: [number, number, number, number];
  /** One flipping on each strong beat, -1 or 1. */
  sign: number;
}

export class BeatFeed {
  private readonly slots: Slot[] = Array.from({ length: CUE_SLOTS }, () => ({
    pop: -Infinity,
    rise: RISE_S,
    seed: 0,
    strength: 0,
  }));
  private lastLaunch = -Infinity;
  private wasHigh = false;
  private sign = 1;
  private lastCount = -1;
  /** For cue seeds: one launch's seed is not the next's. */
  private launches = 0;
  /** How far the song's beats are known, eased. */
  private known = 0;
  private lastNow: number | null = null;

  /**
   * One frame: `block` is the frame's beat block, `livePulse` Rust's onset pulse, `now` page
   * seconds, `playing` whether anything is being heard.
   */
  step(block: ArrayLike<number>, livePulse: number, now: number, playing: boolean): BeatFrame {
    const known = block[0] > 0.5;
    const dt = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.known += ((known ? 1 : 0) - this.known) * (1 - Math.exp(-dt / KNOWN_EASE_S));
    const since = block[1];
    const lastAccent = block[2];
    const count = block[4];

    let pulse = livePulse;
    let beat: BeatFrame["beat"] = [0, 0, 0, 0];
    if (known) {
      // The grid's pulse lands on the beat; the live one still shows hits between beats.
      const grid = Math.sqrt(lastAccent) * Math.exp(-since / PULSE_DECAY_S);
      pulse = Math.max(grid, livePulse * 0.6);
      const way = count >= 0 ? count - Math.floor(count) : 0;
      beat = [way, count, block[6], this.known];
      // Flip on each beat that lands hard enough to notice.
      if (Math.floor(count) !== this.lastCount) {
        this.lastCount = Math.floor(count);
        if (lastAccent > MIN_ACCENT) this.sign = -this.sign;
      }
      this.wasHigh = false;
      this.scheduleAhead(block, now, playing);
    } else {
      if (livePulse > 0.65 && !this.wasHigh) {
        this.sign = -this.sign;
        this.wasHigh = true;
        if (playing) this.launch(now + RISE_S, RISE_S, Math.min(livePulse, 0.999));
      } else if (livePulse < 0.35) {
        this.wasHigh = false;
      }
      if (playing && now - this.lastLaunch > IDLE_S) this.launch(now + RISE_S, RISE_S, 0.3);
    }
    return { pulse, beat, sign: this.sign };
  }

  /** The cue slots for the shader, four floats each, written into `out` from `at`. */
  writeSlots(out: Float32Array, at: number, now: number) {
    this.slots.forEach((s, k) => {
      const age = now - s.pop;
      const busy = Number.isFinite(age) && age <= LIFE_S;
      out[at + 4 * k] = busy ? age : IDLE_AGE;
      out[at + 4 * k + 1] = s.rise;
      out[at + 4 * k + 2] = s.seed;
      out[at + 4 * k + 3] = busy ? s.strength : 0;
    });
  }

  private scheduleAhead(block: ArrayLike<number>, now: number, playing: boolean) {
    if (!playing) return;
    for (let k = 0; k < CUES_AHEAD; k++) {
      const until = block[5 + 3 * k];
      if (until > RISE_S) break;
      const pop = now + until;
      const accent = Math.min(block[6 + 3 * k], 0.999);
      const lift = block[7 + 3 * k] > 0.5;
      // Already on its way: follow the song clock's small corrections.
      const flying = this.slots.find((s) => Math.abs(s.pop - pop) < SAME_CUE_S);
      if (flying) {
        if (now < flying.pop) flying.pop = pop;
        continue;
      }
      if (until < MIN_RISE_S) continue;
      const idle = now - this.lastLaunch > IDLE_S;
      if (accent < MIN_ACCENT && !lift && !idle) continue;
      this.launch(pop, until, accent + (lift ? 1 : 0));
    }
  }

  private launch(pop: number, rise: number, strength: number) {
    const free = this.slots.find((s) => !(pop - s.pop <= LIFE_S + rise));
    if (!free) return;
    this.launches++;
    free.pop = pop;
    free.rise = rise;
    free.seed = fract(this.launches * 0.618034 + 0.137);
    free.strength = strength;
    this.lastLaunch = pop - rise;
  }
}

function fract(x: number) {
  return x - Math.floor(x);
}
