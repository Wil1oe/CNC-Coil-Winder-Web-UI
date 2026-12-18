// S-curve (jerk-limited) step-profile generator and the UART frame builder for the two motion structs.
//   acceleration: starts at acceleration a0, rises at `jerk` to at most `accMax`, holds, then falls to 0 at the cruise velocity.
//   deceleration is the mirror image (the accel period array reversed).  All periods are GPTimer ticks between consecutive steps.
// Element k of an array is the time from step k-1 to step k (step 0 is the move's start), i.e. the ISR loads the next
// element after every step.  Sizes: accel_len == decel_len == N, total steps = N + cruise_steps + N.

/** Phases of the acceleration from rest to velocity v. -> { T, at(t) -> {s, v, a}, dist } (units: steps, s) */
function accelPhases(v, J, A, a0) {
  let a = Math.min(Math.max(a0, 0), A); const ph = [];
  if (a * a / (2 * J) >= v) { a = Math.sqrt(2 * J * v); ph.push([a / J, -J]); }          // so slow that only the ramp-down fits
  else {
    const ap = Math.sqrt((2 * J * v + a * a) / 2);
    if (ap <= A) { if (ap > a) ph.push([(ap - a) / J, J]); ph.push([ap / J, -J]); }
    else { ph.push([(A - a) / J, J]); ph.push([(v - (2 * A * A - a * a) / (2 * J)) / A, 0]); ph.push([A / J, -J]); }
  }
  const segs = []; let t = 0, s = 0, vel = 0, acc = a;
  for (const [dt, j] of ph) { if (dt <= 0) continue; segs.push({ t0: t, dt, j, s0: s, v0: vel, a0: acc }); s += vel * dt + acc * dt * dt / 2 + j * dt ** 3 / 6; vel += acc * dt + j * dt * dt / 2; acc += j * dt; t += dt; }
  const T = t;
  const at = (tt) => {
    if (tt >= T) return { s: s + vel * (tt - T), v: vel, a: 0 };
    const g = segs.find((q) => tt <= q.t0 + q.dt) || segs[segs.length - 1], d = tt - g.t0;
    return { s: g.s0 + g.v0 * d + g.a0 * d * d / 2 + g.j * d ** 3 / 6, v: g.v0 + g.a0 * d + g.j * d * d / 2, a: g.a0 + g.j * d };
  };
  return { T, at, dist: s, v: vel };
}

/** Step-period array (ticks) of one ramp from rest to velocity v. -> {arr, n, ticks} */
function ramp(v, J, A, a0, hz, maxLen, label) {
  const ph = accelPhases(v, J, A, a0), N = Math.floor(ph.dist);
  if (maxLen && N > maxLen) return { error: `the ${label} profile needs ${N} steps but the array holds ${maxLen} (raise the array size or the ${label === 'acceleration' ? 'acceleration' : 'deceleration'} limit)` };
  const arr = []; let prev = 0;
  for (let k = 1; k <= N; k++) {
    let lo = 0, hi = ph.T + (k - ph.dist + 1) / ph.v + 1;
    for (let i = 0; i < 64; i++) { const mid = (lo + hi) / 2; (ph.at(mid).s < k ? (lo = mid) : (hi = mid)); }
    const tick = Math.max(prev + 1, Math.round(hi * hz)); arr.push(tick - prev); prev = tick;
  }
  return { arr, n: N, ticks: prev, dist: ph.dist };
}

/** One axis, everything in steps.  dec = {jerk, accMax, acc0} for the deceleration, or null/undefined to mirror the acceleration.
 *  -> {accel:[ticks], cruisePeriod, cruiseSteps, decel:[ticks], vEff, ...} or {error} */
export function sCurveSteps({ steps, vel, jerk, accMax, acc0, dec, hz, maxLen }) {
  if (!(steps >= 0) || !Number.isInteger(steps)) return { error: 'step count must be a whole number >= 0' };
  if (!(vel > 0) || !(jerk > 0) || !(accMax > 0) || !(acc0 >= 0)) return { error: 'velocity, jerk and max acceleration must be > 0 (start acceleration >= 0)' };
  const D = { jerk: dec?.jerk ?? jerk, accMax: dec?.accMax ?? accMax, acc0: dec?.acc0 ?? acc0 };
  if (!(D.jerk > 0) || !(D.accMax > 0) || !(D.acc0 >= 0)) return { error: 'deceleration jerk and max deceleration must be > 0 (end deceleration >= 0)' };
  if (steps === 0) return { accel: [], decel: [], cruisePeriod: Math.max(1, Math.round(hz / vel)), cruiseSteps: 0, vEff: 0, accelSteps: 0, decelSteps: 0, tAccel: 0, tDecel: 0, tCruise: 0, tTotal: 0 };
  const total = (v) => Math.floor(accelPhases(v, jerk, accMax, acc0).dist) + Math.floor(accelPhases(v, D.jerk, D.accMax, D.acc0).dist);
  let v = vel;
  if (total(v) > steps) {                                    // too short to reach the velocity: find the highest one that fits
    let lo = 0, hi = vel;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; (total(mid) <= steps ? (lo = mid) : (hi = mid)); }
    v = lo;
  }
  const A1 = ramp(v, jerk, accMax, acc0, hz, maxLen, 'acceleration'); if (A1.error) return A1;
  const A2 = ramp(v, D.jerk, D.accMax, D.acc0, hz, maxLen, 'deceleration'); if (A2.error) return A2;
  const cruisePeriod = Math.max(1, Math.round(hz / v)), cruiseSteps = steps - A1.n - A2.n;
  const tAccel = A1.ticks / hz, tDecel = A2.ticks / hz, tCruise = cruiseSteps * cruisePeriod / hz;
  return { accel: A1.arr, decel: A2.arr.slice().reverse(), cruisePeriod, cruiseSteps, vEff: hz / cruisePeriod, accelSteps: A1.n, decelSteps: A2.n, tAccel, tDecel, tCruise, tTotal: tAccel + tCruise + tDecel, reduced: v < vel - 1e-9, mirrored: !dec };
}

const blank = (x) => x === '' || x === null || x === undefined || !Number.isFinite(+x);
export const DEFAULT_MOTION = {
  // decJerk / decAccMax / decAcc0: leave null to mirror the acceleration settings
  carriage: { steps: 40000, dir: 1, velUnit: 'mm/s', vel: 10, jerk: 2000, accMax: 100, acc0: 10, decJerk: null, decAccMax: null, decAcc0: null },   // limits in mm/s^3, mm/s^2 (or steps/s^k)
  spindle: { turns: 20, dir: 1, vel: 785.4, radiusMm: 25, wireDiameterMm: 0.2, layerCount: 1,                                                      // vel: linear mm/s at the base radius
             jerk: 100000, accMax: 5000, acc0: 500, decJerk: null, decAccMax: null, decAcc0: null },                                                // limits are linear at radiusMm
};

/** Convert the UI values to steps and build both profiles. d = derived firmware defs (microsteps, lead, step angle, timer, max len). */
export function buildMotion(motion, d) {
  const errors = [], hz = d.TIMER_HZ, maxLen = d.MP_MAX;
  const m = { ...DEFAULT_MOTION.carriage, ...(motion?.carriage || {}) }, sp = { ...DEFAULT_MOTION.spindle, ...(motion?.spindle || {}) };
  const num = (v) => Number.isFinite(+v) ? +v : NaN;
  const decOf = (o, f) => (blank(o.decJerk) && blank(o.decAccMax) && blank(o.decAcc0) ? null : { jerk: blank(o.decJerk) ? num(o.jerk) * f : num(o.decJerk) * f, accMax: blank(o.decAccMax) ? num(o.accMax) * f : num(o.decAccMax) * f, acc0: blank(o.decAcc0) ? num(o.acc0) * f : num(o.decAcc0) * f });
  const cSpMm = d.C_MICROSTEPS * d.FULL_STEPS_REV * 1000 / d.LEAD_UM, sSpRev = d.S_MICROSTEPS * d.FULL_STEPS_REV;
  const k = m.velUnit === 'steps/s' ? 1 : cSpMm;                       // mm/s -> steps/s
  const cSteps = Math.round(num(m.steps));
  const c = sCurveSteps({ steps: cSteps, vel: num(m.vel) * k, jerk: num(m.jerk) * k, accMax: num(m.accMax) * k, acc0: num(m.acc0) * k, dec: decOf(m, k), hz, maxLen });
  if (c.error) errors.push('carriage: ' + c.error);
  const r = num(sp.radiusMm), radSteps = sSpRev / (2 * Math.PI);          // rad -> steps
  if (!(r > 0)) errors.push('spindle: base radius must be > 0');
  if (!(num(sp.wireDiameterMm) >= 0)) errors.push('spindle: wire diameter must be >= 0 mm');
  if (!Number.isInteger(num(sp.layerCount)) || sp.layerCount < 0) errors.push('spindle: layer count must be a whole number >= 0');
  const ang = (x) => (num(x) / r) * radSteps;                              // linear mm/s^k at radius -> steps/s^k
  const velUmS = Math.round(num(sp.vel) * 1000), radiusUm = Math.round(r * 1000);
  const sSteps = Math.round(num(sp.turns) * sSpRev);
  const s = sCurveSteps({ steps: sSteps, vel: (velUmS / radiusUm) * radSteps, jerk: ang(sp.jerk), accMax: ang(sp.accMax), acc0: ang(sp.acc0), dec: decOf(sp, 1 / r * radSteps), hz, maxLen });
  if (s.error) errors.push('spindle: ' + s.error);
  if (errors.length) return { errors };
  // velocity actually sent: the setpoint, or the reduced speed when the move was too short to reach it
  const velSent = s.reduced ? Math.round(s.vEff / radSteps * radiusUm) : velUmS;
  const mkC = { timerHz: hz, dir: m.dir ? 1 : 0, accel: c.accel, cruisePeriod: c.cruisePeriod, cruiseSteps: c.cruiseSteps, decel: c.decel };
  const mkS = { timerHz: hz, dir: sp.dir ? 1 : 0, accel: s.accel, cruiseSteps: s.cruiseSteps, decel: s.decel, velocityUmS: velSent, radiusUm, wireDiameterUm: Math.round(num(sp.wireDiameterMm) * 1000), layerCount: num(sp.layerCount), stepsPerRev: sSpRev };
  const strip = (o) => ({ ...o, accel: undefined, decel: undefined });
  return { errors, carriage: mkC, spindle: mkS, stats: { carriage: { ...strip(c), steps: cSteps }, spindle: { ...strip(s), steps: sSteps, omegaRadS: s.vEff / radSteps, rpm: s.vEff / sSpRev * 60, mmS: s.vEff / radSteps * r } }, cSpMm, sSpRev };
}

/** The HOME command struct: seek speed (steps/s), back-off (steps), max travel (steps). fw = cfg.fw, d = derived defs. */
export function buildHome(fw, d) {
  const cSpMm = d.C_MICROSTEPS * d.FULL_STEPS_REV * 1000 / d.LEAD_UM;
  return { seekSps: Math.round(fw.homeSps), backoffSteps: Math.round(fw.backoffMm * cSpMm), maxTravelSteps: Math.round(fw.maxHomeMm * cSpMm), cSpMm };
}
export function buildHomeFrame(h) {
  const payload = new Uint8Array(12), dv = new DataView(payload.buffer);
  dv.setUint32(0, h.seekSps, true); dv.setUint32(4, h.backoffSteps, true); dv.setUint32(8, h.maxTravelSteps, true);
  const out = new Uint8Array(24), o = new DataView(out.buffer);
  out.set([0x43, 0x57, 0x4d, 0x48]); o.setUint32(4, 12, true); out.set(payload, 8); o.setUint32(20, crc32(payload), true);
  return out;
}

/** WIND command ("CWMW"): one coil_profile_t. `c` uses the field names of the struct (accel/decel are arrays). */
export const COIL_FIELDS = ['velocity_um_s', 'radius_um', 'wire_diameter_um', 'layer_count', 'turns_per_layer', 'steps_per_rev', 'carriage_steps_per_mm', 'start_offset_steps', 'offset_sps'];
export function validateCoil(c, maxLen) {
  const u32 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
  if (!c || typeof c !== 'object') return 'no coil struct';
  for (const k of ['timer_hz', 'spindle_dir', ...COIL_FIELDS]) if (!u32(c[k])) return `coil.${k} must be a uint32`;
  for (const k of ['accel', 'decel']) if (!Array.isArray(c[k]) || c[k].length > maxLen || !c[k].every((v) => u32(v) && v > 0)) return `coil.${k} must be at most ${maxLen} positive uint32 periods`;
  for (const k of ['velocity_um_s', 'radius_um', 'wire_diameter_um', 'layer_count', 'turns_per_layer', 'steps_per_rev', 'carriage_steps_per_mm', 'offset_sps']) if (!c[k]) return `coil.${k} must not be 0`;
  if (c.layer_count > 512) return 'at most 512 layers';
  if (c.turns_per_layer * c.steps_per_rev * c.layer_count > 0x7fffffff) return 'too many spindle steps';
  if (c.accel.length + c.decel.length > c.turns_per_layer * c.steps_per_rev * c.layer_count) return 'the ramps are longer than the whole coil';
  return null;
}
export function buildWindFrame(c) {
  const words = [c.timer_hz, c.spindle_dir, c.accel.length, ...c.accel, c.decel.length, ...c.decel, ...COIL_FIELDS.map((k) => c[k])];
  const payload = new Uint8Array(words.length * 4), dv = new DataView(payload.buffer);
  words.forEach((w, i) => dv.setUint32(i * 4, w >>> 0, true));
  const out = new Uint8Array(12 + payload.length), o = new DataView(out.buffer);
  out.set([0x43, 0x57, 0x4d, 0x57]); o.setUint32(4, payload.length, true); out.set(payload, 8); o.setUint32(8 + payload.length, crc32(payload), true);
  return out;
}

/** MOVE command ("CWMM"): a carriage_profile_t on its own (carriage move with the spindle stopped). */
export function validateMove(m, maxLen) {
  const u32 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
  if (!m || typeof m !== 'object') return 'no move struct';
  for (const k of ['timer_hz', 'dir', 'cruise_period', 'cruise_steps']) if (!u32(m[k])) return `move.${k} must be a uint32`;
  for (const k of ['accel', 'decel']) if (!Array.isArray(m[k]) || m[k].length > maxLen || !m[k].every((v) => u32(v) && v > 0)) return `move.${k} must be at most ${maxLen} positive uint32 periods`;
  if (m.cruise_steps && !m.cruise_period) return 'move.cruise_period must not be 0';
  if (m.cruise_steps > 0x0fffffff) return 'move is too long';
  return null;
}
export function buildMoveFrame(m) {
  const words = [m.timer_hz, m.dir, m.accel.length, ...m.accel, m.cruise_period, m.cruise_steps, m.decel.length, ...m.decel];
  const payload = new Uint8Array(words.length * 4), dv = new DataView(payload.buffer);
  words.forEach((w, i) => dv.setUint32(i * 4, w >>> 0, true));
  const out = new Uint8Array(12 + payload.length), o = new DataView(out.buffer);
  out.set([0x43, 0x57, 0x4d, 0x4d]); o.setUint32(4, payload.length, true); out.set(payload, 8); o.setUint32(8 + payload.length, crc32(payload), true);
  return out;
}

export function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
/** Wire format: "CWMP" | u32 payload_len | payload | u32 crc32(payload), little endian.
 *  carriage: timer_hz, dir, accel_len, accel[accel_len], cruise_period, cruise_steps, decel_len, decel[decel_len]
 *  spindle : timer_hz, dir, accel_len, accel[accel_len], cruise_steps, decel_len, decel[decel_len],
 *            velocity_um_s, radius_um, wire_diameter_um, layer_count, steps_per_rev   (the firmware derives the spindle cruise period) */
export function buildFrame(c, s) {
  const words = [c.timerHz, c.dir, c.accel.length, ...c.accel, c.cruisePeriod, c.cruiseSteps, c.decel.length, ...c.decel,
    s.timerHz, s.dir, s.accel.length, ...s.accel, s.cruiseSteps, s.decel.length, ...s.decel, s.velocityUmS, s.radiusUm, s.wireDiameterUm, s.layerCount, s.stepsPerRev];
  const payload = new Uint8Array(words.length * 4), dv = new DataView(payload.buffer);
  words.forEach((w, i) => dv.setUint32(i * 4, w >>> 0, true));
  const out = new Uint8Array(12 + payload.length), o = new DataView(out.buffer);
  out.set([0x43, 0x57, 0x4d, 0x50]); o.setUint32(4, payload.length, true); out.set(payload, 8); o.setUint32(8 + payload.length, crc32(payload), true);
  return out;
}
