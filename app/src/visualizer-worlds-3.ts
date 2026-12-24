// WGSL visual worlds 22..31 (one self-contained entry per world for fast lazy GPU compilation):
// 22 Ocean Waves, 23 Spirograph, 24 Fireworks, 25 Hex Hive, 26 Prism Caustics,
// 27 Radar Sweep, 28 3D Torus, 29 City Skyline, 30 Warp Speed, 31 Sacred Tiling.

import { CUE_SLOTS } from "./visualizer-beat";
import { NOTE_SLOTS, SWEEP_S } from "./visualizer-notes";

export const WORLDS_3: readonly string[] = [
  // 22: Ocean Waves
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var col = vec3f(0.0);

  // The sea keeps its own slow time, whatever the music does: an angle that goes round once per
  // turn of the steady clock, so a whole multiple of it never jumps. Never multiply it by
  // something that changes, such as a row's depth: the clock's whole count times that change is
  // added to the speed, which made the waves race faster the longer the app had been open.
  let sea = u.slow.w * TAU / 240.0;
  let swell_a = sea * round(20.0 * wp.speed);
  let swell_b = sea * round(29.0 * wp.speed);

  let moon_c = vec2f(0.35 * sin(sea * 6.0), 0.52);
  let moon_r = 0.175;
  let dm = length(p - moon_c);
  let moon_halo = exp(-max(dm - moon_r, 0.0) * 8.0) * (0.45 + 0.35 * bass + 0.3 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.15) * moon_halo;
  if (dm < moon_r) {
    let moon_aa = smoothstep(moon_r, moon_r - 0.008, dm);
    let shade = smoothstep(-moon_r, moon_r, (p.x - moon_c.x) * 0.7 + (p.y - moon_c.y) * 0.7);
    col += (pal(wp.palette, wp.hueOffset + 0.08) * 0.55 + vec3f(0.55, 0.62, 0.75)) * (0.45 + 0.65 * shade) * moon_aa;
  }

  let rows = 22;
  // The rows roll in, one every four beats, and light rolls in over them to break on every
  // fourth beat.
  let roll = u.beat.y * 0.25;
  let scroll = fract(roll);
  let surf_f = fract(roll);
  let pl = pal_of(wp.palette);

  for (var i = 0; i < rows; i++) {
    let fi = f32(i);
    let depth = (fi + scroll) / f32(rows);
    let persp = pow(max(depth, 0.02), 1.55);
    let base_y = 0.22 - persp * 1.18;
    // A wave crest rises at most ~0.5 above its row. Well above that it neither hides this
    // pixel nor lights it, so the row's wave isn't worked out at all.
    if (p.y > base_y + 0.7) { continue; }

    let x_u = clamp(p.x * 0.36 + 0.5, 0.0, 1.0);
    // Mirrored past 1 rather than wrapped, so the band (and the crest) has no seam.
    let b_x = x_u * 0.85 + depth * 0.25;
    let b_wave = band_fold(b_x);
    let w_id = fi - floor(roll);
    let swell =
      sin(p.x * (3.2 + depth * 3.5) + swell_a + w_id * 1.3) * (0.05 + 0.04 * u.slow.y) +
      cos(p.x * (7.5 + depth * 5.0) - swell_b + w_id * 2.1) * (0.022 + 0.02 * u.slow.y);
    let crest_h = (swell + b_wave * 0.17 * wp.intensity) * (0.35 + 0.75 * persp);
    let wave_y = base_y + crest_h;

    let below = smoothstep(wave_y + 0.004, wave_y - 0.012, p.y);
    if (below > 0.0) {
      let fill_tint = pal_at(pl, wp.hueOffset + 0.58 + depth * 0.25) * (0.04 + 0.06 * exp(-max(wave_y - p.y, 0.0) * 14.0));
      col = mix(col, fill_tint, below);
    }

    // The crest's line and glow: nothing to see further than 0.2 from it.
    let dy = abs(p.y - wave_y);
    if (dy < 0.2) {
      let surf = exp(-abs(depth - surf_f) * 9.0) * surf_f * u.slow.z;
      let moon_refl = exp(-abs(p.x - moon_c.x) * (4.5 - 1.5 * depth)) * (0.45 + 0.65 * treb);
      let ribbon = exp(-dy * (155.0 - 45.0 * depth)) * (0.65 + 1.05 * b_wave + 0.55 * pulse + 1.2 * surf);
      let glow = exp(-dy * 32.0) * (0.14 + 0.28 * b_wave);
      let c_row = pal_at(pl, wp.hueOffset + 0.25 + depth * 0.55 + b_wave * 0.2);
      let fade = smoothstep(0.0, 0.14, depth) * smoothstep(1.04, 0.92, depth);
      col += (c_row * (ribbon + glow) + vec3f(0.45 * ribbon * moon_refl)) * fade;
    }
  }

  return col;
}
`,

  // 23: Spirograph
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var col = vec3f(0.0);
  let base_k = max(wp.symmetry, 5.0);

  for (var layer = 0; layer < 4; layer++) {
    let fl = f32(layer);
    let dir = select(-1.0, 1.0, (layer & 1) == 0);
    let p = rot2(p_in, t * (0.16 + fl * 0.06) * dir);
    let r = length(p);
    let ang = atan2(p.y, p.x);

    let b_l = band_at(fl * 0.24 + 0.08);
    // The layers light in turn, inside to outside, one per beat.
    let lit = beat_turn(fl, 4.0) * beat_flash(3.0);
    let petals = base_k + fl * 2.0;
    let R = 0.28 + fl * 0.13 + 0.05 * bass;
    let d_amp = (0.12 + 0.14 * b_l * wp.intensity + 0.04 * pulse) * (0.65 + 0.35 * sin(t * 0.5 + fl * 1.4));

    for (var branch = 0; branch < 3; branch++) {
      let fb = f32(branch);
      let ph = fb * TAU / 3.0 + t * (0.45 - 0.1 * fl) * dir;
      let target_r = R + d_amp * cos(petals * ang + ph) + 0.045 * mid * sin((petals * 2.0 - 1.0) * ang - ph);
      let d_curve = abs(r - abs(target_r));
      let line = exp(-d_curve * 155.0) * (0.72 + 0.95 * b_l + 0.4 * pulse + 1.3 * lit);
      let halo = exp(-d_curve * 32.0) * (0.12 + 0.22 * treb);
      let c_g = pal(wp.palette, wp.hueOffset + fl * 0.22 + fb * 0.12 + abs(ang) / PI * 0.3);
      col += c_g * (line + halo) * 0.65;
    }
  }

  let r0 = length(p_in);
  col += (pal(wp.palette, wp.hueOffset + 0.1) + vec3f(0.3)) * exp(-r0 * 18.0) * (0.5 + 0.7 * pulse);
  return col * smoothstep(1.35, 0.78, r0);
}
`,

  // 24: Fireworks (vivid golden/neon starburst shells & luminous willow trails). Each shell is a
  // cue slot (visualizer-beat.ts): sent up so it bursts on a beat, bigger the harder the beat
  // hits, biggest where the song lifts.
  /* wgsl */ `
// How long a shell burns after bursting: LIFE_S in visualizer-beat.ts.
const SHELL_LIFE = 1.9;

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var col = vec3f(0.0);

  for (var s = 0; s < ${CUE_SLOTS}; s++) {
    let cue = u.cues[s];
    if (cue.x < -cue.y || cue.x > SHELL_LIFE) {
      continue;
    }
    let seed = cue.z;
    let lift = select(0.0, 1.0, cue.w > 1.0);
    let accent = cue.w - lift;

    let hx = hash11(seed * 7.31 + 0.19) * 2.0 - 1.0;
    let hy = hash11(seed * 11.17 + 0.29) * 0.9 - 0.12;
    let center = vec2f(hx * mix(1.12, 0.6, lift), hy + 0.22);

    let b_shell = band_at(fract(seed * 1.7));
    let c_shell = pal(wp.palette, wp.hueOffset + hash11(seed * 3.7) * 0.95);

    if (cue.x < 0.0) {
      let rise = 1.0 + cue.x / cue.y;
      let rocket_p = vec2f(center.x, mix(-1.05, center.y, 1.0 - (1.0 - rise) * (1.0 - rise)));
      let dr = length(p - rocket_p);
      let head = exp(-dr * 55.0) * 1.8;
      let tail = exp(-abs(p.x - rocket_p.x) * 105.0) * smoothstep(rocket_p.y + 0.01, rocket_p.y - 0.25, p.y) * smoothstep(rocket_p.y - 0.38, rocket_p.y - 0.04, p.y) * 0.85;
      col += (c_shell + vec3f(0.55)) * (head + tail);
    } else {
      let age = cue.x / SHELL_LIFE;
      let size = 0.6 + 0.55 * accent + 0.45 * lift;
      let expand = (1.0 - exp(-age * 3.8)) * (0.42 + 0.36 * b_shell * wp.intensity + 0.14 * bass) * size;
      let grav = vec2f(0.0, -0.25 * age * age);
      let dp = p - (center + grav);
      let r = length(dp);
      let ang = atan2(dp.y, dp.x);

      let spokes = 20.0 + floor(hash11(seed * 5.1) * 16.0) + 14.0 * lift;
      let sp_id = floor((ang + PI) / TAU * spokes);
      let sp_f = abs(fract((ang + PI) / TAU * spokes) - 0.5);
      let sp_h = hash21(vec2f(sp_id, seed * 131.0));
      let sp_r = expand * (0.72 + 0.38 * sp_h);

      let fade = smoothstep(1.0, 0.2, age) * smoothstep(0.0, 0.04, age);
      let tip_d = length(vec2f(r - sp_r, sp_f * max(r, 0.05) * TAU / spokes));
      let tip = (exp(-tip_d * 72.0) * 1.65 + exp(-tip_d * 24.0) * 0.45) * (1.0 + 0.85 * treb + 0.7 * pulse);
      let trail_r = smoothstep(sp_r + 0.02, sp_r - 0.025, r) * smoothstep(sp_r * 0.16, sp_r, r);
      let trail = exp(-sp_f * (14.0 + r * 28.0)) * trail_r * 1.1;
      let strobe = 0.65 + 0.65 * sin(u.res_time.z * 28.0 + sp_h * 40.0) * treb;
      let flash = exp(-length(p - center) * 12.0 / size) * exp(-age * 7.5) * (1.2 + 1.0 * accent + 1.5 * lift);

      col += ((c_shell * 1.25 + vec3f(0.45 * strobe)) * tip + c_shell * trail + (c_shell + vec3f(0.65)) * flash) * fade;
    }
  }

  return col;
}
`,

  // 25: Hex Hive
  /* wgsl */ `
fn hex_coords(p: vec2f) -> vec4f {
  let r = vec2f(1.0, 1.7320508);
  let h = r * 0.5;
  let a = fmod2(p, r) - h;
  let b = fmod2(p - h, r) - h;
  let gv = select(b, a, dot(a, a) < dot(b, b));
  let id = p - gv;
  return vec4f(gv.x, gv.y, id.x, id.y);
}

fn hex_dist(p_in: vec2f) -> f32 {
  let p = abs(p_in);
  return max(dot(p, normalize(vec2f(1.0, 1.7320508))), p.x);
}

fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let scale = 6.5 + wp.variant * 4.5;
  let p = rot2(p_in, sin(t * 0.14) * 0.12) * scale;
  let hc = hex_coords(p);
  let gv = hc.xy;
  let id = hc.zw;

  let hd = hex_dist(gv);
  let rad_id = length(id) / scale;
  let cell_h = hash21(floor(id * 2.0 + 0.5));
  let band_u = clamp(rad_id * 0.72 + abs(id.x / scale) * 0.18, 0.0, 1.0);
  let b_cell = band_at(band_u);
  let pk_cell = peak_at(band_u);

  // A ring of cells lights outward, leaving the centre on each beat.
  let shock = beat_line(rad_id * 1.4 - u.beat.y, 14.0) * (0.45 + 1.15 * pulse + 0.45 * bass);

  let edge_d = abs(hd - 0.45);
  let border = exp(-edge_d * 48.0) * (0.42 + 1.15 * b_cell + 0.85 * shock);
  let core_r = 0.08 + 0.30 * b_cell * wp.intensity;
  let inner = smoothstep(core_r + 0.04, core_r - 0.04, hd) * (0.35 + 0.85 * b_cell + 0.4 * shock);
  let spark = step(0.84, fract(cell_h + floor(u.res_time.z * 8.0) * 0.17)) * smoothstep(0.42, 0.25, hd) * treb * 0.9;

  let c_cell = pal(wp.palette, wp.hueOffset + band_u * 0.75 + shock * 0.25 + cell_h * 0.12);
  let c_hi = pal(wp.palette, wp.hueOffset + 0.45 + pk_cell * 0.4) + vec3f(0.3);

  var col = c_cell * (border + inner * 0.75) + c_hi * (spark + border * shock * 0.35);
  return col * smoothstep(1.75, 0.85, length(p_in)) * (0.75 + 0.35 * mid);
}
`,

  // 26: Prism Caustics (vivid blazing RGB chromatic light webs refracting through glass prism)
  /* wgsl */ `
fn caustic_val(p_in: vec2f, t: f32, bass: f32) -> f32 {
  var p = p_in * 2.3;
  var acc = 0.0;
  for (var i = 0; i < 4; i++) {
    let fi = f32(i);
    p = rot2(p, 0.78 + fi * 0.31 + t * 0.07 * select(-1.0, 1.0, (i & 1) == 0));
    p += vec2f(sin(p.y * 1.85 + t * (0.9 + fi * 0.2)), cos(p.x * 1.75 - t * (0.8 + fi * 0.15))) * (0.46 + 0.16 * bass);
    acc += abs(sin(p.x) + cos(p.y));
  }
  return pow(max(1.0 - clamp(acc * 0.23, 0.0, 1.0), 0.0), 2.35);
}

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let disp = (0.022 + 0.032 * bass + 0.028 * pulse) * wp.intensity;
  let dir = p / max(length(p), 0.12);
  let cr = caustic_val(p + dir * disp, t, bass);
  let cg = caustic_val(p, t + 0.04, bass);
  let cb = caustic_val(p - dir * disp, t + 0.08, bass);

  let b_r = band_at(clamp(length(p) * 0.7, 0.0, 1.0));
  let base_c = pal(wp.palette, wp.hueOffset + (cr + cg + cb) * 0.35 + length(p) * 0.25);
  let prism_rgb = vec3f(cr, cg, cb) * (2.35 + 1.35 * b_r + 1.0 * pulse);
  var col = mix(prism_rgb, prism_rgb * (base_c * 1.65 + vec3f(0.25)), 0.45);

  // Rotating glass crystal prism refracting incoming white beam into spectrum fan!
  // It turns a notch per beat.
  let qp = rot2(p, beat_notch() * TAU / 12.0);
  let d_prism = abs(sd_reg_poly(qp, 0.34 + 0.04 * bass, 3.0));
  let prism_edge = (exp(-d_prism * 110.0) * 1.2 + exp(-d_prism * 22.0) * 0.35) * (0.8 + 0.85 * treb + 0.75 * pulse);
  col += (vec3f(0.95, 0.98, 1.0) + base_c * 0.55) * prism_edge;

  return col * smoothstep(1.85, 0.85, length(p)) * (0.85 + 0.35 * mid);
}
`,

  // 27: Radar Sweep
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let bass = u.audio.x;
  let pulse = u.dynamics.z;

  let r = length(p);
  let ang = atan2(p.y, p.x);
  // One turn every ${SWEEP_S} s, whatever the music does: a radar's arm keeps its speed. The song shows
  // in how brightly it glows.
  let sweep_ang = PI * 0.5 - fract(u.slow.w / ${SWEEP_S}.0) * TAU;
  // How far behind the arm this is: it turns clockwise, so its trail is anticlockwise of it.
  let delta = fmod1(ang - sweep_ang + TAU * 4.0, TAU);

  let c_hud = pal(wp.palette, wp.hueOffset + 0.15);
  var col = vec3f(0.0);

  let max_r = 0.86;
  let in_disc = smoothstep(max_r + 0.015, max_r - 0.01, r);

  let sweep_trail = exp(-delta * 1.65) * in_disc * (0.38 + 0.35 * bass + 0.25 * pulse);
  let arm = exp(-min(delta, (TAU - delta) * 3.0) * 75.0) * in_disc * (1.35 + 0.8 * pulse);
  col += c_hud * (sweep_trail * 0.55 + arm) + vec3f(0.35 * arm);

  // Two staves of five lines, bass inside and treble outside, wrapped round the disc.
  let staff_d = min(
    abs(r - 0.22 - 0.04 * clamp(round((r - 0.22) / 0.04), 0.0, 4.0)),
    abs(r - 0.54 - 0.04 * clamp(round((r - 0.54) / 0.04), 0.0, 4.0)));
  let rings = exp(-staff_d * 420.0) * 0.32;
  let outer_ring = exp(-abs(r - max_r) * 140.0) * (0.8 + 0.5 * pulse);
  let cross_l = (exp(-abs(p.x) * 190.0) + exp(-abs(p.y) * 190.0)) * in_disc * 0.2;
  let deg_ticks = exp(-abs(r - (max_r - 0.03)) * 55.0) * exp(-abs(fract(ang / TAU * 36.0) - 0.5) * 35.0) * 0.45;
  col += c_hud * (rings + outer_ring + cross_l + deg_ticks);

  let b_ang = band_round(ang);
  let r_spec = max_r + 0.02 + b_ang * 0.14;
  let spec_bar = smoothstep(max_r + 0.01, max_r + 0.025, r) * smoothstep(r_spec + 0.008, r_spec - 0.008, r);
  col += pal(wp.palette, wp.hueOffset + 0.35 + b_ang * 0.4) * spec_bar * (0.65 + 0.85 * b_ang);

  // The notes the arm has written on this turn: each flares as it is struck, then fades, and is
  // gone as the arm comes back to it.
  for (var i = 0; i < ${NOTE_SLOTS}; i++) {
    let n = u.notes[i];
    if (n.w <= 0.0) { continue; }
    let d = length(p - n.xy);
    // Nothing to see further off than this.
    if (d > 0.12) { continue; }
    let struck = exp(-n.z * 5.0);
    let size = 0.009 + 0.006 * n.w + 0.005 * struck;
    let dot_g = smoothstep(size + 0.003, size - 0.003, d) + exp(-d * 60.0) * (0.35 + 0.9 * struck);
    let ping = exp(-abs(d - 0.1 * (1.0 - struck)) * 110.0) * struck * 0.6;
    let fade = exp(-n.z * 0.3) * smoothstep(${SWEEP_S}.0, ${SWEEP_S}.0 - 0.7, n.z) * smoothstep(0.12, 0.08, d);
    let c_note = pal(wp.palette, wp.hueOffset + 0.4 + length(n.xy) * 0.5) + vec3f(0.3);
    col += c_note * (dot_g + ping) * fade * (0.5 + 0.7 * n.w);
  }

  return col;
}
`,

  // 28: 3D Torus (camera tilted so the sculpted donut hole & glowing ribbed ring always shine!)
  /* wgsl */ `
/** The torus's tilt and spin as (cos, sin) pairs, worked out once per pixel. */
fn torus_turn(t: f32) -> vec4f {
  let tilt = 0.72 + sin(t * 0.27) * 0.35;
  let spin = t * 0.42;
  return vec4f(cos(tilt), sin(tilt), cos(spin), sin(spin));
}

/** Tilt (about x), then spin (about y). */
fn torus_local(p: vec3f, cs: vec4f) -> vec3f {
  let y = p.y * cs.x - p.z * cs.y;
  let z = p.y * cs.y + p.z * cs.x;
  return vec3f(p.x * cs.z - z * cs.w, y, p.x * cs.w + z * cs.z);
}

fn sd_audio_torus(p_in: vec3f, cs: vec4f, t: f32, bass: f32, pulse: f32, variant: f32) -> vec2f {
  let p = torus_local(p_in, cs);
  let major_r = 0.94 + 0.1 * bass + 0.06 * pulse;
  let u_ang = atan2(p.z, p.x);
  let minor_r = 0.32 + 0.05 * sin(u_ang * 6.0 + t * 2.0) * (0.5 + bass);
  let q = vec2f(length(p.xz) - major_r, p.y);
  let v_ang = atan2(q.y, q.x);
  let b_t = band_round(u_ang);

  let twist = 3.0 + floor(variant * 5.0);
  let groove = sin(v_ang * 8.0 + u_ang * twist - t * 3.0) * (0.022 + 0.05 * b_t);
  let d = length(q) - (minor_r + groove);
  return vec2f(d, b_t);
}

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let ro = vec3f(0.0, 0.0, -2.95 + 0.22 * sin(t * 0.3));
  let rd = normalize(vec3f(p, 1.45));

  var acc = vec3f(0.0);
  let cs = torus_turn(t);
  let pl = pal_of(wp.palette);

  // March only through the sphere that holds the torus and its glow: the torus reaches at most
  // ~1.57 from its centre, and the glow is too faint to see 0.45 beyond that. Rays that miss
  // the sphere see nothing.
  let reach_r = 2.05;
  let half_b = dot(ro, rd);
  let disc = half_b * half_b - (dot(ro, ro) - reach_r * reach_r);
  if (disc <= 0.0) { return acc; }
  var dist = max(0.2, -half_b - sqrt(disc));
  let t_out = -half_b + sqrt(disc);

  for (var i = 0; i < 36; i++) {
    let q = ro + rd * dist;
    let res = sd_audio_torus(q, cs, t, bass, pulse, wp.variant);
    let d = res.x;
    let b_t = res.y;

    if (d < 0.45) {
      let aura = exp(-max(d, 0.0) * 14.0) * (0.25 + 0.65 * b_t + 0.45 * pulse);
      acc += pal_at(pl, wp.hueOffset + b_t * 0.55 + dist * 0.12) * aura * 0.065;
    }

    if (d < 0.008) {
      let eps = 0.01;
      let nx = sd_audio_torus(q + vec3f(eps, 0.0, 0.0), cs, t, bass, pulse, wp.variant).x - d;
      let ny = sd_audio_torus(q + vec3f(0.0, eps, 0.0), cs, t, bass, pulse, wp.variant).x - d;
      let nz = sd_audio_torus(q + vec3f(0.0, 0.0, eps), cs, t, bass, pulse, wp.variant).x - d;
      let n = normalize(vec3f(nx, ny, nz) + vec3f(1e-5));

      let l1 = normalize(vec3f(0.7, 0.8, -0.6));
      let l2 = normalize(vec3f(-0.8, -0.4, -0.5));
      let diff = max(dot(n, l1), 0.0) * 0.75 + max(dot(n, l2), 0.0) * 0.4;
      let spec = pow(max(dot(reflect(-l1, n), -rd), 0.0), 24.0) * (1.1 + 0.9 * treb + 0.8 * pulse);
      let fres = pow(max(1.0 - abs(dot(n, rd)), 0.0), 2.4);

      let lp = torus_local(q, cs);
      let u_a = atan2(lp.z, lp.x);
      let v_a = atan2(lp.y, length(lp.xz) - (0.94 + 0.1 * bass + 0.06 * pulse));
      let grid = max(
        exp(-abs(fract(u_a / TAU * 16.0) - 0.5) * 32.0),
        beat_line((v_a + u_a * 2.0) / TAU * 8.0 - u.beat.y, 32.0)
      );
      // A light runs round the ring, a quarter lap per beat.
      let runner = comet(u.beat.y * 0.25 - u_a / TAU, 9.0) * (0.3 + 0.9 * u.slow.z);

      let c_surf = pal_at(pl, wp.hueOffset + b_t * 0.5 + fres * 0.45);
      let c_grid = pal_at(pl, wp.hueOffset + 0.55 + u_a / TAU);
      acc += c_surf * (0.18 + 0.65 * diff + 1.35 * fres) + c_grid * grid * (0.7 + 1.15 * b_t + 0.6 * pulse + 1.2 * runner) + vec3f(spec);
      break;
    }
    dist += clamp(d * 0.72, 0.02, 0.5);
    if (dist > t_out) { break; }
  }

  return acc;
}
`,

  // 29: City Skyline
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let hy = -0.18;
  let is_water = p.y < hy;
  var sp = p;
  if (is_water) {
    let dy = hy - p.y;
    let ripple = sin(dy * 95.0 - u.res_time.z * 5.5 + p.x * 8.0) * 0.012 * (0.6 + 0.8 * bass);
    sp = vec2f(p.x + ripple, hy + dy * 1.15);
  }

  var col = vec3f(0.0);

  for (var sl = 0; sl < 3; sl++) {
    let fsl = f32(sl);
    let orig = vec2f((fsl - 1.0) * 0.78, hy);
    let ang = PI * 0.5 + sin(t * (0.45 + fsl * 0.14) + fsl * 2.1) * 0.55;
    let beam = laser_beam(sp, orig, ang, 0.045);
    col += pal(wp.palette, wp.hueOffset + 0.4 + fsl * 0.22) * beam * (0.28 + 0.45 * pulse);
  }

  for (var layer = 0; layer < 2; layer++) {
    let fl = f32(layer);
    let cols = select(26.0, 18.0, layer == 1);
    let scroll = t * select(0.18, 0.32, layer == 1);
    let bx = sp.x * cols * 0.5 + scroll;
    let bid = floor(bx);
    let bf = fract(bx);

    let bh = hash11(bid * 2.71 + fl * 41.0);
    let band_u = clamp(abs(sp.x) * 0.55 + bh * 0.35, 0.0, 1.0);
    let b_tower = band_at(band_u);
    let pk_tower = peak_at(band_u);

    let tower_h = hy + (0.14 + bh * 0.34 + b_tower * select(0.32, 0.46, layer == 1) * wp.intensity);
    let gap = select(0.06, 0.10, layer == 1);
    let in_x = step(gap, bf) * step(bf, 1.0 - gap);
    let in_bldg = in_x * step(hy, sp.y) * step(sp.y, tower_h);

    if (in_bldg > 0.5) {
      // Each beat lights up a third of the towers, a different third each time.
      let turn = fmod1(floor(u.beat.y), 512.0);
      let lit = step(0.67, hash21(vec2f(bid * 1.9 + fl * 31.0, turn * 7.3))) * beat_flash(2.8);
      let win_x = fract((bf - gap) / (1.0 - 2.0 * gap) * select(4.0, 5.0, layer == 1));
      let win_y = fract((sp.y - hy) * select(22.0, 28.0, layer == 1));
      let w_id = vec2f(floor((bf - gap) * 10.0) + bid * 7.0, floor((sp.y - hy) * 28.0));
      let w_on = step(0.36 - 0.25 * b_tower, hash21(w_id));
      let w_mask = smoothstep(0.18, 0.26, win_x) * smoothstep(0.82, 0.74, win_x)
                 * smoothstep(0.22, 0.30, win_y) * smoothstep(0.78, 0.70, win_y);
      let c_win = pal(wp.palette, wp.hueOffset + bh * 0.55 + (sp.y - hy) * 0.5);
      let bldg_col = c_win * (0.04 + w_mask * w_on * (0.55 + 0.95 * b_tower + 0.4 * treb + 1.1 * lit)) * select(0.58, 1.0, layer == 1);
      let roof = exp(-abs(sp.y - tower_h) * 140.0) * (0.9 + 0.9 * pk_tower + 0.6 * pulse);
      col = bldg_col + (c_win + vec3f(0.35)) * roof;
    }

    if (layer == 1 && bh > 0.55) {
      let ant_x = abs(bf - 0.5);
      let ant_top = tower_h + 0.14;
      let spire = exp(-ant_x * 90.0) * step(tower_h, sp.y) * step(sp.y, ant_top) * 0.7;
      let beacon = exp(-length(vec2f((bf - 0.5) / (cols * 0.5), sp.y - ant_top)) * 65.0) * (0.5 + 1.2 * pulse);
      col += pal(wp.palette, wp.hueOffset + 0.05) * spire + (vec3f(1.0, 0.25, 0.35) + pal(wp.palette, wp.hueOffset + 0.1) * 0.4) * beacon;
    }
  }

  if (is_water) {
    let fade_w = exp(-(hy - p.y) * 2.4);
    col *= 0.68 * fade_w;
  }
  let waterline = exp(-abs(p.y - hy) * 110.0) * (0.75 + 0.7 * bass + 0.7 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.28) + vec3f(0.25)) * waterline;

  return col;
}
`,

  // 30: Warp Speed
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let bz = u.clocks.y * wp.speed;
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let vp = vec2f(sin(t * 0.42) * 0.14, cos(t * 0.33) * 0.10);
  let p = p_in - vp;
  let r = length(p);
  let ang = atan2(p.y, p.x);

  var col = vec3f(0.0);

  for (var layer = 0; layer < 4; layer++) {
    let fl = f32(layer);
    let sectors = 42.0 + fl * 24.0;
    let u_a = (ang + PI) / TAU * sectors;
    let sid = floor(u_a);
    let sf = abs(fract(u_a) - 0.5);

    let sh = hash21(vec2f(sid, fl * 17.3 + 1.9));
    let sh2 = hash21(vec2f(sid + 91.0, fl * 31.7));
    let b_s = band_at(sh);

    let log_r = log(max(r, 0.015)) * (1.8 + fl * 0.45) - bz * (1.9 + fl * 0.65) - sh2 * 12.0;
    let z_id = floor(log_r);
    let z_f = fract(log_r);
    let is_lit = step(0.45 - 0.22 * b_s, hash21(vec2f(sid, z_id + fl * 53.0)));

    let streak_len = 0.25 + 0.55 * b_s + 0.25 * pulse + 0.3 * windup(2.0);
    let in_z = smoothstep(1.0 - streak_len, 0.94, z_f) * smoothstep(1.0, 0.94, z_f);
    let head = exp(-abs(z_f - 0.94) * 32.0);
    let width = exp(-sf * (26.0 + fl * 8.0));
    let center_clear = smoothstep(0.04, 0.24, r);

    let c_st = pal(wp.palette, wp.hueOffset + sh * 0.55 + r * 0.35);
    col += (c_st * (in_z * 1.15 + head * 0.9) + vec3f(0.55 * head * (0.5 + treb))) * width * is_lit * center_clear * (0.55 + 0.85 * b_s + 0.5 * pulse);
  }

  // A ring leaves the centre on each beat.
  let shock_r = fract(u.beat.y) * 1.35;
  let shock = exp(-abs(r - shock_r) * 32.0) * (1.0 - shock_r / 1.35) * (0.35 + 0.95 * pulse + 0.4 * bass);
  col += (pal(wp.palette, wp.hueOffset + 0.12) + vec3f(0.3)) * shock;

  return col;
}
`,

  // 31: Sacred Tiling
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let zoom = 2.6 + wp.variant * 1.4 - 0.18 * bass - 0.1 * pulse;
  let p = rot2(p_in, t * 0.09) * zoom + vec2f(t * 0.14, -t * 0.1);

  let cid = floor(p);
  let fp = fract(p) - 0.5;
  let q = abs(fp);
  let m = vec2f(max(q.x, q.y), min(q.x, q.y));

  let cell_h = hash21(cid * 1.93 + 7.1);
  let rad_c = length(cid - vec2f(t * 0.14, -t * 0.1));
  let b_tile = band_fold(rad_c * 0.16 + cell_h * 0.25);

  let ang = atan2(m.y, m.x);
  let r = length(m);
  let star_r = (0.28 + 0.06 * sin(t * 0.9 + rad_c) + 0.05 * bass) / max(cos(ang - PI * 0.125), 0.7);
  let d_star = abs(r - star_r);
  let d_strap1 = abs(dot(m - vec2f(0.5, 0.0), normalize(vec2f(1.0, 1.0))));
  let d_strap2 = abs(dot(m - vec2f(0.35, 0.35), normalize(vec2f(-0.3827, 0.9239))));
  let d_lace = min(d_star, min(d_strap1, d_strap2));

  // A ring of tiles lights outward, leaving the centre on each beat.
  let wave_sw = beat_line(rad_c * 0.25 - u.beat.y, 7.0) * (1.0 + 1.0 * pulse);

  let ribbon = exp(-d_lace * 68.0) * (0.5 + 0.8 * b_tile + 1.3 * wave_sw);
  let rim_hi = exp(-d_lace * 165.0) * (0.45 + 0.65 * treb);
  let jewel = exp(-r * 12.0) * (0.35 + 1.15 * b_tile + 0.6 * pulse);
  let corner = exp(-length(q - vec2f(0.5)) * 18.0) * (0.35 + 0.85 * mid + 0.5 * wave_sw);

  let c_rib = pal(wp.palette, wp.hueOffset + rad_c * 0.12 + cell_h * 0.35);
  let c_jewel = pal(wp.palette, wp.hueOffset + 0.52 + b_tile * 0.4);

  var col = c_rib * ribbon + (c_rib + vec3f(0.45)) * rim_hi + c_jewel * jewel + pal(wp.palette, wp.hueOffset + 0.25) * corner;
  return col * smoothstep(1.85, 0.85, length(p_in));
}
`,
];
