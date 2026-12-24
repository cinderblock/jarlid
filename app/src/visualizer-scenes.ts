// The visualizer's worlds and scenes: 32 distinct visual engines spanning 3D synthwave
// landscapes, raymarched tunnels/lattices/tori, kaleidoscopes, circular equalizers, black holes,
// eclipses, auroras, live Julia fractals, plasma lightning, 3D constellations, liquid chrome,
// DNA helices, digital rain, Chladni cymatics, Voronoi cells, metaballs, laser shows,
// topographic maps, vector CRT scopes, infinity mirrors, wireframe oceans, spirographs,
// fireworks, hexagonal LED walls, prism caustics, sonar radar, neon skylines, hyperspace warp,
// sacred Girih tilings, and multi-mode MilkDrop feedback warps.
// Pure, so it can be tested without a GPU (visualizer-render.ts draws them).

export const WORLD_COUNT = 32;
export const PALETTE_COUNT = 12;

export const WORLD_NAMES = [
  "Neon Horizon",
  "Hyper-Tunnel",
  "Kaleido Mandala",
  "Starburst Equalizer",
  "Black Hole",
  "Cyber Lattice",
  "Aurora Ribbons",
  "Fractal Bloom",
  "Plasma Storm",
  "Constellation",
  "Liquid Chrome",
  "MilkDrop Hyper-Warp",
  "DNA Helix",
  "Audio Matrix",
  "Cymatics",
  "Voronoi Cells",
  "Metaballs",
  "Laser Show",
  "Topographic",
  "Vector Scope",
  "Solar Eclipse",
  "Infinity Mirror",
  "Ocean Waves",
  "Spirograph",
  "Fireworks",
  "Hex Hive",
  "Prism Caustics",
  "Radar Sweep",
  "3D Torus",
  "City Skyline",
  "Warp Speed",
  "Sacred Tiling",
] as const;

export type WorldId = number;

/** How a scene looks and moves. Rates are per 60 Hz frame. */
export interface Scene {
  /** Which visual world renders this scene (0..WORLD_COUNT - 1). */
  world: number;
  /** Human-readable title shown when skipping in the visualizer window. */
  name: string;
  /** Curated cosine colour palette (0..PALETTE_COUNT - 1). */
  palette: number;
  /** World-specific variation seed in 0..1 (cross-section, fractal preset, fluid scale…). */
  variant: number;
  /** Symmetry / repetition fold (typically 4, 6, 8, 10, or 12). */
  symmetry: number;
  /** Base motion speed multiplier. */
  speed: number;
  /** Audio-reaction intensity multiplier. */
  intensity: number;
  /** Starting palette phase in 0..1. */
  hueOffset: number;
  /** How much of the feedback trail buffer composites with the crisp world (0..1). */
  trail: number;
  /** Intensity of the crisp 3D instanced particle/spark layer (0..1). */
  particles: number;
  /** 0 orbital constellation, 1 warp starfield, 2 rising dust/embers, 3 beat sparks. */
  particleMode: number;
  /** Feedback warp field: 0 swirl, 1 kaleido, 2 twin vortex, 3 radial streak, 4 thermal rise, 5 clean fade. */
  warpKind: number;
  /** Above 1 the feedback flows outward from the centre; below, it falls inward. */
  zoom: number;
  /** Feedback turn per frame, in radians. */
  rot: number;
  /** How far, and how finely, the feedback ripples. */
  warp: number;
  warpFreq: number;
  /** How much of the last feedback frame survives into this one. */
  decay: number;
  /** Feedback colour drift per frame, in radians of hue. */
  hueShift: number;
  /** Trail emitter: 0 horizon ribbon, 1 spectrum ring, 2 double helix, 3 Lissajous, 4 spectrum flower, 5 mirror wings. */
  waveMode: number;
  waveSize: number;
  cx: number;
  cy: number;
  /** A mirrored, zoomed copy laid over the feedback; 0 for none. */
  echo: number;
}

/** Both endpoints of a scene transition, plus the eased blend factor and interpolated feedback params. */
export interface SceneFrame {
  from: Scene;
  to: Scene;
  /** 0 = fully `from`, 1 = fully `to` (smoothstepped). */
  blend: number;
  /** Smoothly mixed parameters for shared passes (feedback warp, emitter, particles). */
  mixed: Scene;
}

interface WorldSpec {
  palettes: readonly number[];
  symmetries: readonly number[];
  trail: [number, number];
  particles: [number, number];
  particleMode: number;
  warpKinds: readonly number[];
  waveModes: readonly number[];
  zoom: [number, number];
  decay: [number, number];
  speed: [number, number];
}

const ALL_PALETTES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const;

const WORLD_SPECS: readonly WorldSpec[] = [
  // 0: Neon Horizon — crisp 3D synthwave grid, spectrum mountains, sliced sun
  {
    palettes: [10, 0, 3, 1, 6],
    symmetries: [6, 8, 10],
    trail: [0.0, 0.0],
    particles: [0.45, 0.7],
    particleMode: 1,
    warpKinds: [5],
    waveModes: [0],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.85, 1.35],
  },
  // 1: Hyper-Tunnel — 3D raymarched twisting polygonal/ribbed corridor
  {
    palettes: [0, 4, 6, 9, 11, 10],
    symmetries: [4, 6, 8, 10],
    trail: [0.14, 0.24],
    particles: [0.55, 0.85],
    particleMode: 1,
    warpKinds: [3, 0],
    waveModes: [1, 4],
    zoom: [1.025, 1.05],
    decay: [0.82, 0.88],
    speed: [0.9, 1.45],
  },
  // 2: Kaleido Mandala — N-fold stained-glass sacred geometry
  {
    palettes: [5, 3, 11, 7, 0, 6],
    symmetries: [6, 8, 10, 12],
    trail: [0.18, 0.3],
    particles: [0.2, 0.4],
    particleMode: 3,
    warpKinds: [1, 0],
    waveModes: [4, 3],
    zoom: [1.008, 1.024],
    decay: [0.86, 0.92],
    speed: [0.75, 1.25],
  },
  // 3: Starburst Equalizer — razor-sharp circular 64-band spectrum cathedral
  {
    palettes: [0, 2, 1, 11, 8, 10],
    symmetries: [8, 12, 16],
    trail: [0.1, 0.18],
    particles: [0.3, 0.55],
    particleMode: 3,
    warpKinds: [3, 5],
    waveModes: [1, 4],
    zoom: [1.018, 1.035],
    decay: [0.82, 0.88],
    speed: [0.8, 1.2],
  },
  // 4: Black Hole — gravitationally lensed accretion disk & photon ring
  {
    palettes: [1, 6, 7, 8, 9],
    symmetries: [6, 8],
    trail: [0.12, 0.22],
    particles: [0.65, 0.9],
    particleMode: 0,
    warpKinds: [2, 0],
    waveModes: [1, 2],
    zoom: [0.982, 0.992],
    decay: [0.85, 0.91],
    speed: [0.75, 1.2],
  },
  // 5: Cyber Lattice — 3D raymarched infinite glowing megastructure
  {
    palettes: [4, 0, 9, 2, 10],
    symmetries: [4, 6, 8],
    trail: [0.06, 0.14],
    particles: [0.35, 0.6],
    particleMode: 1,
    warpKinds: [3, 5],
    waveModes: [0, 5],
    zoom: [1.015, 1.03],
    decay: [0.8, 0.86],
    speed: [0.8, 1.3],
  },
  // 6: Aurora Ribbons — layered vertical northern lights curtains
  {
    palettes: [8, 2, 6, 3, 5],
    symmetries: [4, 6],
    trail: [0.12, 0.22],
    particles: [0.45, 0.75],
    particleMode: 2,
    warpKinds: [4, 5],
    waveModes: [0, 5],
    zoom: [1.002, 1.008],
    decay: [0.86, 0.91],
    speed: [0.7, 1.15],
  },
  // 7: Fractal Bloom — live audio-reactive Julia orbit-trap filigree
  {
    palettes: [5, 6, 0, 1, 4, 7],
    symmetries: [4, 6, 8],
    trail: [0.14, 0.24],
    particles: [0.15, 0.35],
    particleMode: 3,
    warpKinds: [2, 1],
    waveModes: [3, 2],
    zoom: [1.008, 1.022],
    decay: [0.85, 0.9],
    speed: [0.75, 1.2],
  },
  // 8: Plasma Storm — branching lightning bolts, Tesla nodes, dipole fields
  {
    palettes: [0, 6, 8, 9, 11],
    symmetries: [6, 8, 10],
    trail: [0.3, 0.45],
    particles: [0.5, 0.8],
    particleMode: 3,
    warpKinds: [2, 3, 0],
    waveModes: [5, 3],
    zoom: [1.012, 1.03],
    decay: [0.86, 0.92],
    speed: [0.95, 1.45],
  },
  // 9: Constellation — 3D orbital particle swarm + luminous harmonic web
  {
    palettes: [8, 5, 2, 3, 0, 6],
    symmetries: [6, 8, 12],
    trail: [0.42, 0.58],
    particles: [0.95, 1.0],
    particleMode: 0,
    warpKinds: [0, 2, 5],
    waveModes: [3, 2],
    zoom: [1.004, 1.016],
    decay: [0.88, 0.94],
    speed: [0.75, 1.25],
  },
  // 10: Liquid Chrome — domain-warped iridescent metallic fluid
  {
    palettes: [5, 7, 3, 2, 10, 6],
    symmetries: [4, 6, 8],
    trail: [0.0, 0.0],
    particles: [0.15, 0.35],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [1],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.7, 1.15],
  },
  // 11: MilkDrop Hyper-Warp — elevated multi-mode chromatic feedback playground
  {
    palettes: ALL_PALETTES,
    symmetries: [6, 8, 10, 12],
    trail: [0.95, 1.0],
    particles: [0.45, 0.75],
    particleMode: 3,
    warpKinds: [1, 2, 3, 0],
    waveModes: [3, 4, 5, 2, 1],
    zoom: [1.01, 1.036],
    decay: [0.935, 0.972],
    speed: [0.85, 1.35],
  },
  // 12: DNA Helix — 3D bioluminescent double helix with spectrum rungs
  {
    palettes: [2, 0, 8, 6, 5, 4],
    symmetries: [6, 8],
    trail: [0.1, 0.2],
    particles: [0.4, 0.65],
    particleMode: 2,
    warpKinds: [5, 4],
    waveModes: [2, 3],
    zoom: [1.006, 1.014],
    decay: [0.84, 0.89],
    speed: [0.8, 1.25],
  },
  // 13: Audio Matrix — cyberpunk falling digital rain tied to 64 FFT bands
  {
    palettes: [4, 2, 0, 8, 9, 10],
    symmetries: [6, 8],
    trail: [0.0, 0.0],
    particles: [0.15, 0.35],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [0],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.85, 1.35],
  },
  // 14: Cymatics — Chladni acoustic resonance plate standing waves
  {
    palettes: [7, 1, 5, 0, 8, 11],
    symmetries: [6, 8, 10],
    trail: [0.12, 0.22],
    particles: [0.25, 0.45],
    particleMode: 3,
    warpKinds: [5, 1],
    waveModes: [1, 4],
    zoom: [1.004, 1.012],
    decay: [0.84, 0.9],
    speed: [0.75, 1.2],
  },
  // 15: Voronoi Cells — bioluminescent cellular membranes & glowing nuclei
  {
    palettes: [2, 8, 5, 6, 3, 11],
    symmetries: [6, 8],
    trail: [0.0, 0.0],
    particles: [0.2, 0.4],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [1],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.75, 1.2],
  },
  // 16: Metaballs — 3D-lit liquid neon lava-lamp blobs fusing & splitting
  {
    palettes: [1, 3, 10, 6, 0, 11],
    symmetries: [6, 8],
    trail: [0.0, 0.0],
    particles: [0.2, 0.4],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [1],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.8, 1.25],
  },
  // 17: Laser Show — volumetric arena concert beams, fans & haze
  {
    palettes: [0, 4, 9, 10, 11, 6],
    symmetries: [6, 8],
    trail: [0.14, 0.24],
    particles: [0.35, 0.6],
    particleMode: 2,
    warpKinds: [4, 5],
    waveModes: [0, 5],
    zoom: [1.005, 1.015],
    decay: [0.82, 0.88],
    speed: [0.9, 1.4],
  },
  // 18: Topographic — glowing cartographic elevation isolines
  {
    palettes: [2, 7, 8, 1, 0, 4],
    symmetries: [6, 8],
    trail: [0.0, 0.0],
    particles: [0.15, 0.3],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [0],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.7, 1.15],
  },
  // 19: Vector Scope — retro CRT phosphor X-Y Lissajous oscilloscope
  {
    palettes: [4, 2, 0, 8, 1, 7],
    symmetries: [4, 6],
    trail: [0.22, 0.35],
    particles: [0.0, 0.12],
    particleMode: 3,
    warpKinds: [5],
    waveModes: [3, 0],
    zoom: [1.0, 1.003],
    decay: [0.86, 0.91],
    speed: [0.85, 1.2],
  },
  // 20: Solar Eclipse — total eclipse corona, prominence loops & diamond ring
  {
    palettes: [1, 7, 9, 6, 8, 3],
    symmetries: [6, 8],
    trail: [0.08, 0.16],
    particles: [0.55, 0.8],
    particleMode: 0,
    warpKinds: [3, 5],
    waveModes: [1],
    zoom: [1.008, 1.018],
    decay: [0.82, 0.87],
    speed: [0.75, 1.15],
  },
  // 21: Infinity Mirror — nested rotating neon polygonal portal corridor
  {
    palettes: [0, 10, 6, 9, 4, 11],
    symmetries: [4, 6, 8],
    trail: [0.12, 0.22],
    particles: [0.4, 0.65],
    particleMode: 1,
    warpKinds: [3, 0],
    waveModes: [1, 4],
    zoom: [1.02, 1.04],
    decay: [0.83, 0.89],
    speed: [0.85, 1.35],
  },
  // 22: Ocean Waves — 3D perspective glowing wireframe sea & moonlight
  {
    palettes: [8, 2, 0, 3, 6, 10],
    symmetries: [6, 8],
    trail: [0.0, 0.0],
    particles: [0.25, 0.45],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [0],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.8, 1.25],
  },
  // 23: Spirograph — precision hypotrochoid / guilloche laser rosettes
  {
    palettes: [5, 0, 3, 11, 7, 10],
    symmetries: [5, 6, 7, 8, 10],
    trail: [0.16, 0.28],
    particles: [0.15, 0.35],
    particleMode: 3,
    warpKinds: [0, 1, 5],
    waveModes: [4, 3],
    zoom: [1.006, 1.016],
    decay: [0.86, 0.91],
    speed: [0.75, 1.2],
  },
  // 24: Fireworks — audio-triggered bursting pyrotechnic shells
  {
    palettes: [1, 5, 11, 3, 0, 10],
    symmetries: [8, 10],
    trail: [0.22, 0.34],
    particles: [0.55, 0.8],
    particleMode: 3,
    warpKinds: [4, 5],
    waveModes: [4, 1],
    zoom: [1.004, 1.012],
    decay: [0.85, 0.9],
    speed: [0.85, 1.3],
  },
  // 25: Hex Hive — audio-reactive honeycomb LED wall & shockwaves
  {
    palettes: [0, 4, 1, 10, 2, 11],
    symmetries: [6],
    trail: [0.0, 0.0],
    particles: [0.15, 0.35],
    particleMode: 3,
    warpKinds: [5],
    waveModes: [1],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.85, 1.3],
  },
  // 26: Prism Caustics — RGB-dispersed optical crystal refraction web
  {
    palettes: [5, 8, 0, 3, 6, 10],
    symmetries: [6, 8],
    trail: [0.08, 0.16],
    particles: [0.25, 0.45],
    particleMode: 2,
    warpKinds: [5, 1],
    waveModes: [3, 4],
    zoom: [1.006, 1.014],
    decay: [0.82, 0.88],
    speed: [0.75, 1.2],
  },
  // 27: Radar Sweep — tactical sonar sweep, range rings & audio target pings
  {
    palettes: [4, 2, 0, 8, 1, 9],
    symmetries: [8, 12],
    trail: [0.0, 0.0],
    particles: [0.15, 0.3],
    particleMode: 0,
    warpKinds: [5],
    waveModes: [1],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.8, 1.2],
  },
  // 28: 3D Torus — raymarched audio-carved sculptural glowing donut
  {
    palettes: [10, 0, 1, 5, 6, 7],
    symmetries: [6, 8],
    trail: [0.1, 0.18],
    particles: [0.4, 0.65],
    particleMode: 0,
    warpKinds: [0, 5],
    waveModes: [1, 2],
    zoom: [1.008, 1.018],
    decay: [0.83, 0.88],
    speed: [0.8, 1.25],
  },
  // 29: City Skyline — cyberpunk equalizer metropolis & rippled water reflections
  {
    palettes: [10, 0, 3, 1, 6, 9],
    symmetries: [6, 8],
    trail: [0.0, 0.0],
    particles: [0.3, 0.55],
    particleMode: 2,
    warpKinds: [5],
    waveModes: [0],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.8, 1.25],
  },
  // 30: Warp Speed — hyperspace jump light-speed streaks & shock rings
  {
    palettes: [8, 0, 6, 5, 1, 10],
    symmetries: [8, 12],
    trail: [0.16, 0.28],
    particles: [0.75, 1.0],
    particleMode: 1,
    warpKinds: [3],
    waveModes: [1],
    zoom: [1.03, 1.055],
    decay: [0.84, 0.89],
    speed: [0.95, 1.45],
  },
  // 31: Sacred Tiling — interlocking Girih Islamic star rosette mosaic
  {
    palettes: [7, 5, 1, 3, 2, 6],
    symmetries: [8, 12],
    trail: [0.0, 0.0],
    particles: [0.15, 0.3],
    particleMode: 3,
    warpKinds: [5],
    waveModes: [4],
    zoom: [1.0, 1.0],
    decay: [0.7, 0.75],
    speed: [0.75, 1.2],
  },
];

const lerp = (lo: number, hi: number, t: number) => lo + (hi - lo) * t;
const pickFrom = <T>(arr: readonly T[], r: () => number): T => arr[Math.floor(r() * arr.length) % arr.length];

/** Build a scene for a specific visual world (or a random world if omitted). */
export function pickScene(r: () => number = Math.random, forcedWorld?: number): Scene {
  const world =
    forcedWorld !== undefined
      ? ((Math.floor(forcedWorld) % WORLD_COUNT) + WORLD_COUNT) % WORLD_COUNT
      : Math.floor(r() * WORLD_COUNT) % WORLD_COUNT;
  const spec = WORLD_SPECS[world];
  const inward = world === 11 && r() < 0.25;
  const zoom = inward ? 0.978 + r() * 0.014 : lerp(spec.zoom[0], spec.zoom[1], r());

  return {
    world,
    name: WORLD_NAMES[world],
    palette: pickFrom(spec.palettes, r),
    variant: r(),
    symmetry: pickFrom(spec.symmetries, r),
    speed: lerp(spec.speed[0], spec.speed[1], r()),
    intensity: 0.85 + r() * 0.4,
    hueOffset: r(),
    trail: lerp(spec.trail[0], spec.trail[1], r()),
    particles: lerp(spec.particles[0], spec.particles[1], r()),
    particleMode: spec.particleMode,
    warpKind: pickFrom(spec.warpKinds, r),
    zoom,
    rot: (r() - 0.5) * (world === 11 ? 0.022 : 0.014),
    warp: (world === 11 ? 0.002 : 0.001) + r() * (world === 11 ? 0.008 : 0.004),
    warpFreq: 2.5 + r() * 9.5,
    decay: lerp(spec.decay[0], spec.decay[1], r()),
    hueShift: (r() - 0.5) * 0.016,
    waveMode: pickFrom(spec.waveModes, r),
    waveSize: 0.75 + r() * 0.55,
    cx: 0.5 + (r() - 0.5) * (world === 11 ? 0.14 : 0.06),
    cy: 0.5 + (r() - 0.5) * (world === 11 ? 0.14 : 0.06),
    echo: world === 11 ? (r() < 0.55 ? 0.28 + r() * 0.42 : 0) : r() < 0.2 ? 0.18 + r() * 0.2 : 0,
  };
}

/**
 * A shuffled picker that visits every visual world before repeating any, and never picks the
 * same world twice in a row across reshuffles.
 */
export function createSceneDeck(r: () => number = Math.random): () => Scene {
  let bag: number[] = [];
  let lastWorld = -1;

  const refill = () => {
    bag = Array.from({ length: WORLD_COUNT }, (_, i) => i);
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    // Avoid drawing the same world back-to-back across deck boundaries.
    if (bag.length > 1 && bag[bag.length - 1] === lastWorld) {
      const swap = Math.floor(r() * (bag.length - 1));
      [bag[bag.length - 1], bag[swap]] = [bag[swap], bag[bag.length - 1]];
    }
  };

  return () => {
    if (bag.length === 0) refill();
    const world = bag.pop()!;
    lastWorld = world;
    return pickScene(r, world);
  };
}

/** One scene per song: a new song blends into the next scene over this long. */
export const SCENE_BLEND_S = 3;
/** A scene asked for by hand blends in faster: the click should visibly do something. */
export const SKIP_BLEND_S = 1;

export class Scenes {
  private from: Scene;
  private to: Scene;
  /** When the current blend began; null until the first frame, so the first scene's age
   *  counts from when the view starts drawing, not from when the page loaded. */
  private at: number | null = null;
  /** How long the current blend takes. */
  private blendS = SCENE_BLEND_S;
  /** A new scene was asked for, to start on the next frame. */
  private skipping = false;
  /** A new song started: move on at the next frame, at the usual pace. */
  private advancing = false;
  /** Pre-picked target when `skip()` is called so the caller can show the new scene's name immediately. */
  private pending: Scene | null = null;

  constructor(private readonly pick: () => Scene = createSceneDeck()) {
    this.from = pick();
    this.to = this.from;
  }

  /** Name of the active (or incoming) visual world. */
  get currentName(): string {
    return (this.pending ?? this.to).name;
  }

  /** Number of the active (or incoming) visual world. */
  get currentWorld(): number {
    return (this.pending ?? this.to).world;
  }

  /** Full transition state at time `t` (seconds): both worlds, eased blend factor, and mixed params. */
  frame(t: number): SceneFrame {
    this.at ??= t;
    const age = t - this.at;
    if (this.skipping || this.advancing) {
      // The next blend starts from wherever this one has got to.
      this.from = this.blend(age);
      this.to = this.pending ?? this.pick();
      this.pending = null;
      this.at = t;
      this.blendS = this.skipping ? SKIP_BLEND_S : SCENE_BLEND_S;
      this.skipping = false;
      this.advancing = false;
      return { from: this.from, to: this.to, blend: 0, mixed: this.from };
    }
    const k = Math.min(1, Math.max(0, age / this.blendS));
    const e = k * k * (3 - 2 * k);
    return { from: this.from, to: this.to, blend: e, mixed: this.blend(age) };
  }

  /** The blended scene at time `t` (seconds). */
  now(t: number): Scene {
    return this.frame(t).mixed;
  }

  /** A new song started: the next scene blends in on the next frame. A skip already asked for
   *  wins, at its faster pace. */
  nextSong() {
    this.advancing = true;
  }

  /** Move on to a new scene at the next frame, whatever this one's age. Returns the new scene's name. */
  skip(): string {
    this.pending ??= this.pick();
    this.skipping = true;
    return this.pending.name;
  }

  private blend(age: number): Scene {
    const k = Math.min(1, Math.max(0, age / this.blendS));
    const e = k * k * (3 - 2 * k);
    const a = this.from;
    const b = this.to;
    const mix = (x: number, y: number) => x + (y - x) * e;
    const active = e < 0.5 ? a : b;
    return {
      world: active.world,
      name: active.name,
      palette: active.palette,
      variant: mix(a.variant, b.variant),
      symmetry: active.symmetry,
      speed: mix(a.speed, b.speed),
      intensity: mix(a.intensity, b.intensity),
      hueOffset: mix(a.hueOffset, b.hueOffset),
      trail: mix(a.trail, b.trail),
      particles: mix(a.particles, b.particles),
      particleMode: active.particleMode,
      warpKind: active.warpKind,
      zoom: mix(a.zoom, b.zoom),
      rot: mix(a.rot, b.rot),
      warp: mix(a.warp, b.warp),
      warpFreq: mix(a.warpFreq, b.warpFreq),
      decay: mix(a.decay, b.decay),
      hueShift: mix(a.hueShift, b.hueShift),
      waveMode: active.waveMode,
      waveSize: mix(a.waveSize, b.waveSize),
      cx: mix(a.cx, b.cx),
      cy: mix(a.cy, b.cy),
      echo: mix(a.echo, b.echo),
    };
  }
}
