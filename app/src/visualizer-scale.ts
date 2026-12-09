// Dynamic resolution for the visualizer: how much of the canvas's resolution the worlds are
// drawn at, chosen from what each frame actually cost the GPU.
//
// The renderer times each frame on the GPU (timestamp queries): the world pass alone, and the
// whole frame. Only the world pass's cost goes with its pixel count, the square of the scale;
// the rest (trails, particles, the upscale) costs the same at any scale. So from one frame's
// timings this works out the world's cost at full resolution and the cost of everything else,
// and picks the highest scale whose frame fits the budget. Drawing below full resolution adds
// the upscale pass, so it only does so when that actually saves time.
//
// Each world remembers the scale it settled on, so coming back to a heavy world doesn't start
// with a run of slow frames.

/** GPU time per frame to aim for: well inside 60 Hz, leaving room for the rest of the app. */
export const TARGET_MS = 12;
/** The lowest scale: a quarter of the pixels. Below this the picture goes visibly soft. */
export const MIN_SCALE = 0.5;
/** Go below full resolution only to save at least this much per frame. */
export const MIN_SAVING_MS = 1.5;
/** Until it has been measured, what drawing below full resolution adds (the upscale pass). */
const UPSCALE_GUESS_MS = 1;
/** How quickly the eased costs follow each new measurement. */
const EASE = 0.15;
/** Down quickly when over budget (stutter is worse than softness), up more gently. */
const GAIN_DOWN = 0.3;
const GAIN_UP = 0.1;
/** Measurements to ignore after a world comes on screen: its first frames compile its shader
 *  and would count as one very slow frame. */
const SETTLE_FRAMES = 8;
/** Close enough to full resolution to draw at it, and skip the upscale. */
const SNAP_TO_FULL = 0.98;

/** One frame's GPU time, as the renderer measured it. */
export interface FrameCost {
  /** The whole frame. */
  frameMs: number;
  /** The pass that draws the worlds. */
  worldMs: number;
  /** The scale that frame was drawn at. */
  scale: number;
}

const ease = (old: number | null, now: number) => (old === null ? now : old + (now - old) * EASE);

export class RenderScale {
  /** The scale to draw the next frame at, `MIN_SCALE`..1. */
  scale = 1;
  /** The world pass's cost at full resolution. */
  private worldFull: number | null = null;
  /** Everything else, when drawn at full resolution and when scaled (which adds the upscale). */
  private otherFull: number | null = null;
  private otherScaled: number | null = null;
  private ignore = SETTLE_FRAMES;
  private world: number | null = null;
  private readonly settled = new Map<number, number>();

  /** The world on screen now. A new one starts from the scale it settled on last time. */
  setWorld(world: number) {
    if (world === this.world) return;
    if (this.world !== null) this.settled.set(this.world, this.scale);
    this.world = world;
    this.scale = this.settled.get(world) ?? this.scale;
    this.reset();
  }

  /** Forget the last measurements, as after the view was hidden: the next ones start fresh. */
  reset() {
    this.worldFull = null;
    this.otherFull = null;
    this.otherScaled = null;
    this.ignore = SETTLE_FRAMES;
  }

  observe({ frameMs, worldMs, scale }: FrameCost) {
    if (this.ignore > 0) {
      this.ignore--;
      return;
    }
    const other = Math.max(0, frameMs - worldMs);
    this.worldFull = ease(this.worldFull, worldMs / (scale * scale));
    if (scale < 1) this.otherScaled = ease(this.otherScaled, other);
    else this.otherFull = ease(this.otherFull, other);

    const want = this.choose(this.worldFull);
    this.scale += (want - this.scale) * (want < this.scale ? GAIN_DOWN : GAIN_UP);
    if (Math.abs(want - this.scale) < 0.002 || (want === 1 && this.scale > SNAP_TO_FULL)) this.scale = want;
  }

  /** The highest scale whose frame fits the budget, or full resolution when going lower would
   *  not save enough to be worth the softness. */
  private choose(world: number): number {
    const otherFull = this.otherFull ?? Math.max(0, (this.otherScaled ?? 0) - UPSCALE_GUESS_MS);
    const otherScaled = this.otherScaled ?? otherFull + UPSCALE_GUESS_MS;
    const atFull = otherFull + world;
    if (atFull <= TARGET_MS) return 1;
    const fit = Math.sqrt(Math.max(0, TARGET_MS - otherScaled) / world);
    const s = Math.min(1, Math.max(MIN_SCALE, fit));
    return otherScaled + world * s * s <= atFull - MIN_SAVING_MS ? s : 1;
  }
}
