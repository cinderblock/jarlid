// WGSL visual worlds 0..11 (one self-contained entry per world for fast lazy GPU compilation):
// 0 Neon Horizon, 1 Hyper-Tunnel, 2 Kaleido Mandala, 3 Starburst Equalizer, 4 Black Hole,
// 5 Cyber Lattice, 6 Aurora Ribbons, 7 Fractal Bloom, 8 Plasma Storm, 9 Constellation,
// 10 Liquid Chrome, 11 MilkDrop Hyper-Warp.

export const WORLDS_1: readonly string[] = [
  // 0: Neon Horizon
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let p = rot2(p_in, sin(t * 0.22) * 0.045);
  let hy = -0.08 + sin(t * 0.3) * 0.025;
  var col = vec3f(0.0);

  let sun_c = vec2f(0.0, hy + 0.34);
  let sun_r = 0.27 + 0.035 * bass + 0.03 * pulse;

  if (p.y >= hy) {
    let sc = floor((p + vec2f(t * 0.015, 0.0)) * 34.0);
    let sf = fract((p + vec2f(t * 0.015, 0.0)) * 34.0) - 0.5;
    let sh = hash21(sc);
    if (sh > 0.955) {
      let tw = 0.5 + 0.5 * sin(u.res_time.z * (3.0 + sh * 8.0) + sh * 50.0);
      let star = exp(-dot(sf, sf) * 90.0) * (0.4 + 0.9 * treb) * tw;
      col += pal(wp.palette, wp.hueOffset + sh) * star * 0.9;
    }

    let ds = length(p - sun_c);
    let sun_glow = exp(-max(ds - sun_r, 0.0) * 6.5) * (0.45 + 0.35 * bass + 0.25 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.12) * sun_glow;
    if (ds < sun_r) {
      let sy = (p.y - (sun_c.y - sun_r)) / (2.0 * sun_r);
      let slice_freq = 12.0 + floor(wp.variant * 6.0);
      let gap = smoothstep(0.08, 0.55, 1.0 - sy) * 0.42;
      let stripe = smoothstep(gap, gap + 0.08, fract(sy * slice_freq + u.beat.y * 0.25));
      let sun_col = mix(
        pal(wp.palette, wp.hueOffset + 0.0) * vec3f(1.2, 0.55, 0.95),
        pal(wp.palette, wp.hueOffset + 0.22) * vec3f(1.25, 1.05, 0.55) + vec3f(0.28, 0.16, 0.02),
        sy
      );
      let edge_aa = smoothstep(sun_r, sun_r - 0.008, ds);
      col = mix(col, sun_col * (1.2 + 0.35 * pulse), stripe * edge_aa);
    }

    let ax = abs(p.x);
    let valley = smoothstep(0.08, 0.55, ax);
    let b_far = band_at(clamp(ax * 0.55, 0.0, 1.0));
    let b_near = band_at(clamp(ax * 0.85, 0.0, 1.0));
    let jag_far = abs(fract(p.x * 4.5 + 0.2) - 0.5) * 0.11 + abs(fract(p.x * 11.0) - 0.5) * 0.04;
    let jag_near = abs(fract(p.x * 3.2) - 0.5) * 0.14 + abs(fract(p.x * 8.5 + 0.4) - 0.5) * 0.05;

    let h_far = hy + (0.04 + valley * (0.20 + b_far * 0.34 * wp.intensity) + jag_far * (0.5 + b_far));
    let h_near = hy + (0.015 + valley * (0.12 + b_near * 0.26 * wp.intensity) + jag_near * (0.4 + b_near));

    if (p.y < h_far) {
      let depth_f = clamp((h_far - p.y) * 9.0, 0.0, 1.0);
      col = pal(wp.palette, wp.hueOffset + 0.55) * (0.14 * (1.0 - depth_f));
    }
    let rim_far = exp(-abs(p.y - h_far) * 95.0) * (0.85 + 0.8 * b_far + 0.5 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.42 + ax * 0.25) * rim_far;

    if (p.y < h_near) {
      let contour = smoothstep(0.92, 0.99, sin((p.y - hy) * 90.0 + ax * 18.0));
      col = pal(wp.palette, wp.hueOffset + 0.72) * (0.06 + 0.25 * contour * b_near);
    }
    let rim_near = exp(-abs(p.y - h_near) * 120.0) * (1.1 + 0.9 * b_near + 0.6 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.78 + ax * 0.2) * rim_near;
  } else {
    let dy = max(hy - p.y, 0.003);
    let z = 0.52 / dy;
    let x = p.x * z;
    // The ground comes one line nearer per beat: on each beat a line reaches the bottom of the
    // picture (z = 0.6).
    let row = (z - 0.6) * 0.55 + u.beat.y;

    let b_floor = band_at(clamp(abs(p.x) * 0.7, 0.0, 1.0));
    let gx = abs(fract(x * 0.65 - 0.5) - 0.5);
    let gz = abs(fract(row - 0.5) - 0.5);

    let px_w = clamp(0.012 + 0.008 * z, 0.012, 0.22);
    let lx = smoothstep(px_w, 0.0, gx);
    let lz = smoothstep(px_w * 1.15, 0.0, gz);
    let grid = max(lx, lz);
    let fog = exp(-z * 0.095);

    let grid_col = pal(wp.palette, wp.hueOffset + 0.65 + z * 0.025 + b_floor * 0.2);
    col += grid_col * grid * (0.75 + 0.75 * b_floor + 0.45 * pulse + 0.6 * beat_flash(5.0)) * fog;

    let refl = exp(-abs(p.x) * (5.5 - 2.0 * bass)) * exp(-dy * 5.0) * (0.35 + 0.45 * mid + 0.35 * pulse);
    col += pal(wp.palette, wp.hueOffset + 0.12) * refl * (0.5 + 0.5 * cos(row * TAU));
  }

  let hbeam = exp(-abs(p.y - hy) * 85.0) * (0.85 + 0.75 * bass + 0.85 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.35) + vec3f(0.35)) * hbeam;
  return col;
}
`,

  // 1: Hyper-Tunnel
  /* wgsl */ `
fn tunnel_path(z: f32) -> vec2f {
  return vec2f(sin(z * 0.24) * 0.85 + cos(z * 0.13) * 0.35, cos(z * 0.19) * 0.65);
}

fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  // One rib (they are 1 / 0.65 apart) flies past per beat.
  let bz = u.beat.y / 0.65;
  let treb = u.audio.w;
  // The flash, with a short rise, so a hit glows up rather than switching on.
  let pulse = u.view.w;
  // The roll keeps its own steady time: whole turns of the steady clock, so it never jumps.
  let turn = u.slow.w * TAU / 240.0;
  // The walls breathe in time, widest on each beat, as deep as the song is loud.
  let swell = (0.5 + 0.5 * cos(fract(u.beat.y) * TAU)) * u.slow.y;

  let ro = vec3f(tunnel_path(bz), bz);
  let look_at = vec3f(tunnel_path(bz + 2.4), bz + 2.4);
  let fwd = normalize(look_at - ro);
  let right = normalize(cross(vec3f(0.0, 1.0, 0.0), fwd));
  let up = cross(fwd, right);
  let p = rot2(p_in, sin(turn * round(15.0 * wp.speed)) * 0.55 + turn * round(7.0 * wp.speed));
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

    var wall_r = 1.45 + 0.14 * sin(q.z * 0.65) + 0.12 * swell;
    if (wp.variant < 0.4) {
      let fa = abs(fmod1(ang + PI + q.z * 0.12, sec) - 0.5 * sec);
      wall_r = wall_r / max(cos(fa), 0.55);
    } else if (wp.variant < 0.72) {
      wall_r += 0.22 * cos(ang * sides + q.z * 0.45);
    } else {
      wall_r += 0.12 * sin(q.z * 4.0) + 0.08 * cos(ang * sides);
    }

    let d_wall = wall_r - r;
    let band_v = band_fold(abs(ang) / PI + q.z * 0.04);
    // A rib passes the edge of the picture (about 1 ahead of the eye) on each beat; every
    // fourth is a bright one.
    let rib_z = (q.z - 1.0) * 0.65;
    let rib = beat_line(rib_z, 26.0);
    let rail = exp(-abs(fract((ang + q.z * 0.12) / sec) - 0.5) * 24.0);
    let beat_ring = beat_line(rib_z * 0.25, 44.0) * (0.6 + 1.2 * pulse);

    let near = exp(-max(d_wall, 0.0) * 7.5);
    let fog = exp(-dist * 0.11);
    let strip = (rib * (0.55 + 1.25 * band_v) + rail * (0.45 + 0.9 * treb) + beat_ring) * near;
    let c_step = pal(wp.palette, wp.hueOffset + q.z * 0.055 + band_v * 0.35);
    acc += c_step * strip * fog * 0.24;

    if (d_wall < 0.015) {
      let hit_glow = (0.35 + 1.15 * band_v + 0.7 * pulse) * (0.35 + rib + rail);
      acc += (c_step + vec3f(0.18)) * hit_glow * fog * 0.7;
      break;
    }
    dist += clamp(d_wall * 0.62, 0.06, 0.85);
    if (dist > 20.0) { break; }
  }
  return acc;
}
`,

  // 2: Kaleido Mandala
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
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

  let fold = abs(fmod1(ang + PI, sec) - 0.5 * sec);
  let kp = vec2f(cos(fold), sin(fold)) * r;

  var col = vec3f(0.0);
  let b_ang = band_at(fold / (0.5 * sec));
  let b_rad = band_at(clamp(r * 0.85, 0.0, 1.0));

  let petal_r = 0.22 + 0.34 * cos(fold * n * 0.5) + b_ang * 0.24 * wp.intensity + 0.07 * pulse;
  let d_petal = abs(r - petal_r);
  let petal_edge = exp(-d_petal * 75.0) * (1.0 + 0.9 * b_ang + 0.6 * pulse);
  col += pal(wp.palette, wp.hueOffset + r * 0.8 + b_ang * 0.3) * petal_edge;

  for (var i = 0; i < 4; i++) {
    let fi = f32(i);
    // Clockwork: each layer turns half a sector per beat, against its neighbours.
    let layer_rot = beat_notch() * sec * 0.5 * select(-1.0, 1.0, (i & 1) == 0);
    let a2 = abs(fmod1(ang + PI + layer_rot, sec) - 0.5 * sec);
    let b_i = band_at(fi * 0.22 + a2 / sec * 0.25);
    let rad_i = (0.14 + fi * 0.17) * (1.0 + 0.18 * bass + 0.12 * pulse);
    let poly_r = rad_i / max(cos(a2), 0.55);
    let d_poly = abs(r - poly_r);
    let line = exp(-d_poly * (90.0 - fi * 8.0)) * (0.75 + 1.15 * b_i + 0.5 * pulse);
    let facet = smoothstep(0.08, 0.0, d_poly) * (0.12 + 0.28 * b_i) * (0.5 + 0.5 * sin(fold * 18.0 + t * 2.0 + fi));
    let c_i = pal(wp.palette, wp.hueOffset + fi * 0.21 + r * 0.45 + u.clocks.z * 0.2);
    col += c_i * (line + facet);
  }

  let spoke_d = abs(kp.y);
  let spoke = exp(-spoke_d * 110.0) * exp(-r * 1.4) * (0.55 + 0.85 * mid + 0.6 * pulse);
  let jewel_pos = vec2f(0.32 + 0.18 * bass + 0.08 * sin(t * 1.4), 0.0);
  let jewel = exp(-length(kp - jewel_pos) * 32.0) * (0.9 + 1.0 * treb + 0.8 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.55 + r) * spoke;
  col += (pal(wp.palette, wp.hueOffset + 0.15) + vec3f(0.35)) * jewel;

  let core = exp(-r * 14.0) * (0.5 + 0.8 * bass + 0.9 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.05 + b_rad * 0.4) * core;

  return col * smoothstep(1.35, 0.65, r);
}
`,

  // 3: Starburst Equalizer
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let p = rot2(p_in, sin(t * 0.25) * 0.25);
  let r = length(p);
  let ang = atan2(p.y, p.x);

  let folds = select(2.0, 4.0, wp.variant > 0.62);
  let u_ang = abs(fmod1(ang + PI * 0.5 + TAU, TAU / folds) / (TAU / folds) * 2.0 - 1.0);
  let bar_count = select(48.0, 32.0, folds > 2.5);
  let bar_idx = floor(u_ang * bar_count);
  let bar_f = fract(u_ang * bar_count);
  let band_u = (bar_idx + 0.5) / bar_count;

  let val = band_at(band_u);
  let pk = peak_at(band_u);

  let r0 = 0.18 + 0.028 * bass + 0.022 * pulse - 0.03 * windup(3.0);
  let bar_len = (0.04 + val * 0.42 * wp.intensity);
  let r_tip = r0 + bar_len;
  let r_peak = r0 + (0.055 + pk * 0.42 * wp.intensity);

  var col = vec3f(0.0);

  let in_ang = smoothstep(0.10, 0.20, bar_f) * smoothstep(0.90, 0.80, bar_f);
  let in_bar = smoothstep(r0 - 0.004, r0 + 0.004, r) * smoothstep(r_tip + 0.005, r_tip - 0.005, r);
  let seg_y = smoothstep(0.14, 0.28, fract((r - r0) * 34.0));
  let bar_grad = clamp((r - r0) / max(bar_len, 0.01), 0.0, 1.0);
  let bar_col = pal(wp.palette, wp.hueOffset + band_u * 0.72 + bar_grad * 0.22);
  let tip_hot = smoothstep(0.72, 1.0, bar_grad) * (0.45 + 0.55 * pulse);

  col += (bar_col * (0.85 + 0.9 * val) + vec3f(tip_hot)) * in_ang * in_bar * (0.42 + 0.58 * seg_y);

  let aura = exp(-max(r - r_tip, 0.0) * 18.0) * smoothstep(r0 - 0.05, r0 + 0.02, r) * val * 0.35;
  col += bar_col * aura;

  let pk_tick = exp(-abs(r - r_peak) * 180.0) * in_ang * (0.75 + 0.9 * pk);
  col += (bar_col + vec3f(0.45)) * pk_tick;

  let w_samp = wave_ring((ang + PI) / TAU);
  let r_scope = r0 * 0.62 + w_samp * 0.045 * (0.6 + bass);
  let scope_line = exp(-abs(r - r_scope) * 140.0) * (0.7 + 0.8 * u.dynamics.x + 0.5 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.5 + u_ang * 0.3) * scope_line;

  let base_ring = exp(-abs(r - r0) * 150.0) * (0.8 + 0.8 * bass + 0.9 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.1) + vec3f(0.25)) * base_ring;

  for (var k = 0; k < 3; k++) {
    // Each beat sends a wave out: this one k beats ago.
    let phase = (fract(u.beat.y) + f32(k)) / 3.0;
    let sw_r = r0 + phase * 0.85;
    let sw = exp(-abs(r - sw_r) * 70.0) * (1.0 - phase) * (0.2 + 0.55 * pulse + 0.25 * treb);
    col += pal(wp.palette, wp.hueOffset + 0.3 + phase * 0.4) * sw;
  }

  return col;
}
`,

  // 4: Black Hole
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let tilt = (wp.variant - 0.5) * 0.6 + sin(t * 0.18) * 0.16;
  let p = rot2(p_in, tilt);
  let r = length(p);
  let rs = 0.165 + 0.018 * bass;

  var col = vec3f(0.0);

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

  let disk_squash = 3.8 + 0.6 * sin(t * 0.25);
  let dp = vec2f(p.x, p.y * disk_squash);
  let dr = length(dp);
  let da = atan2(dp.y, dp.x);
  let doppler = 0.62 + 0.52 * clamp(-p.x / max(dr, 0.1), -1.0, 1.0);

  let spiral = da + 5.5 / (dr + 0.25) - t * 2.2;
  let lane_noise = fbm2(vec2f(dr * 9.0 - t * 0.7, sin(spiral) * 2.2 + cos(spiral) * 2.2));
  let b_disk = band_at(clamp((dr - rs) * 1.4, 0.0, 1.0));
  let disk_env = smoothstep(rs * 0.95, rs * 1.25, dr) * exp(-max(dr - rs * 1.25, 0.0) * 3.1);
  let disk_i = disk_env * (0.45 + 1.15 * lane_noise) * (0.55 + 1.05 * b_disk + 0.55 * pulse) * doppler;
  // A ring of matter falls in and reaches the hole on each beat.
  let fall = fract(u.beat.y);
  let infall = exp(-abs(dr - rs * 1.2 - (1.0 - fall) * 0.75) * 16.0) * fall * (0.8 + 1.8 * u.slow.z);
  let disk_col = pal(wp.palette, wp.hueOffset + (dr - rs) * 0.9 - doppler * 0.18 + lane_noise * 0.2);

  let bend_r = abs(r - rs * (1.16 + 0.22 * smoothstep(0.0, 0.6, abs(p.y))));
  let arch_ang = atan2(p.y, p.x);
  let arch_noise = fbm2(vec2f(r * 12.0 - t * 0.9, arch_ang * 2.0 + t * 1.1));
  let arch_mask = smoothstep(0.02, 0.18, abs(p.y));
  let b_arch = band_at(clamp(abs(p.x) * 1.2, 0.0, 1.0));
  let arch = exp(-bend_r * 14.0) * arch_mask * (0.4 + 0.95 * arch_noise) * (0.5 + 0.9 * b_arch + 0.5 * pulse) * doppler;
  col += pal(wp.palette, wp.hueOffset + 0.18 + arch_noise * 0.28) * arch * 0.95;

  let jet_x = exp(-abs(p.x) * (24.0 - 8.0 * bass));
  let jet_y = smoothstep(rs * 0.9, rs * 1.8, abs(p.y)) * exp(-abs(p.y) * 1.9);
  let jet = jet_x * jet_y * (0.12 + 0.45 * mid + 0.85 * pulse);
  col += pal(wp.palette, wp.hueOffset + 0.65) * jet;

  let shadow = smoothstep(rs * 0.96, rs * 1.04, r);
  col *= shadow;

  let front_mask = smoothstep(0.06, -0.04, p.y);
  let disk_vis = max(front_mask, shadow);
  col += disk_col * (disk_i * 1.25 + infall * doppler) * disk_vis;

  let photon = exp(-abs(r - rs * 1.03) * 110.0) * (1.1 + 0.95 * bass + 1.1 * pulse);
  col += (pal(wp.palette, wp.hueOffset + 0.05) + vec3f(0.55, 0.45, 0.35)) * photon;

  return col;
}
`,

  // 5: Cyber Lattice
  /* wgsl */ `
fn spin_node(lp: vec3f, t: f32, ch: f32) -> vec3f {
  var np = lp;
  let nrx = rot2(np.xz, t * 0.7 + ch * TAU);
  np.x = nrx.x; np.z = nrx.y;
  let nry = rot2(np.yz, t * 0.5 + ch * 4.0);
  np.y = nry.x; np.z = nry.y;
  return np;
}

fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // Half a cell (2.6) per beat.
  let ro = vec3f(sin(t * 0.28) * 1.2, cos(t * 0.21) * 1.2, u.beat.y * 1.3);
  var rd = normalize(vec3f(p_in, 1.15));
  let r1 = rot2(rd.xy, sin(t * 0.19) * 0.35);
  rd.x = r1.x; rd.y = r1.y;
  let r2 = rot2(rd.xz, sin(t * 0.15) * 0.42);
  rd.x = r2.x; rd.z = r2.y;

  let cell = 2.6;
  var acc = vec3f(0.0);
  var dist = 0.25;
  let pl = pal_of(wp.palette);
  let beam_w = 0.032 + 0.018 * bass;

  // The biggest a node gets (node_s at full band, intensity, and pulse).
  let node_max = 0.22 + 0.24 * 1.25 + 0.08;

  for (var i = 0; i < 34; i++) {
    let q = ro + rd * dist;
    let cid = floor(q / cell);
    let lp = q - (cid + 0.5) * cell;

    // Far from the node, the bounding sphere of the biggest node is distance enough: a safe
    // step, and its glow there is too faint to see. The cell's own node size, and the spun
    // node, are only worked out close up (or on a hit).
    var d_node = length(lp) - node_max * 1.75;
    var ch = 0.0;
    var b_cell = 0.0;
    var close_by = false;
    var np = lp;
    if (d_node < 0.5) {
      ch = hash31(cid);
      b_cell = band_at(ch);
      let node_s = 0.22 + 0.24 * b_cell * wp.intensity + 0.08 * pulse;
      d_node = length(lp) - node_s * 1.75;
      close_by = d_node < 0.5;
      if (close_by) {
        np = spin_node(lp, t, ch);
        if (wp.variant < 0.5) {
          d_node = sd_oct(np, node_s * 1.45);
        } else {
          d_node = sd_box3(np, vec3f(node_s));
        }
      }
    }

    let bx = length(lp.yz) - beam_w;
    let by = length(lp.xz) - beam_w;
    let bzv = length(lp.xy) - beam_w;
    let d_beams = min(bx, min(by, bzv));
    let d = min(d_node, d_beams);

    // Glow only close to a node or beam: further out, a step adds under 1/500.
    if (close_by && d_node < 0.45) {
      let fog = exp(-dist * 0.095) * 0.13;
      let node_glow = exp(-max(d_node, 0.0) * 16.0) * (0.45 + 1.35 * b_cell + 0.7 * pulse);
      acc += pal_at(pl, wp.hueOffset + ch * 0.75 + dist * 0.03) * node_glow * fog;
    }
    if (d_beams < 0.3) {
      let fog = exp(-dist * 0.095) * 0.13;
      // Light runs down the beams toward the eye, one packet arriving per beat.
      let packet = beat_line(q.z / cell + u.beat.y * 0.5, 16.0);
      let beam_glow = exp(-max(d_beams, 0.0) * 26.0) * (0.3 + 0.65 * mid + 0.85 * packet * (0.4 + treb));
      acc += pal_at(pl, wp.hueOffset + 0.5 + dist * 0.04) * beam_glow * fog;
    }

    if (d < 0.012) {
      ch = hash31(cid);
      b_cell = band_at(ch);
      if (!close_by) { np = spin_node(lp, t, ch); }
      let anp = abs(np);
      let edge_dist = min(
        abs(anp.x - anp.y),
        min(abs(anp.y - anp.z), abs(anp.z - anp.x))
      );
      let wire = exp(-edge_dist * 32.0);
      let facet_n = normalize(np + vec3f(1e-4));
      let fres = pow(max(1.0 - abs(dot(facet_n, rd)), 0.0), 2.2);
      let c_node = pal_at(pl, wp.hueOffset + ch * 0.75 + dist * 0.03);
      let hit_col = c_node * (0.14 + 0.85 * fres + 1.35 * wire * (0.5 + b_cell + pulse)) + vec3f(0.35) * wire * b_cell;
      acc += hit_col * exp(-dist * 0.095) * 0.75;
      break;
    }
    dist += clamp(d * 0.65, 0.05, 0.75);
    if (dist > 22.0) { break; }
  }
  return acc;
}
`,

  // 6: Aurora Ribbons
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var col = vec3f(0.0);

  let sc = floor((p + vec2f(t * 0.008, 0.0)) * 32.0);
  let sf = fract((p + vec2f(t * 0.008, 0.0)) * 32.0) - 0.5;
  let sh = hash21(sc);
  if (sh > 0.96) {
    let tw = 0.5 + 0.5 * sin(u.res_time.z * 4.0 + sh * 40.0);
    col += vec3f(0.7, 0.85, 1.0) * exp(-dot(sf, sf) * 95.0) * tw * (0.35 + 0.65 * treb);
  }

  for (var i = 0; i < 5; i++) {
    let fi = f32(i);
    let fnorm = fi / 4.0;
    let x_u = clamp(p.x * 0.42 + 0.5, 0.0, 1.0);
    let b_cur = band_at(clamp(x_u * 0.7 + fnorm * 0.3, 0.0, 1.0));

    let sway =
      sin(p.x * (1.8 + fi * 0.55) + t * (0.55 + fi * 0.14) + fi * 1.9) * (0.16 + 0.08 * bass) +
      sin(p.x * (4.2 + fi * 0.9) - t * (0.85 + fi * 0.12)) * (0.055 + 0.05 * mid) +
      (b_cur - 0.35) * 0.18 * wp.intensity;
    let y0 = -0.34 + fi * 0.11 + sway;
    let dy = p.y - y0;

    let height = 0.38 + 0.34 * b_cur + 0.18 * bass + 0.16 * pulse;
    let vert = smoothstep(-0.04, 0.025, dy) * exp(-max(dy, 0.0) / max(height, 0.1));
    let bottom_rim = exp(-abs(dy) * 55.0) * (0.7 + 0.8 * b_cur + 0.5 * pulse);

    let ray_x = p.x * (14.0 + fi * 5.0) + sin(t * 0.9 + fi) * 3.0;
    let rays = 0.48 + 0.52 * sin(ray_x + vnoise2(vec2f(ray_x * 0.5, t * 0.6 + fi)) * 5.0);
    let shimmer = pow(max(rays, 0.0), 1.6) * (0.65 + 0.75 * treb);

    // The curtains flare in turn, one per beat.
    let flare = 0.85 + 2.2 * beat_turn(fi, 5.0) * beat_flash(3.0);

    let c_bot = pal(wp.palette, wp.hueOffset + fnorm * 0.32 + p.x * 0.12);
    let c_top = pal(wp.palette, wp.hueOffset + fnorm * 0.32 + 0.38 + dy * 0.45);
    let c_cur = mix(c_bot, c_top, clamp(dy * 1.9, 0.0, 1.0));

    col += c_cur * (vert * shimmer * (0.55 + 0.75 * b_cur + 0.35 * pulse) + bottom_rim * 0.55) * 0.52 * flare;
  }

  return col;
}
`,

  // 7: Fractal Bloom
  /* wgsl */ `
fn eval_world(p_in: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  let zoom = 1.28 - 0.16 * bass - 0.10 * pulse + 0.12 * sin(t * 0.25);
  var z = rot2(p_in * zoom, t * 0.16);

  var c: vec2f;
  if (wp.variant < 0.25) {
    c = vec2f(-0.745 + 0.045 * cos(t * 0.45), 0.125 + 0.045 * sin(t * 0.38));
  } else if (wp.variant < 0.5) {
    c = vec2f(-0.4 + 0.06 * sin(t * 0.4), 0.59 + 0.04 * cos(t * 0.5));
  } else if (wp.variant < 0.75) {
    c = vec2f(0.285 + 0.04 * cos(t * 0.5), 0.015 + 0.05 * sin(t * 0.42));
  } else {
    c = vec2f(-0.8 + 0.05 * sin(t * 0.35), 0.156 + 0.04 * cos(t * 0.48));
  }
  c += vec2f(bass * 0.035 - 0.015, mid * 0.035 - 0.015) * wp.intensity;

  var trap_ring = 1e5;
  var trap_cross = 1e5;
  var trap_pt = 1e5;
  var esc = 0.0;

  for (var i = 0; i < 36; i++) {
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

  let fil_ring = exp(-trap_ring * (19.0 - 4.0 * bass)) * (0.75 + 0.75 * bass + 0.55 * pulse);
  let fil_cross = exp(-trap_cross * (24.0 - 4.0 * treb)) * (0.45 + 0.75 * treb);
  let jewel = exp(-trap_pt * 8.5) * (0.35 + 0.75 * mid);

  let b_esc = band_fold(esc * 0.06);
  let edge_glow = select(0.0, smoothstep(5.0, 26.0, esc) * (0.4 + 0.85 * b_esc), esc > 0.0);

  // Light flows out through the fractal's contours, a band per beat.
  let flow = beat_line(esc * 0.12 + u.beat.y, 9.0) * (0.4 + 1.6 * u.slow.z);

  let c1 = pal(wp.palette, wp.hueOffset + trap_pt * 0.55 + esc * 0.045);
  let c2 = pal(wp.palette, wp.hueOffset + 0.42 + trap_ring * 1.1);
  let c3 = pal(wp.palette, wp.hueOffset + 0.78 + b_esc * 0.35);

  let col = c1 * fil_ring * 0.8 + c2 * fil_cross * 0.65 + c3 * jewel * 0.65 + c1 * edge_glow * (0.4 + 0.8 * flow);
  return col * smoothstep(1.65, 0.55, length(p_in));
}
`,

  // 8: Plasma Storm
  /* wgsl */ `
fn lightning_bolt(p: vec2f, a: vec2f, b: vec2f, seed: f32, amp: f32, time: f32) -> f32 {
  let ba = b - a;
  let len = max(length(ba), 1e-4);
  let dir = ba / len;
  let perp = vec2f(-dir.y, dir.x);
  let proj = dot(p - a, dir) / len;
  if (proj < -0.05 || proj > 1.05) { return 0.0; }
  let tc = clamp(proj, 0.0, 1.0);
  let env = sin(tc * PI);

  let w_disp = wave_at_f(tc) * 0.14;
  let jitter =
    sin(tc * 19.0 + time * 18.0 + seed * 11.0) * 0.045 +
    sin(tc * 47.0 - time * 29.0 + seed * 23.0) * 0.022 +
    (vnoise2(vec2f(tc * 14.0 + seed * 7.0, time * 14.0)) - 0.5) * 0.11;
  let offset = (w_disp + jitter) * amp * env;
  let dist_perp = abs(dot(p - a, perp) - offset);
  let end_fade = smoothstep(-0.04, 0.04, proj) * smoothstep(1.04, 0.96, proj);
  return (exp(-dist_perp * 150.0) * 1.15 + exp(-dist_perp * 26.0) * 0.42) * end_fade;
}

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let time = u.res_time.z;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  var nodes: array<vec2f, 5>;
  for (var i = 0; i < 5; i++) {
    let fi = f32(i);
    let ang = fi * TAU / 5.0 + t * (0.38 + 0.08 * fi) * select(-1.0, 1.0, (i & 1) == 0);
    let rad = 0.50 + 0.16 * sin(t * (0.55 + fi * 0.17) + fi * 2.1) + 0.14 * band_at(fi * 0.2);
    nodes[i] = vec2f(cos(ang) * 1.42, sin(ang) * 0.82) * rad;
  }

  var col = vec3f(0.0);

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

  let amp = (0.75 + 0.75 * bass + 0.65 * pulse) * wp.intensity;
  for (var i = 0; i < 5; i++) {
    let next_i = (i + 1) % 5;
    let opp_i = (i + 2) % 5;
    let b_arc = band_at(f32(i) * 0.22);
    let bolt1 = lightning_bolt(p, nodes[i], nodes[next_i], f32(i) + 1.0, amp, time);
    let bolt2 = lightning_bolt(p, nodes[i], nodes[opp_i], f32(i) + 9.3, amp * 0.85, time) * (0.45 + 0.9 * b_arc + 0.6 * pulse);
    // Each beat strikes one of the arcs across the middle.
    let strike = beat_turn(f32(i), 5.0) * beat_flash(4.0);
    let c_arc = pal(wp.palette, wp.hueOffset + f32(i) * 0.18 + treb * 0.2);
    col += (c_arc * 1.1 + vec3f(0.45, 0.5, 0.65)) * (bolt1 * (0.65 + 0.75 * b_arc) + bolt2 * (0.6 + 1.5 * strike));
  }

  for (var i = 0; i < 5; i++) {
    let b_i = band_at(f32(i) * 0.22);
    let d = length(p - nodes[i]);
    let orb = exp(-d * 34.0) * 1.3 + exp(-d * 10.0) * (0.45 + 0.7 * b_i + 0.55 * pulse);
    col += (pal(wp.palette, wp.hueOffset + f32(i) * 0.2) + vec3f(0.35)) * orb;
  }

  return col;
}
`,

  // 9: Constellation
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let time = u.res_time.z;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

  // A ring leaves the centre on each beat and lights the stars it passes.
  let wave_f = fract(u.beat.y);
  let wave_r = wave_f * 1.3;
  let wave_lit = (1.0 - wave_f) * u.slow.z;

  // Each star's place, and its depth and band level, packed as half floats: two arrays of 16
  // words rather than 64 floats, which an integrated GPU would otherwise spill out of registers.
  var pos: array<u32, 16>;
  var lum: array<u32, 16>;
  var dist: array<f32, 16>;
  var col = vec3f(0.0);
  let pl = pal_of(wp.palette);

  // The whole sky's two rotations, worked out once rather than once per star.
  let cy = cos(time * 0.18);
  let sy = sin(time * 0.18);
  let ax = sin(time * 0.13) * 0.45;
  let cx = cos(ax);
  let sx = sin(ax);
  // Only the lines and stars near this pixel light it; the rest are skipped before their glow
  // and colour are worked out (beyond these distances they add less than 1/500). A line joins
  // stars under 0.58 apart and lights pixels within 0.12 of it, so both its stars are within
  // 0.7 of any pixel it lights, and their two distances add up to under 0.58 + 2 * 0.12: those
  // stars are marked here, and only their pairs that pass that sum are tried.
  var near = 0u;
  for (var i = 0; i < 16; i++) {
    let fi = f32(i);
    let h0 = hash11(fi * 3.17 + 0.5);
    let h1 = hash11(fi * 5.71 + 1.9);
    let bv = band_at(fi / 15.0);

    let a1 = fi * TAU / 16.0 + t * (0.28 + 0.18 * h0);
    let a2 = (h1 - 0.5) * PI * 0.9 + sin(t * 0.35 + fi) * 0.45;
    let rad = 0.52 + 0.42 * h0 + 0.24 * bv * wp.intensity + 0.1 * pulse;
    var q = vec3f(cos(a1) * cos(a2) * rad * 1.25, sin(a2) * rad * 0.85, sin(a1) * cos(a2) * rad);
    q = vec3f(q.x * cy - q.z * sy, q.y, q.x * sy + q.z * cy);
    q = vec3f(q.x, q.y * cx - q.z * sx, q.y * sx + q.z * cx);
    let persp = 1.55 / (2.4 - q.z);
    let pt = q.xy * persp;
    let depth = smoothstep(-1.0, 0.9, q.z) * 0.75 + 0.35;
    pos[i] = pack2x16float(pt);
    lum[i] = pack2x16float(vec2f(depth, bv));

    let dp = p - pt;
    let d = length(dp);
    dist[i] = d;
    if (d < 0.7) { near |= 1u << u32(i); }
    let adx = abs(dp.x);
    let ady = abs(dp.y);
    if (d < 0.35 || (min(adx, ady) < 0.04 && max(adx, ady) < 0.4)) {
      let core = exp(-d * 65.0) * 1.35 + exp(-d * 18.0) * (0.4 + 0.75 * bv + 0.5 * pulse + 1.6 * wave_lit * exp(-abs(length(pt) - wave_r) * 9.0));
      let spike = (exp(-adx * 160.0) * exp(-ady * 18.0) + exp(-ady * 160.0) * exp(-adx * 18.0)) * (0.3 + 0.7 * treb);
      let c_star = pal_at(pl, wp.hueOffset + fi * 0.07);
      col += (c_star + vec3f(0.4)) * (core + spike) * depth;
    }
  }

  var rest = near;
  while (rest != 0u) {
    let i = countTrailingZeros(rest);
    rest &= rest - 1u;
    let pi = unpack2x16float(pos[i]);
    let li = unpack2x16float(lum[i]);
    let di = dist[i];
    var others = rest;
    while (others != 0u) {
      let j = countTrailingZeros(others);
      others &= others - 1u;
      if (di + dist[j] > 0.82) { continue; }
      let pj = unpack2x16float(pos[j]);
      let sep = length(pi - pj);
      if (sep < 0.58) {
        let d = sd_seg(p, pi, pj);
        if (d < 0.12) {
          let lj = unpack2x16float(lum[j]);
          let fade = smoothstep(0.58, 0.12, sep);
          let energy = 0.35 + 0.85 * (li.y + lj.y) * 0.5 + 0.5 * pulse;
          let line = exp(-d * 185.0) * 1.1 + exp(-d * 38.0) * 0.22;
          let c_line = pal_at(pl, wp.hueOffset + f32(i + j) * 0.045);
          col += c_line * line * fade * energy * min(li.x, lj.x);
        }
      }
    }
  }

  let r = length(p);
  let ring1 = exp(-abs(r - (0.48 + 0.06 * bass)) * 120.0) * (0.22 + 0.45 * mid);
  let ring2 = exp(-abs(r - (0.78 + 0.08 * pulse)) * 120.0) * (0.15 + 0.35 * treb);
  let ring3 = exp(-abs(r - wave_r) * 60.0) * 0.45 * wave_lit;
  col += pal(wp.palette, wp.hueOffset + 0.35) * (ring1 + ring2 + ring3);

  return col;
}
`,

  // 10: Liquid Chrome
  /* wgsl */ `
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

fn chrome_height(p_in: vec2f, t: f32, bass: f32, treb: f32, pulse: f32, variant: f32) -> f32 {
  let scale = 1.35 + variant * 0.85;
  let p = p_in * scale;
  let q = vec2f(
    fbm2_3(p + vec2f(t * 0.28, -t * 0.22)),
    fbm2_3(p + vec2f(-t * 0.24 + 5.2, t * 0.31 + 1.3))
  );
  let h = fbm2_3(p + 2.5 * q + vec2f(t * 0.14, -t * 0.18));

  let rad = length(p_in);
  // A ripple's crest leaves the centre on each beat.
  let ripple = cos(rad * 16.0 - fract(u.beat.y) * TAU) * exp(-rad * 1.4) * (0.09 + 0.17 * bass + 0.15 * pulse);
  let cap = sin(dot(p_in, vec2f(12.0, -9.0)) + t * 2.5) * 0.025 * treb;
  return h + ripple + cap;
}

fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let mid = u.audio.y;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;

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

  let b_surf = band_at(clamp(h0 * 1.25 - 0.15, 0.0, 1.0));
  let irid = pal(wp.palette, wp.hueOffset + h0 * 1.45 + fres * 0.85 + dot(n.xy, vec2f(0.4, -0.3)));
  let crest = smoothstep(0.44, 0.82, h0);

  let body = irid * (fres * (0.85 + 0.85 * b_surf) + crest * (0.28 + 0.45 * mid));
  let glints = (irid + vec3f(0.55)) * spec1 + (pal(wp.palette, wp.hueOffset + 0.5) + vec3f(0.45)) * spec2;
  return (body + glints) * smoothstep(1.65, 0.75, length(p));
}
`,

  // 11: MilkDrop Hyper-Warp
  /* wgsl */ `
fn eval_world(p: vec2f, wp: WorldParams) -> vec3f {
  let t = u.clocks.x * wp.speed;
  let bass = u.audio.x;
  let treb = u.audio.w;
  let pulse = u.dynamics.z;
  let r = length(p);
  let ang = atan2(p.y, p.x);

  let n = max(wp.symmetry, 6.0);
  let sec = TAU / n;
  // The polygon turns half a sector per beat, landing on it.
  let fa = abs(fmod1(ang + PI + beat_notch() * sec * 0.5, sec) - 0.5 * sec);
  let b = band_at(fa / (0.5 * sec));

  let poly_r = (0.28 + 0.16 * bass + 0.12 * pulse) / max(cos(fa), 0.6);
  let rim = exp(-abs(r - poly_r) * 110.0) * (0.35 + 0.85 * pulse + 0.45 * b);
  let spark = exp(-abs(r - (0.52 + 0.12 * treb)) * 130.0) * smoothstep(0.6, 0.95, sin(ang * n + t * 2.0)) * (0.25 + 0.65 * treb);
  return pal(wp.palette, wp.hueOffset + u.clocks.z * 0.4 + r * 0.5) * (rim + spark);
}
`,
];
