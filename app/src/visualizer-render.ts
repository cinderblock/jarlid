/// <reference types="@webgpu/types" />
// The visualizer's renderer, for any canvas: the lyrics pane, behind the main window, or the
// visualizer's own window (visualizer.ts and visualizer-window.ts place them).
//
// The page has no audio of its own (Rust decodes and plays it), so the 64-band FFT spectrum and
// 256-point waveform are measured in Rust (visualizer.rs) from what the speaker is playing. Each
// animation frame asks for the next one as raw floats, the way a Web Audio page polls its
// analyser: frames come at the display's rate, and stop with the drawing when the window is
// hidden or minimised.
//
// Drawn with WebGPU across 32 distinct procedural, 3D raymarched, fractal, fluid, spectrum,
// particle, and multi-mode feedback worlds (visualizer-shaders.ts & visualizer-scenes.ts).
// Each world's present shader compiles lazily on first visit and stays cached on the shared GPU
// device, keeping startup fast and shader register pressure low. Feedback trails stay capped at
// 720p. The worlds draw at native resolution when the GPU keeps up, and otherwise at a lower one
// chosen from each frame's GPU time, measured with timestamp queries (visualizer-scale.ts), then
// scaled up to the canvas. Particles always draw at native resolution.
//
// If WebGPU won't start, the view says so rather than quietly showing nothing, and keeps asking
// while it is shown: a refusal is often only until the GPU process has finished restarting.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { BEAT_LEN, BeatFeed, CUE_SLOTS } from "./visualizer-beat";
import { NOTE_SLOTS, NoteFeed } from "./visualizer-notes";
import { RenderScale } from "./visualizer-scale";
import { Scenes, type Scene } from "./visualizer-scenes";
import { BANDS, BASE_SHADER, PARTICLE_COUNT, WAVE, worldShader } from "./visualizer-shaders";

/** Per frame from Rust (visualizer.rs): the bands, the level, the low end, the onset pulse,
 *  the waveform, then where the song's beats are (visualizer-beat.ts). */
const FRAME_LEN = BANDS + 3 + WAVE + BEAT_LEN;
const BEAT_AT = BANDS + 3 + WAVE;
/** Matches the views' fade in styles.css, so drawing stops only once it is out of sight. */
const FADE_MS = 600;

// ---- the analysis feed, one per page -----------------------------------------------

let latest = new Float32Array(FRAME_LEN);
/** When `latest` was asked for (`performance.now()`): its beat timings are as of then. */
let latestAt = 0;
let asking = false;
/** Why the last question failed, for the views to stop on rather than ask again forever. */
let feedError: unknown = null;

/** Ask for the next frame, to draw on the next animation frame. One question at a time, however
 *  many views on the page are drawing. */
function pull() {
  if (asking) return;
  asking = true;
  const askedAt = performance.now();
  invoke<ArrayBuffer>("visualizer_frame")
    .then((data) => {
      latest = new Float32Array(data);
      latestAt = askedAt;
    })
    .catch((e) => (feedError = e))
    .finally(() => (asking = false));
}

// ---- which song is playing, one listener per page -----------------------------------
// One scene per song: each view moves on when this count goes up.

let songKey: string | null = null;
let songSerial = 0;

void listen<{ id?: string; title: string; artist: string; album: string }>("engine://nowplaying", (e) => {
  const np = e.payload;
  if (!np.id && !np.title) return;
  const key = np.id || `${np.title}|${np.artist}|${np.album}`;
  if (key === songKey) return;
  // The first song this page hears of is the one its first scene is already showing.
  if (songKey !== null) songSerial++;
  songKey = key;
}).catch((e) => console.error("visualizer: could not listen for song changes", e));

// ---- WebGPU, shared by the page's views ------------------------------------------

/** The feedback image: two textures, each frame drawn into one from the other. */
const FEEDBACK_FORMAT: GPUTextureFormat = "rgba16float";
/** The feedback image's most pixels, about 1280 × 720; the present pass scales it to the
 *  canvas while rendering native-resolution procedural worlds and crisp particles on top. */
const FEEDBACK_MAX_PX = 1280 * 720;
/** The steady clock starts over here, to keep it exact in the shader's 32-bit floats. */
const STEADY_WRAP_S = 240;
/** The hue clock starts over here. Worlds use it times 0.2, 0.25, and 0.4, so it wraps where each
 *  of those is a whole number of turns: wrapping at 1 snapped the whole picture to a new colour. */
const HUE_WRAP = 20;
/** How fast the soft pulse rises to a hit, in seconds. */
const SOFT_RISE_S = 0.03;

const ADD_BLEND: GPUBlendComponent = { srcFactor: "one", dstFactor: "one", operation: "add" };

interface Core {
  device: GPUDevice;
  /** Whether the GPU can time passes, which the render scale needs. */
  timestamps: boolean;
  format: GPUTextureFormat;
  texLayout: GPUBindGroupLayout;
  dataLayout: GPUBindGroupLayout;
  texPipeLayout: GPUPipelineLayout;
  warp: GPURenderPipeline;
  wave: GPURenderPipeline;
  partFb: GPURenderPipeline;
  partScreen: GPURenderPipeline;
  upscale: GPURenderPipeline;
  worldPipelines: Map<number, GPURenderPipeline>;
  sampler: GPUSampler;
}

let core: Promise<Core> | null = null;
const views = new Set<VisualizerView>();

/** The page's GPU, started once and shared. A failed start is forgotten, so the next view to
 *  ask starts again rather than inheriting the failure for the life of the page. */
function getCore(): Promise<Core> {
  if (!core) {
    const starting = initCore();
    core = starting;
    starting.catch(() => {
      if (core === starting) core = null;
    });
  }
  return core;
}

/** Lazily compile and cache the tiny present pipeline for one visual world. */
function getWorldPipeline(c: Core, worldId: number): GPURenderPipeline {
  let pipe = c.worldPipelines.get(worldId);
  if (!pipe) {
    const module = c.device.createShaderModule({ code: worldShader(worldId) });
    pipe = c.device.createRenderPipeline({
      layout: c.texPipeLayout,
      vertex: { module, entryPoint: "full_vs" },
      fragment: {
        module,
        entryPoint: "present_fs",
        targets: [{ format: c.format, blend: { color: ADD_BLEND, alpha: ADD_BLEND } }],
      },
    });
    c.worldPipelines.set(worldId, pipe);
  }
  return pipe;
}

/** How long a view waits before asking for the GPU again, at first and at most. Just after the
 *  GPU process is reset (its watchdog kills it on a driver hang), Chromium refuses adapters for
 *  a while, so a refusal is often only for now. */
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;

async function initCore(): Promise<Core> {
  if (!navigator.gpu) throw new Error("navigator.gpu is missing");
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("no GPU adapter");
  // Timing each frame on the GPU lets the worlds draw at a lower resolution when it can't keep
  // up. Without timestamps, they always draw at full resolution.
  const timestamps = adapter.features.has("timestamp-query");
  if (!timestamps) console.warn("visualizer: the GPU can't time frames, so the worlds always draw at full resolution");
  const device = await adapter.requestDevice(timestamps ? { requiredFeatures: ["timestamp-query"] } : {});
  device.lost.then((info) => {
    // A driver reset or update: every view builds again on a new device. A second failure
    // there is reported like the first.
    console.warn("visualizer: GPU device lost", info.reason, info.message);
    core = null;
    views.forEach((v) => v.restart());
  });
  const format = navigator.gpu.getPreferredCanvasFormat();
  const module = device.createShaderModule({ code: BASE_SHADER });
  const both = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;

  const texLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: both, buffer: { type: "uniform" } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
      { binding: 3, visibility: both, buffer: { type: "read-only-storage" } },
      { binding: 4, visibility: both, buffer: { type: "read-only-storage" } },
      { binding: 5, visibility: both, buffer: { type: "read-only-storage" } },
    ],
  });
  const dataLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: both, buffer: { type: "uniform" } },
      { binding: 3, visibility: both, buffer: { type: "read-only-storage" } },
      { binding: 4, visibility: both, buffer: { type: "read-only-storage" } },
      { binding: 5, visibility: both, buffer: { type: "read-only-storage" } },
    ],
  });

  const texPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [texLayout] });
  const dataPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [dataLayout] });

  return {
    device,
    timestamps,
    format,
    texLayout,
    dataLayout,
    texPipeLayout,
    warp: device.createRenderPipeline({
      layout: texPipeLayout,
      vertex: { module, entryPoint: "full_vs" },
      fragment: { module, entryPoint: "warp_fs", targets: [{ format: FEEDBACK_FORMAT }] },
    }),
    wave: device.createRenderPipeline({
      layout: dataPipeLayout,
      vertex: { module, entryPoint: "wave_vs" },
      fragment: {
        module,
        entryPoint: "wave_fs",
        targets: [{ format: FEEDBACK_FORMAT, blend: { color: ADD_BLEND, alpha: ADD_BLEND } }],
      },
      primitive: { topology: "triangle-strip" },
    }),
    partFb: device.createRenderPipeline({
      layout: dataPipeLayout,
      vertex: { module, entryPoint: "part_fb_vs" },
      fragment: {
        module,
        entryPoint: "part_fb_fs",
        targets: [{ format: FEEDBACK_FORMAT, blend: { color: ADD_BLEND, alpha: ADD_BLEND } }],
      },
    }),
    partScreen: device.createRenderPipeline({
      layout: dataPipeLayout,
      vertex: { module, entryPoint: "part_screen_vs" },
      fragment: {
        module,
        entryPoint: "part_screen_fs",
        targets: [{ format, blend: { color: ADD_BLEND, alpha: ADD_BLEND } }],
      },
    }),
    upscale: device.createRenderPipeline({
      layout: texPipeLayout,
      vertex: { module, entryPoint: "full_vs" },
      fragment: { module, entryPoint: "upscale_fs", targets: [{ format }] },
    }),
    worldPipelines: new Map(),
    sampler: device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "mirror-repeat",
      addressModeV: "mirror-repeat",
    }),
  };
}

// ---- a view ------------------------------------------------------------------

/**
 * What the picture is laid over.
 * - `pane`: light over a dark theme's pane; on a light theme, a dark screen of its own, since
 *   light over light washes out to pastels.
 * - `behind`: always light over whatever is beneath (the window's own background).
 * - `screen`: always on black (the visualizer's own window).
 */
export type Backdrop = "pane" | "behind" | "screen";

/** The uniform block: 14 vec4f slots and the cue slots = 80 floats (320 bytes). See `struct U`
 *  in visualizer-shaders.ts. */
const U_CUES = 56;
const U_NOTES = U_CUES + 4 * CUE_SLOTS;
const U_FLOATS = U_NOTES + 4 * NOTE_SLOTS;

interface Target {
  c: Core;
  context: GPUCanvasContext;
  uniforms: GPUBuffer;
  uniformsPrev: GPUBuffer;
  waveBuf: GPUBuffer;
  bandsBuf: GPUBuffer;
  peaksBuf: GPUBuffer;
  dataBind: GPUBindGroup;
  frames: {
    size: [number, number];
    tex: GPUTexture[];
    views: GPUTextureView[];
    texBind: GPUBindGroup[];
    texBindPrev: GPUBindGroup[];
  } | null;
  /** Which of the two textures holds the last frame. */
  cur: number;
  /** Whether the feedback textures hold non-black trails that should clear when unused. */
  feedbackDirty: boolean;
  /** Canvas-sized, for the worlds to draw into the top-left of at a lower resolution; made the
   *  first time they do. */
  lowRes: { size: [number, number]; tex: GPUTexture; view: GPUTextureView; bind: GPUBindGroup } | null;
  /** GPU timestamps, one frame's at a time: [0] the frame's first pass begins, [1] the world pass
   *  begins, [2] it ends, [3] the frame's last pass ends. */
  timer: { query: GPUQuerySet; resolve: GPUBuffer; read: GPUBuffer; busy: boolean } | null;
}

export class VisualizerView {
  private shown = false;
  private raf = 0;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private failed = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryMs = RETRY_FIRST_MS;
  private building: Promise<void> | null = null;
  private target: Target | null = null;
  private readonly scenes: Scenes;
  private readonly u = new Float32Array(U_FLOATS);
  private readonly uPrev = new Float32Array(U_FLOATS);
  private readonly peaks = new Float32Array(BANDS);
  private lastNow = 0;
  private waveHue = Math.random();
  private energyClock = Math.random() * 10;
  private bassClock = Math.random() * 10;
  private beatPhase = 0;
  /** The pulse, rising over [`SOFT_RISE_S`] instead of in one frame. */
  private softPulse = 0;
  /** The spectral centroid and level, eased over seconds: for a picture that should follow the
   *  music's register and loudness without twitching on every note. */
  private slowCentroid = 0.3;
  private slowLevel = 0;
  /** The song this view's scene belongs to (`songSerial`). */
  private songSeen = songSerial;
  private readonly beats = new BeatFeed();
  private readonly notes = new NoteFeed();
  private readonly renderScale = new RenderScale();
  private themeCheckedAt = -Infinity;
  private lightTheme = false;
  /** The canvas's size in device pixels, as last laid out. */
  private size: [number, number] = [1, 1];

  /**
   * `stage` gets the class `on` while showing, for the fade; `message` takes the reason if
   * WebGPU fails.
   */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly stage: HTMLElement,
    private readonly message: HTMLElement,
    private readonly backdrop: Backdrop,
    pick?: () => Scene
  ) {
    this.scenes = new Scenes(pick);
    views.add(this);
    new ResizeObserver(([entry]) => {
      const box = entry.devicePixelContentBoxSize[0];
      this.size = [Math.max(1, box.inlineSize), Math.max(1, box.blockSize)];
    }).observe(canvas, { box: "device-pixel-content-box" });
  }

  /** Show the picture, or fade it out. Idempotent. A view that failed shows its reason
   *  instead, and fades the same way. */
  setShown(on: boolean) {
    if (on === this.shown) return;
    this.shown = on;
    this.stage.classList.toggle("on", on);
    if (on) {
      if (this.stopTimer !== null) {
        clearTimeout(this.stopTimer);
        this.stopTimer = null;
      }
      this.renderScale.reset();
      void this.start();
    } else {
      // Out of sight, there is nothing to ask for the GPU for; showing again asks at once.
      if (this.retryTimer !== null) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      this.stopTimer = setTimeout(() => {
        this.stopTimer = null;
        cancelAnimationFrame(this.raf);
        this.raf = 0;
        // Out of sight: the feedback and low-resolution textures go back.
        this.target?.frames?.tex.forEach((x) => x.destroy());
        this.target?.lowRes?.tex.destroy();
        if (this.target) {
          this.target.frames = null;
          this.target.lowRes = null;
        }
      }, FADE_MS);
    }
  }

  /** Called when a different world starts to show. */
  onWorld: (() => void) | null = null;
  private worldSeen = -1;

  /** Whether this view is on screen (or fading in). */
  get isShown() {
    return this.shown;
  }

  /** Name of the active (or incoming) visual world. */
  get currentSceneName(): string {
    return this.scenes.currentName;
  }

  /** Number of the active (or incoming) visual world. */
  get currentWorld(): number {
    return this.scenes.currentWorld;
  }

  /** A new scene now rather than at the next song. Returns its name. */
  skipScene(): string {
    return this.scenes.skip();
  }

  /** Build again after the GPU device was lost. */
  restart() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.target = null;
    if (this.shown && !this.failed) void this.ensureBuilt();
  }

  private async start() {
    if (this.failed) return;
    await this.ensureBuilt();
  }

  /** One build at a time: shown, hidden and shown again while the GPU is still starting would
   *  otherwise build twice and leave one target orphaned. */
  private ensureBuilt() {
    this.building ??= this.build().finally(() => (this.building = null));
    return this.building;
  }

  private async build() {
    try {
      if (!this.target) {
        const c = await getCore();
        const context = this.canvas.getContext("webgpu");
        if (!context) throw new Error("the canvas has no WebGPU context");
        // Premultiplied: the picture is light laid over what is beneath the canvas.
        context.configure({ device: c.device, format: c.format, alphaMode: "premultiplied" });
        const uniforms = c.device.createBuffer({
          size: U_FLOATS * 4,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        const uniformsPrev = c.device.createBuffer({
          size: U_FLOATS * 4,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        const waveBuf = c.device.createBuffer({
          size: WAVE * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        const bandsBuf = c.device.createBuffer({
          size: BANDS * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        const peaksBuf = c.device.createBuffer({
          size: BANDS * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        const dataBind = c.device.createBindGroup({
          layout: c.dataLayout,
          entries: [
            { binding: 0, resource: { buffer: uniforms } },
            { binding: 3, resource: { buffer: waveBuf } },
            { binding: 4, resource: { buffer: bandsBuf } },
            { binding: 5, resource: { buffer: peaksBuf } },
          ],
        });
        this.target = {
          c,
          context,
          uniforms,
          uniformsPrev,
          waveBuf,
          bandsBuf,
          peaksBuf,
          dataBind,
          frames: null,
          cur: 0,
          feedbackDirty: false,
          lowRes: null,
          timer: c.timestamps
            ? {
                query: c.device.createQuerySet({ type: "timestamp", count: 4 }),
                resolve: c.device.createBuffer({
                  size: 32,
                  usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
                }),
                read: c.device.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
                busy: false,
              }
            : null,
        };
      }
    } catch (e) {
      this.waitForGpu(e);
      return;
    }
    this.retryMs = RETRY_FIRST_MS;
    this.hideReason();
    const t = this.target;
    if (this.shown && !this.failed && this.raf === 0) {
      this.raf = requestAnimationFrame((now) => this.draw(t, now));
    }
  }

  /** Stop for good and show why. The view still fades in and out with `setShown`, so the
   *  reason is on screen only where the picture would have been. */
  private fail(why: string) {
    console.error(why);
    this.failed = true;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.showReason(why);
  }

  /** No GPU for now: say so where the picture would be, and ask again while shown, waiting
   *  longer each time. One refusal must not end the visualizer for the life of the page: after
   *  a GPU process reset the main window asked again at once, was refused, and stayed blank
   *  while a window opened later drew fine. */
  private waitForGpu(e: unknown) {
    const why = `The visualizer needs WebGPU, and the graphics driver isn't providing it (${e}). Trying again.`;
    console.error(why);
    this.showReason(why);
    if (!this.shown || this.retryTimer !== null) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(RETRY_MAX_MS, wait * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.shown && !this.failed) void this.ensureBuilt();
    }, wait);
  }

  private showReason(why: string) {
    this.message.textContent = why;
    this.message.hidden = false;
    this.canvas.hidden = true;
  }

  private hideReason() {
    this.message.hidden = true;
    this.canvas.hidden = false;
  }

  /** The feedback textures at `w` × `h`, starting black. */
  private sizeFrames(t: Target, w: number, h: number) {
    if (t.frames && t.frames.size[0] === w && t.frames.size[1] === h) return t.frames;
    t.frames?.tex.forEach((x) => x.destroy());
    const { device } = t.c;
    const tex = [0, 1].map(() =>
      device.createTexture({
        size: [w, h],
        format: FEEDBACK_FORMAT,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      })
    );
    const views = tex.map((x) => x.createView());
    const makeBind = (buf: GPUBuffer, view: GPUTextureView) =>
      device.createBindGroup({
        layout: t.c.texLayout,
        entries: [
          { binding: 0, resource: { buffer: buf } },
          { binding: 1, resource: t.c.sampler },
          { binding: 2, resource: view },
          { binding: 3, resource: { buffer: t.waveBuf } },
          { binding: 4, resource: { buffer: t.bandsBuf } },
          { binding: 5, resource: { buffer: t.peaksBuf } },
        ],
      });
    t.frames = {
      size: [w, h],
      tex,
      views,
      texBind: views.map((v) => makeBind(t.uniforms, v)),
      texBindPrev: views.map((v) => makeBind(t.uniformsPrev, v)),
    };
    t.cur = 0;
    t.feedbackDirty = false;
    return t.frames;
  }

  /** The canvas-sized texture the worlds draw into at a lower resolution. */
  private sizeLowRes(t: Target, w: number, h: number) {
    if (t.lowRes && t.lowRes.size[0] === w && t.lowRes.size[1] === h) return t.lowRes;
    t.lowRes?.tex.destroy();
    const { device } = t.c;
    const tex = device.createTexture({
      size: [w, h],
      format: t.c.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const view = tex.createView();
    const bind = device.createBindGroup({
      layout: t.c.texLayout,
      entries: [
        { binding: 0, resource: { buffer: t.uniforms } },
        { binding: 1, resource: t.c.sampler },
        { binding: 2, resource: view },
        { binding: 3, resource: { buffer: t.waveBuf } },
        { binding: 4, resource: { buffer: t.bandsBuf } },
        { binding: 5, resource: { buffer: t.peaksBuf } },
      ],
    });
    t.lowRes = { size: [w, h], tex, view, bind };
    return t.lowRes;
  }

  private draw(t: Target, now: number) {
    try {
      this.frame(t, now);
    } catch (e) {
      // Stop rather than throw the same thing sixty times a second.
      this.raf = 0;
      this.fail(`The visualizer stopped: ${e}`);
      return;
    }
    this.raf = requestAnimationFrame((n) => this.draw(t, n));
  }

  private frame(t: Target, now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - (this.lastNow || now)) / 1000));
    this.lastNow = now;

    if (feedError !== null) throw new Error(`the player sent no analysis (${feedError})`);
    // For the next frame; this one draws the last answer.
    pull();

    const canvas = this.canvas;
    const [w, h] = this.size;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const fbScale = Math.min(1, Math.sqrt(FEEDBACK_MAX_PX / (w * h)));
    const fw = Math.max(1, Math.round(w * fbScale));
    const fh = Math.max(1, Math.round(h * fbScale));
    const frames = this.sizeFrames(t, fw, fh);

    // The theme changes rarely; reading styles every frame would be waste.
    if (this.backdrop === "pane" && now - this.themeCheckedAt > 500) {
      this.themeCheckedAt = now;
      const bg = rgb(getComputedStyle(document.body).backgroundColor);
      this.lightTheme = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2] > 0.5;
    }
    const opaque = this.backdrop === "screen" || (this.backdrop === "pane" && this.lightTheme);

    // Update smoothly falling peak-hold spectrum & derived dynamics
    const peakFall = dt * 0.42;
    let weightSum = 0;
    let weightedIdx = 0;
    for (let i = 0; i < BANDS; i++) {
      const b = latest[i];
      this.peaks[i] = Math.max(b, Math.max(0, this.peaks[i] - peakFall));
      weightSum += b;
      weightedIdx += b * (i / (BANDS - 1));
    }

    const time = now / 1000;
    const bass = mean(latest, 0, 12);
    const lowMid = mean(latest, 12, 24);
    const highMid = mean(latest, 24, 44);
    const treb = mean(latest, 44, BANDS);
    const level = latest[BANDS];
    const low = latest[BANDS + 1];
    // The beat timings as of now, not as of when they were asked for.
    const beatBlock = latest.slice(BEAT_AT, BEAT_AT + BEAT_LEN);
    const age = Math.max(0, now - latestAt) / 1000;
    beatBlock[1] += age;
    for (let k = 5; k < BEAT_LEN; k += 3) beatBlock[k] -= age;
    const playing = beatBlock[0] > 0.5 || level > 0.01;
    const beat = this.beats.step(beatBlock, latest[BANDS + 2], time, playing);
    const pulse = beat.pulse;
    this.softPulse =
      pulse > this.softPulse ? this.softPulse + (pulse - this.softPulse) * (1 - Math.exp(-dt / SOFT_RISE_S)) : pulse;
    const centroid = weightSum > 1e-4 ? weightedIdx / weightSum : 0.35;

    // Audio-reactive phase clocks: surge on beats and bass, drift calmly in quiet passages
    this.waveHue = (this.waveHue + dt * (0.04 + 0.35 * pulse + 0.08 * centroid)) % HUE_WRAP;
    this.energyClock += dt * (0.45 + 1.15 * level + 0.85 * pulse);
    this.bassClock += dt * (0.35 + 1.35 * bass + 1.45 * pulse);
    this.beatPhase += dt * (0.3 + 2.0 * pulse);

    const slowK = 1 - Math.exp(-dt / 2.5);
    this.slowCentroid += (centroid - this.slowCentroid) * slowK;
    this.slowLevel += (level - this.slowLevel) * (1 - Math.exp(-dt / 1.2));

    if (this.songSeen !== songSerial) {
      this.songSeen = songSerial;
      this.scenes.nextSong();
    }
    const sf = this.scenes.frame(time);
    const m = sf.mixed;
    const wa = sf.from;
    const wb = sf.to;
    const fading = sf.blend < 0.999 && (wa.world !== wb.world || wa.palette !== wb.palette);

    this.renderScale.setWorld(wb.world);
    if (wb.world !== this.worldSeen) {
      this.worldSeen = wb.world;
      this.onWorld?.();
    }
    const scale = this.renderScale.scale;
    const sw = scale < 1 ? Math.max(1, Math.round(w * scale)) : w;
    const sh = scale < 1 ? Math.max(1, Math.round(h * scale)) : h;

    // prettier-ignore
    this.u.set([
      // [0..3] res_time
      fw, fh, time, dt * 60,
      // [4..7] screen_aux
      sw, sh, opaque ? 1 : 0, sf.blend,
      // [8..11] audio
      bass, lowMid, highMid, treb,
      // [12..15] dynamics
      level, low, pulse, centroid,
      // [16..19] clocks
      this.energyClock, this.bassClock, this.waveHue, this.beatPhase,
      // [20..23] warp0
      m.zoom, m.rot, m.warp, m.warpFreq,
      // [24..27] warp1
      m.decay, m.hueShift, m.warpKind, m.echo,
      // [28..31] emit
      m.waveMode, m.waveSize, m.cx, m.cy,
      // [32..35] layers
      m.trail, m.particles, m.particleMode, beat.sign,
      // [36..39] world0
      wb.world, wb.palette, wb.variant, wb.symmetry,
      // [40..43] world1 (role: 0 steady state, +1 incoming during crossfade)
      wb.speed, wb.intensity, wb.hueOffset, fading ? 1 : 0,
      // [44..47] slow
      this.slowCentroid, this.slowLevel, beat.hit, time % STEADY_WRAP_S,
      // [48..51] view
      w, h, sw / w, this.softPulse,
      // [52..55] beat
      ...beat.beat,
    ]);
    this.beats.writeSlots(this.u, U_CUES, time);
    this.notes.step(latest, time);
    this.notes.writeSlots(this.u, U_NOTES, time);

    const { device } = t.c;
    device.queue.writeBuffer(t.uniforms, 0, this.u);
    if (fading) {
      this.uPrev.set(this.u);
      this.uPrev[36] = wa.world;
      this.uPrev[37] = wa.palette;
      this.uPrev[38] = wa.variant;
      this.uPrev[39] = wa.symmetry;
      this.uPrev[40] = wa.speed;
      this.uPrev[41] = wa.intensity;
      this.uPrev[42] = wa.hueOffset;
      this.uPrev[43] = -1; // outgoing crossfade pass
      device.queue.writeBuffer(t.uniformsPrev, 0, this.uPrev);
    }
    device.queue.writeBuffer(t.waveBuf, 0, latest, BANDS + 3, WAVE);
    device.queue.writeBuffer(t.bandsBuf, 0, latest, 0, BANDS);
    device.queue.writeBuffer(t.peaksBuf, 0, this.peaks);

    const encoder = device.createCommandEncoder();
    const useFeedback = m.trail > 0.005;
    let presentIdx = t.cur;
    // This frame is timed unless the last timed one hasn't been read back yet.
    const timer = t.timer && !t.timer.busy ? t.timer : null;
    const stamps = (begin?: number, end?: number): GPURenderPassTimestampWrites | undefined =>
      timer ? { querySet: timer.query, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end } : undefined;

    if (useFeedback) {
      const next = 1 - t.cur;
      const feedback = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: frames.views[next],
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
        timestampWrites: stamps(0),
      });
      feedback.setPipeline(t.c.warp);
      feedback.setBindGroup(0, frames.texBind[t.cur]);
      feedback.draw(3);
      feedback.setPipeline(t.c.wave);
      feedback.setBindGroup(0, t.dataBind);
      // Two vertices per point, and one more point to close a ring.
      feedback.draw(2 * (WAVE + 1));
      if (m.particles > 0.05) {
        feedback.setPipeline(t.c.partFb);
        feedback.setBindGroup(0, t.dataBind);
        feedback.draw(6, PARTICLE_COUNT);
      }
      feedback.end();
      t.cur = next;
      presentIdx = next;
      t.feedbackDirty = true;
    } else if (t.feedbackDirty) {
      // Clear both feedback textures once so the next trail-using scene starts clean.
      for (const view of frames.views) {
        const clear = encoder.beginRenderPass({
          colorAttachments: [{ view, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: "clear", storeOp: "store" }],
        });
        clear.end();
      }
      t.feedbackDirty = false;
    }

    const passOnto = (view: GPUTextureView, loadOp: GPULoadOp, timestampWrites?: GPURenderPassTimestampWrites) =>
      encoder.beginRenderPass({
        colorAttachments: [{ view, clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp, storeOp: "store" }],
        timestampWrites,
      });
    const drawWorlds = (pass: GPURenderPassEncoder) => {
      if (fading) {
        pass.setPipeline(getWorldPipeline(t.c, wa.world));
        pass.setBindGroup(0, frames.texBindPrev[presentIdx]);
        pass.draw(3);
      }
      pass.setPipeline(getWorldPipeline(t.c, wb.world));
      pass.setBindGroup(0, frames.texBind[presentIdx]);
      pass.draw(3);
    };

    // The worlds have a pass of their own, so the render scale can tell their cost from the rest.
    const screenView = t.context.getCurrentTexture().createView();
    let screen: GPURenderPassEncoder;
    if (sw === w && sh === h) {
      const worlds = passOnto(screenView, "clear", stamps(1, 2));
      drawWorlds(worlds);
      worlds.end();
      screen = passOnto(screenView, "load", stamps(undefined, 3));
    } else {
      // The worlds into the low-resolution corner, then stretched over the canvas.
      const lowRes = this.sizeLowRes(t, w, h);
      const low = passOnto(lowRes.view, "clear", stamps(1, 2));
      low.setViewport(0, 0, sw, sh, 0, 1);
      low.setScissorRect(0, 0, sw, sh);
      drawWorlds(low);
      low.end();
      screen = passOnto(screenView, "clear", stamps(undefined, 3));
      screen.setPipeline(t.c.upscale);
      screen.setBindGroup(0, lowRes.bind);
      screen.draw(3);
    }
    if (m.particles > 0.02) {
      screen.setPipeline(t.c.partScreen);
      screen.setBindGroup(0, t.dataBind);
      screen.draw(6, PARTICLE_COUNT);
    }
    screen.end();

    if (timer) {
      encoder.resolveQuerySet(timer.query, 0, 4, timer.resolve, 0);
      encoder.copyBufferToBuffer(timer.resolve, 0, timer.read, 0, 32);
    }
    device.queue.submit([encoder.finish()]);

    if (timer) {
      timer.busy = true;
      const first = useFeedback ? 0 : 1;
      const drawnAt = sw / w;
      timer.read
        .mapAsync(GPUMapMode.READ)
        .then(() => {
          const ns = new BigInt64Array(timer.read.getMappedRange().slice(0));
          timer.read.unmap();
          const ms = (from: number, to: number) => Math.max(0, Number(ns[to] - ns[from]) / 1e6);
          this.renderScale.observe({ frameMs: ms(first, 3), worldMs: ms(1, 2), scale: drawnAt });
        })
        .catch((e) => console.error("visualizer: could not read a frame's GPU time", e))
        .finally(() => (timer.busy = false));
    }
  }
}

const mean = (a: Float32Array, from: number, to: number) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += a[i];
  return sum / (to - from);
};

/** Any CSS colour as 0..1 RGB, by letting a 2D context parse it. */
const parser = document.createElement("canvas").getContext("2d")!;
function rgb(css: string): [number, number, number] {
  parser.fillStyle = "#000";
  parser.fillStyle = css.trim();
  const v = parser.fillStyle;
  if (v.startsWith("#")) {
    const n = parseInt(v.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const m = v.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0];
  return [m[0] / 255, m[1] / 255, m[2] / 255];
}
