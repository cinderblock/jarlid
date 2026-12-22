// WGSL visual worlds 12..21 (one self-contained entry per world for fast lazy GPU compilation):
// 12 DNA Helix, 13 Audio Matrix, 14 Cymatics, 15 Voronoi Cells, 16 Metaballs,
// 17 Laser Show, 18 Topographic, 19 Vector Scope, 20 Solar Eclipse, 21 Infinity Mirror.

export const WORLDS_2: readonly string[] = [
  // 12: DNA Helix
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let tilt = -0.35 + (wp.variant - 0.5) * 0.55;
  let p = rot2(p_in, tilt);
  let x = p.x;
  let y = p.y;

  let freq = 3.2 + wp.variant * 1.4;
  let phase = x * freq - t * 1.65;
  let amp = 0.28 + 0.07 * bass + 0.05 * pulse;

  let y1 = sin(phase) * amp;
  let z1 = cos(phase);
  let y2 = -y1;
  let z2 = -z1;

  let d1_depth = 0.58 + 0.42 * z1;
  let d2_depth = 0.58 + 0.42 * z2;

  var col = vec3f(0.0);

  let rung_step = 0.13;
  let rung_id = floor(x / rung_step + 0.5);
  let rx = rung_id * rung_step;
  let r_phase = rx * freq - t * 1.65;
  let ry1 = sin(r_phase) * amp;
  let ry2 = -ry1;
  let rz = abs(cos(r_phase));
  let b_rung = band_at(fract(abs(rx * 0.35 + 0.5)));

  let d_rung = sd_seg(p, vec2f(rx, ry1), vec2f(rx, ry2));
  let rung_thick = 115.0 - 30.0 * b_rung;
  let rung_glow = (exp(-d_rung * rung_thick) * 1.1 + exp(-d_rung * 28.0) * 0.28) * (0.35 + 1.15 * b_rung + 0.5 * pulse);
  let half_u = clamp((y - min(ry1, ry2)) / max(abs(ry1 - ry2), 0.02), 0.0, 1.0);
  let base_c = mix(
    pal(wp.palette, wp.hueOffset + 0.12 + b_rung * 0.25),
    pal(wp.palette, wp.hueOffset + 0.62 + b_rung * 0.25),
    smoothstep(0.42, 0.58, half_u)
  );
  let mid_node = exp(-length(p - vec2f(rx, 0.0)) * 55.0) * (0.4 + 0.9 * treb) * smoothstep(0.04, 0.15, abs(ry1));
  col += base_c * rung_glow * (0.45 + 0.55 * rz) + (base_c + vec3f(0.4)) * mid_node;

  // Light runs along the strands, crossing the middle on each beat.
  let pulse_wave = beat_line(x * 0.9 - u.beat.y, 8.0) * (0.9 + 1.4 * pulse);
  let s1 = (exp(-abs(y - y1) * (95.0 / d1_depth)) * 1.25 + exp(-abs(y - y1) * 20.0) * 0.35) * d1_depth;
  let s2 = (exp(-abs(y - y2) * (95.0 / d2_depth)) * 1.25 + exp(-abs(y - y2) * 20.0) * 0.35) * d2_depth;
  let c1 = pal(wp.palette, wp.hueOffset + 0.05 + x * 0.15);
  let c2 = pal(wp.palette, wp.hueOffset + 0.52 + x * 0.15);

  let bead1 = exp(-length(p - vec2f(rx, ry1)) * 42.0) * d1_depth * (0.7 + 0.8 * b_rung);
  let bead2 = exp(-length(p - vec2f(rx, ry2)) * 42.0) * d2_depth * (0.7 + 0.8 * b_rung);

  col += (c1 * (1.0 + 0.6 * mid + pulse_wave) + vec3f(0.25 * pulse_wave)) * s1;
  col += (c2 * (1.0 + 0.6 * mid + pulse_wave) + vec3f(0.25 * pulse_wave)) * s2;
  col += (c1 + vec3f(0.45)) * bead1 + (c2 + vec3f(0.45)) * bead2;

  return col * smoothstep(1.85, 1.05, abs(x));
}
`,

  // 13: Audio Matrix
  /* wgsl */ `
fn glyph_mask(uv: vec2f, id: f32) -> f32 {
  let gx = floor(uv.x * 4.0);
  let gy = floor(uv.y * 5.0);
  if (gx < 0.0 || gx > 3.0 || gy < 0.0 || gy > 4.0) { return 0.0; }
  let bit = hash21(vec2f(gx + floor(id * 17.0), gy + floor(id * 31.0)));
  let cell_pad = smoothstep(0.06, 0.16, fract(uv.x * 4.0)) * smoothstep(0.94, 0.84, fract(uv.x * 4.0))
               * smoothstep(0.06, 0.16, fract(uv.y * 5.0)) * smoothstep(0.94, 0.84, fract(uv.y * 5.0));
  return step(0.40, bit) * cell_pad;
}

// Each column is a band, bass in the middle and the highs out at both edges. The glyphs below a
// column's level glow like a spectrum bar with its peak held on top, so the song's shape reads at
// a glance, and the rain falls through it one or two rows per beat.
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let pulse = u.dynamics.z;

  let cols = 24.0 + floor(wp.variant * 8.0);
  let rows = 16.0 + floor(wp.variant * 6.0);
  let g = vec2f(p.x * cols * 0.55 + cols * 0.5, (1.0 - p.y) * rows * 0.5);
  let cid = floor(g.x);
  let rid = floor(g.y);
  let cell_uv = fract(g);

  let col_hash = hash11(cid * 1.73 + 5.1);
  let cx = (cid + 0.5 - cols * 0.5) / (cols * 0.55);
  let band_u = clamp(abs(cx) / 1.8, 0.0, 1.0);
  let b = band_at(band_u);
  let pk = peak_at(band_u);

  // Height from the bottom, in rows, of this cell's centre.
  let up = rows - (rid + 0.5);
  let span = rows * 0.92;
  let level_h = b * span;
  let fill = smoothstep(level_h + 0.5, level_h - 0.5, up) * (0.25 + 0.75 * clamp(up / max(level_h, 1.0), 0.0, 1.0));
  let peak = exp(-abs(up - pk * span) * 2.2) * step(0.04, pk);

  // Rain: a steady fall, one or two rows per beat by column, level with a row on every beat.
  let speed = select(1.0, 2.0, col_hash > 0.5);
  let head = fmod1(u.beat.y * speed + floor(col_hash * 97.0), rows + 8.0) - 2.0;
  let trail = head - rid;
  let tail_len = 5.0 + 6.0 * b;
  let in_rain = select(0.0, exp(-trail / tail_len), trail >= 0.0 && trail < tail_len * 1.8);
  let lead = exp(-abs(trail) * 2.4);

  // Glyphs change on the beat, a quarter of them each time.
  let tick = floor((floor(u.beat.y) + floor(hash21(vec2f(cid, rid)) * 4.0)) * 0.25);
  let gid = hash21(vec2f(cid + tick * 0.13, rid + col_hash * 19.0));
  let glyph = glyph_mask((cell_uv - 0.10) / 0.80, gid);

  let c_bar = pal(wp.palette, wp.hueOffset + band_u * 0.55 + up / rows * 0.2);
  let c_rain = pal(wp.palette, wp.hueOffset + band_u * 0.55 + 0.3);
  let bar = fill * (0.55 + 0.6 * pulse) * 1.3;
  let rain = in_rain * (0.25 + 0.9 * b);
  var col = c_bar * glyph * bar + c_rain * glyph * rain;
  col += (c_bar * 0.5 + vec3f(0.85)) * glyph * peak * 1.3;
  col += (c_rain * 0.5 + vec3f(0.8)) * glyph * lead * (0.35 + 0.8 * b);
  let halo = exp(-length(cell_uv - 0.5) * 3.8) * (fill * 0.12 + peak * 0.4 + lead * 0.25);
  col += c_bar * halo;
  return col;
}
`,

  // 14: Cymatics
  /* wgsl */ `
fn chladni(p: vec2f, nm: vec2f) -> f32 {
  return cos(nm.x * PI * p.x) * cos(nm.y * PI * p.y) - cos(nm.y * PI * p.x) * cos(nm.x * PI * p.y);
}

// Square-plate modes in order of resonant frequency (n² + m²): a higher note, a finer figure.
fn mode_nm(i: i32) -> vec2f {
  let modes = array(
    vec2f(2.0, 3.0), vec2f(1.0, 4.0), vec2f(2.0, 4.0), vec2f(3.0, 4.0), vec2f(1.0, 5.0),
    vec2f(2.0, 5.0), vec2f(3.0, 5.0), vec2f(1.0, 6.0), vec2f(2.0, 6.0), vec2f(4.0, 5.0),
    vec2f(3.0, 6.0), vec2f(1.0, 7.0), vec2f(4.0, 6.0), vec2f(2.0, 7.0), vec2f(5.0, 6.0),
    vec2f(3.0, 7.0)
  );
  return modes[clamp(i, 0, 15)];
}

// The plate's figure at a continuous place k along the mode table, eased between neighbours,
// so the sand slides from one figure to the next instead of snapping.
fn plate(q: vec2f, k: f32) -> f32 {
  let i = i32(floor(k));
  let f = fract(k);
  let e = f * f * (3.0 - 2.0 * f);
  return mix(chladni(q, mode_nm(i)), chladni(q, mode_nm(i + 1)), e);
}

fn plate_field(q: vec2f, k: f32, t: f32, w2: f32) -> f32 {
  return plate(q, k) + plate(rot2(q, 0.35 + t * 0.08), k + 3.0) * w2;
}

fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let p = rot2(p_in * 0.92, t * 0.12);
  let r = length(p);

  // The music's register picks the figure, the way a plate's driving note does: the spectral
  // centroid eased over seconds walks k along the table. A slow wander keeps a steady passage
  // alive. Loudness and hits only light the sand; they never move it.
  let reg = clamp((u.slow.x - 0.1) / 0.38, 0.0, 1.0);
  let k = clamp(reg * 11.0 + 1.6 * (0.5 + 0.5 * sin(t * 0.05 + wp.variant * 6.28)), 0.0, 14.999);
  let w2 = 0.15 + 0.35 * u.slow.y;

  // Bass shivers the plate; its phase runs on a clock, so a hit never jerks it.
  let q = p * (1.0 + 0.05 * sin(r * 6.0 - u.clocks.y * 2.0) * bass);
  let v = plate_field(q, k, t, w2);

  let eps = 0.008;
  let gx = (plate_field(q + vec2f(eps, 0.0), k, t, w2) - v) / eps;
  let gy = (plate_field(q + vec2f(0.0, eps), k, t, w2) - v) / eps;
  let grad = max(length(vec2f(gx, gy)), 0.8);
  let dist = abs(v) / grad;

  let b_r = band_at(clamp(r * 0.85, 0.0, 1.0));
  let sand_line = exp(-dist * 58.0) * (0.8 + 0.9 * b_r + 0.6 * pulse);
  let aura = exp(-dist * 14.0) * (0.22 + 0.4 * bass);

  // Each beat sends a ring of light out over the sand.
  let ring_f = fract(u.beat.y);
  let ring_lit = exp(-abs(r - ring_f * 0.95) * 11.0) * (1.0 - ring_f) * u.slow.z;

  // Sand grains sit still on the plate and twinkle on their own phase.
  let cell = floor(p * 160.0);
  let grain = hash21(cell);
  let twinkle = 0.5 + 0.5 * sin(u.res_time.z * 2.5 + hash21(cell + 17.0) * 40.0);
  let sparkle = exp(-dist * 32.0) * step(0.72, grain) * twinkle * (0.4 + 0.9 * treb);

  let plate_r = 0.88 + 0.015 * u.slow.y;
  let rim = exp(-abs(r - plate_r) * 120.0) * (0.7 + 0.7 * pulse);
  let plate_mask = smoothstep(plate_r + 0.02, plate_r - 0.03, r);

  let c_main = pal(wp.palette, wp.hueOffset + r * 0.65 + v * 0.25);
  let c_hi = pal(wp.palette, wp.hueOffset + 0.45 + b_r * 0.4) + vec3f(0.35);

  var col = (c_main * (sand_line * (1.0 + 1.8 * ring_lit) + aura) + c_hi * sparkle) * plate_mask;
  col += (pal(wp.palette, wp.hueOffset + 0.15) + vec3f(0.25)) * rim;
  return col;
}
`,

  // 15: Voronoi Cells
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let scale = 3.2 + wp.variant * 2.2;
  let p = rot2(p_in, sin(t * 0.15) * 0.18) * scale + vec2f(t * 0.25, -t * 0.16);
  let ip = floor(p);
  let fp = fract(p);

  var d1 = 8.0;
  var d2 = 8.0;
  var best_id = vec2f(0.0);

  for (var j = -1; j <= 1; j++) {
    for (var i = -1; i <= 1; i++) {
      let g = vec2f(f32(i), f32(j));
      let cell = ip + g;
      let h1 = hash21(cell);
      let h2 = hash21(cell + vec2f(37.2, 17.9));
      let offset = 0.5 + 0.42 * vec2f(sin(t * (0.85 + h1 * 0.6) + h2 * TAU), cos(t * (0.75 + h2 * 0.6) + h1 * TAU));
      let diff = g + offset - fp;
      let d = length(diff);
      if (d < d1) {
        d2 = d1;
        d1 = d;
        best_id = cell;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }

  let edge = d2 - d1;
  let cell_h = hash21(best_id * 1.37 + 2.1);
  let b_cell = band_at(cell_h);

  let membrane = exp(-edge * (26.0 - 6.0 * bass)) * (1.1 + 0.85 * b_cell + 0.85 * pulse);
  let mem_halo = exp(-edge * 7.5) * (0.25 + 0.45 * mid);
  let nucleus = exp(-d1 * (8.5 - 2.5 * b_cell)) * (0.35 + 1.15 * b_cell + 0.5 * pulse);
  // Each beat lights a third of the cells, a different third each time.
  let lit = step(0.67, hash21(best_id + fmod1(floor(u.beat.y), 512.0) * vec2f(3.7, 9.1))) * beat_flash(3.5);
  let ripple = exp(-abs(d1 - (0.28 + 0.15 * sin(t * 2.2 + cell_h * TAU))) * 28.0) * (0.25 + 0.6 * treb);

  let c_edge = pal(wp.palette, wp.hueOffset + cell_h * 0.45 + d1 * 0.35);
  let c_nuc = pal(wp.palette, wp.hueOffset + 0.52 + b_cell * 0.45);

  var col = (c_edge + vec3f(0.22 * pulse)) * membrane + c_edge * mem_halo + c_nuc * (nucleus * (1.0 + 1.8 * lit) + ripple * 0.65) + c_edge * 0.3 * lit;
  return col * smoothstep(1.85, 0.8, length(p_in));
}
`,

  // 16: Metaballs (rich saturated glowing lava-lamp plasma without pale center blowout)
  /* wgsl */ `
fn meta_field(p: vec2f, t: f32, bass: f32, pulse: f32) -> vec2f {
  var sum = 0.0;
  var col_w = 0.0;
  for (var i = 0; i < 8; i++) {
    let fi = f32(i);
    let b = band_at(fi / 7.0);
    let ang1 = t * (0.55 + fi * 0.09) * select(-1.0, 1.0, (i & 1) == 0) + fi * 1.1;
    let ang2 = t * (0.42 + fi * 0.07) + fi * 2.3;
    let cx = cos(ang1) * (0.58 + 0.25 * sin(ang2)) * (0.85 + 0.25 * bass);
    let cy = sin(ang2) * (0.46 + 0.22 * cos(ang1));
    // The balls take turns to swell, each full on its beat.
    let swell = beat_turn(fi, 8.0) * exp(-fract(u.beat.y) * 3.5)
      + beat_turn(fmod1(fi + 7.0, 8.0), 8.0) * smoothstep(0.55, 1.0, fract(u.beat.y));
    let rad = 0.125 + 0.085 * b + 0.03 * pulse + 0.07 * swell * u.slow.z;
    let d2 = dot(p - vec2f(cx, cy), p - vec2f(cx, cy)) + 0.004;
    let contrib = (rad * rad) / d2;
    sum += contrib;
    col_w += contrib * (fi / 7.0);
  }
  return vec2f(sum, col_w / max(sum, 1e-4));
}

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let eps = 0.012;
  let f0 = meta_field(p, t, bass, pulse);
  let fx = meta_field(p + vec2f(eps, 0.0), t, bass, pulse).x;
  let fy = meta_field(p + vec2f(0.0, eps), t, bass, pulse).x;

  let thresh = 1.08;
  let iso = f0.x;
  let mask = smoothstep(thresh - 0.05, thresh + 0.05, iso);

  let grad = vec2f(f0.x - fx, f0.x - fy) / eps;
  let n = normalize(vec3f(grad * 0.28, 1.0));
  let l1 = normalize(vec3f(cos(t * 0.5) * 0.85, sin(t * 0.4) * 0.85, 0.78));
  let l2 = normalize(vec3f(-0.7, -0.5, 0.75));

  let diff = max(dot(n, l1), 0.0) * 0.65 + max(dot(n, l2), 0.0) * 0.3;
  let spec = pow(max(dot(n, normalize(l1 + vec3f(0.0, 0.0, 1.0))), 0.0), 34.0) * (1.1 + 0.7 * treb + 0.6 * pulse);
  let fres = pow(max(1.0 - max(n.z, 0.0), 0.0), 2.3);

  let base = pal(wp.palette, wp.hueOffset + f0.y * 0.85 + fres * 0.4);
  let deep = pal(wp.palette, wp.hueOffset + f0.y * 0.85 + 0.45);
  let core = smoothstep(1.2, 3.0, iso) * (0.28 + 0.35 * bass);
  let body = mix(base, deep, core) * (0.22 + 0.75 * diff + 1.45 * fres) + (base * 0.4 + vec3f(0.7)) * spec;

  let aura = exp(-max(thresh - iso, 0.0) * 5.2) * (1.0 - mask) * (0.35 + 0.55 * pulse);
  return body * mask + base * aura;
}
`,

  // 17: Laser Show
  /* wgsl */ `
// Beams sweep on clocks, so they glide however the music hits; the music lights them.
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let beat_t = u.clocks.w;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let haze = 0.55 + 0.45 * fbm2(p * 2.6 + vec2f(t * 0.25, -t * 0.18));
  var col = vec3f(0.0);

  let emitters = array(vec2f(-0.95, 0.92), vec2f(0.0, 0.96), vec2f(0.95, 0.92));
  let base_angs = array(-0.95, -PI * 0.5, -PI + 0.95);

  for (var e = 0; e < 3; e++) {
    let fe = f32(e);
    let origin = emitters[e];
    let sweep = sin(t * (0.9 + fe * 0.23) + fe * 2.0) * 0.55;
    // Drawn in as the next beat nears, sprung open on it.
    let fan_spread = (0.2 + 0.1 * sin(beat_t * 0.7 + fe * 1.9)) * (1.0 - 0.7 * windup(2.5));

    for (var r_i = 0; r_i < 5; r_i++) {
      let fr = (f32(r_i) - 2.0) / 2.0;
      let b_ray = band_at(fract(fe * 0.33 + f32(r_i) * 0.18));
      let ang = base_angs[e] + sweep + fr * fan_spread * (1.0 + 0.35 * sin(t * 1.7 + fe));
      let beam = laser_beam(p, origin, ang, 0.016 + 0.01 * treb);
      let c_ray = pal(wp.palette, wp.hueOffset + fe * 0.28 + f32(r_i) * 0.11);
      col += (c_ray * 1.15 + vec3f(0.25)) * beam * haze * (0.45 + 0.95 * b_ray + 0.65 * pulse);
    }

    let ap = exp(-length(p - origin) * 22.0) * (0.8 + 0.9 * pulse);
    col += (pal(wp.palette, wp.hueOffset + fe * 0.3) + vec3f(0.5)) * ap;
  }

  // The sheet is at the top, middle, or bottom of its sweep on each beat.
  let sheet_y = cos(fmod1(u.beat.y, 4.0) * PI * 0.5) * 0.58;
  let sheet = exp(-abs(p.y - sheet_y) * 95.0) * (0.35 + 0.85 * treb + 0.7 * pulse + 0.3 * mid) * haze;
  col += (pal(wp.palette, wp.hueOffset + 0.72) + vec3f(0.3)) * sheet;

  return col;
}
`,

  // 18: Topographic
  /* wgsl */ `
fn topo_elev(p: vec2f, t: f32, bass: f32, mid: f32, pulse: f32, variant: f32) -> f32 {
  let sc = 1.65 + variant * 0.9;
  let base = fbm2(p * sc + vec2f(t * 0.18, -t * 0.13));
  let b_band = band_at(clamp(length(p) * 0.65, 0.0, 1.0));
  let d1 = p - vec2f(sin(t * 0.3) * 0.45, cos(t * 0.25) * 0.32);
  let d2 = p + vec2f(cos(t * 0.22) * 0.5, sin(t * 0.28) * 0.35);
  let peak1 = exp(-dot(d1, d1) * 3.8) * (0.42 + 0.35 * bass + 0.25 * pulse);
  let peak2 = exp(-dot(d2, d2) * 4.2) * (0.35 + 0.3 * mid);
  return base * 0.85 + peak1 + peak2 + b_band * 0.22;
}

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let eps = 0.01;
  let h = topo_elev(p, t, bass, mid, pulse, wp.variant);
  let hx = topo_elev(p + vec2f(eps, 0.0), t, bass, mid, pulse, wp.variant);
  let hy = topo_elev(p + vec2f(0.0, eps), t, bass, mid, pulse, wp.variant);
  let grad = max(length(vec2f(hx - h, hy - h)) / eps, 0.25);

  let levels = 14.0 + floor(wp.variant * 6.0);
  let lv = h * levels;
  let frac_lv = abs(fract(lv + 0.5) - 0.5);
  let dist = frac_lv / (grad * levels);

  let idx_lv = abs(fract(lv * 0.25 + 0.5) - 0.5) / (grad * levels * 0.25);
  let fine_line = exp(-dist * 170.0) * (0.65 + 0.55 * mid);
  let bold_line = exp(-idx_lv * 100.0) * (1.1 + 0.85 * bass + 0.8 * pulse);
  let halo = exp(-idx_lv * 26.0) * (0.25 + 0.35 * treb);

  // Each beat sends light up the slopes, from the valleys to the peaks.
  let climb_f = fract(u.beat.y);
  let climb = exp(-abs(h - 0.15 - climb_f * 1.2) * 11.0) * (1.0 - climb_f) * u.slow.z;

  let c_elev = pal(wp.palette, wp.hueOffset + h * 0.95);
  var col = c_elev * ((fine_line + bold_line * 1.15) * (1.0 + 1.6 * climb) + halo) + vec3f(0.28 * bold_line * pulse);
  col += c_elev * smoothstep(0.85, 1.35, h) * 0.22;
  return col * smoothstep(1.85, 0.9, length(p));
}
`,

  // 19: Vector Scope (silky smooth analog CRT phosphor Lissajous + graticule)
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var col = vec3f(0.0);
  let c_phos = pal(wp.palette, wp.hueOffset + 0.12);
  let c_grid = pal(wp.palette, wp.hueOffset + 0.45);

  // Calibrated CRT graticule: faint grid, axes, ticks & phosphor bezel ring
  let gx = abs(fract(p.x * 4.0 + 0.5) - 0.5);
  let gy = abs(fract(p.y * 4.0 + 0.5) - 0.5);
  let grid = (exp(-gx * 160.0) + exp(-gy * 160.0)) * 0.09;
  let axis = (exp(-abs(p.x) * 200.0) + exp(-abs(p.y) * 200.0)) * 0.18;
  let ticks = (exp(-abs(p.y) * 45.0) * exp(-abs(fract(p.x * 20.0 + 0.5) - 0.5) * 140.0)
             + exp(-abs(p.x) * 45.0) * exp(-abs(fract(p.y * 20.0 + 0.5) - 0.5) * 140.0)) * 0.22;
  let scope_ring = exp(-abs(length(p) - 0.78) * 130.0) * 0.35;
  col += c_grid * (grid + axis + ticks + scope_ring);

  // Smooth analog phosphor X-Y Lissajous modulated by real audio waveform!
  var min_d = 1e5;
  var glow_acc = 0.0;
  let segs = 72;
  let kx = 2.0 + floor(wp.variant * 3.0);
  let ky = kx + 1.0;
  let scale = 0.56 + 0.12 * bass + 0.08 * pulse;

  // Worked in the curve's own frame: the pixel turns once, rather than every point of the
  // curve. The two phases step along the curve by a fixed rotation (angle addition), rather
  // than calling sin and cos at every point.
  let pc = rot2(p, -t * 0.18);
  let step_x = vec2f(sin(TAU * kx / f32(segs)), cos(TAU * kx / f32(segs)));
  let step_y = vec2f(sin(TAU * ky / f32(segs)), cos(TAU * ky / f32(segs)));
  var px = vec2f(sin(t * 0.8), cos(t * 0.8));
  var py = vec2f(sin(-t * 0.65), cos(-t * 0.65));
  var prev_pt = vec2f(0.0);
  // Each coordinate of the curve stays within (0.72 + 0.34) * scale of the centre. A pixel
  // further out than that and 0.12 more (where its glow fades out) can skip the curve.
  let reach = (0.72 + 0.34) * scale + 0.12;
  let segs_here = select(-1, segs, max(abs(pc.x), abs(pc.y)) < reach);
  for (var i = 0; i <= segs_here; i++) {
    let f = f32(i) / f32(segs);
    let w1 = wave_at_f(f);
    let w2 = wave_at_f(fract(f + 0.25));
    let pt = vec2f(px.x * 0.72 + w1 * 0.34, py.y * 0.72 + w2 * 0.34) * scale;
    px = vec2f(px.x * step_x.y + px.y * step_x.x, px.y * step_x.y - px.x * step_x.x);
    py = vec2f(py.x * step_y.y + py.y * step_y.x, py.y * step_y.y - py.x * step_y.x);
    if (i > 0) {
      let d = sd_seg(pc, prev_pt, pt);
      min_d = min(min_d, d);
      // Beyond 0.12 a segment's glow is under 1/10000.
      if (d < 0.12) { glow_acc += exp(-d * 52.0) * 0.042; }
    }
    prev_pt = pt;
  }

  let beam = exp(-min_d * 175.0) * (1.35 + 0.65 * pulse) + glow_acc * (0.85 + 0.75 * u.dynamics.x);
  col += (c_phos * 1.15 + vec3f(0.38)) * beam;

  // Classic horizontal time-domain waveform across the center graticule
  let wx = clamp(p.x * 0.45 + 0.5, 0.0, 1.0);
  let wy = wave_at_f(wx) * (0.22 + 0.12 * bass);
  let h_trace = exp(-abs(p.y - wy) * 150.0) * smoothstep(1.15, 0.95, abs(p.x)) * (0.65 + 0.6 * treb);
  // The trace is redrawn left to right once per beat, as if the beat triggered the sweep.
  let swept = exp(-fract(u.beat.y - (p.x + 1.15) / 2.3) * 2.6);
  col += pal(wp.palette, wp.hueOffset + 0.68) * h_trace * (0.35 + 1.5 * swept);

  let scan = 0.88 + 0.12 * sin(p.y * u.view.y * 0.75);
  return col * scan * smoothstep(1.65, 0.9, length(p));
}
`,

  // 20: Solar Eclipse
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let r = length(p);
  let ang = atan2(p.y, p.x);
  let moon_r = 0.25 + 0.015 * bass;

  var col = vec3f(0.0);

  let u_limb = fract((ang + PI) / TAU);
  let b_limb = band_at(abs(u_limb * 2.0 - 1.0));
  let ray_noise =
    fbm2(vec2f(cos(ang) * 3.5 + t * 0.22, sin(ang) * 3.5 - t * 0.18)) * 0.7 +
    fbm2(vec2f(cos(ang) * 8.0 - t * 0.4, sin(ang) * 8.0 + t * 0.35)) * 0.3;

  let dr = max(r - moon_r, 0.0);
  let ray_reach = 0.22 + 0.48 * ray_noise * (0.55 + 1.05 * b_limb + 0.55 * pulse);
  let corona = exp(-dr / max(ray_reach, 0.08)) * (0.55 + 0.95 * ray_noise) * (0.65 + 0.75 * b_limb + 0.55 * pulse);
  // Each beat throws a shell of light off the limb.
  let shell_f = fract(u.beat.y);
  let shell = exp(-abs(dr - shell_f * 0.8) * 24.0) * (1.0 - shell_f) * (0.35 + 0.9 * ray_noise) * u.slow.z;
  let eq_wing = exp(-abs(p.y) * 5.2) * exp(-dr * 2.1) * (0.35 + 0.65 * mid);
  let c_cor = pal(wp.palette, wp.hueOffset + dr * 0.85 + ray_noise * 0.25);
  col += c_cor * (corona + eq_wing * 0.8 + shell * 0.9);

  let prom_ang = fmod1(ang + PI + t * 0.12, TAU / 3.0) - PI / 3.0;
  let loop_r = moon_r + (0.04 + 0.14 * bass + 0.09 * pulse) * cos(clamp(prom_ang * 5.0, -PI * 0.5, PI * 0.5));
  let prom = exp(-abs(r - loop_r) * 75.0) * smoothstep(0.32, 0.05, abs(prom_ang)) * (0.65 + 0.95 * bass + 0.8 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.02) + vec3f(0.45, 0.12, 0.05)) * prom;

  let moon_mask = smoothstep(moon_r - 0.006, moon_r + 0.008, r);
  col *= moon_mask;

  let rim = exp(-abs(r - moon_r) * 140.0) * (1.05 + 0.85 * bass + 0.9 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.08) + vec3f(0.55, 0.35, 0.2)) * rim;

  let d_ang = 0.75 + sin(t * 0.28) * 0.65;
  let d_pos = vec2f(cos(d_ang), sin(d_ang)) * (moon_r + 0.006);
  let dp = p - d_pos;
  let dd = length(dp);
  let d_core = exp(-dd * 32.0) * (1.4 + 0.9 * pulse + 0.5 * treb);
  let d_spikes = (exp(-abs(dp.x) * 150.0) * exp(-abs(dp.y) * 4.5)
                + exp(-abs(dp.y) * 150.0) * exp(-abs(dp.x) * 4.5)) * (0.75 + 0.85 * treb + 0.8 * pulse);
  col += (vec3f(1.0, 0.94, 0.85) + pal(wp.palette, wp.hueOffset + 0.25) * 0.5) * (d_core + d_spikes);

  return col;
}
`,

  // 21: Infinity Mirror
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let sides = select(
    select(3.0, 4.0, wp.variant > 0.25),
    select(6.0, 8.0, wp.variant > 0.75),
    wp.variant > 0.5
  );

  var col = vec3f(0.0);
  let layers = 18;
  // Each frame reaches the next one's place on the beat.
  let travel = fract(u.beat.y);
  let pl = pal_of(wp.palette);

  for (var i = 0; i < layers; i++) {
    let fi = f32(i);
    let depth = (fi + 1.0 - travel) / f32(layers);
    let rad = pow(max(depth, 0.01), 1.65) * (1.28 + 0.14 * bass + 0.1 * pulse);
    let twist = (1.0 - depth) * (1.6 + 0.8 * sin(t * 0.35)) + t * 0.22;
    let drift = vec2f(sin(t * 0.45 + depth * 3.0), cos(t * 0.38 + depth * 2.5)) * 0.08 * (1.0 - depth);

    let qp = rot2(p - drift, twist);
    let d_poly = abs(sd_reg_poly(qp, rad, sides));
    // Further than 0.25 from this frame, its line and halo add under 1/200: skip the rest.
    if (d_poly > 0.25) { continue; }

    let b_i = band_at(1.0 - depth);
    let fade = smoothstep(0.0, 0.12, depth) * smoothstep(1.05, 0.85, depth);
    // Every fourth frame is a bright one, and stays so as it travels.
    let chase = select(0.0, 1.0, fmod1(fi + floor(u.beat.y), 4.0) < 0.5) * (0.5 + 0.9 * pulse);

    let line = exp(-d_poly * (115.0 - 35.0 * depth)) * (0.3 + 0.7 * b_i + 1.6 * chase);
    let halo = exp(-d_poly * 22.0) * (0.14 + 0.28 * b_i);
    let c_i = pal_at(pl, wp.hueOffset + depth * 0.85 + u.clocks.z * 0.25);
    col += (c_i * (line + halo) + vec3f(0.25 * line * treb * chase)) * fade;
  }

  return col;
}
`,
];
