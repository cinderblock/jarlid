/// <reference types="@webgpu/types" />
// The visualizer's renderer, for any canvas: the lyrics pane, behind the main window, or the
// visualizer's own window (visualizer.ts and visualizer-window.ts place them).
//
// The page has no audio of its own (Rust decodes and plays it), so the spectrum and waveform
// are measured in Rust (visualizer.rs) from what the speaker is playing. Each animation frame
// asks for the next one as raw floats, the way a Web Audio page polls its analyser: frames come
// at the display's rate, and stop with the drawing when the window is hidden or minimised.
//
// Drawn with WebGPU as a feedback loop, the way MilkDrop and the old iTunes visualizer drew:
// each frame starts from the last one, zoomed, turned and rippled a little, its colours shifted
// and fading, and the waveform is drawn into it fresh. What the song did a moment ago streams
// away from the centre in trails. How it zooms, turns and ripples, and how the wave is drawn,
// is a "scene"; every so often, on a beat, the picture drifts into a new one.
//
// If WebGPU won't start, the view says so rather than quietly showing nothing, and keeps asking
// while it is shown: a refusal is often only until the GPU process has finished restarting.

import { invoke } from "@tauri-apps/api/core";
import { Scenes } from "./visualizer-scenes";

const BANDS = 64;
const WAVE = 256;
/** Per frame from Rust (visualizer.rs): the bands, the level, the low end, the onset pulse,
 *  then the waveform. */
const FRAME_LEN = BANDS + 3 + WAVE;
/** Matches the views' fade in styles.css, so drawing stops only once it is out of sight. */
const FADE_MS = 600;

// ---- the analysis feed, one per page -----------------------------------------------

let latest = new Float32Array(FRAME_LEN);
let asking = false;
/** Why the last question failed, for the views to stop on rather than ask again forever. */
let feedError: unknown = null;

/** Ask for the next frame, to draw on the next animation frame. One question at a time, however
 *  many views on the page are drawing. */
function pull() {
  if (asking) return;
  asking = true;
  invoke<ArrayBuffer>("visualizer_frame")
    .then((data) => (latest = new Float32Array(data)))
    .catch((e) => (feedError = e))
    .finally(() => (asking = false));
}

// ---- WebGPU, shared by the page's views ------------------------------------------

/** The feedback image: two textures, each frame drawn into one from the other. */
const FEEDBACK_FORMAT: GPUTextureFormat = "rgba16float";
/** The feedback image's most pixels, about 1280 × 720; the present pass scales it to the
 *  canvas. The trails are soft anyway, and a full window at full resolution moved four times the
 *  memory every frame for no visible gain. */
const FEEDBACK_MAX_PX = 1280 * 720;

interface Core {
  device: GPUDevice;
  format: GPUTextureFormat;
  warp: GPURenderPipeline;
  wave: GPURenderPipeline;
  present: GPURenderPipeline;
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

/** How long a view waits before asking for the GPU again, at first and at most. Just after the
 *  GPU process is reset (its watchdog kills it on a driver hang), Chromium refuses adapters for
 *  a while, so a refusal is often only for now. */
const RETRY_FIRST_MS = 1000;
const RETRY_MAX_MS = 30_000;

async function initCore(): Promise<Core> {
  if (!navigator.gpu) throw new Error("navigator.gpu is missing");
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("no GPU adapter");
  const device = await adapter.requestDevice();
  device.lost.then((info) => {
    // A driver reset or update: every view builds again on a new device. A second failure
    // there is reported like the first.
    console.warn("visualizer: GPU device lost", info.reason, info.message);
    core = null;
    views.forEach((v) => v.restart());
  });
  const format = navigator.gpu.getPreferredCanvasFormat();
  const module = device.createShaderModule({ code: SHADER });
  const add: GPUBlendComponent = { srcFactor: "one", dstFactor: "one", operation: "add" };
  return {
    device,
    format,
    warp: device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "full_vs" },
      fragment: { module, entryPoint: "warp_fs", targets: [{ format: FEEDBACK_FORMAT }] },
    }),
    wave: device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "wave_vs" },
      fragment: {
        module,
        entryPoint: "wave_fs",
        targets: [{ format: FEEDBACK_FORMAT, blend: { color: add, alpha: add } }],
      },
      primitive: { topology: "triangle-strip" },
    }),
    present: device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "full_vs" },
      fragment: { module, entryPoint: "present_fs", targets: [{ format }] },
    }),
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

/** The uniform block; see `struct U` in the shader. */
const U_FLOATS = 24;

interface Target {
  c: Core;
  context: GPUCanvasContext;
  uniforms: GPUBuffer;
  waveBuf: GPUBuffer;
  waveBind: GPUBindGroup;
  frames: {
    size: [number, number];
    tex: GPUTexture[];
    views: GPUTextureView[];
    warpBind: GPUBindGroup[];
    presentBind: GPUBindGroup[];
  } | null;
  /** Which of the two textures holds the last frame. */
  cur: number;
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
  private readonly scenes = new Scenes();
  private readonly u = new Float32Array(U_FLOATS);
  private lastNow = 0;
  private waveHue = Math.random();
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
    private readonly backdrop: Backdrop
  ) {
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
        // Out of sight: the feedback textures go back.
        this.target?.frames?.tex.forEach((x) => x.destroy());
        if (this.target) this.target.frames = null;
      }, FADE_MS);
    }
  }

  /** Whether this view is on screen (or fading in). */
  get isShown() {
    return this.shown;
  }

  /** Drift into a new scene now rather than waiting for a beat. */
  skipScene() {
    this.scenes.skip();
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
        const waveBuf = c.device.createBuffer({
          size: WAVE * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        const waveBind = c.device.createBindGroup({
          layout: c.wave.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: uniforms } },
            { binding: 3, resource: { buffer: waveBuf } },
          ],
        });
        this.target = { c, context, uniforms, waveBuf, waveBind, frames: null, cur: 0 };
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
    const bind = (pipeline: GPURenderPipeline, view: GPUTextureView) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: t.uniforms } },
          { binding: 1, resource: t.c.sampler },
          { binding: 2, resource: view },
        ],
      });
    t.frames = {
      size: [w, h],
      tex,
      views,
      warpBind: views.map((x) => bind(t.c.warp, x)),
      presentBind: views.map((x) => bind(t.c.present, x)),
    };
    t.cur = 0;
    return t.frames;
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
    const scale = Math.min(1, Math.sqrt(FEEDBACK_MAX_PX / (w * h)));
    const fw = Math.max(1, Math.round(w * scale));
    const fh = Math.max(1, Math.round(h * scale));
    const frames = this.sizeFrames(t, fw, fh);
    // The theme changes rarely; reading styles every frame would be waste.
    if (this.backdrop === "pane" && now - this.themeCheckedAt > 500) {
      this.themeCheckedAt = now;
      const bg = rgb(getComputedStyle(document.body).backgroundColor);
      this.lightTheme = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2] > 0.5;
    }
    const opaque = this.backdrop === "screen" || (this.backdrop === "pane" && this.lightTheme);

    const time = now / 1000;
    const bass = mean(latest, 0, 16);
    const mid = mean(latest, 16, 40);
    const treb = mean(latest, 40, BANDS);
    const pulse = latest[BANDS + 2];
    const s = this.scenes.now(time, pulse);
    this.waveHue = (this.waveHue + dt * (0.04 + 0.4 * pulse)) % 1;

    // prettier-ignore
    this.u.set([
      fw, fh, time, dt * 60,
      bass, mid, treb, pulse,
      s.zoom, s.rot, s.warp, s.warpFreq,
      s.decay, s.hueShift, s.waveMode, s.waveSize,
      s.cx, s.cy, this.waveHue, latest[BANDS],
      opaque ? 1 : 0, s.echo, w, h,
    ]);
    const { device } = t.c;
    device.queue.writeBuffer(t.uniforms, 0, this.u);
    device.queue.writeBuffer(t.waveBuf, 0, latest, BANDS + 3, WAVE);

    const next = 1 - t.cur;
    const encoder = device.createCommandEncoder();
    const feedback = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: frames.views[next],
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    feedback.setPipeline(t.c.warp);
    feedback.setBindGroup(0, frames.warpBind[t.cur]);
    feedback.draw(3);
    feedback.setPipeline(t.c.wave);
    feedback.setBindGroup(0, t.waveBind);
    // Two vertices per point, and one more point to close a ring.
    feedback.draw(2 * (WAVE + 1));
    feedback.end();

    const screen = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: t.context.getCurrentTexture().createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    screen.setPipeline(t.c.present);
    screen.setBindGroup(0, frames.presentBind[next]);
    screen.draw(3);
    screen.end();
    device.queue.submit([encoder.finish()]);
    t.cur = next;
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

const SHADER = /* wgsl */ `
struct U {
  res: vec2f,
  time: f32,
  dt60: f32,
  bass: f32,
  mid: f32,
  treb: f32,
  pulse: f32,
  zoom: f32,
  rot: f32,
  warp: f32,
  warp_freq: f32,
  decay: f32,
  hue_shift: f32,
  wave_mode: f32,
  wave_size: f32,
  center: vec2f,
  wave_hue: f32,
  level: f32,
  opaque: f32,
  echo: f32,
  // The canvas, in device pixels; res is the feedback image's size.
  screen: vec2f,
};
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var prev: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> wave: array<f32, ${WAVE}>;

const TAU = 6.2831853;
const N = ${WAVE};

// Rotate a colour's hue about the grey axis.
fn hue(c: vec3f, a: f32) -> vec3f {
  let k = vec3f(0.57735);
  let ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}

fn hsv(h: f32, s: f32, v: f32) -> vec3f {
  let k = clamp(abs(fract(h + vec3f(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3f(0.0), vec3f(1.0));
  return v * mix(vec3f(1.0), k, s);
}

fn rotate(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

@vertex
fn full_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

// The last frame, moved on by one step: zoomed about the centre (harder on a beat), turned,
// rippled, its colours drifting round the wheel, and fading.
@fragment
fn warp_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let aspect = u.res.x / u.res.y;
  var p = (pos.xy / u.res - u.center) * vec2f(aspect, 1.0);
  let r = length(p);
  p = p / pow(u.zoom + 0.012 * u.pulse + 0.004 * r * u.bass, u.dt60);
  p = rotate(p, (u.rot + 0.01 * u.pulse * sign(u.rot)) * u.dt60);
  let w = u.warp * (0.5 + 1.5 * u.treb) * u.dt60;
  p += w * vec2f(sin(p.y * u.warp_freq + u.time * 1.3), cos(p.x * u.warp_freq * 1.1 - u.time * 0.9));
  let at = p / vec2f(aspect, 1.0) + u.center;
  var c = textureSampleLevel(prev, samp, at, 0.0).rgb;
  c = hue(c, u.hue_shift * u.dt60);
  c = max(c * pow(u.decay, u.dt60) - vec3f(0.0015 * u.dt60), vec3f(0.0));
  return vec4f(c, 1.0);
}

struct WaveOut {
  @builtin(position) pos: vec4f,
  @location(0) side: f32,
  @location(1) along: f32,
};

// Point i of the wave, in units of the pane's height, centred, y up.
fn wave_at(i: i32) -> vec2f {
  let aspect = u.res.x / u.res.y;
  let k = clamp(i, 0, N - 1);
  let f = f32(i) / f32(N);
  let size = u.wave_size;
  if (u.wave_mode < 0.5) {
    let x = (f32(k) / f32(N - 1) - 0.5) * 0.9 * aspect;
    return vec2f(x, wave[k] * 0.22 * size);
  }
  let j = ((i % N) + N) % N;
  if (u.wave_mode < 1.5) {
    let r = (0.26 + wave[j] * 0.07) * size;
    return rotate(vec2f(r, 0.0), f * TAU + u.time * 0.2);
  }
  let r = (0.04 + 0.36 * f32(k) / f32(N - 1) + wave[k] * 0.05) * size;
  return rotate(vec2f(r, 0.0), f * TAU * 2.0 - u.time * 0.3);
}

@vertex
fn wave_vs(@builtin(vertex_index) v: u32) -> WaveOut {
  let i = i32(v / 2u);
  let side = select(-1.0, 1.0, (v & 1u) == 1u);
  let p = wave_at(i);
  let tangent = wave_at(i + 1) - wave_at(i - 1);
  let normal = normalize(vec2f(-tangent.y, tangent.x) + vec2f(1e-6, 0.0));
  let thick = (0.0035 + 0.006 * u.bass + 0.004 * u.pulse) * u.wave_size;
  let q = p + normal * side * thick;
  let aspect = u.res.x / u.res.y;
  let c = q + (u.center - 0.5) * vec2f(2.0 * aspect, -2.0) * 0.5;
  var out: WaveOut;
  out.pos = vec4f(c.x * 2.0 / aspect, c.y * 2.0, 0.0, 1.0);
  out.side = side;
  out.along = f32(i) / f32(N);
  return out;
}

@fragment
fn wave_fs(in: WaveOut) -> @location(0) vec4f {
  let edge = 1.0 - in.side * in.side;
  let bright = (0.35 + 0.9 * u.level + 0.6 * u.pulse) * edge;
  let col = hsv(fract(u.wave_hue + in.along * 0.35), 0.8, 1.0) * bright;
  return vec4f(col, 1.0);
}

// The feedback image onto the canvas, scaled up to it, with the echo laid over it, highlights rolled off rather
// than clipped. Either opaque, on black, or light over what is beneath, which shows through
// where the picture is dark (see Backdrop).
@fragment
fn present_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let uv = pos.xy / u.screen;
  var c = textureSampleLevel(prev, samp, uv, 0.0).rgb;
  if (u.echo > 0.0) {
    let e = (vec2f(1.0) - uv - 0.5) / 1.35 + 0.5;
    c += textureSampleLevel(prev, samp, e, 0.0).rgb * u.echo;
  }
  c = 1.0 - exp(-c * 1.4);
  if (u.opaque > 0.5) {
    return vec4f(c, 1.0);
  }
  let a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  return vec4f(c, a);
}
`;
