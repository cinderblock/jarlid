// WGSL shaders for the multi-world WebGPU visualizer.
// Split out from visualizer-render.ts to keep the renderer plumbing and GPU art clean.

export const BANDS = 64;
export const WAVE = 256;
export const PARTICLE_COUNT = 220;

export const SHADER = /* wgsl */ `
struct U {
  // [0..3]  xy = feedback res (fw, fh), z = time (s), w = dt60
  res_time: vec4f,
  // [4..7]  xy = canvas res (w, h), z = opaque (0/1), w = blend (0..1)
  screen_aux: vec4f,
  // [8..11] x = bass, y = lowMid, z = highMid, w = treb
  audio: vec4f,
  // [12..15] x = level, y = low, z = pulse, w = centroid
  dynamics: vec4f,
  // [16..19] x = energyClock, y = bassClock, z = waveHue, w = beatPhase
  clocks: vec4f,
  // [20..23] x = zoom, y = rot, z = warp, w = warpFreq
  warp0: vec4f,
  // [24..27] x = decay, y = hueShift, z = warpKind, w = echo
  warp1: vec4f,
  // [28..31] x = waveMode, y = waveSize, z = cx, w = cy
  emit: vec4f,
  // [32..35] x = trail, y = particles, z = particleMode, w = beatSign
  layers: vec4f,
  // [36..39] World A: x = world, y = palette, z = variant, w = symmetry
  worldA0: vec4f,
  // [40..43] World A: x = speed, y = intensity, z = hueOffset, w = reserved
  worldA1: vec4f,
  // [44..47] World B: x = world, y = palette, z = variant, w = symmetry
  worldB0: vec4f,
  // [48..51] World B: x = speed, y = intensity, z = hueOffset, w = reserved
  worldB1: vec4f,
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

// ---- maths, noise, audio sampling, palettes ------------------------------------------------

fn fmod1(x: f32, y: f32) -> f32 {
  return x - y * floor(x / y);
}

fn fmod2(x: vec2f, y: vec2f) -> vec2f {
  return x - y * floor(x / y);
}

fn fmod3(x: vec3f, y: vec3f) -> vec3f {
  return x - y * floor(x / y);
}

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

fn wave_at_f(x: f32) -> f32 {
  let f = clamp(x, 0.0, 1.0) * f32(N_WAVE - 1);
  let i = i32(floor(f));
  let j = min(i + 1, N_WAVE - 1);
  return mix(wave[i], wave[j], fract(f));
}

fn sd_seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

fn sd_box3(p: vec3f, b: vec3f) -> f32 {
  let q = abs(p) - b;
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}

fn sd_oct(p_in: vec3f, s: f32) -> f32 {
  let p = abs(p_in);
  return (p.x + p.y + p.z - s) * 0.57735027;
}

fn hue_rot(c: vec3f, a: f32) -> vec3f {
  let k = vec3f(0.57735);
  let ca = cos(a);
  return c * ca + cross(k, c) * sin(a) + k * dot(k, c) * (1.0 - ca);
}

// 12 curated cinema-grade cosine colour palettes.
fn pal(id: i32, t: f32) -> vec3f {
  var a = vec3f(0.5);
  var b = vec3f(0.5);
  var c = vec3f(1.0);
  var d = vec3f(0.0, 0.33, 0.67);
  switch (id) {
    case 0: { // Neon Cyber — cyan / magenta / electric violet
      a = vec3f(0.42, 0.35, 0.55); b = vec3f(0.52, 0.48, 0.45);
      c = vec3f(1.0, 1.0, 1.0);    d = vec3f(0.55, 0.10, 0.30);
    }
    case 1: { // Solar Flare — deep crimson / molten orange / blinding gold
      a = vec3f(0.58, 0.32, 0.14); b = vec3f(0.46, 0.38, 0.28);
      c = vec3f(1.0, 0.9, 0.8);    d = vec3f(0.00, 0.12, 0.28);
    }
    case 2: { // Bioluminescent — abyssal navy / electric teal / emerald
      a = vec3f(0.14, 0.48, 0.52); b = vec3f(0.24, 0.48, 0.46);
      c = vec3f(1.0, 1.0, 0.8);    d = vec3f(0.62, 0.18, 0.08);
    }
    case 3: { // Vapor Sunset — violet / coral pink / peach / sky cyan
      a = vec3f(0.56, 0.42, 0.56); b = vec3f(0.44, 0.40, 0.44);
      c = vec3f(1.0, 1.0, 1.0);    d = vec3f(0.02, 0.25, 0.45);
    }
    case 4: { // Acid Matrix — obsidian / toxic lime / chartreuse / ice
      a = vec3f(0.24, 0.54, 0.26); b = vec3f(0.38, 0.46, 0.34);
      c = vec3f(1.0, 1.0, 1.0);    d = vec3f(0.22, 0.04, 0.45);
    }
    case 5: { // Prismatic Opal — sapphire / rose / pearl / gold
      a = vec3f(0.52, 0.50, 0.56); b = vec3f(0.48, 0.46, 0.44);
      c = vec3f(1.0, 1.0, 1.0);    d = vec3f(0.00, 0.33, 0.67);
    }
    case 6: { // Ultraviolet Plasma — indigo / orchid / electric blue
      a = vec3f(0.38, 0.22, 0.62); b = vec3f(0.46, 0.34, 0.42);
      c = vec3f(1.0, 1.0, 0.8);    d = vec3f(0.75, 0.52, 0.12);
    }
    case 7: { // Molten Copper — bronze / amber / turquoise patina
      a = vec3f(0.48, 0.42, 0.38); b = vec3f(0.48, 0.40, 0.46);
      c = vec3f(1.0, 0.9, 1.0);    d = vec3f(0.08, 0.24, 0.56);
    }
    case 8: { // Arctic Aurora — midnight blue / emerald / ice cyan / lilac
      a = vec3f(0.26, 0.52, 0.58); b = vec3f(0.36, 0.44, 0.42);
      c = vec3f(1.0, 0.9, 1.0);    d = vec3f(0.68, 0.20, 0.05);
    }
    case 9: { // Crimson Laser — ruby / hot scarlet / neon coral
      a = vec3f(0.56, 0.18, 0.26); b = vec3f(0.48, 0.32, 0.34);
      c = vec3f(1.0, 1.0, 0.9);    d = vec3f(0.00, 0.18, 0.32);
    }
    case 10: { // Synthwave Chrome — hot pink / electric cyan / sunset gold
      a = vec3f(0.52, 0.32, 0.54); b = vec3f(0.48, 0.46, 0.46);
      c = vec3f(1.0, 1.0, 1.0);    d = vec3f(0.88, 0.22, 0.42);
    }
    default: { // Electric Citrus — violet / tangerine / neon yellow / mint
      a = vec3f(0.54, 0.48, 0.32); b = vec3f(0.46, 0.46, 0.48);
      c = vec3f(1.0, 1.0, 1.0);    d = vec3f(0.05, 0.18, 0.62);
    }
  }
  return max(a + b * cos(TAU * (c * t + d)), vec3f(0.0));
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

// ============================================================================================
// PASS 1: FULLSCREEN QUAD + MULTI-MODE FEEDBACK WARP + RICH WAVEFORM EMITTERS
// ============================================================================================

@vertex
fn full_vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  var p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[i], 0.0, 1.0);
}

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
    // Classic swirl + sinusoidal ripple
    p = p / pow(max(zoom + 0.015 * pulse + 0.005 * r * bass, 0.5), dt60);
    p = rot2(p, (rot + 0.012 * pulse * select(-1.0, 1.0, rot >= 0.0)) * dt60);
    let w = warp * (0.5 + 1.6 * treb) * dt60;
    p += w * vec2f(sin(p.y * wfreq + time * 1.4), cos(p.x * wfreq * 1.1 - time * 1.0));
  } else if (kind == 1) {
    // Kaleidoscopic mirror-fold feedback
    let seg = TAU / max(u.worldB0.w, 6.0);
    let ang = atan2(p.y, p.x);
    let fold = abs(fmod1(ang + PI, seg) - 0.5 * seg);
    let q = vec2f(cos(fold), sin(fold)) * r;
    let pulled = q / pow(max(zoom + 0.018 * pulse, 0.5), dt60);
    let swirl = rot2(pulled, (rot * 1.4 + 0.008 * bass) * dt60);
    p = mix(p / pow(max(zoom, 0.5), dt60), swirl, 0.35 + 0.2 * pulse);
    p += warp * dt60 * vec2f(sin(p.y * wfreq + time * 1.8), cos(p.x * wfreq - time * 1.4));
  } else if (kind == 2) {
    // Twin opposing vortices / curl flow
    let v1 = p - vec2f(-0.28, 0.0);
    let v2 = p - vec2f(0.28, 0.0);
    let swirl1 = vec2f(-v1.y, v1.x) / (dot(v1, v1) + 0.09);
    let swirl2 = vec2f(v2.y, -v2.x) / (dot(v2, v2) + 0.09);
    p += (swirl1 + swirl2) * (0.0045 + 0.006 * bass + 0.005 * pulse) * dt60;
    p = p / pow(max(zoom + 0.01 * pulse, 0.5), dt60);
  } else if (kind == 3) {
    // Radial hyper-streak burst
    let dir = p / max(r, 1e-4);
    p -= dir * (0.009 + 0.014 * bass + 0.016 * pulse) * dt60 * (0.35 + r);
    p = rot2(p, rot * 0.5 * dt60);
  } else if (kind == 4) {
    // Thermal upward aurora drift
    p.y += (0.0045 + 0.004 * bass) * dt60;
    p.x += sin(p.y * 5.0 + time * 1.5) * 0.0025 * dt60;
    p = p / pow(max(zoom, 0.5), dt60);
  } else {
    // Clean gentle phosphor persistence
    p = p / pow(max(1.0 + (zoom - 1.0) * 0.3, 0.5), dt60);
  }

  let at = p / vec2f(aspect, 1.0) + center;
  // Subtle chromatic RGB separation on beats during rich feedback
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

// ---- Multi-shape audio emitter into feedback buffer ---------------------------------------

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
  let j = ((i % N_WAVE) + N_WAVE) % N_WAVE;
  let f = f32(i) / f32(N_WAVE);
  let size = u.emit.y;
  let mode = i32(round(u.emit.x));
  let b = band_at(abs(f * 2.0 - 1.0));
  let w = wave[j];

  if (mode == 0) {
    // Horizon oscilloscope ribbon
    let x = (f32(k) / f32(N_WAVE - 1) - 0.5) * 0.92 * aspect;
    return vec2f(x, w * 0.22 * size);
  }
  if (mode == 1) {
    // Spectrum + waveform ring
    let r = (0.24 + b * 0.12 + w * 0.065) * size;
    return rot2(vec2f(r, 0.0), f * TAU + time * 0.35);
  }
  if (mode == 2) {
    // Double-turn audio spiral
    let r = (0.04 + 0.38 * f32(k) / f32(N_WAVE - 1) + w * 0.055) * size;
    return rot2(vec2f(r, 0.0), f * TAU * 2.0 - time * 0.45);
  }
  if (mode == 3) {
    // Lissajous harmonic phase knot (real audio X/Y phase offset!)
    let j2 = (j + N_WAVE / 4) % N_WAVE;
    let lx = sin(f * TAU * 3.0 + time * 0.7) * 0.28 + wave[j] * 0.14;
    let ly = cos(f * TAU * 2.0 - time * 0.5) * 0.28 + wave[j2] * 0.14;
    return rot2(vec2f(lx, ly) * size, time * 0.25);
  }
  if (mode == 4) {
    // Rotating spectrum flower
    let petals = max(u.worldB0.w, 6.0);
    let r = (0.14 + 0.16 * abs(sin(f * TAU * petals * 0.5)) + b * 0.14 + w * 0.04) * size;
    return rot2(vec2f(r, 0.0), f * TAU + time * 0.28);
  }
  // mode 5: Continuous harmonic butterfly / infinity wings (no strip discontinuity!)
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
  let pal_id = i32(round(u.worldB0.y));
  let col = pal(pal_id, u.clocks.z + inp.along * 0.65) * bright;
  return vec4f(col, 1.0);
}

// ============================================================================================
// INSTANCED 3D PARTICLE / STARFIELD / CONSTELLATION PASS
// ============================================================================================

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
    // 3D orbital constellation / spherical attractor swarm
    let a1 = h0 * TAU + eclock * (0.28 + 0.25 * h1) * select(-1.0, 1.0, h3 > 0.5);
    let a2 = h1 * TAU + eclock * (0.19 + 0.18 * h2);
    let rad = 0.38 + 0.55 * h2 + 0.22 * band_v + 0.12 * pulse;
    var p3 = vec3f(
      cos(a1) * cos(a2) * rad,
      sin(a2) * rad * 0.85,
      sin(a1) * cos(a2) * rad
    );
    // Gentle 3D camera tumble
    let ry = rot2(p3.xz, time * 0.18);
    p3.x = ry.x; p3.z = ry.y;
    let rx = rot2(p3.yz, sin(time * 0.13) * 0.45);
    p3.y = rx.x; p3.z = rx.y;
    let persp = 1.55 / (2.4 - p3.z);
    pos2 = p3.xy * persp;
    sz = (0.008 + 0.016 * band_v + 0.008 * pulse) * persp * (0.65 + 0.7 * h3);
    depth_fade = smoothstep(-1.2, 0.9, p3.z) * 0.85 + 0.25;
  } else if (mode == 1) {
    // Warp-speed 3D starfield rushing past camera
    let z = fract(h2 - bclock * (0.22 + 0.15 * h3));
    let ang = h0 * TAU + time * 0.08 * select(-1.0, 1.0, h1 > 0.5);
    let spread = 0.22 + 1.15 * sqrt(h1);
    let persp = 0.52 / (z + 0.06);
    pos2 = vec2f(cos(ang), sin(ang)) * spread * persp;
    sz = (0.004 + 0.011 * (1.0 - z) + 0.008 * pulse) * (0.6 + 0.8 * band_v);
    depth_fade = smoothstep(1.0, 0.55, z) * smoothstep(0.0, 0.08, z);
  } else if (mode == 2) {
    // Rising luminous embers / aurora dust
    let y = fract(h1 + eclock * (0.06 + 0.08 * h2)) * 2.1 - 1.05;
    let x = (h0 * 2.0 - 1.0) * aspect * 0.95 + sin(y * 3.5 + time * (0.6 + h3) + h2 * TAU) * 0.14;
    pos2 = vec2f(x, y);
    sz = (0.005 + 0.012 * band_v + 0.006 * treb) * (0.5 + 0.8 * h3);
    depth_fade = smoothstep(-1.05, -0.5, y) * smoothstep(1.05, 0.3, y);
  } else {
    // Radial beat sparks bursting outward
    let life = fract(h2 + bclock * (0.35 + 0.25 * h3));
    let ang = h0 * TAU + sin(time * 0.3 + h1 * 6.0) * 0.4;
    let r = (0.08 + life * 1.15) * (0.85 + 0.25 * bass);
    pos2 = vec2f(cos(ang), sin(ang)) * r;
    sz = (0.005 + 0.013 * (1.0 - life) + 0.009 * pulse) * (0.5 + 0.9 * band_v);
    depth_fade = smoothstep(0.0, 0.1, life) * smoothstep(1.0, 0.25, life);
  }

  let pal_id = i32(round(u.worldB0.y));
  let col = pal(pal_id, u.worldB1.z + h0 * 0.65 + u.clocks.z * 0.25);
  let bright = strength * depth_fade * (0.35 + 0.95 * band_v + 0.55 * pulse + 0.3 * treb);

  // Convert centered y-up aspect coords to NDC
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

@fragment
fn part_screen_fs(inp: PartOut) -> @location(0) vec4f {
  let d = length(inp.uv);
  // Crisp bright star core + delicate bokeh halo
  let core = exp(-d * d * 14.0);
  let halo = exp(-d * d * 3.5) * 0.42;
  let mask = (core + halo) * smoothstep(1.0, 0.15, d);
  let c = inp.col * mask + vec3f(core * 0.45 * inp.alpha);
  let a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  return vec4f(c, a);
}

// ============================================================================================
// THE 12 DISTINCT VISUAL WORLDS (evaluated at native resolution in present_fs!)
// ============================================================================================

// ---- WORLD 0: NEON HORIZON (3D Synthwave Grid, 64-Band Mountains, Sliced Sun) --------------
fn world_neon_horizon(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bz = u.clocks.y * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // Subtle camera roll
  let p = rot2(p_in, sin(t * 0.22) * 0.045);
  let hy = -0.08 + sin(t * 0.3) * 0.025;
  var col = vec3f(0.0);

  let sun_c = vec2f(0.0, hy + 0.34);
  let sun_r = 0.27 + 0.035 * bass + 0.03 * pulse;

  if (p.y >= hy) {
    // Twinkling high-frequency stars in pure black sky
    let sc = floor((p + vec2f(t * 0.015, 0.0)) * 34.0);
    let sf = fract((p + vec2f(t * 0.015, 0.0)) * 34.0) - 0.5;
    let sh = hash21(sc);
    if (sh > 0.955) {
      let tw = 0.5 + 0.5 * sin(u.res_time.z * (3.0 + sh * 8.0) + sh * 50.0);
      let star = exp(-dot(sf, sf) * 90.0) * (0.4 + 0.9 * treb) * tw;
      col += pal(wp.palette, wp.hueOffset + sh) * star * 0.9;
    }

    // Giant retro sliced sun
    let ds = length(p - sun_c);
    let sun_glow = exp(-max(ds - sun_r, 0.0) * 6.5) * (0.45 + 0.35 * bass + 0.25 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.12) * sun_glow;
    if (ds < sun_r) {
      let sy = (p.y - (sun_c.y - sun_r)) / (2.0 * sun_r);
      let slice_freq = 12.0 + floor(wp.variant * 6.0);
      let gap = smoothstep(0.08, 0.55, 1.0 - sy) * 0.42;
      let stripe = smoothstep(gap, gap + 0.08, fract(sy * slice_freq - u.res_time.z * 0.25));
      let sun_col = mix(
        pal(wp.palette, wp.hueOffset + 0.0) * vec3f(1.2, 0.55, 0.95),
        pal(wp.palette, wp.hueOffset + 0.22) * vec3f(1.25, 1.05, 0.55) + vec3f(0.28, 0.16, 0.02),
        sy
      );
      let edge_aa = smoothstep(sun_r, sun_r - 0.008, ds);
      col = mix(col, sun_col * (1.2 + 0.35 * pulse), stripe * edge_aa);
    }

    // Twin 64-band FFT spectrum mountain ridges flanking a central valley
    let ax = abs(p.x);
    let valley = smoothstep(0.08, 0.55, ax);
    let b_far = band_at(clamp(ax * 0.55, 0.0, 1.0));
    let b_near = band_at(clamp(ax * 0.85, 0.0, 1.0));
    let jag_far = abs(fract(p.x * 4.5 + 0.2) - 0.5) * 0.11 + abs(fract(p.x * 11.0) - 0.5) * 0.04;
    let jag_near = abs(fract(p.x * 3.2) - 0.5) * 0.14 + abs(fract(p.x * 8.5 + 0.4) - 0.5) * 0.05;

    let h_far = hy + (0.04 + valley * (0.20 + b_far * 0.34 * wp.intensity) + jag_far * (0.5 + b_far));
    let h_near = hy + (0.015 + valley * (0.12 + b_near * 0.26 * wp.intensity) + jag_near * (0.4 + b_near));

    // Far mountain silhouette + glowing rim
    if (p.y < h_far) {
      let depth_f = clamp((h_far - p.y) * 9.0, 0.0, 1.0);
      let fill = pal(wp.palette, wp.hueOffset + 0.55) * (0.14 * (1.0 - depth_f));
      col = fill;
    }
    let rim_far = exp(-abs(p.y - h_far) * 95.0) * (0.85 + 0.8 * b_far + 0.5 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.42 + ax * 0.25) * rim_far;

    // Near mountain silhouette + wireframe peak glow
    if (p.y < h_near) {
      let contour = smoothstep(0.92, 0.99, sin((p.y - hy) * 90.0 + ax * 18.0));
      col = pal(wp.palette, wp.hueOffset + 0.72) * (0.06 + 0.25 * contour * b_near);
    }
    let rim_near = exp(-abs(p.y - h_near) * 120.0) * (1.1 + 0.9 * b_near + 0.6 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.78 + ax * 0.2) * rim_near;
  } else {
    // Below horizon: crisp 3D perspective synthwave grid
    let dy = max(hy - p.y, 0.003);
    let z = 0.52 / dy;
    let x = p.x * z;
    let z_scroll = z + bz * 2.8;

    // Subtle audio floor ripple
    let b_floor = band_at(clamp(abs(p.x) * 0.7, 0.0, 1.0));
    let gx = abs(fract(x * 0.65 - 0.5) - 0.5);
    let gz = abs(fract(z_scroll * 0.55 - 0.5) - 0.5);

    // Distance-attenuated crisp grid lines (no horizon moiré)
    let px_w = clamp(0.012 + 0.008 * z, 0.012, 0.22);
    let lx = smoothstep(px_w, 0.0, gx);
    let lz = smoothstep(px_w * 1.15, 0.0, gz);
    let grid = max(lx, lz);
    let fog = exp(-z * 0.095);

    // Traveling beat shockwave bars racing toward viewer
    let wave_z = fract(z * 0.14 - bz * 0.45);
    let beat_bar = exp(-abs(wave_z - 0.5) * 18.0) * (0.35 + 1.1 * pulse + 0.5 * bass);

    let grid_col = pal(wp.palette, wp.hueOffset + 0.65 + z * 0.025 + b_floor * 0.2);
    col += grid_col * (grid * (0.75 + 0.75 * b_floor + 0.65 * pulse) + beat_bar * 0.45) * fog;

    // Wet sun reflection down the center lane
    let refl = exp(-abs(p.x) * (5.5 - 2.0 * bass)) * exp(-dy * 5.0) * (0.35 + 0.45 * mid + 0.35 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.12) * refl * (0.5 + 0.5 * sin(z_scroll * 3.5));
  }

  // Intense horizon beam
  let hbeam = exp(-abs(p.y - hy) * 85.0) * (0.85 + 0.75 * bass + 0.85 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.35) + vec3f(0.35)) * hbeam;
  return col;
}

// ---- WORLD 1: HYPER-TUNNEL (3D Raymarched Twisting Neon Corridor) --------------------------
fn tunnel_path(z: f32) -> vec2f {
  return vec2f(sin(z * 0.24) * 0.85 + cos(z * 0.13) * 0.35, cos(z * 0.19) * 0.65);
}

fn world_hyper_tunnel(p_in: vec2f, wp: WorldParams) -> vec3f {
  let bz = u.clocks.y * wp.speed * 3.2;
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let ro = vec3f(tunnel_path(bz), bz);
  let look_at = vec3f(tunnel_path(bz + 2.4), bz + 2.4);
  let fwd = normalize(look_at - ro);
  let right = normalize(cross(vec3f(0.0, 1.0, 0.0), fwd));
  let up = cross(fwd, right);
  let p = rot2(p_in, sin(t * 0.32) * 0.55 + u.clocks.y * 0.15);
  let rd = normalize(fwd * 1.15 + right * p.x + up * p.y);

  var acc = vec3f(0.0);
  var dist = 0.25;
  let sides = max(wp.symmetry, 4.0);
  let sec = TAU / sides;

  for (var i = 0; i < 34; i++) {
    let q = ro + rd * dist;
    let rel = q.xy - tunnel_path(q.z);
    let ang = atan2(rel.y, rel.x);
    let r = length(rel);

    // Cross-section shape from variant
    var wall_r = 1.45 + 0.14 * sin(q.z * 0.65) + 0.12 * bass;
    if (wp.variant < 0.4) {
      // Polygonal corridor
      let fa = abs(fmod1(ang + PI + q.z * 0.12, sec) - 0.5 * sec);
      wall_r = wall_r / max(cos(fa), 0.55);
    } else if (wp.variant < 0.72) {
      // Star-fluted crystal corridor
      wall_r += 0.22 * cos(ang * sides + q.z * 0.45);
    } else {
      // Ribbed reactor tunnel
      wall_r += 0.12 * sin(q.z * 4.0) + 0.08 * cos(ang * sides);
    }

    let d_wall = wall_r - r;
    // Glow accumulation along near-wall ribs and rails
    let band_v = band_at(fract(abs(ang) / PI + q.z * 0.04));
    let rib = exp(-abs(fract(q.z * 0.65) - 0.5) * 26.0);
    let rail = exp(-abs(fract((ang + q.z * 0.12) / sec) - 0.5) * 24.0);
    let beat_ring = exp(-abs(fract(q.z * 0.18 - u.clocks.y * 0.6) - 0.5) * 22.0) * (0.4 + 1.2 * pulse);

    let near = exp(-max(d_wall, 0.0) * 7.5);
    let fog = exp(-dist * 0.11);
    let strip = (rib * (0.55 + 1.25 * band_v) + rail * (0.45 + 0.9 * treb) + beat_ring) * near;
    let c_step = pal(wp.palette, wp.hueOffset + q.z * 0.055 + band_v * 0.35);
    acc += c_step * strip * fog * 0.24;

    if (d_wall < 0.015) {
      // Crisp hit specular highlight on the tunnel wall
      let hit_glow = (0.35 + 1.15 * band_v + 0.7 * pulse) * (0.35 + rib + rail);
      acc += (c_step + vec3f(0.18)) * hit_glow * fog * 0.7;
      break;
    }
    dist += clamp(d_wall * 0.62, 0.06, 0.85);
    if (dist > 20.0) { break; }
  }
  return acc;
}

// ---- WORLD 2: KALEIDO MANDALA (Sacred Geometry / Stained-Glass Kaleidoscope) ---------------
fn world_kaleido_mandala(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let p = rot2(p_in, t * 0.22);
  let r = length(p);
  let ang = atan2(p.y, p.x);
  let n = max(wp.symmetry, 6.0);
  let sec = TAU / n;

  // Exact N-fold mirror kaleidoscope
  let fold = abs(fmod1(ang + PI, sec) - 0.5 * sec);
  let kp = vec2f(cos(fold), sin(fold)) * r;

  var col = vec3f(0.0);
  let b_ang = band_at(fold / (0.5 * sec));
  let b_rad = band_at(clamp(r * 0.85, 0.0, 1.0));

  // Layer 1: Stained-glass lotus petals driven by spectrum
  let petal_r = 0.22 + 0.34 * cos(fold * n * 0.5) + b_ang * 0.24 * wp.intensity + 0.07 * pulse;
  let d_petal = abs(r - petal_r);
  let petal_edge = exp(-d_petal * 75.0) * (1.0 + 0.9 * b_ang + 0.6 * pulse);
  col += pal(wp.palette, wp.hueOffset + r * 0.8 + b_ang * 0.3) * petal_edge;

  // Layer 2: Counter-rotating nested geometric polygons & crystalline web
  for (var i = 0; i < 4; i++) {
    let fi = f32(i);
    let layer_rot = t * (0.35 - 0.14 * fi) * select(-1.0, 1.0, (i & 1) == 0);
    let a2 = abs(fmod1(ang + PI + layer_rot, sec) - 0.5 * sec);
    let b_i = band_at(fi * 0.22 + a2 / sec * 0.25);
    let rad_i = (0.14 + fi * 0.17) * (1.0 + 0.18 * bass + 0.12 * pulse);
    let poly_r = rad_i / max(cos(a2), 0.55);
    let d_poly = abs(r - poly_r);
    let line = exp(-d_poly * (90.0 - fi * 8.0)) * (0.75 + 1.15 * b_i + 0.5 * pulse);
    // Faceted stained-glass interior shimmer near the polygon
    let facet = smoothstep(0.08, 0.0, d_poly) * (0.12 + 0.28 * b_i) * (0.5 + 0.5 * sin(fold * 18.0 + t * 2.0 + fi));
    let c_i = pal(wp.palette, wp.hueOffset + fi * 0.21 + r * 0.45 + u.clocks.z * 0.2);
    col += c_i * (line + facet);
  }

  // Layer 3: Radial kaleidoscope spokes & diamond jewels at vertices
  let spoke_d = abs(kp.y);
  let spoke = exp(-spoke_d * 110.0) * exp(-r * 1.4) * (0.55 + 0.85 * mid + 0.6 * pulse);
  let jewel_pos = vec2f(0.32 + 0.18 * bass + 0.08 * sin(t * 1.4), 0.0);
  let jewel = exp(-length(kp - jewel_pos) * 32.0) * (0.9 + 1.0 * treb + 0.8 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.55 + r) * spoke;
  col += (pal(wp.palette, wp.hueOffset + 0.15) + vec3f(0.35)) * jewel;

  // Center rosette core
  let core = exp(-r * 14.0) * (0.5 + 0.8 * bass + 0.9 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.05 + b_rad * 0.4) * core;

  // Outer vignette cleanly to pure black
  return col * smoothstep(1.35, 0.65, r);
}

// ---- WORLD 3: STARBURST EQUALIZER (Crisp 64-Band Circular Spectrum Cathedral) --------------
fn world_starburst_eq(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let p = rot2(p_in, sin(t * 0.25) * 0.25);
  let r = length(p);
  let ang = atan2(p.y, p.x);

  // Mirror left-right symmetrically (64 crisp bars per half, or 4-fold if variant > 0.6)
  let folds = select(2.0, 4.0, wp.variant > 0.62);
  let u_ang = abs(fmod1(ang + PI * 0.5 + TAU, TAU / folds) / (TAU / folds) * 2.0 - 1.0);
  let bar_count = select(48.0, 32.0, folds > 2.5);
  let bar_idx = floor(u_ang * bar_count);
  let bar_f = fract(u_ang * bar_count);
  let band_u = (bar_idx + 0.5) / bar_count;

  let val = band_at(band_u);
  let pk = peak_at(band_u);

  let r0 = 0.18 + 0.028 * bass + 0.022 * pulse;
  let bar_len = (0.04 + val * 0.42 * wp.intensity);
  let r_tip = r0 + bar_len;
  let r_peak = r0 + (0.055 + pk * 0.42 * wp.intensity);

  var col = vec3f(0.0);

  // Crisp segmented LED/glass bars with dark inter-bar gap
  let in_ang = smoothstep(0.10, 0.20, bar_f) * smoothstep(0.90, 0.80, bar_f);
  let in_bar = smoothstep(r0 - 0.004, r0 + 0.004, r) * smoothstep(r_tip + 0.005, r_tip - 0.005, r);
  let seg_y = smoothstep(0.14, 0.28, fract((r - r0) * 34.0));
  let bar_grad = clamp((r - r0) / max(bar_len, 0.01), 0.0, 1.0);
  let bar_col = pal(wp.palette, wp.hueOffset + band_u * 0.72 + bar_grad * 0.22);
  let tip_hot = smoothstep(0.72, 1.0, bar_grad) * (0.45 + 0.55 * pulse);

  col += (bar_col * (0.85 + 0.9 * val) + vec3f(tip_hot)) * in_ang * in_bar * (0.42 + 0.58 * seg_y);

  // Soft neon aura behind each active bar
  let aura = exp(-max(r - r_tip, 0.0) * 18.0) * smoothstep(r0 - 0.05, r0 + 0.02, r) * val * 0.35;
  col += bar_col * aura;

  // Razor-sharp floating peak-hold ticks!
  let pk_tick = exp(-abs(r - r_peak) * 180.0) * in_ang * (0.75 + 0.9 * pk);
  col += (bar_col + vec3f(0.45)) * pk_tick;

  // Inner crisp polar oscilloscope ring + core ring
  let w_samp = wave_at_f(fract((ang + PI) / TAU));
  let r_scope = r0 * 0.62 + w_samp * 0.045 * (0.6 + bass);
  let scope_line = exp(-abs(r - r_scope) * 140.0) * (0.7 + 0.8 * u.dynamics.x + 0.5 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.5 + u_ang * 0.3) * scope_line;

  let base_ring = exp(-abs(r - r0) * 150.0) * (0.8 + 0.8 * bass + 0.9 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.1) + vec3f(0.25)) * base_ring;

  // Concentric expanding beat shockwave rings
  for (var k = 0; k < 3; k++) {
    let phase = fract(u.clocks.w * 0.35 + f32(k) / 3.0);
    let sw_r = r0 + phase * 0.85;
    let sw = exp(-abs(r - sw_r) * 70.0) * (1.0 - phase) * (0.2 + 0.55 * pulse + 0.25 * treb);
    col += pal(wp.palette, wp.hueOffset + 0.3 + phase * 0.4) * sw;
  }

  return col;
}

// ---- WORLD 4: BLACK HOLE (Gravitationally Lensed Accretion Disk & Photon Ring) -------------
fn world_black_hole(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // Subtle orbital tilt
  let tilt = (wp.variant - 0.5) * 0.6 + sin(t * 0.18) * 0.16;
  let p = rot2(p_in, tilt);
  let r = length(p);
  let rs = 0.165 + 0.018 * bass;

  var col = vec3f(0.0);

  // Gravitationally lensed background starfield around Einstein ring
  if (r > rs * 0.98) {
    let deflect = p * (1.0 - (rs * rs) / (r * r + 0.015));
    let sg = floor(deflect * 26.0);
    let sf = fract(deflect * 26.0) - 0.5;
    let sh = hash21(sg);
    if (sh > 0.94) {
      let st = exp(-dot(sf, sf) * 75.0) * (0.4 + 0.7 * treb);
      col += pal(wp.palette, wp.hueOffset + sh * 0.5) * st;
    }
  }

  // Primary foreshortened equatorial accretion disk
  let disk_squash = 3.8 + 0.6 * sin(t * 0.25);
  let dp = vec2f(p.x, p.y * disk_squash);
  let dr = length(dp);
  let da = atan2(dp.y, dp.x);
  let doppler = 0.62 + 0.52 * clamp(-p.x / max(dr, 0.1), -1.0, 1.0);

  // Swirling spiral plasma lanes modulated by FFT bands
  let spiral = da + 5.5 / (dr + 0.25) - t * 2.2;
  let lane_noise = fbm2(vec2f(dr * 9.0 - t * 0.7, sin(spiral) * 2.2 + cos(spiral) * 2.2));
  let b_disk = band_at(clamp((dr - rs) * 1.4, 0.0, 1.0));
  let disk_env = smoothstep(rs * 0.95, rs * 1.25, dr) * exp(-max(dr - rs * 1.25, 0.0) * 3.1);
  let disk_i = disk_env * (0.45 + 1.15 * lane_noise) * (0.55 + 1.05 * b_disk + 0.55 * pulse) * doppler;
  let disk_col = pal(wp.palette, wp.hueOffset + (dr - rs) * 0.9 - doppler * 0.18 + lane_noise * 0.2);

  // Gravitationally lensed upper & lower arches (far side of disk bent over/under shadow)
  let bend_r = abs(r - rs * (1.16 + 0.22 * smoothstep(0.0, 0.6, abs(p.y))));
  let arch_ang = atan2(p.y, p.x);
  let arch_noise = fbm2(vec2f(r * 12.0 - t * 0.9, arch_ang * 2.0 + t * 1.1));
  let arch_mask = smoothstep(0.02, 0.18, abs(p.y));
  let b_arch = band_at(clamp(abs(p.x) * 1.2, 0.0, 1.0));
  let arch = exp(-bend_r * 14.0) * arch_mask * (0.4 + 0.95 * arch_noise) * (0.5 + 0.9 * b_arch + 0.5 * pulse) * doppler;
  col += pal(wp.palette, wp.hueOffset + 0.18 + arch_noise * 0.28) * arch * 0.95;

  // Relativistic polar jets flaring on strong bass/beats
  let jet_x = exp(-abs(p.x) * (24.0 - 8.0 * bass));
  let jet_y = smoothstep(rs * 0.9, rs * 1.8, abs(p.y)) * exp(-abs(p.y) * 1.9);
  let jet = jet_x * jet_y * (0.12 + 0.45 * mid + 0.85 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.65) * jet;

  // Event horizon shadow occludes the back half of the disk, NOT the front crossing!
  let shadow = smoothstep(rs * 0.96, rs * 1.04, r);
  col *= shadow;

  // Front half of disk passes IN FRONT of the black hole shadow!
  let front_mask = smoothstep(0.06, -0.04, p.y);
  let disk_vis = max(front_mask, shadow);
  col += disk_col * disk_i * disk_vis * 1.25;

  // Razor-sharp blazing photon ring right around the event horizon
  let photon = exp(-abs(r - rs * 1.03) * 110.0) * (1.1 + 0.95 * bass + 1.1 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.05) + vec3f(0.55, 0.45, 0.35)) * photon;

  return col;
}

// ---- WORLD 5: CYBER LATTICE (3D Raymarched Infinite Glowing Megastructure) -----------------
fn world_cyber_lattice(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bz = u.clocks.y * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // Glide diagonally through an endless 3D architectural grid
  let ro = vec3f(sin(t * 0.28) * 1.2, cos(t * 0.21) * 1.2, bz * 2.1);
  var rd = normalize(vec3f(p_in, 1.15));
  let r1 = rot2(rd.xy, sin(t * 0.19) * 0.35);
  rd.x = r1.x; rd.y = r1.y;
  let r2 = rot2(rd.xz, sin(t * 0.15) * 0.42);
  rd.x = r2.x; rd.z = r2.y;

  let cell = 2.6;
  var acc = vec3f(0.0);
  var dist = 0.25;

  for (var i = 0; i < 34; i++) {
    let q = ro + rd * dist;
    let cid = floor(q / cell);
    let lp = fmod3(q, vec3f(cell)) - 0.5 * cell;

    let ch = hash31(cid);
    let b_cell = band_at(ch);

    // Rotate central node inside each cell
    var np = lp;
    let nrx = rot2(np.xz, t * 0.7 + ch * TAU);
    np.x = nrx.x; np.z = nrx.y;
    let nry = rot2(np.yz, t * 0.5 + ch * 4.0);
    np.y = nry.x; np.z = nry.y;

    let node_s = 0.22 + 0.24 * b_cell * wp.intensity + 0.08 * pulse;
    var d_node: f32;
    if (wp.variant < 0.5) {
      d_node = sd_oct(np, node_s * 1.45);
    } else {
      d_node = sd_box3(np, vec3f(node_s));
    }

    // Glowing laser trusses connecting adjacent cells along X, Y, Z
    let beam_w = 0.032 + 0.018 * bass;
    let bx = length(lp.yz) - beam_w;
    let by = length(lp.xz) - beam_w;
    let bzv = length(lp.xy) - beam_w;
    let d_beams = min(bx, min(by, bzv));
    let d = min(d_node, d_beams);

    // Volumetric holographic glow accumulation (glowmarch!)
    let fog = exp(-dist * 0.095);
    let node_glow = exp(-max(d_node, 0.0) * 16.0) * (0.45 + 1.35 * b_cell + 0.7 * pulse);
    let packet = exp(-abs(fract(q.z * 0.45 - bz * 0.9 + ch) - 0.5) * 16.0);
    let beam_glow = exp(-max(d_beams, 0.0) * 26.0) * (0.3 + 0.65 * mid + 0.85 * packet * (0.4 + treb));

    let c_node = pal(wp.palette, wp.hueOffset + ch * 0.75 + dist * 0.03);
    let c_beam = pal(wp.palette, wp.hueOffset + 0.5 + dist * 0.04);
    acc += (c_node * node_glow + c_beam * beam_glow) * fog * 0.13;

    if (d < 0.012) {
      // Crisp holographic dark-glass crystal shading with blazing neon wireframe edges!
      let anp = abs(np);
      let edge_dist = min(
        abs(anp.x - anp.y),
        min(abs(anp.y - anp.z), abs(anp.z - anp.x))
      );
      let wire = exp(-edge_dist * 32.0);
      let facet_n = normalize(np + vec3f(1e-4));
      let fres = pow(max(1.0 - abs(dot(facet_n, rd)), 0.0), 2.2);
      let hit_col = c_node * (0.14 + 0.85 * fres + 1.35 * wire * (0.5 + b_cell + pulse)) + vec3f(0.35) * wire * b_cell;
      acc += hit_col * fog * 0.75;
      break;
    }
    dist += clamp(d * 0.65, 0.05, 0.75);
    if (dist > 22.0) { break; }
  }
  return acc;
}

// ---- WORLD 6: AURORA RIBBONS (Layered Vertical Northern Lights Curtains) -------------------
fn world_aurora_ribbons(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var col = vec3f(0.0);

  // Subtle starfield in upper night sky
  let sc = floor((p + vec2f(t * 0.008, 0.0)) * 32.0);
  let sf = fract((p + vec2f(t * 0.008, 0.0)) * 32.0) - 0.5;
  let sh = hash21(sc);
  if (sh > 0.96) {
    let tw = 0.5 + 0.5 * sin(u.res_time.z * 4.0 + sh * 40.0);
    col += vec3f(0.7, 0.85, 1.0) * exp(-dot(sf, sf) * 95.0) * tw * (0.35 + 0.65 * treb);
  }

  // 5 tall shimmering translucent aurora curtains
  for (var i = 0; i < 5; i++) {
    let fi = f32(i);
    let fnorm = fi / 4.0;
    let x_u = clamp(p.x * 0.42 + 0.5, 0.0, 1.0);
    let b_cur = band_at(clamp(x_u * 0.7 + fnorm * 0.3, 0.0, 1.0));

    // Flowing ribbon contour
    let sway =
      sin(p.x * (1.8 + fi * 0.55) + t * (0.55 + fi * 0.14) + fi * 1.9) * (0.16 + 0.08 * bass) +
      sin(p.x * (4.2 + fi * 0.9) - t * (0.85 + fi * 0.12)) * (0.055 + 0.05 * mid) +
      (b_cur - 0.35) * 0.18 * wp.intensity;
    let y0 = -0.34 + fi * 0.11 + sway;
    let dy = p.y - y0;

    // Crisp luminous bottom edge + tall rising vertical light curtain
    let height = 0.38 + 0.34 * b_cur + 0.18 * bass + 0.16 * pulse;
    let vert = smoothstep(-0.04, 0.025, dy) * exp(-max(dy, 0.0) / max(height, 0.1));
    let bottom_rim = exp(-abs(dy) * 55.0) * (0.7 + 0.8 * b_cur + 0.5 * pulse);

    // Fine vertical aurora striations shimmering with treble
    let ray_x = p.x * (14.0 + fi * 5.0) + sin(t * 0.9 + fi) * 3.0;
    let rays = 0.48 + 0.52 * sin(ray_x + vnoise2(vec2f(ray_x * 0.5, t * 0.6 + fi)) * 5.0);
    let shimmer = pow(max(rays, 0.0), 1.6) * (0.65 + 0.75 * treb);

    let c_bot = pal(wp.palette, wp.hueOffset + fnorm * 0.32 + p.x * 0.12);
    let c_top = pal(wp.palette, wp.hueOffset + fnorm * 0.32 + 0.38 + dy * 0.45);
    let c_cur = mix(c_bot, c_top, clamp(dy * 1.9, 0.0, 1.0));

    col += c_cur * (vert * shimmer * (0.55 + 0.75 * b_cur + 0.35 * pulse) + bottom_rim * 0.55) * 0.52;
  }

  return col;
}

// ---- WORLD 7: FRACTAL BLOOM (Live Audio-Reactive Julia Orbit-Trap Filigree) ----------------
fn world_fractal_bloom(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // Gentle breathing zoom + rotation
  let zoom = 1.28 - 0.16 * bass - 0.10 * pulse + 0.12 * sin(t * 0.25);
  var z = rot2(p_in * zoom, t * 0.16);

  // 4 scenic Julia orbits hugging the Mandelbrot boundary, nudged by music
  var c: vec2f;
  if (wp.variant < 0.25) {
    // Seahorse valley spiral
    c = vec2f(-0.745 + 0.045 * cos(t * 0.45), 0.125 + 0.045 * sin(t * 0.38));
  } else if (wp.variant < 0.5) {
    // Electric dendrite
    c = vec2f(-0.4 + 0.06 * sin(t * 0.4), 0.59 + 0.04 * cos(t * 0.5));
  } else if (wp.variant < 0.75) {
    // Double spiral rabbit
    c = vec2f(0.285 + 0.04 * cos(t * 0.5), 0.015 + 0.05 * sin(t * 0.42));
  } else {
    // Classic golden filigree
    c = vec2f(-0.8 + 0.05 * sin(t * 0.35), 0.156 + 0.04 * cos(t * 0.48));
  }
  c += vec2f(bass * 0.035 - 0.015, mid * 0.035 - 0.015) * wp.intensity;

  var trap_ring = 1e5;
  var trap_cross = 1e5;
  var trap_pt = 1e5;
  var esc = 0.0;
  let max_it = 36;

  for (var i = 0; i < max_it; i++) {
    z = vec2f(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    let m2 = dot(z, z);
    let r = sqrt(m2);
    trap_ring = min(trap_ring, abs(r - (0.65 + 0.2 * bass)));
    trap_cross = min(trap_cross, min(abs(z.x), abs(z.y)));
    trap_pt = min(trap_pt, r);
    if (m2 > 24.0) {
      esc = f32(i) - log2(log2(max(m2, 1.01))) + 4.0;
      break;
    }
  }

  // Orbit-trap electric filigree — crisp glowing tendrils over pure black
  let fil_ring = exp(-trap_ring * (19.0 - 4.0 * bass)) * (0.75 + 0.75 * bass + 0.55 * pulse);
  let fil_cross = exp(-trap_cross * (24.0 - 4.0 * treb)) * (0.45 + 0.75 * treb);
  let jewel = exp(-trap_pt * 8.5) * (0.35 + 0.75 * mid);

  let b_esc = band_at(fract(esc * 0.06));
  let edge_glow = select(0.0, smoothstep(5.0, 26.0, esc) * (0.4 + 0.85 * b_esc), esc > 0.0);

  let c1 = pal(wp.palette, wp.hueOffset + trap_pt * 0.55 + esc * 0.045);
  let c2 = pal(wp.palette, wp.hueOffset + 0.42 + trap_ring * 1.1);
  let c3 = pal(wp.palette, wp.hueOffset + 0.78 + b_esc * 0.35);

  var col = c1 * fil_ring * 0.8 + c2 * fil_cross * 0.65 + c3 * jewel * 0.65 + c1 * edge_glow * 0.5;
  return col * smoothstep(1.65, 0.55, length(p_in));
}

// ---- WORLD 8: PLASMA STORM (Branching Lightning Bolts, Tesla Orbs, Magnetic Fields) --------
fn lightning_bolt(p: vec2f, a: vec2f, b: vec2f, seed: f32, amp: f32, time: f32) -> f32 {
  let ba = b - a;
  let len = max(length(ba), 1e-4);
  let dir = ba / len;
  let perp = vec2f(-dir.y, dir.x);
  let proj = dot(p - a, dir) / len;
  if (proj < -0.05 || proj > 1.05) { return 0.0; }
  let tc = clamp(proj, 0.0, 1.0);
  let env = sin(tc * PI);

  // Audio waveform + rapid multi-octave jagged electrical displacement!
  let w_disp = wave_at_f(tc) * 0.14;
  let jitter =
    sin(tc * 19.0 + time * 18.0 + seed * 11.0) * 0.045 +
    sin(tc * 47.0 - time * 29.0 + seed * 23.0) * 0.022 +
    (vnoise2(vec2f(tc * 14.0 + seed * 7.0, time * 14.0)) - 0.5) * 0.11;
  let offset = (w_disp + jitter) * amp * env;
  let dist_perp = abs(dot(p - a, perp) - offset);
  let end_fade = smoothstep(-0.04, 0.04, proj) * smoothstep(1.04, 0.96, proj);
  // Crisp white-hot core + electric halo
  return (exp(-dist_perp * 150.0) * 1.15 + exp(-dist_perp * 26.0) * 0.42) * end_fade;
}

fn world_plasma_storm(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let time = u.res_time.z;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // 5 wide-orbiting Tesla energy orbs with dramatic breathing room for arcs
  var nodes: array<vec2f, 5>;
  for (var i = 0; i < 5; i++) {
    let fi = f32(i);
    let ang = fi * TAU / 5.0 + t * (0.38 + 0.08 * fi) * select(-1.0, 1.0, (i & 1) == 0);
    let rad = 0.50 + 0.16 * sin(t * (0.55 + fi * 0.17) + fi * 2.1) + 0.14 * band_at(fi * 0.2);
    nodes[i] = vec2f(cos(ang) * 1.42, sin(ang) * 0.82) * rad;
  }

  var col = vec3f(0.0);

  // Swirling magnetic dipole field contours around the orbs
  var pot = 0.0;
  var field_ang = 0.0;
  for (var i = 0; i < 5; i++) {
    let d = p - nodes[i];
    let sgn = select(-1.0, 1.0, (i & 1) == 0);
    pot += sgn / (length(d) + 0.08);
    field_ang += sgn * atan2(d.y, d.x);
  }
  let fline = exp(-abs(fract(field_ang * 2.5 / PI + t * 0.15) - 0.5) * 32.0);
  let pot_ring = exp(-abs(fract(pot * 0.45) - 0.5) * 26.0);
  let field_env = smoothstep(1.35, 0.25, length(p));
  col += pal(wp.palette, wp.hueOffset + 0.55 + pot * 0.08) * (fline * 0.22 + pot_ring * 0.18) * (0.4 + 0.8 * mid) * field_env;

  // Branching high-voltage arcs between orbs!
  let amp = (0.75 + 0.75 * bass + 0.65 * pulse) * wp.intensity;
  for (var i = 0; i < 5; i++) {
    let next_i = (i + 1) % 5;
    let opp_i = (i + 2) % 5;
    let b_arc = band_at(f32(i) * 0.22);
    let bolt1 = lightning_bolt(p, nodes[i], nodes[next_i], f32(i) + 1.0, amp, time);
    let bolt2 = lightning_bolt(p, nodes[i], nodes[opp_i], f32(i) + 9.3, amp * 0.85, time) * (0.45 + 0.9 * b_arc + 0.6 * pulse);
    let c_arc = pal(wp.palette, wp.hueOffset + f32(i) * 0.18 + treb * 0.2);
    col += (c_arc * 1.1 + vec3f(0.45, 0.5, 0.65)) * (bolt1 * (0.65 + 0.75 * b_arc) + bolt2 * 0.6);
  }

  // Glowing Tesla orb cores
  for (var i = 0; i < 5; i++) {
    let b_i = band_at(f32(i) * 0.22);
    let d = length(p - nodes[i]);
    let orb = exp(-d * 34.0) * 1.3 + exp(-d * 10.0) * (0.45 + 0.7 * b_i + 0.55 * pulse);
    col += (pal(wp.palette, wp.hueOffset + f32(i) * 0.2) + vec3f(0.35)) * orb;
  }

  return col;
}

// ---- WORLD 9: CONSTELLATION (3D Orbital Anchor Web + Harmonic Rings) -----------------------
fn world_constellation(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let time = u.res_time.z;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // 16 prominent 3D constellation anchor stars projected in perspective
  var pts: array<vec2f, 16>;
  var depth: array<f32, 16>;
  var bvals: array<f32, 16>;

  for (var i = 0; i < 16; i++) {
    let fi = f32(i);
    let h0 = hash11(fi * 3.17 + 0.5);
    let h1 = hash11(fi * 5.71 + 1.9);
    let bv = band_at(fi / 15.0);
    bvals[i] = bv;

    let a1 = fi * TAU / 16.0 + t * (0.28 + 0.18 * h0);
    let a2 = (h1 - 0.5) * PI * 0.9 + sin(t * 0.35 + fi) * 0.45;
    let rad = 0.52 + 0.42 * h0 + 0.24 * bv * wp.intensity + 0.1 * pulse;
    var q = vec3f(cos(a1) * cos(a2) * rad * 1.25, sin(a2) * rad * 0.85, sin(a1) * cos(a2) * rad);
    let ry = rot2(q.xz, time * 0.18);
    q.x = ry.x; q.z = ry.y;
    let rx = rot2(q.yz, sin(time * 0.13) * 0.45);
    q.y = rx.x; q.z = rx.y;
    let persp = 1.55 / (2.4 - q.z);
    pts[i] = q.xy * persp;
    depth[i] = smoothstep(-1.0, 0.9, q.z) * 0.75 + 0.35;
  }

  var col = vec3f(0.0);

  // Delicate luminous constellation filaments linking nearby 3D stars
  for (var i = 0; i < 16; i++) {
    for (var j = i + 1; j < 16; j++) {
      let sep = length(pts[i] - pts[j]);
      if (sep < 0.58) {
        let d = sd_seg(p, pts[i], pts[j]);
        let fade = smoothstep(0.58, 0.12, sep);
        let energy = 0.35 + 0.85 * (bvals[i] + bvals[j]) * 0.5 + 0.5 * pulse;
        let line = exp(-d * 185.0) * 1.1 + exp(-d * 38.0) * 0.22;
        let c_line = pal(wp.palette, wp.hueOffset + f32(i + j) * 0.045);
        col += c_line * line * fade * energy * min(depth[i], depth[j]);
      }
    }
  }

  // Crisp glowing star nodes with subtle diffraction spikes
  for (var i = 0; i < 16; i++) {
    let dp = p - pts[i];
    let d = length(dp);
    let bv = bvals[i];
    let core = exp(-d * 65.0) * 1.35 + exp(-d * 18.0) * (0.4 + 0.75 * bv + 0.5 * pulse);
    let spike = (exp(-abs(dp.x) * 160.0) * exp(-abs(dp.y) * 18.0) + exp(-abs(dp.y) * 160.0) * exp(-abs(dp.x) * 18.0)) * (0.3 + 0.7 * treb);
    let c_star = pal(wp.palette, wp.hueOffset + f32(i) * 0.07);
    col += (c_star + vec3f(0.4)) * (core + spike) * depth[i];
  }

  // Subtle harmonic orbital rings around the center
  let r = length(p);
  let ring1 = exp(-abs(r - (0.48 + 0.06 * bass)) * 120.0) * (0.22 + 0.45 * mid);
  let ring2 = exp(-abs(r - (0.78 + 0.08 * pulse)) * 120.0) * (0.15 + 0.35 * treb);
  col += pal(wp.palette, wp.hueOffset + 0.35) * (ring1 + ring2);

  return col;
}

fn fbm2_3(p_in: vec2f) -> f32 {
  var p = p_in;
  var sum = 0.0;
  var amp = 0.52;
  for (var i = 0; i < 3; i++) {
    sum += amp * vnoise2(p);
    p = rot2(p, 0.62) * 2.02 + vec2f(17.1, 31.7);
    amp *= 0.48;
  }
  return sum;
}

// ---- WORLD 10: LIQUID CHROME (Glossy Iridescent Domain-Warped Metallic Fluid) --------------
fn chrome_height(p_in: vec2f, t: f32, bass: f32, treb: f32, pulse: f32, variant: f32) -> f32 {
  let scale = 1.35 + variant * 0.85;
  let p = p_in * scale;
  let q = vec2f(
    fbm2_3(p + vec2f(t * 0.28, -t * 0.22)),
    fbm2_3(p + vec2f(-t * 0.24 + 5.2, t * 0.31 + 1.3))
  );
  let h = fbm2_3(p + 2.5 * q + vec2f(t * 0.14, -t * 0.18));

  // Expanding concentric bass ripples on the liquid surface
  let rad = length(p_in);
  let ripple = sin(rad * 16.0 - u.clocks.y * 5.0) * exp(-rad * 1.4) * (0.09 + 0.17 * bass + 0.15 * pulse);
  let cap = sin(dot(p_in, vec2f(12.0, -9.0)) + t * 2.5) * 0.025 * treb;
  return h + ripple + cap;
}

fn world_liquid_chrome(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // 3-tap finite difference analytical surface normal
  let eps = 0.012;
  let h0 = chrome_height(p, t, bass, treb, pulse, wp.variant);
  let hx = chrome_height(p + vec2f(eps, 0.0), t, bass, treb, pulse, wp.variant);
  let hy = chrome_height(p + vec2f(0.0, eps), t, bass, treb, pulse, wp.variant);
  let n = normalize(vec3f((h0 - hx) / eps, (h0 - hy) / eps, 1.35));

  let view_dir = vec3f(0.0, 0.0, 1.0);
  let l1 = normalize(vec3f(cos(t * 0.55) * 0.85, sin(t * 0.42) * 0.85, 0.72));
  let l2 = normalize(vec3f(-sin(t * 0.38) * 0.9, cos(t * 0.51) * 0.75, 0.65));

  let h1 = normalize(l1 + view_dir);
  let h2 = normalize(l2 + view_dir);
  let spec1 = pow(max(dot(n, h1), 0.0), 22.0) * (1.1 + 0.9 * bass + 0.8 * pulse);
  let spec2 = pow(max(dot(n, h2), 0.0), 18.0) * (0.9 + 0.8 * treb);
  let fres = pow(max(1.0 - max(dot(n, view_dir), 0.0), 0.0), 2.4);

  // Thin-film iridescent reflection driven by surface angle & spectrum
  let b_surf = band_at(clamp(h0 * 1.25 - 0.15, 0.0, 1.0));
  let irid = pal(wp.palette, wp.hueOffset + h0 * 1.45 + fres * 0.85 + dot(n.xy, vec2f(0.4, -0.3)));
  let crest = smoothstep(0.44, 0.82, h0);

  // Obsidian troughs drop cleanly to pure black so transparent mode stays crisp!
  let body = irid * (fres * (0.85 + 0.85 * b_surf) + crest * (0.28 + 0.45 * mid));
  let glints = (irid + vec3f(0.55)) * spec1 + (pal(wp.palette, wp.hueOffset + 0.5) + vec3f(0.45)) * spec2;
  return (body + glints) * smoothstep(1.65, 0.75, length(p));
}

// ---- WORLD 11: MILKDROP HYPER-WARP (Elevated Feedback + Crisp Geometric Accent) ------------
fn world_milkdrop_hyper(p: vec2f, wp: WorldParams) -> vec3f {
  // Feedback carries the main trails; add crisp beat-synced geometric prism accents natively!
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;
  let r = length(p);
  let ang = atan2(p.y, p.x);

  let n = max(wp.symmetry, 6.0);
  let sec = TAU / n;
  let fa = abs(fmod1(ang + PI + t * 0.35, sec) - 0.5 * sec);
  let b = band_at(fa / (0.5 * sec));

  let poly_r = (0.28 + 0.16 * bass + 0.12 * pulse) / max(cos(fa), 0.6);
  let rim = exp(-abs(r - poly_r) * 110.0) * (0.35 + 0.85 * pulse + 0.45 * b);
  let spark = exp(-abs(r - (0.52 + 0.12 * treb)) * 130.0) * smoothstep(0.6, 0.95, sin(ang * n + t * 2.0)) * (0.25 + 0.65 * treb);
  return pal(wp.palette, wp.hueOffset + u.clocks.z * 0.4 + r * 0.5) * (rim + spark);
}

// ---- World Dispatcher ----------------------------------------------------------------------

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  switch (wp.world) {
    case 0:  { return world_neon_horizon(p, wp); }
    case 1:  { return world_hyper_tunnel(p, wp); }
    case 2:  { return world_kaleido_mandala(p, wp); }
    case 3:  { return world_starburst_eq(p, wp); }
    case 4:  { return world_black_hole(p, wp); }
    case 5:  { return world_cyber_lattice(p, wp); }
    case 6:  { return world_aurora_ribbons(p, wp); }
    case 7:  { return world_fractal_bloom(p, wp); }
    case 8:  { return world_plasma_storm(p, wp); }
    case 9:  { return world_constellation(p, wp); }
    case 10: { return world_liquid_chrome(p, wp); }
    default: { return world_milkdrop_hyper(p, wp); }
  }
}

// ============================================================================================
// PASS 2: NATIVE-RESOLUTION WORLD RENDER + FEEDBACK COMPOSITE + FILMIC TONEMAPPING
// ============================================================================================

@fragment
fn present_fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let screen = u.screen_aux.xy;
  let uv = pos.xy / max(screen, vec2f(1.0));
  let aspect = screen.x / max(screen.y, 1.0);
  // Centered coordinates: y in [-1, 1], x in [-aspect, aspect], y up!
  let p = vec2f((uv.x * 2.0 - 1.0) * aspect, 1.0 - uv.y * 2.0);

  let wb = unpack_world(u.worldB0, u.worldB1);
  let blend = u.screen_aux.w;
  var c: vec3f;
  if (blend >= 0.999) {
    c = eval_world(p, wb);
  } else {
    let wa = unpack_world(u.worldA0, u.worldA1);
    if (wa.world == wb.world && wa.palette == wb.palette) {
      c = eval_world(p, wb);
    } else {
      // Smooth radial-tinted cinematic crossfade between worlds
      let radial_shift = clamp((blend * 1.35) - length(p) * 0.22, 0.0, 1.0);
      let k = radial_shift * radial_shift * (3.0 - 2.0 * radial_shift);
      c = mix(eval_world(p, wa), eval_world(p, wb), k);
    }
  }

  // Composite feedback/trail layer (when used by the active or transitioning scene)
  let trail = u.layers.x;
  if (trail > 0.005) {
    var fb = textureSampleLevel(prev, samp, uv, 0.0).rgb;
    let echo = u.warp1.w;
    if (echo > 0.01) {
      let e_uv = (vec2f(1.0) - uv - 0.5) / 1.32 + 0.5;
      fb += textureSampleLevel(prev, samp, e_uv, 0.0).rgb * echo;
    }
    c += fb * trail;
  }

  // Vivid filmic highlight roll-off (preserves rich colour saturation while preventing hard clip)
  c = max(c, vec3f(0.0));
  let aces = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
  c = mix(1.0 - exp(-c * 1.35), clamp(aces, vec3f(0.0), vec3f(1.0)), 0.55);

  if (u.screen_aux.z > 0.5) {
    return vec4f(c, 1.0);
  }
  let a = clamp(max(c.r, max(c.g, c.b)), 0.0, 1.0);
  return vec4f(c, a);
}
`;
