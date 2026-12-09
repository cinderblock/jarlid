// The recently-played strip's Cover Flow layout, as pure arithmetic.
//
// One cover is the focus: flat, in front, and a little larger. The covers either side of it
// turn to face it and stack behind one another, each further one tucked behind the last. At
// rest the focus is the newest cover, parked at the strip's newest end, so every older cover
// stacks away behind it; pointing at a cover makes that one the focus, and the rest part to
// either side of it.
//
// Positions are along the strip in px, measured in the direction the older covers lie (so
// the same numbers serve a strip with the newest at either end), and relative to the focused
// cover's centre. main.ts turns them into transforms.

/** A cover's side, in px: `.hist-item`'s size in styles.css. */
export const COVER = 54;
/** Centre of the focused cover to the centre of either neighbour. */
export const FLOW_GAP = 46;
/** Centre to centre of the covers stacked behind the neighbours. */
export const FLOW_STACK = 15;
/** How far the covers beside the focus turn to face it. */
export const FLOW_TURN = 58;
/** How far behind the focused cover the others sit. */
export const FLOW_DEPTH = 46;
/** The perspective every cover is drawn with. */
export const FLOW_PERSPECTIVE = 300;
/** The focused cover's size, against the others'. */
export const FLOW_FOCUS_SCALE = 1.08;

/**
 * Where a cover `k` places older than the focus sits: the signed distance from the focus's
 * centre to its own, in the direction the older covers lie. `k` may be fractional while the
 * strip is moving, and is negative for covers newer than the focus.
 */
export function flowOffset(k: number): number {
  const a = Math.abs(k);
  return Math.sign(k) * (a <= 1 ? a * FLOW_GAP : FLOW_GAP + (a - 1) * FLOW_STACK);
}

/** The inverse of {@link flowOffset}: how many places from the focus a distance is. */
export function flowPlaces(offset: number): number {
  const a = Math.abs(offset);
  return Math.sign(offset) * (a <= FLOW_GAP ? a / FLOW_GAP : 1 + (a - FLOW_GAP) / FLOW_STACK);
}

export interface Pose {
  /** Along the strip from the focus's centre, in screen px: positive is rightwards. */
  x: number;
  /** rotateY, degrees. */
  turn: number;
  /** translateZ, px: negative is behind the focus. */
  depth: number;
  scale: number;
  opacity: number;
  /** Nearer the focus draws on top. */
  z: number;
}

/**
 * How a cover `k` places older than the focus is drawn. `olderDir` is +1 when the older covers
 * lie to the right, -1 when they lie to the left.
 */
export function flowPose(k: number, olderDir: 1 | -1): Pose {
  const a = Math.abs(k);
  const side = Math.min(a, 1);
  const x = olderDir * flowOffset(k);
  return {
    x,
    // Turned to face the focus: a cover to the right of it turns its face leftwards.
    turn: -Math.sign(x) * side * FLOW_TURN,
    depth: -side * FLOW_DEPTH,
    scale: 1 + (FLOW_FOCUS_SCALE - 1) * (1 - side),
    opacity: 1 - Math.min(a, 12) * 0.045,
    z: 1000 - Math.round(a * 10),
  };
}

/** The CSS transform for a pose, for an element whose centre starts at `left + COVER / 2`. */
export function poseTransform(p: Pose, centre: number): string {
  return (
    `translate3d(${(centre - COVER / 2).toFixed(2)}px, 0, 0) ` +
    `perspective(${FLOW_PERSPECTIVE}px) translateZ(${p.depth.toFixed(2)}px) ` +
    `rotateY(${p.turn.toFixed(2)}deg) scale(${p.scale.toFixed(4)})`
  );
}

/**
 * Which cover to focus, and where on the strip, for the pointer at `pointer` px.
 *
 * The cover chosen is the one that sat under the pointer with the strip at rest, and it stays
 * where it sat while the others part around it — so nothing slides out from under the pointer,
 * and moving along the strip thumbs through the covers one at a time. `rest` is where the
 * resting focus's centre is; `base` is the cover focused at rest; `last` is the oldest cover.
 */
export function pointerFocus(
  pointer: number,
  rest: number,
  olderDir: 1 | -1,
  base: number,
  last: number
): { focus: number; at: number } {
  const focus = Math.max(0, Math.min(last, base + Math.round(flowPlaces(olderDir * (pointer - rest)))));
  return { focus, at: rest + olderDir * flowOffset(focus - base) };
}
