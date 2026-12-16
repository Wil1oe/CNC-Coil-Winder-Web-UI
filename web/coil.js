// Coil design -> the coil_profile_t struct the firmware receives. Pure functions, used by the page and by the tests.
// The S-curve generator is passed in (it is the simulator's: sim/web/scurve.js).

export const awgDiameterMm = (awg) => 0.127 * 92 ** ((36 - awg) / 39);
/** Approximate single-build enamelled diameter. Override it in the UI if your wire's datasheet differs. */
export const insulatedDiameterMm = (awg) => { const d = awgDiameterMm(awg); return d + 0.05 * d ** 0.7; };

export const DEFAULT_DESIGN = {
  shape: 'circle', radiusMm: 12, sides: 4, insetMm: 12, filletMm: 3,
  awg: 26, insulatedMm: null, lengthMm: 30, layers: 3, offsetMm: 10,
  velocityMmS: 150, spindleDir: 1, offsetSps: 3000,
  jerk: 20000, accMax: 2000, acc0: 200,          // wire surface speed limits at layer 1
};

/** Bobbin outline pushed out by h mm, as [u, v] points evenly spaced by arc length. Rounded polygons offset exactly. */
export function outline(d, h, count = 240) {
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
/** Bobbin perimeter in mm. Offsetting a convex outline by h adds exactly 2*pi*h, so perimeter / 2 pi is the effective radius. */
export const perimeterMm = (d) => d.shape === 'circle' ? 2 * Math.PI * d.radiusMm
  : 2 * d.sides * (d.insetMm - d.filletMm) * Math.tan(Math.PI / d.sides) + 2 * Math.PI * d.filletMm;
export const cornerRadiusMm = (d) => d.shape === 'circle' ? d.radiusMm : (d.insetMm - d.filletMm) / Math.cos(Math.PI / d.sides) + d.filletMm;

/** machine: {timer_hz, mp_max, steps_per_rev, carriage_steps_per_mm, homed_steps?}. -> {errors, warnings, coil, stats} */
export function buildCoil(design, machine, sCurveSteps) {
  const d = { ...DEFAULT_DESIGN, ...design }, errors = [], warnings = [];
  const need = (ok, msg) => { if (!(ok)) errors.push(msg); };
  if (d.shape === 'circle') need(d.radiusMm >= 4 && d.radiusMm <= 100, 'radius must be 4 to 100 mm (the shaft is 8 mm across)');
  else {
    need(d.shape === 'polygon', 'unknown shape');
    need(Number.isInteger(d.sides) && d.sides >= 3 && d.sides <= 24, 'side count must be 3 to 24');
    need(d.insetMm >= 4 && d.insetMm <= 100, 'inset radius must be 4 to 100 mm (the shaft is 8 mm across)');
    need(d.filletMm >= 0 && d.filletMm <= d.insetMm, 'corner fillet must be between 0 and the inset radius');
  }
  need(Number.isInteger(d.awg) && d.awg >= 10 && d.awg <= 44, 'AWG must be a whole number from 10 to 44');
  need(d.lengthMm > 0, 'coil length must be above 0');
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
  if (d.shape === 'polygon' && cornerRadiusMm(d) / perimeterMm(d) * 2 * Math.PI > 1.15) warnings.push('wire speed still varies within each turn on this shape (it is corrected once per layer)');
  return { errors, warnings, coil, stats: { bareMm: bare, wireMm, turnsPerLayer: turns, totalTurns: turns * d.layers, travelMm, outerMm, lengthM, seconds,
    rpmFirst: stepsPerSec(0) / spr * 60, rpmLast: stepsPerSec(d.layers - 1) / spr * 60, accelSteps: up.accel.length, decelSteps: down.decel.length, effectiveRadiusMm: radiusUm / 1000 } };
}

export const DEFAULT_JOB = { offsetMm: 10, gapMm: 5, runMode: 'all', moveMmS: 10, moveJerk: 2000, moveAccMax: 100, moveAcc0: 10 };
export const MIN_GAP_MM = 3;                                   // two 1.5 mm flanges
export const MAX_BOBBINS = 20;

/** bobbins: designs (see DEFAULT_DESIGN); job: DEFAULT_JOB fields. The first coil approaches from home itself; every later one is
 *  preceded by a carriage move and has start_offset_steps 0.
 *  -> {errors, warnings, bobbins:[{coil, stats, startMm, warnings, errors}], steps:[{type:'wind', index, coil} | {type:'move', index, move}]} */
export function buildSequence(bobbins, job, machine, sCurveSteps) {
  const j = { ...DEFAULT_JOB, ...job }, errors = [], warnings = [], out = [], steps = [];
  if (!(bobbins.length >= 1 && bobbins.length <= MAX_BOBBINS)) errors.push(`1 to ${MAX_BOBBINS} bobbins`);
  if (!(j.offsetMm > 0)) errors.push('start offset must be above 0 (the carriage rests on the near switch at home)');
  if (bobbins.length > 1 && !(j.gapMm >= MIN_GAP_MM)) errors.push(`the gap between bobbins must be at least ${MIN_GAP_MM} mm (the flanges)`);
  if (bobbins.length > 1 && !(j.moveMmS > 0 && j.moveJerk > 0 && j.moveAccMax > 0 && j.moveAcc0 >= 0)) errors.push('carriage move speed, jerk and acceleration must be above 0');
  if (errors.length) return { errors, warnings, bobbins: out, steps };
  const spmm = machine.carriage_steps_per_mm;
  let startMm = j.offsetMm, pos = 0;                            // pos: carriage steps from home
  bobbins.forEach((design, index) => {
    const b = buildCoil({ ...design, offsetMm: startMm }, machine, sCurveSteps), tag = bobbins.length > 1 ? `bobbin ${index + 1}: ` : '';
    errors.push(...b.errors.map((e) => tag + e)); warnings.push(...b.warnings.map((w) => tag + w));
    out.push({ ...b, startMm });
    if (!b.coil || errors.length) return;
    const travel = Math.round(b.coil.turns_per_layer * b.coil.wire_diameter_um * spmm / 1000), start = b.coil.start_offset_steps;
    if (index > 0) {
      const m = sCurveSteps({ steps: start - pos, vel: j.moveMmS * spmm, jerk: j.moveJerk * spmm, accMax: j.moveAccMax * spmm, acc0: j.moveAcc0 * spmm, hz: machine.timer_hz, maxLen: machine.mp_max });
      if (m.error) { errors.push(tag + 'carriage move: ' + m.error); return; }
      steps.push({ type: 'move', index, move: { timer_hz: machine.timer_hz, dir: 1, accel: m.accel, cruise_period: m.cruisePeriod, cruise_steps: m.cruiseSteps, decel: m.decel } });
      b.coil.start_offset_steps = 0;
    }
    steps.push({ type: 'wind', index, coil: b.coil });
    pos = start + (b.coil.layer_count % 2 ? travel : 0);
    startMm += b.stats.travelMm + j.gapMm;
  });
  return { errors, warnings, bobbins: out, steps: errors.length ? [] : steps };
}

/** All structs of a sequence as C initialisers, in the order they are sent. */
export function sequenceHeader(steps) {
  const arr = (a) => a.length ? a.join(', ') : '0';
  const body = (s) => {
    const c = s.coil || s.move, lines = [];
    for (const [k, v] of Object.entries(c)) Array.isArray(v) ? lines.push(`    .${k}_len = ${v.length}, .${k} = { ${arr(v)} },`) : lines.push(`    .${k} = ${v},`);
    return `static const ${s.coil ? 'coil_profile_t' : 'carriage_profile_t'} ${s.coil ? 'coil' : 'move_to_coil'}_${s.index + 1} = {\n${lines.join('\n')}\n};\n`;
  };
  return `/* generated by coil-designer; types from motion_profile.h. Send in this order. */\n#pragma once\n#include "motion_profile.h"\n\n${steps.map(body).join('\n')}`;
}
