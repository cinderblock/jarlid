import { describe, expect, test } from "bun:test";
import { BEAT_LEN, BeatFeed, CUE_SLOTS, CUES_AHEAD, LIFE_S, RISE_S } from "./visualizer-beat";

interface Cue {
  at: number;
  accent: number;
  lift?: boolean;
}

const FAR = 1000;

/** The beat block Rust sends (`beat_block` in visualizer.rs) for `at` seconds into the song. */
function block(cues: Cue[], at: number): Float32Array {
  const out = new Float32Array(BEAT_LEN);
  out[1] = FAR;
  out[4] = -1;
  for (let k = 0; k < CUES_AHEAD; k++) out[5 + 3 * k] = FAR;
  out[0] = 1;
  const next = cues.findIndex((c) => c.at > at);
  const n = next < 0 ? cues.length : next;
  if (n > 0) {
    const last = cues[n - 1];
    out[1] = at - last.at;
    out[2] = last.accent;
    out[3] = last.lift ? 1 : 0;
    const way = n < cues.length ? (at - last.at) / (cues[n].at - last.at) : 0;
    out[4] = n - 1 + way;
  }
  cues.slice(n, n + CUES_AHEAD).forEach((c, k) => {
    out[5 + 3 * k] = c.at - at;
    out[6 + 3 * k] = c.accent;
    out[7 + 3 * k] = c.lift ? 1 : 0;
  });
  return out;
}

const UNKNOWN = (() => {
  const out = new Float32Array(BEAT_LEN);
  out[1] = FAR;
  out[4] = -1;
  for (let k = 0; k < CUES_AHEAD; k++) out[5 + 3 * k] = FAR;
  return out;
})();

/** Runs `feed` at 60 frames a second for `seconds`, the song starting at page time 0. Returns
 *  each frame's pulse and, for every launch, when it pops. */
function run(feed: BeatFeed, cues: Cue[] | null, seconds: number, live = () => 0) {
  const dt = 1 / 60;
  const pulses: { t: number; pulse: number }[] = [];
  const pops = new Set<number>();
  const slots = new Float32Array(4 * CUE_SLOTS);
  for (let t = 0; t < seconds; t += dt) {
    const b = cues ? block(cues, t) : UNKNOWN;
    const f = feed.step(b, live(), t, true);
    pulses.push({ t, pulse: f.pulse });
    feed.writeSlots(slots, 0, t);
    for (let k = 0; k < CUE_SLOTS; k++) {
      const age = slots[4 * k];
      if (age > -RISE_S - 0.01 && age < 0) pops.add(Math.round((t - age) * 1000) / 1000);
    }
  }
  return { pulses, pops: [...pops].sort((a, b) => a - b) };
}

describe("BeatFeed", () => {
  test("launches pop on the beats they were sent up for", () => {
    const cues = Array.from({ length: 20 }, (_, k) => ({ at: 1 + k * 0.5, accent: 1 }));
    const { pops } = run(new BeatFeed(), cues, 10);
    expect(pops.length).toBeGreaterThan(8);
    for (const p of pops) {
      const miss = Math.min(...cues.map((c) => Math.abs(c.at - p)));
      expect(miss).toBeLessThan(0.002);
    }
  });

  test("the pulse peaks on the beat, as hard as it hits", () => {
    const cues = [
      { at: 1, accent: 1 },
      { at: 2, accent: 0.25 },
      { at: 3, accent: 1 },
    ];
    const { pulses } = run(new BeatFeed(), cues, 3.5);
    const peakNear = (at: number) =>
      pulses.filter((p) => Math.abs(p.t - at) < 0.3).reduce((a, b) => (b.pulse > a.pulse ? b : a));
    const first = peakNear(1);
    expect(first.t).toBeGreaterThanOrEqual(1);
    expect(first.t - 1).toBeLessThan(1 / 60 + 1e-9);
    expect(first.pulse).toBeGreaterThan(0.9);
    expect(peakNear(2).pulse).toBeLessThan(0.55);
  });

  test("soft beats launch nothing while loud ones keep the sky busy", () => {
    const cues = Array.from({ length: 36 }, (_, k) => ({ at: 1 + k * 0.25, accent: k % 4 === 0 ? 1 : 0.05 }));
    const { pops } = run(new BeatFeed(), cues, 10);
    const loud = cues.filter((c) => c.accent === 1).map((c) => c.at);
    for (const p of pops) expect(loud.some((at) => Math.abs(at - p) < 0.002)).toBe(true);
  });

  test("a quiet stretch still gets a launch, on a beat", () => {
    const cues = Array.from({ length: 20 }, (_, k) => ({ at: 1 + k * 0.5, accent: 0.05 }));
    const { pops } = run(new BeatFeed(), cues, 10);
    expect(pops.length).toBeGreaterThan(2);
    for (const p of pops) expect(cues.some((c) => Math.abs(c.at - p) < 0.002)).toBe(true);
  });

  test("a slot is reused only once its burst is over", () => {
    const cues = Array.from({ length: 60 }, (_, k) => ({ at: 1 + k * 0.15, accent: 1 }));
    const feed = new BeatFeed();
    const slots = new Float32Array(4 * CUE_SLOTS);
    for (let t = 0; t < 9; t += 1 / 60) {
      feed.step(block(cues, t), 0, t, true);
      feed.writeSlots(slots, 0, t);
      for (let k = 0; k < CUE_SLOTS; k++) expect(slots[4 * k]).toBeLessThanOrEqual(LIFE_S);
    }
  });

  /** The clock's value each frame, the song starting at page time 0; `at` maps page time to the
   *  song's place. */
  function clocks(cues: Cue[], seconds: number, at = (t: number) => t) {
    const feed = new BeatFeed();
    const out: { t: number; clock: number }[] = [];
    for (let t = 0; t < seconds; t += 1 / 60) {
      out.push({ t, clock: feed.step(block(cues, at(t)), 0, t, true).beat[1] });
    }
    return out;
  }
  const offWhole = (x: number) => Math.abs(x - Math.round(x));

  test("the beat clock is at a whole number on every beat, one per beat", () => {
    // 0.53 s apart, and first a stretch where the clock runs on its own.
    const cues = Array.from({ length: 30 }, (_, k) => ({ at: 1.2 + k * 0.53, accent: 1 }));
    const run = clocks(cues, 16);
    const onBeat = cues.filter((c) => c.at > 4 && c.at < 16).map((c) => run.find((r) => r.t >= c.at)!.clock);
    for (const c of onBeat) expect(offWhole(c)).toBeLessThan(0.05);
    onBeat.slice(1).forEach((c, k) => expect(Math.round(c - onBeat[k])).toBe(1));
  });

  test("the beat clock never jumps or runs back, even over a seek", () => {
    const cues = Array.from({ length: 80 }, (_, k) => ({ at: 1 + k * 0.5, accent: 1 }));
    // Back 3.8 s at 8 s, then on by 10.3 s at 12 s.
    const run = clocks(cues, 16, (t) => (t < 8 ? t : t < 12 ? t - 3.8 : t + 6.5));
    run.slice(1).forEach((r, k) => {
      const step = r.clock - run[k].clock;
      expect(step).toBeGreaterThan(0);
      expect(step).toBeLessThan(0.06);
    });
    // And it is back in phase soon after: the song is 6.5 s on, so beats fall on whole half seconds.
    expect(offWhole(run.find((r) => r.t >= 15)!.clock)).toBeLessThan(0.05);
  });

  test("the beat clock keeps moving through a long gap, and still lands on the next beat", () => {
    const cues = [...Array.from({ length: 9 }, (_, k) => ({ at: k * 0.5, accent: 1 })), { at: 8, accent: 1 }];
    const run = clocks(cues, 8.1);
    const at = (t: number) => run.find((r) => r.t >= t)!.clock;
    expect(at(6) - at(5)).toBeGreaterThan(0.9);
    expect(offWhole(at(8))).toBeLessThan(0.05);
  });

  test("a paused song hits nothing", () => {
    const cues = Array.from({ length: 20 }, (_, k) => ({ at: 1 + k * 0.5, accent: 1 }));
    const feed = new BeatFeed();
    const hits: number[] = [];
    for (let t = 0; t < 6; t += 1 / 60) hits.push(feed.step(block(cues, Math.min(t, 3.2)), 0, t, true).hit);
    expect(hits[Math.floor(3 * 60)]).toBeGreaterThan(0.9);
    expect(hits.at(-1)).toBe(0);
  });

  test("without the song's beats, live hits launch", () => {
    let t = 0;
    const live = () => (t++ % 60 === 0 ? 0.9 : 0);
    const { pops } = run(new BeatFeed(), null, 5, live);
    expect(pops.length).toBeGreaterThanOrEqual(4);
  });
});
