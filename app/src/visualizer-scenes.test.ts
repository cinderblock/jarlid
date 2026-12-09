import { describe, expect, test } from "bun:test";
import {
  PALETTE_COUNT,
  SCENE_BLEND_S,
  SCENE_MAX_S,
  SCENE_MIN_S,
  SKIP_BLEND_S,
  Scenes,
  WORLD_COUNT,
  WORLD_NAMES,
  createSceneDeck,
  pickScene,
  type Scene,
} from "./visualizer-scenes";

/** Scenes told apart by their zoom: the nth one picked has zoom n. */
function numbered() {
  let n = 0;
  return () => ({ ...pickScene(undefined, n % WORLD_COUNT), zoom: n++ }) as Scene;
}

describe("scenes", () => {
  test("a quiet song changes scene at the longest age, without a beat", () => {
    const s = new Scenes(numbered());
    s.now(1000, 0);
    expect(s.now(1000 + SCENE_MAX_S + 1, 0).zoom).toBe(0);
    // Then blends into the next.
    expect(s.now(1000 + SCENE_MAX_S + 1 + SCENE_BLEND_S, 0).zoom).toBe(1);
  });

  test("the first frame long after the page loaded is the first scene, not a change", () => {
    const s = new Scenes(numbered());
    expect(s.now(5000, 0).zoom).toBe(0);
    expect(s.now(5001, 0).zoom).toBe(0);
  });

  test("a strong beat changes scene once it is old enough, not before", () => {
    const s = new Scenes(numbered());
    s.now(0, 0);
    s.now(SCENE_MIN_S - 1, 1);
    expect(s.now(SCENE_MIN_S - 1 + SCENE_BLEND_S, 0).zoom).toBe(0);
    s.now(SCENE_MIN_S + 1, 1);
    expect(s.now(SCENE_MIN_S + 1 + SCENE_BLEND_S, 0).zoom).toBe(1);
  });

  test("a skip changes scene on the next frame, young or not, and blends in faster", () => {
    const s = new Scenes(numbered());
    s.now(0, 0);
    const nextName = s.skip();
    expect(nextName).toBe(WORLD_NAMES[1]);
    expect(s.currentName).toBe(WORLD_NAMES[1]);
    expect(s.now(1, 0).zoom).toBe(0);
    expect(s.now(1 + SKIP_BLEND_S, 0).zoom).toBe(1);
    // Only once: the next frame carries on with the new scene.
    expect(s.now(2 + SKIP_BLEND_S, 0).zoom).toBe(1);
  });

  test("a skip before the first frame changes scene on that frame", () => {
    const s = new Scenes(numbered());
    s.skip();
    expect(s.now(5000, 0).zoom).toBe(0);
    expect(s.now(5000 + SKIP_BLEND_S, 0).zoom).toBe(1);
  });

  test("after a skip, the next change blends at the usual pace", () => {
    const s = new Scenes(numbered());
    s.now(0, 0);
    s.skip();
    s.now(1, 0);
    const t = 1 + SCENE_MAX_S + 1;
    s.now(t, 0);
    expect(s.now(t + SKIP_BLEND_S, 0).zoom).toBeLessThan(2);
    expect(s.now(t + SCENE_BLEND_S, 0).zoom).toBe(2);
  });

  test("many changes in a row keep working", () => {
    const s = new Scenes(numbered());
    for (let t = 0; t < 600; t += 1 / 60) s.now(t, 0);
    expect(s.now(600 + SCENE_BLEND_S, 0).zoom).toBeGreaterThan(1);
  });

  test("frame() exposes both endpoints and smooth blend factor during a crossfade", () => {
    const s = new Scenes(numbered());
    const start = s.frame(0, 0);
    expect(start.from.world).toBe(0);
    expect(start.to.world).toBe(0);
    s.skip();
    const begin = s.frame(1, 0);
    expect(begin.from.world).toBe(0);
    expect(begin.to.world).toBe(1);
    expect(begin.blend).toBe(0);
    const mid = s.frame(1 + SKIP_BLEND_S * 0.5, 0);
    expect(mid.from.world).toBe(0);
    expect(mid.to.world).toBe(1);
    expect(mid.blend).toBeCloseTo(0.5, 5);
    const end = s.frame(1 + SKIP_BLEND_S, 0);
    expect(end.blend).toBe(1);
    expect(end.to.world).toBe(1);
  });

  test("scene deck visits every visual world before repeating and never repeats back-to-back", () => {
    let seed = 42;
    const rng = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const deck = createSceneDeck(rng);
    let prev = -1;
    for (let cycle = 0; cycle < 4; cycle++) {
      const seen = new Set<number>();
      for (let i = 0; i < WORLD_COUNT; i++) {
        const sc = deck();
        expect(sc.world).not.toBe(prev);
        expect(sc.name).toBe(WORLD_NAMES[sc.world]);
        expect(sc.palette).toBeGreaterThanOrEqual(0);
        expect(sc.palette).toBeLessThan(PALETTE_COUNT);
        seen.add(sc.world);
        prev = sc.world;
      }
      expect(seen.size).toBe(WORLD_COUNT);
    }
  });
});
