import { describe, expect, test } from "bun:test";
import { NOTE_R_MAX, NOTE_R_MIN, NOTE_SLOTS, NoteFeed, SWEEP_S, sweepAngle } from "./visualizer-notes";

const FPS = 144;

/** A quiet spectrum with a peak on each of `on`. */
function bands(on: number[]) {
  const b = new Array(64).fill(0.2);
  for (const i of on) {
    b[i] = 0.9;
    for (const j of [i - 1, i + 1]) b[j] = Math.max(b[j], 0.5);
  }
  return b;
}

/** Plays `playing(t)` for `seconds` from `from`, and returns the notes on the disc at the end. */
function play(feed: NoteFeed, from: number, seconds: number, playing: (t: number) => number[]) {
  let now = from;
  for (let f = 0; f < seconds * FPS; f++) {
    now = from + f / FPS;
    feed.step(bands(playing(now - from)), now);
  }
  const out = new Float32Array(4 * NOTE_SLOTS);
  feed.writeSlots(out, 0, now);
  return Array.from({ length: NOTE_SLOTS }, (_, k) => {
    const [x, y, age, strength] = out.subarray(4 * k, 4 * k + 4);
    return { r: Math.hypot(x, y), angle: Math.atan2(y, x), at: now - age, strength };
  }).filter(n => n.strength > 0);
}

describe("the radar's notes", () => {
  test("each note struck is written once, where the arm is then", () => {
    const notes = play(new NoteFeed(), 101, 2, t => (t % 0.5 >= 0.25 ? [30] : []));
    expect(notes).toHaveLength(4);
    notes.forEach((n, k) => {
      expect(Math.abs(n.at - (101.25 + 0.5 * k))).toBeLessThan(0.02);
      expect(Math.cos(n.angle - sweepAngle(n.at))).toBeGreaterThan(0.999);
    });
  });

  test("higher notes go further out, inside the disc", () => {
    const rs = [8, 20, 35, 50].map(band => play(new NoteFeed(), 0, 1, t => (t > 0.5 ? [band] : []))[0].r);
    expect(rs).toEqual([...rs].sort((a, b) => a - b));
    expect(rs[0]).toBeGreaterThanOrEqual(NOTE_R_MIN);
    expect(rs[3]).toBeLessThanOrEqual(NOTE_R_MAX);
  });

  test("a chord is written along the arm, and a held note only once", () => {
    const notes = play(new NoteFeed(), 0, 2, t => (t > 0.5 ? [12, 24, 36] : []));
    expect(notes).toHaveLength(3);
    expect(new Set(notes.map(n => n.at.toFixed(3))).size).toBe(1);
  });

  test("a note is gone once the arm comes round, and silence writes none", () => {
    const feed = new NoteFeed();
    expect(play(feed, 0, 1, t => (t > 0.5 ? [30] : []))).toHaveLength(1);
    expect(play(feed, 1, SWEEP_S, () => [])).toHaveLength(0);
  });

  test("never more notes than there are slots", () => {
    const busy = (t: number) => (t % 0.2 >= 0.1 ? [8, 14, 20, 26, 32, 38, 44, 50] : []);
    const notes = play(new NoteFeed(), 0, 8, busy);
    expect(notes.length).toBeGreaterThan(NOTE_SLOTS / 2);
    expect(notes.length).toBeLessThanOrEqual(NOTE_SLOTS);
  });
});
