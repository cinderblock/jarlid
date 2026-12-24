// WGSL shaders for the 32-world WebGPU visualizer.
// Split into a tiny shared base module (`BASE_SHADER`) and per-world present shaders
// (`worldShader(id)`) compiled lazily on first visit, so startup stays instantaneous and GPU
// pipelines stay small and fast.

import { CUE_SLOTS } from "./visualizer-beat";
import { NOTE_SLOTS } from "./visualizer-notes";
import { WORLDS_1 } from "./visualizer-worlds-1";
import { WORLDS_2 } from "./visualizer-worlds-2";
import { WORLDS_3 } from "./visualizer-worlds-3";

export const BANDS = 64;
export const WAVE = 256;
export const PARTICLE_COUNT = 220;

const ALL_WORLDS: readonly string[] = [...WORLDS_1, ...WORLDS_2, ...WORLDS_3];

/** Uniform layout, audio buffers, maths, noise, SDFs, and 12 curated cosine palettes. */
const COMMON_WGSL = /* wgsl */ `
struct U {
  // [0..3]  xy = feedback res (fw, fh), z = time (s), w = dt60
  res_time: vec4f,
  // [4..7]  xy = the worlds' res: the canvas's times the render scale, z = opaque (0/1), w = blend (0..1)
  screen_aux: vec4f,
  // [8..11] x = bass, y = lowMid, z = highMid, w = treb
  audio: vec4f,
  // [12..15] x = level, y = low, z = pulse, w = centroid
  dynamics: vec4f,
  // [16..19] x = energyClock, y = bassClock, z = waveHue (0..20, then over: only use it times a multiple of 0.05), w = beatPhase
  clocks: vec4f,
  // [20..23] x = zoom, y = rot, z = warp, w = warpFreq
  warp0: vec4f,
  // [24..27] x = decay, y = hueShift, z = warpKind, w = echo
  warp1: vec4f,
  // [28..31] x = waveMode, y = waveSize, z = cx, w = cy
  emit: vec4f,
  // [32..35] x = trail, y = particles, z = particleMode, w = beatSign
  layers: vec4f,
  // [36..39] Active world identity: x = world, y = palette, z = variant, w = symmetry
  world0: vec4f,
  // [40..43] Active world motion: x = speed, y = intensity, z = hueOffset, w = passRole (0 single, +1 incoming, -1 outgoing)
  world1: vec4f,
  // [44..47] x = centroid eased over ~2.5 s, y = level eased over ~1.2 s, z = how hard
  // the last beat hit (0..1; 0 when nothing plays), w = a steady clock in seconds that the music
  // never touches, starting over every 240: use it in cycles that divide 240
  slow: vec4f,
  // [48..51] xy = canvas res (w, h), z = render scale (worlds' res / canvas res),
  // w = pulse with a short rise (~30 ms) instead of a jump
  view: vec4f,
  // [52..55] The song's beats, known ahead (visualizer-beat.ts): x = the way to the next beat
  // (0 on a beat, rising to 1), y = the beat clock: a whole number on every beat, never jumping
  // or running back, and free-running until the beats are known; z = how hard the next beat hits
  // (0..1), w = 1 once the song's beats are known, 0 before (then x and z are 0).
  beat: vec4f,
  // [56..79] Launches timed to land on beats, one per slot: x = seconds since its pop (negative
  // on the way up, -1000 when idle), y = how long the way up is, z = a seed (0..1), w = strength:
  // the accent (0..1), plus 1 where the song lifts (a drop, a chorus coming in).
  cues: array<vec4f, ${CUE_SLOTS}>,
  // [80..463] The notes heard over Radar Sweep's last turn (visualizer-notes.ts): xy = where,
  // z = seconds since it was struck, w = strength (0..1; 0 for an empty slot).
  notes: array<vec4f, ${NOTE_SLOTS}>,
};

struct WorldParams {
  world: i32,
  palette: i32,
  variant: f32,
  symmetry: f32,
  speed: f32,
  intensity: f32,
  hueOffset: f32,
};

@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var prev: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> wave: array<f32, ${WAVE}>;
@group(0) @binding(4) var<storage, read> bands: array<f32, ${BANDS}>;
@group(0) @binding(5) var<storage, read> peaks: array<f32, ${BANDS}>;

const PI = 3.14159265;
const TAU = 6.28318530;
const N_WAVE = ${WAVE};
const N_BANDS = ${BANDS};
const N_PARTICLES = ${PARTICLE_COUNT};

fn fmod1(x: f32, y: f32) -> f32 { return x - y * floor(x / y); }
fn fmod2(x: vec2f, y: vec2f) -> vec2f { return x - y * floor(x / y); }
fn fmod3(x: vec3f, y: vec3f) -> vec3f { return x - y * floor(x / y); }

fn rot2(p: vec2f, a: f32) -> vec2f {
  let c = cos(a);
  let s = sin(a);
  return vec2f(p.x * c - p.y * s, p.x * s + p.y * c);
}

fn hash11(p_in: f32) -> f32 {
  var p = fract(p_in * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

fn hash21(p_in: vec2f) -> f32 {
  var p3 = fract(vec3f(p_in.x, p_in.y, p_in.x) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn hash31(p_in: vec3f) -> f32 {
  var p3 = fract(p_in * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

fn vnoise2(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let g = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, g.x), mix(c, d, g.x), g.y);
}

fn fbm2(p_in: vec2f) -> f32 {
  var p = p_in;
  var sum = 0.0;
  var amp = 0.5;
  for (var i = 0; i < 4; i++) {
    sum += amp * vnoise2(p);
    p = rot2(p, 0.62) * 2.04 + vec2f(17.1, 31.7);
    amp *= 0.5;
  }
  return sum;
}

// Builds toward the next beat: 0 just after one, reaching 1 as the next arrives, as strong as
// that beat hits. \`sharp\` holds it back until late (1 = linear). 0 until the song's beats are known.
fn windup(sharp: f32) -> f32 {
  return u.beat.w * pow(u.beat.x, sharp) * (0.35 + 0.65 * u.beat.z);
}

// 1 as the beat clock passes a whole number, dying away before the next: a light that hits.
fn beat_flash(sharp: f32) -> f32 {
  return exp(-fract(u.beat.y) * sharp) * u.slow.z;
}

// The beat clock for things that turn a notch per beat: it rests, then swings round and lands
// on the beat.
fn beat_notch() -> f32 {
  return floor(u.beat.y) + smoothstep(0.4, 1.0, fract(u.beat.y));
}

// 1 on the beats that are k's turn, of n taking turns; else 0.
fn beat_turn(k: f32, n: f32) -> f32 {
  return select(0.0, 1.0, abs(fmod1(floor(u.beat.y), n) - k) < 0.5);
}

// A line at each whole number of x, thinner the higher \`sharp\`. Of (place - beat clock), it
// moves outward and is at a whole place on every beat; of (place + beat clock), inward.
fn beat_line(x: f32, sharp: f32) -> f32 {
  return exp(-abs(fract(x + 0.5) - 0.5) * sharp);
}

fn band_at(x: f32) -> f32 {
  let f = clamp(x, 0.0, 1.0) * f32(N_BANDS - 1);
  let i = i32(floor(f));
  let j = min(i + 1, N_BANDS - 1);
  return mix(bands[i], bands[j], fract(f));
}

fn peak_at(x: f32) -> f32 {
  let f = clamp(x, 0.0, 1.0) * f32(N_BANDS - 1);
  let i = i32(floor(f));
  let j = min(i + 1, N_BANDS - 1);
  return mix(peaks[i], peaks[j], fract(f));
}

// The band at x for an x that runs on without end: up through the bands and back down again.
// (Wrapping with fract instead jumps from the highest band to the lowest: a hard edge.)
fn band_fold(x: f32) -> f32 {
  return band_at(1.0 - abs(1.0 - fmod1(x, 2.0)));
}

// The band for an angle (-PI..PI, as atan2 gives): bass at 0, treble at the far side, the same
// both ways round, so the circle closes without a seam.
fn band_round(ang: f32) -> f32 {
  return band_at(abs(ang) / PI);
}

fn wave_at_f(x: f32) -> f32 {
  let f = clamp(x, 0.0, 1.0) * f32(N_WAVE - 1);
  let i = i32(floor(f));
  let j = min(i + 1, N_WAVE - 1);
  return mix(wave[i], wave[j], fract(f));
}

// The waveform bent into a ring: x goes once round per 1. Its last stretch eases into its start,
// so the ends meet.
fn wave_ring(x: f32) -> f32 {
  let f = fract(x);
  if (f < 0.85) { return wave_at_f(f); }
  return mix(wave_at_f(f), wave_at_f(1.0 - f), smoothstep(0.85, 1.0, f));
}

// A light with a tail, running along x: brightest where x is a whole number, dying away behind
// it, with a short rise ahead rather than a hard edge.
fn comet(x: f32, sharp: f32) -> f32 {
  let f = fract(x);
  return exp(-f * sharp) * smoothstep(0.0, 0.04, f);
}

fn sd_seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

fn sd_reg_poly(p: vec2f, r: f32, n: f32) -> f32 {
  let an = PI / n;
  let ang = atan2(p.y, p.x);
  let bn = fmod1(ang + PI, 2.0 * an) - an;
  return length(p) * cos(bn) - r * cos(an);
}

fn sd_box3(p: vec3f, b: vec3f) -> f32 {
  let q = abs(p) - b;
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

fn sd_oct(p_in: vec3f, s: f32) -> f32 {
  let p = abs(p_in);
  return (p.x + p.y + p.z - s) * 0.57735027;
}

fn laser_beam(p: vec2f, origin: vec2f, angle: f32, spread: f32) -> f32 {
  let d = p - origin;
  let dir = vec2f(cos(angle), sin(angle));
  let along = dot(d, dir);
  if (along < 0.0) { return 0.0; }
  let perp = abs(dot(d, vec2f(-dir.y, dir.x)));
  let w = 0.004 + along * spread;
  let core = exp(-perp / max(w * 0.35, 0.002));
  let cone = exp(-perp / max(w * 2.6, 0.012)) * 0.35;
  return (core + cone) * exp(-along * 0.48) * smoothstep(0.0, 0.08, along);
}

fn hue_rot(c: vec3f, a: f32) -> vec3f {
  let k = vec3f(0.57735);
  let ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}

/** A palette's three cosine coefficients, for a loop to look up once and evaluate many times.
 *  Every channel goes round exactly once per 1 of t, so a palette is a closed loop: a hue that
 *  wraps (an angle, a clock starting over) shows no seam. */
struct Pal {
  a: vec3f,
  b: vec3f,
  d: vec3f,
};

fn pal_of(id: i32) -> Pal {
  var a = vec3f(0.5);
  var b = vec3f(0.5);
  var d = vec3f(0.0, 0.33, 0.67);
  switch (id) {
    case 0: { a = vec3f(0.42, 0.35, 0.55); b = vec3f(0.52, 0.48, 0.45); d = vec3f(0.55, 0.10, 0.30); }
    case 1: { a = vec3f(0.58, 0.32, 0.14); b = vec3f(0.46, 0.38, 0.28); d = vec3f(0.00, 0.12, 0.28); }
    case 2: { a = vec3f(0.14, 0.48, 0.52); b = vec3f(0.24, 0.48, 0.46); d = vec3f(0.62, 0.18, 0.08); }
    case 3: { a = vec3f(0.56, 0.42, 0.56); b = vec3f(0.44, 0.40, 0.44); d = vec3f(0.02, 0.25, 0.45); }
    case 4: { a = vec3f(0.24, 0.54, 0.26); b = vec3f(0.38, 0.46, 0.34); d = vec3f(0.22, 0.04, 0.45); }
    case 5: { a = vec3f(0.52, 0.50, 0.56); b = vec3f(0.48, 0.46, 0.44); d = vec3f(0.00, 0.33, 0.67); }
    case 6: { a = vec3f(0.38, 0.22, 0.62); b = vec3f(0.46, 0.34, 0.42); d = vec3f(0.75, 0.52, 0.12); }
    case 7: { a = vec3f(0.48, 0.42, 0.38); b = vec3f(0.48, 0.40, 0.46); d = vec3f(0.08, 0.24, 0.56); }
    case 8: { a = vec3f(0.26, 0.52, 0.58); b = vec3f(0.36, 0.44, 0.42); d = vec3f(0.68, 0.20, 0.05); }
    case 9: { a = vec3f(0.56, 0.18, 0.26); b = vec3f(0.48, 0.32, 0.34); d = vec3f(0.00, 0.18, 0.32); }
    case 10: { a = vec3f(0.52, 0.32, 0.54); b = vec3f(0.48, 0.46, 0.46); d = vec3f(0.88, 0.22, 0.42); }
    default: { a = vec3f(0.54, 0.48, 0.32); b = vec3f(0.46, 0.46, 0.48); d = vec3f(0.05, 0.18, 0.62); }
  }
  return Pal(a, b, d);
}

fn pal_at(q: Pal, t: f32) -> vec3f {
  return max(q.a + q.b * cos(TAU * (t + q.d)), vec3f(0.0));
}

fn pal(id: i32, t: f32) -> vec3f {
  return pal_at(pal_of(id), t);
}

fn unpack_world(w0: vec4f, w1: vec4f) -> WorldParams {
  var wp: WorldParams;
  wp.world = i32(round(w0.x));
  wp.palette = i32(round(w0.y));
  wp.variant = w0.z;
  wp.symmetry = w0.w;
  wp.speed = w1.x;
  wp.intensity = w1.y;
  wp.hueOffset = w1.z;
  return wp;
}

@vertex
fn full_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}
`;

/** Compiled once on startup: feedback warp, multi-shape wave emitters, and 3D instanced particles. */
export const BASE_SHADER = /* wgsl */ `
${COMMON_WGSL}

@fragment
fn warp_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let res = u.res_time.xy;
  let time = u.res_time.z;
  let dt60 = u.res_time.w;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;
  let center = u.emit.zw;

  let aspect = res.x / max(res.y, 1.0);
  var p = (pos.xy / res - center) * vec2f(aspect, 1.0);
  let r = length(p);
  let kind = i32(round(u.warp1.z));

  let zoom = u.warp0.x;
  let rot = u.warp0.y;
  let warp = u.warp0.z;
  let wfreq = u.warp0.w;

  if (kind == 0) {
    p = p / pow(max(zoom + 0.015 * pulse + 0.005 * r * bass, 0.5), dt60);
    p = rot2(p, (rot + 0.012 * pulse * select(-1.0, 1.0, rot >= 0.0)) * dt60);
    let w = warp * (0.5 + 1.6 * treb) * dt60;
    p += w * vec2f(sin(p.y * wfreq + time * 1.4), cos(p.x * wfreq * 1.1 - time * 1.0));
  } else if (kind == 1) {
    let seg = TAU / max(u.world0.w, 6.0);
    let ang = atan2(p.y, p.x);
    let fold = abs(fmod1(ang + PI, seg) - 0.5 * seg);
    let q = vec2f(cos(fold), sin(fold)) * r;
    let pulled = q / pow(max(zoom + 0.018 * pulse, 0.5), dt60);
    let swirl = rot2(pulled, (rot * 1.4 + 0.008 * bass) * dt60);
    p = mix(p / pow(max(zoom, 0.5), dt60), swirl, 0.35 + 0.2 * pulse);
    p += warp * dt60 * vec2f(sin(p.y * wfreq + time * 1.8), cos(p.x * wfreq - time * 1.4));
  } else if (kind == 2) {
    let v1 = p - vec2f(-0.28, 0.0);
    let v2 = p - vec2f(0.28, 0.0);
    let swirl1 = vec2f(-v1.y, v1.x) / (dot(v1, v1) + 0.09);
    let swirl2 = vec2f(v2.y, -v2.x) / (dot(v2, v2) + 0.09);
    p += (swirl1 + swirl2) * (0.0045 + 0.006 * bass + 0.005 * pulse) * dt60;
    p = p / pow(max(zoom + 0.01 * pulse, 0.5), dt60);
  } else if (kind == 3) {
    let dir = p / max(r, 1e-4);
    p -= dir * (0.009 + 0.014 * bass + 0.016 * pulse) * dt60 * (0.35 + r);
    p = rot2(p, rot * 0.5 * dt60);
  } else if (kind == 4) {
    p.y += (0.0045 + 0.004 * bass) * dt60;
    p.x += sin(p.y * 5.0 + time * 1.5) * 0.0025 * dt60;
    p = p / pow(max(zoom, 0.5), dt60);
  } else {
    p = p / pow(max(1.0 + (zoom - 1.0) * 0.3, 0.5), dt60);
  }

  let at = p / vec2f(aspect, 1.0) + center;
  let ca = (0.0012 + 0.0045 * pulse) * u.layers.x;
  var c: vec3f;
  if (ca > 0.0005 && kind != 5) {
    let off = (at - center) * ca;
    let cr = textureSampleLevel(prev, samp, at + off, 0.0).r;
    let cg = textureSampleLevel(prev, samp, at, 0.0).g;
    let cb = textureSampleLevel(prev, samp, at - off, 0.0).b;
    c = vec3f(cr, cg, cb);
  } else {
    c = textureSampleLevel(prev, samp, at, 0.0).rgb;
  }

  c = hue_rot(c, u.warp1.y * dt60);
  let decay = clamp(u.warp1.x, 0.5, 0.985);
  c = max(c * pow(decay, dt60) - vec3f(0.0022 * dt60), vec3f(0.0));
  return vec4f(c, 1.0);
}

struct WaveOut {
  @builtin(position) pos: vec4f,
  @location(0) side: f32,
  @location(1) along: f32,
};

fn emit_point(i: i32) -> vec2f {
  let res = u.res_time.xy;
  let time = u.res_time.z;
  let aspect = res.x / max(res.y, 1.0);
  let k = clamp(i, 0, N_WAVE - 1);
  let f = f32(i) / f32(N_WAVE);
  let size = u.emit.y;
  let mode = i32(round(u.emit.x));
  let b = band_at(abs(f * 2.0 - 1.0));
  // The open curves' own end points, and the closed ones' waveform bent into a ring.
  let open_w = wave[k];
  let w = wave_ring(f);

  if (mode == 0) {
    let x = (f32(k) / f32(N_WAVE - 1) - 0.5) * 0.92 * aspect;
    return vec2f(x, open_w * 0.22 * size);
  }
  if (mode == 1) {
    let r = (0.24 + b * 0.12 + w * 0.065) * size;
    return rot2(vec2f(r, 0.0), f * TAU + time * 0.35);
  }
  if (mode == 2) {
    let r = (0.04 + 0.38 * f32(k) / f32(N_WAVE - 1) + open_w * 0.055) * size;
    return rot2(vec2f(r, 0.0), f * TAU * 2.0 - time * 0.45);
  }
  if (mode == 3) {
    let lx = sin(f * TAU * 3.0 + time * 0.7) * 0.28 + w * 0.14;
    let ly = cos(f * TAU * 2.0 - time * 0.5) * 0.28 + wave_ring(f + 0.25) * 0.14;
    return rot2(vec2f(lx, ly) * size, time * 0.25);
  }
  if (mode == 4) {
    let petals = max(u.world0.w, 6.0);
    let r = (0.14 + 0.16 * abs(sin(f * TAU * petals * 0.5)) + b * 0.14 + w * 0.04) * size;
    return rot2(vec2f(r, 0.0), f * TAU + time * 0.28);
  }
  let ang5 = f * TAU;
  let wx = sin(ang5) * (0.42 + 0.14 * b + 0.08 * u.audio.x);
  let wy = sin(ang5 * 2.0) * (0.24 + 0.12 * b) + w * 0.11;
  return rot2(vec2f(wx, wy) * size, time * 0.22);
}

@vertex
fn wave_vs(@builtin(vertex_index) v: u32) -> WaveOut {
  let i = i32(v / 2u);
  let side = select(-1.0, 1.0, (v & 1u) == 1u);
  let p = emit_point(i);
  let tangent = emit_point(i + 1) - emit_point(i - 1);
  let normal = normalize(vec2f(-tangent.y, tangent.x) + vec2f(1e-5, 0.0));
  let thick = (0.0022 + 0.0042 * u.audio.x + 0.0032 * u.dynamics.z) * u.emit.y;
  let q = p + normal * side * thick;
  let res = u.res_time.xy;
  let aspect = res.x / max(res.y, 1.0);
  let c = q + (u.emit.zw - 0.5) * vec2f(2.0 * aspect, -2.0) * 0.5;
  var out_v: WaveOut;
  out_v.pos = vec4f(c.x * 2.0 / aspect, c.y * 2.0, 0.0, 1.0);
  out_v.side = side;
  out_v.along = f32(i) / f32(N_WAVE);
  return out_v;
}

@fragment
fn wave_fs(inp: WaveOut) -> @location(0) vec4f {
  let edge = pow(max(1.0 - inp.side * inp.side, 0.0), 1.8);
  let bright = (0.35 + 0.85 * u.dynamics.x + 0.65 * u.dynamics.z) * edge * clamp(u.layers.x * 1.25, 0.0, 1.0);
  let pal_id = i32(round(u.world0.y));
  // There and back along the curve, so a closed one meets itself in the same colour.
  let col = pal(pal_id, u.clocks.z + abs(inp.along * 2.0 - 1.0) * 0.65) * bright;
  return vec4f(col, 1.0);
}

struct PartOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
  @location(1) col: vec3f,
  @location(2) alpha: f32,
};

fn particle_vertex(vid: u32, iid: u32, res: vec2f, boost: f32) -> PartOut {
  var corners = array(
    vec2f(-1.0, -1.0), vec2f(1.0, -1.0), vec2f(1.0, 1.0),
    vec2f(-1.0, -1.0), vec2f(1.0, 1.0), vec2f(-1.0, 1.0)
  );
  let quad = corners[vid];
  let fi = f32(iid);
  let h0 = hash11(fi * 1.13 + 0.17);
  let h1 = hash11(fi * 2.37 + 3.91);
  let h2 = hash11(fi * 4.19 + 7.23);
  let h3 = hash11(fi * 7.81 + 11.4);

  let mode = i32(round(u.layers.z));
  let strength = u.layers.y * boost;
  let aspect = res.x / max(res.y, 1.0);
  let time = u.res_time.z;
  let bclock = u.clocks.y;
  let eclock = u.clocks.x;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;
  let band_v = band_at(h0);

  var pos2 = vec2f(0.0);
  var sz = 0.01;
  var depth_fade = 1.0;

  if (mode == 0) {
    let a1 = h0 * TAU + eclock * (0.28 + 0.25 * h1) * select(-1.0, 1.0, h3 > 0.5);
    let a2 = h1 * TAU + eclock * (0.19 + 0.18 * h2);
    let rad = 0.38 + 0.55 * h2 + 0.22 * band_v + 0.12 * pulse;
    var p3 = vec3f(cos(a1) * cos(a2) * rad, sin(a2) * rad * 0.85, sin(a1) * cos(a2) * rad);
    let ry = rot2(p3.xz, time * 0.18);
    p3.x = ry.x; p3.z = ry.y;
    let rx = rot2(p3.yz, sin(time * 0.13) * 0.45);
    p3.y = rx.x; p3.z = rx.y;
    let persp = 1.55 / (2.4 - p3.z);
    pos2 = p3.xy * persp;
    sz = (0.008 + 0.016 * band_v + 0.008 * pulse) * persp * (0.65 + 0.7 * h3);
    depth_fade = smoothstep(-1.2, 0.9, p3.z) * 0.85 + 0.25;
  } else if (mode == 1) {
    let z = fract(h2 - bclock * (0.22 + 0.15 * h3));
    let ang = h0 * TAU + time * 0.08 * select(-1.0, 1.0, h1 > 0.5);
    let spread = 0.22 + 1.15 * sqrt(h1);
    let persp = 0.52 / (z + 0.06);
    pos2 = vec2f(cos(ang), sin(ang)) * spread * persp;
    sz = (0.004 + 0.011 * (1.0 - z) + 0.008 * pulse) * (0.6 + 0.8 * band_v);
    depth_fade = smoothstep(1.0, 0.55, z) * smoothstep(0.0, 0.08, z);
  } else if (mode == 2) {
    let y = fract(h1 + eclock * (0.06 + 0.08 * h2)) * 2.1 - 1.05;
    let x = (h0 * 2.0 - 1.0) * aspect * 0.95 + sin(y * 3.5 + time * (0.6 + h3) + h2 * TAU) * 0.14;
    pos2 = vec2f(x, y);
    sz = (0.005 + 0.012 * band_v + 0.006 * treb) * (0.5 + 0.8 * h3);
    depth_fade = smoothstep(-1.05, -0.5, y) * smoothstep(1.05, 0.3, y);
  } else {
    // Four volleys taking turns, one leaving the centre on each beat.
    let life = fract((u.beat.y + floor(h2 * 4.0)) * 0.25);
    let ang = h0 * TAU + sin(time * 0.3 + h1 * 6.0) * 0.4;
    let r = (0.08 + life * (0.7 + 0.75 * h3)) * (0.85 + 0.25 * bass);
    pos2 = vec2f(cos(ang), sin(ang)) * r;
    sz = (0.005 + 0.013 * (1.0 - life) + 0.009 * pulse) * (0.5 + 0.9 * band_v);
    depth_fade = smoothstep(0.0, 0.1, life) * smoothstep(1.0, 0.25, life);
  }

  let pal_id = i32(round(u.world0.y));
  let col = pal(pal_id, u.world1.z + h0 * 0.65 + u.clocks.z * 0.25);
  let bright = strength * depth_fade * (0.35 + 0.95 * band_v + 0.55 * pulse + 0.3 * treb);

  let ndc = vec2f(pos2.x / aspect, pos2.y) + vec2f(quad.x * sz / aspect, quad.y * sz);
  var out_p: PartOut;
  out_p.pos = vec4f(ndc, 0.0, 1.0);
  out_p.uv = quad;
  out_p.col = col * bright;
  out_p.alpha = clamp(bright, 0.0, 1.0);
  return out_p;
}

@vertex
fn part_fb_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> PartOut {
  return particle_vertex(vid, iid, u.res_time.xy, 0.42);
}

@fragment
fn part_fb_fs(inp: PartOut) -> @location(0) vec4f {
  let d = length(inp.uv);
  let glow = exp(-d * d * 5.0) * smoothstep(1.0, 0.2, d);
  return vec4f(inp.col * glow, 1.0);
}

@vertex
fn part_screen_vs(@builtin(vertex_index) vid: u32, @builtin(instance_index) iid: u32) -> PartOut {
  return particle_vertex(vid, iid, u.screen_aux.xy, 0.95);
}

// The worlds, drawn at a lower resolution into the top-left of prev, stretched over the
// canvas. Catmull-Rom from nine bilinear taps: sharper than one bilinear tap, so the lower
// resolution reads as less soft.
@fragment
fn upscale_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let size = u.screen_aux.xy;
  let tex = vec2f(textureDimensions(prev));
  let sp = pos.xy * (size / u.view.xy);
  let c = floor(sp - 0.5) + 0.5;
  let f = sp - c;
  let w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  let w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  let w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  let w3 = f * f * (-0.5 + 0.5 * f);
  let w12 = w1 + w2;
  // Taps stay inside the drawn corner, whose texel centres run from 0.5 to size - 0.5.
  let lo = vec2f(0.5);
  let hi = size - 0.5;
  let t0 = clamp(c - 1.0, lo, hi) / tex;
  let t12 = clamp(c + w2 / w12, lo, hi) / tex;
  let t3 = clamp(c + 2.0, lo, hi) / tex;
  var o = textureSampleLevel(prev, samp, vec2f(t0.x, t0.y), 0.0) * (w0.x * w0.y);
  o += textureSampleLevel(prev, samp, vec2f(t12.x, t0.y), 0.0) * (w12.x * w0.y);
  o += textureSampleLevel(prev, samp, vec2f(t3.x, t0.y), 0.0) * (w3.x * w0.y);
  o += textureSampleLevel(prev, samp, vec2f(t0.x, t12.y), 0.0) * (w0.x * w12.y);
  o += textureSampleLevel(prev, samp, vec2f(t12.x, t12.y), 0.0) * (w12.x * w12.y);
  o += textureSampleLevel(prev, samp, vec2f(t3.x, t12.y), 0.0) * (w3.x * w12.y);
  o += textureSampleLevel(prev, samp, vec2f(t0.x, t3.y), 0.0) * (w0.x * w3.y);
  o += textureSampleLevel(prev, samp, vec2f(t12.x, t3.y), 0.0) * (w12.x * w3.y);
  o += textureSampleLevel(prev, samp, vec2f(t3.x, t3.y), 0.0) * (w3.x * w3.y);
  // Catmull-Rom overshoots at hard edges: keep the result a valid premultiplied colour.
  let a = clamp(o.a, 0.0, 1.0);
  return vec4f(clamp(o.rgb, vec3f(0.0), vec3f(a)), a);
}

@fragment
fn part_screen_fs(inp: PartOut) -> @location(0) vec4f {
  let d = length(inp.uv);
  let core = exp(-d * d * 14.0);
  let halo = exp(-d * d * 3.5) * 0.42;
  let mask = (core + halo) * smoothstep(1.0, 0.15, d);
  let c = inp.col * mask + vec3f(core * 0.45 * inp.alpha);
  let a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  return vec4f(c, a);
}
`;

const PRESENT_TAIL = /* wgsl */ `
fn tonemap(c_in: vec3f) -> vec3f {
  let c = max(c_in, vec3f(0.0));
  let aces = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  return mix(1.0 - exp(-c * 1.35), clamp(aces, vec3f(0.0), vec3f(1.0)), 0.55);
}

@fragment
fn present_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let screen = u.screen_aux.xy;
  let uv = pos.xy / max(screen, vec2f(1.0));
  let aspect = screen.x / max(screen.y, 1.0);
  let p = vec2f((uv.x * 2.0 - 1.0) * aspect, 1.0 - uv.y * 2.0);

  let wp = unpack_world(u.world0, u.world1);
  let role = u.world1.w;
  let blend = u.screen_aux.w;

  // Radial cinematic crossfade mask: 0 = steady state, +1 = incoming world, -1 = outgoing world.
  var w_mask = 1.0;
  if (role > 0.5) {
    let rs = clamp((blend * 1.35) - length(p) * 0.22, 0.0, 1.0);
    w_mask = rs * rs * (3.0 - 2.0 * rs);
  } else if (role < -0.5) {
    let rs = clamp((blend * 1.35) - length(p) * 0.22, 0.0, 1.0);
    w_mask = 1.0 - rs * rs * (3.0 - 2.0 * rs);
  }

  var raw = eval_world(p, wp);
  let trail = u.layers.x;
  var fb_mapped = vec3f(0.0);

  if (role >= -0.5 && trail > 0.005) {
    var fb = textureSampleLevel(prev, samp, uv, 0.0).rgb;
    let echo = u.warp1.w;
    if (echo > 0.01) {
      let e_uv = (vec2f(1.0) - uv - 0.5) / 1.32 + 0.5;
      fb += textureSampleLevel(prev, samp, e_uv, 0.0).rgb * echo;
    }
    if (abs(role) < 0.5) {
      raw += fb * trail;
    } else {
      fb_mapped = tonemap(fb * trail);
    }
  }

  let mapped = tonemap(raw) * w_mask + fb_mapped;
  if (u.screen_aux.z > 0.5) {
    return vec4f(mapped, w_mask);
  }
  let a = clamp(max(mapped.r, max(mapped.g, mapped.b)), 0.0, 1.0);
  return vec4f(mapped, a);
}
`;

/** Build the tiny single-world WGSL module compiled lazily on first visit to `worldId`. */
export function worldShader(worldId: number): string {
  const idx = ((Math.floor(worldId) % ALL_WORLDS.length) + ALL_WORLDS.length) % ALL_WORLDS.length;
  return `${COMMON_WGSL}\n${ALL_WORLDS[idx]}\n${PRESENT_TAIL}`;
}
