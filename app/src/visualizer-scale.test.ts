import { describe, expect, test } from "bun:test";
import { MIN_SCALE, RenderScale, TARGET_MS } from "./visualizer-scale";

/** A scene whose world pass costs `world` ms at full resolution, plus `other` ms for the rest
 *  of the frame, and `upscale` ms more when the worlds are drawn below full resolution. */
const scene = (world: number, other: number, upscale = 1) => (s: number) => {
  const worldMs = world * s * s;
  return { worldMs, frameMs: worldMs + other + (s < 1 ? upscale : 0), scale: s };
};
type Scene = ReturnType<typeof scene>;

function run(rs: RenderScale, cost: Scene, frames: number) {
  const seen: number[] = [];
  for (let i = 0; i < frames; i++) {
    rs.observe(cost(rs.scale));
    seen.push(rs.scale);
  }
  return seen;
}

describe("RenderScale", () => {
  test("a light world stays at full resolution", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    run(rs, scene(4, 6), 600);
    expect(rs.scale).toBe(1);
  });

  test("a world whose cost is mostly fixed stays at full resolution", () => {
    // 13 ms, over budget, but dropping resolution would save under a millisecond.
    const rs = new RenderScale();
    rs.setWorld(0);
    run(rs, scene(2, 11), 600);
    expect(rs.scale).toBe(1);
  });

  test("a new world's first, compiling frame doesn't count", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    rs.observe({ frameMs: 400, worldMs: 395, scale: 1 });
    run(rs, scene(4, 6), 60);
    expect(rs.scale).toBe(1);
  });

  test("a heavy world comes down until it fits, and settles there", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    const cost = scene(20, 6);
    const seen = run(rs, cost, 600);
    expect(cost(rs.scale).frameMs).toBeLessThanOrEqual(TARGET_MS + 0.01);
    expect(cost(rs.scale).frameMs).toBeGreaterThan(TARGET_MS - 0.5);
    const tail = seen.slice(-300);
    expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(0.005);
  });

  test("it gets under budget within half a second at 60 Hz", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    const cost = scene(20, 6);
    run(rs, cost, 30);
    expect(cost(rs.scale).frameMs).toBeLessThan(TARGET_MS * 1.1);
  });

  test("a world too heavy for any scale stops at the floor", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    run(rs, scene(400, 6), 600);
    expect(rs.scale).toBe(MIN_SCALE);
  });

  test("after a heavy world, a light one climbs back to full resolution within a second", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    run(rs, scene(20, 6), 300);
    expect(rs.scale).toBeLessThan(0.7);
    rs.setWorld(1);
    run(rs, scene(4, 6), 60);
    expect(rs.scale).toBe(1);
  });

  test("each world starts again from the scale it settled on", () => {
    const rs = new RenderScale();
    rs.setWorld(0);
    run(rs, scene(20, 6), 300);
    const heavy = rs.scale;
    rs.setWorld(1);
    run(rs, scene(4, 6), 300);
    rs.setWorld(0);
    expect(rs.scale).toBe(heavy);
  });
});
