// Run with `bun test`.
import { describe, expect, test } from "bun:test";
import { FLOW_GAP, FLOW_STACK, flowOffset, flowPlaces, flowPose, pointerFocus } from "./coverflow";

describe("flowOffset", () => {
  test("neighbours a gap away, the rest stacked closer", () => {
    expect(flowOffset(0)).toBe(0);
    expect(flowOffset(1)).toBe(FLOW_GAP);
    expect(flowOffset(3)).toBe(FLOW_GAP + 2 * FLOW_STACK);
    expect(flowOffset(-3)).toBe(-(FLOW_GAP + 2 * FLOW_STACK));
  });

  test("flowPlaces undoes it, fractions included", () => {
    for (const k of [-7.5, -1, -0.25, 0, 0.5, 1, 2.75, 40]) expect(flowPlaces(flowOffset(k))).toBeCloseTo(k, 9);
  });
});

describe("flowPose", () => {
  test("the focus is flat, in front, and on top", () => {
    const p = flowPose(0, 1);
    expect(p.x).toBe(0);
    expect(p.turn === 0).toBe(true);
    expect(p.depth === 0).toBe(true);
    expect(p.scale).toBeGreaterThan(1);
    expect(p.z).toBeGreaterThan(flowPose(1, 1).z);
  });

  test("older covers stack behind newer ones, turned to face the focus", () => {
    const near = flowPose(2, 1);
    const far = flowPose(5, 1);
    expect(far.z).toBeLessThan(near.z);
    expect(far.x).toBeGreaterThan(near.x);
    // To the right of the focus, so turned to face left.
    expect(near.turn).toBeLessThan(0);
    // The same cover with the older ones on the left mirrors it.
    const left = flowPose(2, -1);
    expect(left.x).toBe(-near.x);
    expect(left.turn).toBe(-near.turn);
  });
});

describe("pointerFocus", () => {
  const rest = 45;

  test("at rest position, the resting focus", () => {
    expect(pointerFocus(rest, rest, 1, 0, 50)).toEqual({ focus: 0, at: rest });
  });

  test("picks the cover that sat under the pointer, and leaves it there", () => {
    // Cover 4 rests at rest + flowOffset(4).
    const four = rest + flowOffset(4);
    expect(pointerFocus(four + 3, rest, 1, 0, 50)).toEqual({ focus: 4, at: four });
    // Older covers to the left: the same cover is the same distance the other way.
    const right = 300 - rest;
    expect(pointerFocus(right - flowOffset(4), right, -1, 0, 50)).toEqual({ focus: 4, at: right - flowOffset(4) });
  });

  test("counts from the resting focus, and stays on the strip", () => {
    expect(pointerFocus(rest + flowOffset(2), rest, 1, 10, 50).focus).toBe(12);
    expect(pointerFocus(rest + 1000, rest, 1, 0, 6).focus).toBe(6);
    expect(pointerFocus(rest - 1000, rest, 1, 0, 6).focus).toBe(0);
  });
});
