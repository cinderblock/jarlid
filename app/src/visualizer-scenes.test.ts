import { describe, expect, test } from "bun:test";
import {
  PALETTE_COUNT,
  SCENE_BLEND_S,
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
  test("a scene stays for the whole song, however long", () => {
    const s = new Scenes(numbered());
    for (let t = 0; t < 1200; t += 1 / 30) expect(s.now(t).zoom).toBe(0);
  });

  test("a new song changes scene on the next frame, at the usual pace", () => {
    const s = new Scenes(numbered());
    s.now(0);
    s.nextSong();
    expect(s.now(100).zoom).toBe(0);
    expect(s.now(100 + SKIP_BLEND_S).zoom).toBeLessThan(1);
    expect(s.now(100 + SCENE_BLEND_S).zoom).toBe(1);
    // Only once: the scene then stays.
    expect(s.now(1000).zoom).toBe(1);
  });

  test("the first frame long after the page loaded is the first scene, not a change", () => {
    const s = new Scenes(numbered());
    expect(s.now(5000).zoom).toBe(0);
    expect(s.now(5001).zoom).toBe(0);
  });

  test("a skip changes scene on the next frame, young or not, and blends in faster", () => {
    const s = new Scenes(numbered());
    s.now(0);
    const nextName = s.skip();
    expect(nextName).toBe(WORLD_NAMES[1]);
    expect(s.currentName).toBe(WORLD_NAMES[1]);
    expect(s.now(1).zoom).toBe(0);
    expect(s.now(1 + SKIP_BLEND_S).zoom).toBe(1);
    // Only once: the next frame carries on with the new scene.
    expect(s.now(2 + SKIP_BLEND_S).zoom).toBe(1);
  });

  test("a skip before the first frame changes scene on that frame", () => {
    const s = new Scenes(numbered());
    s.skip();
    expect(s.now(5000).zoom).toBe(0);
    expect(s.now(5000 + SKIP_BLEND_S).zoom).toBe(1);
  });

  test("after a skip, the next song blends at the usual pace", () => {
    const s = new Scenes(numbered());
    s.now(0);
    s.skip();
    s.now(1);
    s.nextSong();
    s.now(50);
    expect(s.now(50 + SKIP_BLEND_S).zoom).toBeLessThan(2);
    expect(s.now(50 + SCENE_BLEND_S).zoom).toBe(2);
  });

  test("a skip and a new song on the same frame make one change, at the skip's pace", () => {
    const s = new Scenes(numbered());
    s.now(0);
    s.skip();
    s.nextSong();
    s.now(10);
    expect(s.now(10 + SKIP_BLEND_S).zoom).toBe(1);
    expect(s.now(500).zoom).toBe(1);
  });

  test("many songs in a row keep working", () => {
    const s = new Scenes(numbered());
    for (let song = 0; song < 40; song++) {
      s.nextSong();
      for (let t = song * 10; t < song * 10 + 10; t += 1 / 60) s.now(t);
    }
    expect(s.now(400 + SCENE_BLEND_S).zoom).toBe(40);
  });

  test("frame() exposes both endpoints and smooth blend factor during a crossfade", () => {
    const s = new Scenes(numbered());
    const start = s.frame(0);
    expect(start.from.world).toBe(0);
    expect(start.to.world).toBe(0);
    s.skip();
    const begin = s.frame(1);
    expect(begin.from.world).toBe(0);
    expect(begin.to.world).toBe(1);
    expect(begin.blend).toBe(0);
    const mid = s.frame(1 + SKIP_BLEND_S * 0.5);
    expect(mid.from.world).toBe(0);
    expect(mid.to.world).toBe(1);
    expect(mid.blend).toBeCloseTo(0.5, 5);
    const end = s.frame(1 + SKIP_BLEND_S);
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
