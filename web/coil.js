// Coil design -> the coil_profile_t struct the firmware receives. Pure functions, used by the page and by the tests.
// The S-curve generator is passed in (it is the simulator's: sim/web/scurve.js).

export const awgDiameterMm = (awg) => 0.127 * 92 ** ((36 - awg) / 39);
/** Approximate single-build enamelled diameter. Override it in the UI if your wire's datasheet differs. */
export const insulatedDiameterMm = (awg) => { const d = awgDiameterMm(awg); return d + 0.05 * d ** 0.7; };

export const DEFAULT_DESIGN = {
  shape: 'circle', radiusMm: 12, sides: 4, insetMm: 12, filletMm: 3,
  trapInnerMm: 15, trapOuterMm: 25, trapHeightMm: 20,      // trapezoid: edge nearest the motor axis, the far edge, and the distance between them
  rectLengthMm: 20, rectHeightMm: 14,                      // rounded rectangle: along the shaft, and across
  awg: 26, insulatedMm: null, lengthMm: 30, layers: 3, offsetMm: 10,
  velocityMmS: 150, spindleDir: 1, offsetSps: 3000,
  jerk: 20000, accMax: 2000, acc0: 200,          // wire surface speed limits at layer 1
};

/** Bobbin outline pushed out by h mm, as [u, v] points evenly spaced by arc length. Rounded polygons offset exactly. */
export function outline(d, h, count = 240) {
  if (CONVEX.includes(d.shape)) return convexOutline(d, h, count);
  if (d.shape === 'circle') { const r = d.radiusMm + h; return Array.from({ length: count }, (_, i) => { const a = 2 * Math.PI * i / count; return [r * Math.cos(a), r * Math.sin(a)]; }); }
  const n = d.sides, f = d.filletMm, a = d.insetMm, half = Math.PI / n, rc = (a - f) / Math.cos(half), rad = f + h;
  const flat = 2 * (a - f) * Math.tan(half), arc = rad * 2 * half, side = arc + flat, total = n * side;
  return Array.from({ length: count }, (_, i) => {
    const s = total * i / count, k = Math.floor(s / side), t = s - k * side, c = 2 * Math.PI * k / n + half, cx = rc * Math.cos(c), cy = rc * Math.sin(c);
    if (t <= arc) { const g = c - half + (rad ? t / rad : 0); return [cx + rad * Math.cos(g), cy + rad * Math.sin(g)]; }
    const g = c + half, x0 = cx + rad * Math.cos(g), y0 = cy + rad * Math.sin(g);      // flat after this corner
    return [x0 - (t - arc) * Math.sin(g), y0 + (t - arc) * Math.cos(g)];
  });
}
// ---------------------------------------------------------------- trapezoid and rounded rectangle
// Both are convex shapes with rounded corners, in the bobbin's (u, v) plane with the rod axis at the origin. The groove side is +u.
// trapezoid: the edge nearest the motor axis (trapInnerMm wide) is at the bottom, the far edge (trapOuterMm) at u = trapHeightMm;
// the rod sits where a circle touches all four sides as far from them as it can. Rounded rectangle: rectHeightMm along u, rectLengthMm along v.
export const CONVEX = ['trapezoid', 'rect'];
/** Sharp corners, counter-clockwise, rod axis at the origin. */
function sharpCorners(d) {
  if (d.shape === 'rect') { const u = d.rectHeightMm / 2, v = d.rectLengthMm / 2; return [[-u, -v], [u, -v], [u, v], [-u, v]]; }
  const wi = d.trapInnerMm / 2, wo = d.trapOuterMm / 2, H = d.trapHeightMm, slope = (wo - wi) / H, cosPhi = 1 / Math.hypot(1, slope);
  let best = 0, at = H / 2;                                          // the centre of the largest circle inside, found by scanning
  for (let i = 1; i < 400; i++) { const u = H * i / 400, room = Math.min(u, H - u, (wi + slope * u) * cosPhi); if (room > best) { best = room; at = u; } }
  return [[-at, -wi], [H - at, -wo], [H - at, wo], [-at, wi]];
}
/** Room around the rod axis: the radius of the largest circle about the origin that fits inside the sharp shape. */
export function clearanceMm(d) {
  const c = sharpCorners(d);
  return Math.min(...c.map((a, i) => { const b = c[(i + 1) % c.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]); return (a[0] * b[1] - a[1] * b[0]) / len; }));
}
/** The corners of the rounded shape: p is the centre of each rounding arc (corners pulled in by the fillet), n0 and n1 the outward
 *  normals of the edges either side. Null if the fillet is too big for the shape. */
export function roundedConvex(d) {
  const c = sharpCorners(d), f = d.filletMm, n = c.length;
  const norm = c.map((a, i) => { const b = c[(i + 1) % n], len = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[1] - a[1]) / len, -(b[0] - a[0]) / len]; });
  const off = c.map((a, i) => norm[i][0] * a[0] + norm[i][1] * a[1] - f);             // edge i moved in by f: n . p = off[i]
  const corners = c.map((_, i) => {
    const a = norm[(i + n - 1) % n], b = norm[i], det = a[0] * b[1] - a[1] * b[0], oa = off[(i + n - 1) % n], ob = off[i];
    return { p: [(oa * b[1] - ob * a[1]) / det, (a[0] * ob - b[0] * oa) / det], n0: a, n1: b };
  });
  const ok = corners.every((k, i) => { const q = corners[(i + 1) % n].p, e = [c[(i + 1) % n][0] - c[i][0], c[(i + 1) % n][1] - c[i][1]]; return (q[0] - k.p[0]) * e[0] + (q[1] - k.p[1]) * e[1] > 0; });
  return { corners, ok };
}
/** Arcs of the outline pushed out by h: [{ p0, mid, p1 }] one per corner, in order, joined by straight lines (CAD and drawing). */
export function cornerArcs(d, h = 0) {
  const { corners } = roundedConvex(d), r = d.filletMm + h;
  return corners.map(({ p, n0, n1 }) => {
    const a0 = Math.atan2(n0[1], n0[0]); let sweep = Math.atan2(n1[1], n1[0]) - a0; if (sweep < 0) sweep += 2 * Math.PI;
    const at = (a) => [p[0] + r * Math.cos(a), p[1] + r * Math.sin(a)];
    return { p0: at(a0), mid: at(a0 + sweep / 2), p1: at(a0 + sweep), sweep, r };
  });
}
function convexOutline(d, h, count) {
  const arcs = cornerArcs(d, h), n = arcs.length, parts = [];
  arcs.forEach((a, i) => { parts.push({ arc: true, a, len: a.r * a.sweep }); const b = arcs[(i + 1) % n]; parts.push({ arc: false, from: a.p1, to: b.p0, len: Math.hypot(b.p0[0] - a.p1[0], b.p0[1] - a.p1[1]) }); });
  const total = parts.reduce((t, q) => t + q.len, 0);
  return Array.from({ length: count }, (_, i) => {
    let s = total * i / count, q = 0;
    while (s > parts[q].len && q < parts.length - 1) s -= parts[q++].len;
    const part = parts[q], t = part.len ? s / part.len : 0;
    if (!part.arc) return [part.from[0] + (part.to[0] - part.from[0]) * t, part.from[1] + (part.to[1] - part.from[1]) * t];
    const { p, } = roundedConvex(d).corners[Math.floor(q / 2)], a = part.a, a0 = Math.atan2(a.p0[1] - p[1], a.p0[0] - p[0]);
    return [p[0] + a.r * Math.cos(a0 + a.sweep * t), p[1] + a.r * Math.sin(a0 + a.sweep * t)];
  });
}

/** Bobbin perimeter in mm. Offsetting a convex outline by h adds exactly 2*pi*h, so perimeter / 2 pi is the effective radius. */
export const perimeterMm = (d) => CONVEX.includes(d.shape) ? roundedConvex(d).corners.reduce((t, c, i, a) => t + Math.hypot(a[(i + 1) % a.length].p[0] - c.p[0], a[(i + 1) % a.length].p[1] - c.p[1]), 2 * Math.PI * d.filletMm)
  : d.shape === 'circle' ? 2 * Math.PI * d.radiusMm
  : 2 * d.sides * (d.insetMm - d.filletMm) * Math.tan(Math.PI / d.sides) + 2 * Math.PI * d.filletMm;
export const cornerRadiusMm = (d) => CONVEX.includes(d.shape) ? Math.max(...roundedConvex(d).corners.map((c) => Math.hypot(...c.p))) + d.filletMm : d.shape === 'circle' ? d.radiusMm : (d.insetMm - d.filletMm) / Math.cos(Math.PI / d.sides) + d.filletMm;

// ---------------------------------------------------------------- printed bobbin: sizes (the solids are made in bobbin.js)
export const FLANGE = 1.5, CLAMP = 8, END = FLANGE + CLAMP;       // each end of a bobbin reaches END mm past the winding
export const MIN_SPACER_MM = 2, PEG_R = 1.5, PEG_LEN = 2.5;
export const MIN_BRIDGE_MM = 2.5;                                  // plastic left between bore and wire groove: it joins the two bolt sides
/** From the simulator's model: the rod shows 192.5 mm between the coupler and the far collar, the home feed position is 28.3 mm past the
 *  coupler, the far limit switch allows 132.8 mm of travel, and a 33 mm radius clears the bench. */
export const ROD_LENGTH_MM = 192.5, HOME_FROM_COUPLER_MM = 28.3, REACH_MM = 132.8, MAX_RADIUS_MM = 33;
/** Furthest a bobbin may reach, measured from the home feed position (1 mm short of the far collar). */
export const rodEndMm = (rodLengthMm, railStartMm = RAIL_START_MM) => rodLengthMm - homeFromCouplerMm(railStartMm) - 1;
/** The linear rail (model values). Moving it moves the limit switches, so home and every winding shift along the spindle by as much. */
export const RAIL_START_MM = 73.1, RAIL_LENGTH_MM = 250, EXTRUSION_MM = 400;
export const homeFromCouplerMm = (railStartMm) => HOME_FROM_COUPLER_MM + railStartMm - RAIL_START_MM;
/** Longest reach a rail allows: at the far switch the carriage block is still on it. */
export const maxReachMm = (railLengthMm) => Math.round((railLengthMm - 97.4) * 10) / 10;
const BOLT_LENGTHS = [12, 14, 16, 18, 20, 25, 30, 35, 40];

/** design + rod diameter + insulated wire diameter -> the dimensions of one printed bobbin (mm). */
export function bobbinSpec(d, rodMm, wireMm) {
  const ri = rodMm / 2 + 0.1;                                      // bore
  const seat = ri + 3.9, boltZ = ri + 3.4;                         // flats for bolt head and nut; bolt centre from the rod axis
  const step = boltZ - 2.85;                                       // side wall of the flat: it stops the nut turning
  const bare = d.shape === 'circle' && d.radiusMm < rodMm / 2 + 0.05;      // no barrel: wound straight onto the rod
  const coilOuter = cornerRadiusMm(d) + d.layers * wireMm;
  const minR = Math.ceil((Math.hypot(boltZ + 2.75, seat) - 0.01) * 2) / 2;
  const outer = Math.max(minR, Math.ceil((coilOuter + 2) * 2) / 2);        // flange and clamp radius
  const barrelTop = d.shape === 'circle' ? d.radiusMm : CONVEX.includes(d.shape) ? Math.max(...sharpCorners(d).map((c) => c[0])) : d.insetMm;
  const grooveHalf = Math.max(0.9, wireMm / 2 + 0.25);
  return { rodMm, ri, seat, boltZ, step, bare, outer, lengthMm: d.lengthMm,
    shape: d.shape, radiusMm: d.radiusMm, sides: d.sides, insetMm: d.insetMm, filletMm: d.filletMm,
    trapInnerMm: d.trapInnerMm, trapOuterMm: d.trapOuterMm, trapHeightMm: d.trapHeightMm, rectLengthMm: d.rectLengthMm, rectHeightMm: d.rectHeightMm,
    grooveFloor: Math.max(barrelTop, ri + MIN_BRIDGE_MM), grooveHalf, grooveFlare: Math.min(grooveHalf + 1.7, step - 0.2),
    boltMm: BOLT_LENGTHS.find((l) => l >= 2 * seat + 2) ?? Math.ceil(2 * seat + 2),
    swing: Math.max(outer, Math.hypot(boltZ + 2.75, seat + 3)) };          // largest radius that turns, bolt heads included
}

/** The printed parts of a whole stack, in the order they sit on the rod from the motor end. */
export function partList(specs, spacerMm, leadMm = 0) {
  const parts = [];
  const add = (name, part) => parts.push({ file: `${String(parts.length + 1).padStart(2, '0')}_${name}.step`, ...part });
  const first = specs[0];
  if (first && leadMm >= MIN_SPACER_MM) {                          // from the spindle coupler to the first bobbin: flat against the coupler, peg into the bobbin
    add('spacer-coupler-1', { kind: 'spacer', index: -1, lead: true, spec: { ri: first.ri, outer: first.outer, lengthMm: leadMm, seat: first.seat, grooveFloor: Math.min(first.grooveFloor, first.outer - 1), grooveHalf: first.grooveHalf, grooveFlare: first.grooveFlare, noLeftPeg: true } });
  }
  specs.forEach((spec, i) => {
    for (const side of ['left', 'right']) for (const half of ['top', 'bottom']) add(`bobbin-${i + 1}_${side}_${half}`, { kind: 'half', index: i, side, half, spec });
    const next = specs[i + 1];
    if (next) {
      const outer = Math.min(spec.outer, next.outer);
      add(`spacer-${i + 1}-${i + 2}`, { kind: 'spacer', index: i, spec: { ri: spec.ri, outer, lengthMm: spacerMm, seat: spec.seat,
        grooveFloor: Math.min(spec.grooveFloor, next.grooveFloor, outer - 1), grooveHalf: Math.max(spec.grooveHalf, next.grooveHalf), grooveFlare: Math.max(spec.grooveFlare, next.grooveFlare) } });
    }
  });
  return parts;
}

/** The wound coils as solids, one per bobbin from the motor end: the outer shape of the last layer, hollow where the barrel goes.
 *  In the frame of the bobbin's own parts, so each drops onto its bobbin in CAD. */
export function coilList(bobbins) {
  return bobbins.map((b, i) => ({ file: `${String(i + 1).padStart(2, '0')}_coil-${i + 1}.step`, kind: 'coil', index: i,
    spec: { ...b.spec, buildMm: b.coil.layer_count * b.coil.wire_diameter_um / 1000, widthMm: b.stats.travelMm } }));
}

/** machine: {timer_hz, mp_max, steps_per_rev, carriage_steps_per_mm, homed_steps?}. -> {errors, warnings, coil, stats} */
export function buildCoil(design, machine, sCurveSteps, rodMm = 8) {
  const d = { ...DEFAULT_DESIGN, ...design }, errors = [], warnings = [];
  const need = (ok, msg) => { if (!(ok)) errors.push(msg); };
  const half = rodMm / 2, wall = `${rodMm} mm rod`;
  if (d.shape === 'circle') need((Math.abs(d.radiusMm - half) < 0.05 || d.radiusMm >= half + 1) && d.radiusMm <= 100,
    `radius must be ${half} mm (no barrel: wound on the ${wall}) or ${half + 1} to 100 mm (a 1 mm wall)`);
  else if (CONVEX.includes(d.shape)) {
    const dims = d.shape === 'rect' ? ['rectLengthMm', 'rectHeightMm'] : ['trapInnerMm', 'trapOuterMm', 'trapHeightMm'];
    need(dims.every((k) => d[k] > 0 && d[k] <= 200), `${d.shape === 'rect' ? 'length and height' : 'both widths and the height'} must be above 0 and at most 200 mm`);
    need(d.filletMm >= 0, 'corner radius must be 0 or more');
    if (!errors.length) {
      need(clearanceMm(d) >= half + 1 - 1e-9, `the ${rodMm} mm rod needs a 1 mm wall: the shape must fit a circle of ${(2 * half + 2).toFixed(0)} mm, it fits ${(2 * clearanceMm(d)).toFixed(1)} mm`);
      need(roundedConvex(d).ok, 'corner radius is too big for the shape');
    }
  } else {
    need(d.shape === 'polygon', 'unknown shape');
    need(Number.isInteger(d.sides) && d.sides >= 3 && d.sides <= 24, 'side count must be 3 to 24');
    need(d.insetMm >= half + 1 && d.insetMm <= 100, `inset radius must be ${half + 1} to 100 mm (a 1 mm wall around the ${wall})`);
    need(d.filletMm >= 0 && d.filletMm <= d.insetMm, 'corner fillet must be between 0 and the inset radius');
  }
  need(Number.isInteger(d.awg) && d.awg >= 10 && d.awg <= 44, 'AWG must be a whole number from 10 to 44');
  need(d.lengthMm >= 2 && d.lengthMm <= 200, 'coil length must be 2 to 200 mm');
  need(Number.isInteger(d.layers) && d.layers >= 1 && d.layers <= 512, 'layer count must be 1 to 512');
  need(d.offsetMm > 0, 'start offset must be above 0 (the carriage rests on the near switch at home)');
  need(d.velocityMmS > 0 && d.jerk > 0 && d.accMax > 0 && d.acc0 >= 0, 'wire speed, jerk and acceleration must be above 0');
  if (errors.length) return { errors, warnings };
  const bare = awgDiameterMm(d.awg), wireMm = d.insulatedMm || insulatedDiameterMm(d.awg);
  need(wireMm >= bare && wireMm <= 5, `insulated diameter must be at least the bare ${bare.toFixed(3)} mm`);
  const wireUm = Math.round(wireMm * 1000), turns = Math.floor(d.lengthMm * 1000 / wireUm);
  need(turns >= 1, 'coil length is shorter than one wire diameter');
  if (errors.length) return { errors, warnings };

  const spr = machine.steps_per_rev, spmm = machine.carriage_steps_per_mm, hz = machine.timer_hz;
  const radiusUm = Math.round(perimeterMm(d) / (2 * Math.PI) * 1000), velUm = Math.round(d.velocityMmS * 1000);
  const rEff = (layer) => (radiusUm + wireUm * (layer + 0.5)) / 1000;                 // same formula as the firmware
  const stepsPerSec = (layer) => velUm / 1000 / rEff(layer) * spr / (2 * Math.PI);
  const total = turns * d.layers * spr, r0 = rEff(0), k = spr / (2 * Math.PI) / r0;
  const lim = { jerk: d.jerk * k, accMax: d.accMax * k, acc0: d.acc0 * k, hz, maxLen: machine.mp_max };
  const up = sCurveSteps({ steps: total, vel: stepsPerSec(0), ...lim }), down = sCurveSteps({ steps: total, vel: stepsPerSec(d.layers - 1), ...lim });
  for (const r of [up, down]) if (r.error) errors.push(r.error);
  if (!errors.length) need(!up.reduced && !down.reduced && up.accel.length + down.decel.length <= total, 'the coil is too short to reach the wire speed: lower the speed or raise jerk / acceleration');
  const offsetSteps = Math.round(d.offsetMm * spmm), travelMm = turns * wireUm / 1000, travelSteps = Math.round(turns * wireUm * spmm / 1000);
  const limit = machine.homed_steps ?? Math.round(132.8 * spmm);
  need(offsetSteps + travelSteps <= limit, `the carriage cannot reach: start offset + winding width = ${((offsetSteps + travelSteps) / spmm).toFixed(1)} mm, available ${(limit / spmm).toFixed(1)} mm`);
  if (errors.length) return { errors: [...new Set(errors)], warnings };

  const coil = { timer_hz: hz, spindle_dir: d.spindleDir ? 1 : 0, accel: up.accel, decel: down.decel, velocity_um_s: velUm, radius_um: radiusUm, wire_diameter_um: wireUm,
    layer_count: d.layers, turns_per_layer: turns, steps_per_rev: spr, carriage_steps_per_mm: spmm, start_offset_steps: offsetSteps, offset_sps: Math.round(d.offsetSps) };
  let seconds = 0, lengthM = 0;
  for (let l = 0; l < d.layers; l++) { seconds += turns * spr / stepsPerSec(l); lengthM += turns * 2 * Math.PI * rEff(l) / 1000; }
  const outerMm = cornerRadiusMm(d) + d.layers * wireMm;
  if (Math.max(up.accel.length, down.decel.length) > turns * spr) warnings.push('a ramp is longer than one layer');
  if (d.shape !== 'circle' && cornerRadiusMm(d) / perimeterMm(d) * 2 * Math.PI > 1.15) warnings.push('wire speed still varies within each turn on this shape (it is corrected once per layer)');
  return { errors, warnings, coil, stats: { bareMm: bare, wireMm, turnsPerLayer: turns, totalTurns: turns * d.layers, travelMm, outerMm, lengthM, seconds,
    rpmFirst: stepsPerSec(0) / spr * 60, rpmLast: stepsPerSec(d.layers - 1) / spr * 60, accelSteps: up.accel.length, decelSteps: down.decel.length, effectiveRadiusMm: radiusUm / 1000 } };
}

export const DEFAULT_JOB = { offsetMm: 10, spacerMm: 6, rodMm: 8, rodLengthMm: ROD_LENGTH_MM, reachMm: REACH_MM, railStartMm: RAIL_START_MM, railLengthMm: RAIL_LENGTH_MM, maxRadiusMm: MAX_RADIUS_MM, runMode: 'all', moveMmS: 10, moveJerk: 2000, moveAccMax: 100, moveAcc0: 10 };
export const MAX_BOBBINS = 20;

/** Winding length of a design as laid down: whole turns only. */
const travelMm = (d) => { const wire = Math.round((d.insulatedMm || insulatedDiameterMm(d.awg)) * 1000); return Math.floor(d.lengthMm * 1000 / wire) * wire / 1000; };
/** Where the next winding would start, in mm from home. */
const nextStart = (bobbins, j) => bobbins.reduce((x, b) => x + ({ ...DEFAULT_DESIGN, ...b }).lengthMm + 2 * END + j.spacerMm, j.offsetMm);
/** How many more copies of `design` fit after `bobbins`: within the carriage's reach, on the rod and under MAX_BOBBINS. */
export function roomFor(bobbins, job, design) {
  const j = { ...DEFAULT_JOB, ...job }, d = { ...DEFAULT_DESIGN, ...design };
  let start = nextStart(bobbins, j), n = 0;
  while (bobbins.length + n < MAX_BOBBINS && start + travelMm(d) <= Math.min(j.reachMm, maxReachMm(j.railLengthMm)) + 1e-6 && start + d.lengthMm + END <= rodEndMm(j.rodLengthMm, j.railStartMm) + 1e-6) { n++; start += d.lengthMm + 2 * END + j.spacerMm; }
  return n;
}
/** The longest winding (whole mm, up to the default) a new bobbin can have after `bobbins`; 0 if not even the shortest fits. */
export function newLengthMm(bobbins, job) {
  for (let l = DEFAULT_DESIGN.lengthMm; l >= 2; l--) if (roomFor(bobbins, job, { lengthMm: l })) return l;
  return 0;
}

/** bobbins: designs (see DEFAULT_DESIGN); job: DEFAULT_JOB fields. The first coil approaches from home itself; every later one is
 *  preceded by a carriage move and has start_offset_steps 0.
 *  -> {errors, warnings, bobbins:[{coil, stats, startMm, warnings, errors}], steps:[{type:'wind', index, coil} | {type:'move', index, move}]} */
export function buildSequence(bobbins, job, machine, sCurveSteps) {
  const j = { ...DEFAULT_JOB, ...job }, errors = [], warnings = [], out = [], steps = [];
  if (!(bobbins.length >= 1 && bobbins.length <= MAX_BOBBINS)) errors.push(`1 to ${MAX_BOBBINS} bobbins`);
  if (!(j.offsetMm > 0)) errors.push('start offset must be above 0 (the carriage rests on the near switch at home)');
  if (!(j.rodMm >= 4 && j.rodMm <= 12)) errors.push('rod diameter must be 4 to 12 mm');
  if (!(j.maxRadiusMm > 0)) errors.push('maximum radius must be above 0');
  if (!(j.rodLengthMm >= 60 && j.rodLengthMm <= 600)) errors.push('rod length must be 60 to 600 mm');
  if (!(j.reachMm >= 50 && j.reachMm <= 400)) errors.push('carriage reach must be 50 to 400 mm');
  if (!(j.railStartMm >= 0 && j.railLengthMm >= 150 && j.railStartMm + j.railLengthMm <= EXTRUSION_MM)) errors.push(`the rail must be at least 150 mm long and lie on the ${EXTRUSION_MM} mm extrusion`);
  else if (j.reachMm > maxReachMm(j.railLengthMm)) errors.push(`carriage reach ${j.reachMm} mm would run the carriage off a ${j.railLengthMm} mm rail: at most ${maxReachMm(j.railLengthMm)} mm`);
  else if (j.offsetMm - END + homeFromCouplerMm(j.railStartMm) < 1) errors.push('the first bobbin would sit in the spindle coupler: increase the start offset or move the rail away from the motors');
  if (bobbins.length > 1 && !(j.spacerMm >= MIN_SPACER_MM && j.spacerMm <= 100)) errors.push(`the spacer length must be ${MIN_SPACER_MM} to 100 mm`);
  if (bobbins.length > 1 && !(j.moveMmS > 0 && j.moveJerk > 0 && j.moveAccMax > 0 && j.moveAcc0 >= 0)) errors.push('carriage move speed, jerk and acceleration must be above 0');
  if (errors.length) return { errors, warnings, bobbins: out, steps, parts: [], coils: [] };
  const spmm = machine.carriage_steps_per_mm, rodEnd = rodEndMm(j.rodLengthMm, j.railStartMm);
  machine = { ...machine, homed_steps: Math.round(j.reachMm * spmm) };   // the far switch is put where the reach says
  let startMm = j.offsetMm, pos = 0;                            // pos: carriage steps from home
  bobbins.forEach((design, index) => {
    const b = buildCoil({ ...design, offsetMm: startMm }, machine, sCurveSteps, j.rodMm), tag = bobbins.length > 1 ? `bobbin ${index + 1}: ` : '';
    errors.push(...b.errors.map((e) => tag + e)); warnings.push(...b.warnings.map((w) => tag + w));
    out.push({ ...b, startMm });
    if (!b.coil || errors.length) return;
    const spec = bobbinSpec({ ...DEFAULT_DESIGN, ...design }, j.rodMm, b.stats.wireMm), end = startMm + spec.lengthMm + END;
    out[index].spec = spec;
    if (spec.swing > j.maxRadiusMm) errors.push(`${tag}too big to turn: radius ${spec.swing.toFixed(1)} mm, the limit is ${j.maxRadiusMm} mm`);
    if (end > rodEnd) errors.push(`${tag}does not fit on the rod: it ends ${end.toFixed(1)} mm past home, the rod allows ${rodEnd.toFixed(1)} mm`);
    if (index < bobbins.length - 1 && b.coil.layer_count % 2 === 0) errors.push(`${tag}needs an odd number of layers, so the wire ends at the side facing the next bobbin`);
    const travel = Math.round(b.coil.turns_per_layer * b.coil.wire_diameter_um * spmm / 1000), start = b.coil.start_offset_steps;
    if (index > 0) {
      const m = sCurveSteps({ steps: start - pos, vel: j.moveMmS * spmm, jerk: j.moveJerk * spmm, accMax: j.moveAccMax * spmm, acc0: j.moveAcc0 * spmm, hz: machine.timer_hz, maxLen: machine.mp_max });
      if (m.error) { errors.push(tag + 'carriage move: ' + m.error); return; }
      steps.push({ type: 'move', index, move: { timer_hz: machine.timer_hz, dir: 1, accel: m.accel, cruise_period: m.cruisePeriod, cruise_steps: m.cruiseSteps, decel: m.decel } });
      b.coil.start_offset_steps = 0;
    }
    steps.push({ type: 'wind', index, coil: b.coil });
    pos = start + (b.coil.layer_count % 2 ? travel : 0);
    startMm += spec.lengthMm + 2 * END + j.spacerMm;
  });
  const specs = out.map((b) => b.spec);
  const built = !errors.length && specs.every(Boolean);
  return { errors, warnings, bobbins: out, steps: errors.length ? [] : steps, parts: built ? partList(specs, j.spacerMm, Math.round((homeFromCouplerMm(j.railStartMm) + j.offsetMm - END) * 1000) / 1000) : [], coils: built ? coilList(out) : [] };
}

/** All structs of a sequence as C initialisers, in the order they are sent. */
export function sequenceHeader(steps) {
  const arr = (a) => a.length ? a.join(', ') : '0';
  const body = (s) => {
    const c = s.coil || s.move, lines = [];
    for (const [k, v] of Object.entries(c)) Array.isArray(v) ? lines.push(`    .${k}_len = ${v.length}, .${k} = { ${arr(v)} },`) : lines.push(`    .${k} = ${v},`);
    return `static const ${s.coil ? 'coil_profile_t' : 'carriage_profile_t'} ${s.coil ? 'coil' : 'move_to_coil'}_${s.index + 1} = {\n${lines.join('\n')}\n};\n`;
  };
  return `/* generated by the coil winder app; types from motion_profile.h. Send in this order. */\n#pragma once\n#include "motion_profile.h"\n\n${steps.map(body).join('\n')}`;
}
