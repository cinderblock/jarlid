// The notes Radar Sweep's arm writes as it turns: a score wrapped round a disc.
//
// A note is a band that rises sharply above where it has lately been, and stands above its
// neighbours. It goes down where the arm is at that moment, as far out as it is high (bass
// inside, treble outside), and stays for one turn, until the arm comes round to write there again.
// Pure, so it can be tested without a GPU.

/** How long the arm takes to go round, in seconds. Divides the steady clock's 240. */
export const SWEEP_S = 4;
/** Notes on the disc at once: past this, the oldest goes. */
export const NOTE_SLOTS = 96;
/** The innermost and outermost note's distance from the middle. */
export const NOTE_R_MIN = 0.16;
export const NOTE_R_MAX = 0.8;

/** The bands that count as notes: about 55 Hz to 8 kHz. Below is rumble, above is hiss. */
const FIRST = 6;
const LAST = 57;
/** Quieter than this (0..1, of the song's recent peak) is not a note. */
const MIN_LEVEL = 0.45;
/** How far above its recent level a band must rise. 0.1 is about 5 dB. */
const MIN_RISE = 0.1;
/** A rise this big is as strong as a note gets. */
const FULL_RISE = 0.4;
/** How fast a band's recent level follows it, in seconds. */
const FOLLOW_S = 0.12;
/** A band and those next to it write one note in this long, in seconds. */
const REST_S = 0.16;
const NEAR = 2;
/** The most notes struck together, the sharpest first: a chord, not the whole spectrum. */
const CHORD = 4;
/** How long an attack takes to show in full, in seconds: notes this close are struck together,
 *  and a note's strength grows this long. */
const ATTACK_S = 0.06;

interface Note {
  /** Page time it was written, in seconds. */
  at: number;
  x: number;
  y: number;
  /** 0..1. */
  strength: number;
  band: number;
  /** The band's level before it was struck. */
  from: number;
}

/** Where the arm points at `now` (page seconds), in radians: clockwise from the top. */
export function sweepAngle(now: number) {
  return Math.PI / 2 - ((now / SWEEP_S) % 1) * 2 * Math.PI;
}

function strengthOf(rise: number) {
  return Math.min(1, rise / FULL_RISE);
}

export class NoteFeed {
  private notes: Note[] = [];
  private recent: Float32Array | null = null;
  private readonly wroteAt = new Float64Array(LAST + NEAR + 1).fill(-Infinity);
  private lastNow = 0;

  /** One frame: `bands` is the spectrum (0..1 each), `now` page seconds. */
  step(bands: ArrayLike<number>, now: number) {
    this.notes = this.notes.filter(n => now - n.at < SWEEP_S);
    // The first frame has nothing to have risen from.
    if (this.recent === null) this.recent = Float32Array.from({ length: LAST + NEAR + 1 }, (_, i) => bands[i]);
    const recent = this.recent;

    let together = 0;
    for (const n of this.notes) {
      if (now - n.at >= ATTACK_S) continue;
      n.strength = Math.max(n.strength, strengthOf(bands[n.band] - n.from));
      together++;
    }

    const found: { band: number; rise: number }[] = [];
    for (let i = FIRST; i <= LAST; i++) {
      const v = bands[i];
      const rise = v - recent[i];
      if (v < MIN_LEVEL || rise < MIN_RISE || v < bands[i - 1] || v <= bands[i + 1]) continue;
      if (now - this.wroteAt[i] >= REST_S) found.push({ band: i, rise });
    }
    found.sort((a, b) => b.rise - a.rise);
    for (const { band } of found.slice(0, Math.max(0, CHORD - together))) {
      // One just written on this same frame may be next to it.
      if (now - this.wroteAt[band] >= REST_S) this.write(bands, band, recent, now);
    }

    const k = 1 - Math.exp(-Math.max(0, now - this.lastNow) / FOLLOW_S);
    for (let i = 0; i < recent.length; i++) recent[i] += (bands[i] - recent[i]) * k;
    this.lastNow = now;
  }

  private write(bands: ArrayLike<number>, band: number, recent: Float32Array, now: number) {
    const from = recent[band];
    for (let i = band - NEAR; i <= band + NEAR; i++) {
      this.wroteAt[i] = now;
      // Held on, it is where the band now is, not another note.
      recent[i] = bands[i];
    }
    // The pitch between bands, from the shape of the peak.
    const [a, b, c] = [bands[band - 1], bands[band], bands[band + 1]];
    const bend = a - 2 * b + c;
    const pitch = Math.min(LAST, Math.max(FIRST, band + (bend < 0 ? (0.5 * (a - c)) / bend : 0)));
    const r = NOTE_R_MIN + ((pitch - FIRST) / (LAST - FIRST)) * (NOTE_R_MAX - NOTE_R_MIN);
    const angle = sweepAngle(now);
    this.notes.push({
      at: now,
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
      strength: strengthOf(bands[band] - from),
      band,
      from,
    });
    if (this.notes.length > NOTE_SLOTS) this.notes.shift();
  }

  /** The notes for the shader, four floats each (x, y, age in seconds, strength; strength 0 for
   *  an empty slot), written into `out` from `at`. */
  writeSlots(out: Float32Array, at: number, now: number) {
    out.fill(0, at, at + 4 * NOTE_SLOTS);
    this.notes.forEach((n, k) => out.set([n.x, n.y, now - n.at, n.strength], at + 4 * k));
  }
}
