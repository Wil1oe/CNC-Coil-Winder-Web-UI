// Rough three-phase BLDC estimate from one bobbin design. The magnets sit round the real circle (exact cuboid fields); the flux one
// coil links is found over half an electrical period, fitted with odd harmonics, and everything else follows from that: force and
// torque = current x d(flux)/d(position), back-EMF = d(flux)/dt. SI units inside; millimetres in the inputs.
import { MU0, HALBACH, blockField, coilElectrics, inductance } from './force.js';
import { insulatedDiameterMm } from './coil.js';

export const DEFAULT_MOTOR = {
  type: 'axial', rotor: 'outrunner', magnets: 'halbach', discs: 1, stator: 'air', toothRadiusMm: 4, bsat: 1.6,
  radiusMm: 40,                 // axial: coil centre radius; radial: the magnets' air-gap face
  gapMm: 1,                     // magnet face to winding (or iron tooth tip)
  magnetWidthMm: 6, fillPct: 80, magnetThickMm: 5, magnetDepthMm: 20, br: 1.32,
  autoShape: 'motor',           // 'motor': the coil shape follows the motor; 'bobbin': the bobbin is left as drawn
  coilGapMm: 1.5, coilCornerMm: 3,         // axial: space between neighbouring coils; finished corner radius
  coilLengthMm: 20, coilHeightMm: 12,      // radial: finished coil along the shaft, and across (round the circle)
  coils: 12, rpm: 100, volts: 12, ampLimit: 2, ambientC: 20, drive: 'sine', advanceDeg: 0,
};

const TAU = 2 * Math.PI, HARMONICS = [1, 3, 5, 7, 9], SAMPLES = 12;
const add = (a, b, k = 1) => [a[0] + k * b[0], a[1] + k * b[1], a[2] + k * b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The bobbin shape that makes the finished coil (barrel plus winding) fill its place in the motor, or { error }.
 *  Axial: a trapezoid filling one sector of the ring between the magnets' inner and outer radius, minus the gap to its neighbours.
 *  Radial: a rounded rectangle of the finished length (along the shaft) and height (across). Returns a patch for the design. */
/** Insulated wire diameter of a design (mm). */
export const insulatedFor = (design) => design.insulatedMm || insulatedDiameterMm(design.awg);
export function coilShapeFor(p, design) {
  const wire = design.insulatedMm || insulatedDiameterMm(design.awg), h = (+design.layers || 0) * wire, round = (x) => Math.round(x * 100) / 100;
  const corner = round(Math.max(0, p.coilCornerMm - h));                  // the winding adds h to the barrel's corner radius
  if (!(p.coilCornerMm >= 0)) return { error: 'the corner radius must be 0 or more' };
  if (p.type === 'axial') {
    const a = Math.PI / p.coils, t = Math.tan(a), c = Math.cos(a), r0 = p.radiusMm - p.magnetDepthMm / 2, r1 = p.radiusMm + p.magnetDepthMm / 2, side = (p.coilGapMm / 2 + h) / c;
    const inner = 2 * ((r0 + h) * t - side), outer = 2 * ((r1 - h) * t - side), height = p.magnetDepthMm - 2 * h;
    if (!(p.coils >= 3) || !(r0 > 0) || !(inner > 0 && outer > 0 && height > 0)) return { error: `the winding (${h.toFixed(1)} mm thick) does not fit its sector: use fewer layers, thinner wire, a smaller gap or fewer coils` };
    return { shape: 'trapezoid', trapInnerMm: round(inner), trapOuterMm: round(outer), trapHeightMm: round(height), filletMm: corner };
  }
  const length = p.coilLengthMm - 2 * h, height = p.coilHeightMm - 2 * h;
  if (!(length > 0 && height > 0)) return { error: `the winding (${h.toFixed(1)} mm thick) is thicker than the coil is long or high` };
  const patch = { shape: 'rect', rectLengthMm: round(length), rectHeightMm: round(height), filletMm: corner };
  if (p.rotor !== 'inrunner' && p.coils >= 3) {
    // an outrunner's coils point at the shaft: the inner ends must still clear each other, which caps how long the winding may be
    const room = p.radiusMm - p.gapMm - p.coilHeightMm / (2 * Math.sin(Math.PI / p.coils)), cap = Math.floor(room * 10) / 10;
    if (!(cap >= 1)) return { error: `${p.coils} coils ${p.coilHeightMm} mm high cannot fit round a radius of ${p.radiusMm} mm: use fewer coils, a lower coil or a larger radius` };
    if (+design.lengthMm > cap) patch.lengthMm = cap;
  }
  return patch;
}

/** Magnet count and size that fit a whole number of periods round the circle. */
export function rotorLayout(p) {
  const per = p.magnets === 'halbach' ? 4 : 2, R = p.radiusMm, inward = p.type === 'radial' && p.rotor === 'inrunner';
  const pp = Math.max(1, Math.round(TAU * R / (per * p.magnetWidthMm))), count = per * pp;
  // the narrowest radius the blocks occupy: they must not run into each other there
  const tight = p.type === 'axial' ? R : inward ? R - p.magnetThickMm : R;
  const pitch = 2 * tight * Math.sin(Math.PI / count), width = pitch * (p.magnets === 'halbach' ? 0.98 : p.fillPct / 100);
  return { pp, per, count, width };
}

/** Every magnet as { c: centre, e: [tangent, along depth, away from the coil], mx, mz }, at rotor angle 0. el: the winding. */
export function buildMagnets(p, el) {
  const { count, width } = rotorLayout(p), M = p.br / MU0, h = p.magnetThickMm, out = [];
  const half = el.width / 2, inward = p.rotor === 'inrunner';
  const discs = p.type === 'axial' && +p.discs === 2 ? [1, -1] : [1];
  for (const side of discs) for (let i = 0; i < count; i++) {
    const a = TAU * i / count, cs = Math.cos(a), sn = Math.sin(a), radial = [cs, sn, 0], tangent = [-sn, cs, 0];
    let [mx, mz] = p.magnets === 'halbach' ? HALBACH[i % 4] : [0, i % 2 ? -1 : 1];
    if (side < 0) { mx = -mx; mz = -mz; }      // second disc: same axial direction in space, strong side toward the coil
    let c, depth, away;
    if (p.type === 'axial') {
      away = [0, 0, side]; depth = radial;
      c = add([cs * p.radiusMm, sn * p.radiusMm, 0], away, half + p.gapMm + h / 2);
    } else {
      away = inward ? [-cs, -sn, 0] : radial; depth = [0, 0, 1];
      const r = p.radiusMm + (inward ? -h / 2 : h / 2);
      c = [cs * r, sn * r, 0];
    }
    out.push({ a, c: c.map((v) => v / 1000), e: [tangent, depth, away], mx: mx * M, mz: mz * M,
      w: width / 1000, d: p.magnetDepthMm / 1000, h: h / 1000 });
  }
  return out;
}

/** B (T) at point P (m) with the rotor turned by phi. */
export function rotorField(magnets, P, phi = 0, near = null) {
  const cs = Math.cos(phi), sn = Math.sin(phi), Q = [cs * P[0] + sn * P[1], -sn * P[0] + cs * P[1], P[2]];   // turn the point back
  let bx = 0, by = 0, bz = 0;
  for (const m of magnets) {
    if (near && Math.cos(m.a + phi) < near) continue;              // magnets round the far side add next to nothing
    const rel = add(Q, m.c, -1), [t, d, n] = m.e;
    const b = blockField({ x: 0, y: 0, z: 0, w: m.w, d: m.d, h: m.h, mx: m.mx, mz: m.mz }, dot(rel, t), dot(rel, d), dot(rel, n));
    bx += b[0] * t[0] + b[1] * d[0] + b[2] * n[0]; by += b[0] * t[1] + b[1] * d[1] + b[2] * n[1]; bz += b[0] * t[2] + b[1] * d[2] + b[2] * n[2];
  }
  return [cs * bx - sn * by, sn * bx + cs * by, bz];
}

/** The coil at angle 0: centre of the winding, its axis (toward the magnets) and two directions across it. */
function coilFrame(p, el) {
  if (p.type === 'axial') return { c: [p.radiusMm, 0, 0], n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] };
  const inward = p.rotor === 'inrunner', back = p.gapMm + el.width / 2;
  return { c: [p.radiusMm + (inward ? back : -back), 0, 0], n: [inward ? -1 : 1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] };
}

const GAUSS = [[-0.7746, 5 / 18], [0, 8 / 18], [0.7746, 5 / 18]];
const DISC = [[-0.9062, 0.1185], [-0.5385, 0.2393], [0, 0.2844], [0.5385, 0.2393], [0.9062, 0.1185]];   // finer across the bore
/** Sample points [offset from the coil centre (mm): across u, across v, along n, weight (turn-m^2), slot] for the flux one coil links. */
function samplePoints(p, el) {
  const pts = [], ANG = 16;
  const ring = (r, area, along, slot) => { for (let k = 0; k < ANG; k++) { const t = TAU * (k + 0.5) / ANG; pts.push([r * Math.cos(t), r * Math.sin(t), along, area / ANG * 1e-6, slot]); } };
  if (p.stator === 'iron') {
    // all turns link the flux in the tooth; the iron surface doubles the normal field at its tip
    const a = p.toothRadiusMm, tips = p.type === 'axial' && +p.discs === 2 ? [1, -1] : [1];
    for (const tip of tips) for (const [x, w] of GAUSS) { const r2 = (x + 1) / 2; ring(a * Math.sqrt(r2), Math.PI * a * a * w * 2 * el.turns / tips.length, tip * el.width / 2, tip < 0 ? 1 : 0); }
    return pts;
  }
  // air core: the flux through a turn of radius a, averaged over the winding's radii and length
  const NR = 4, inner = el.surface, step = (el.outer - el.surface) / NR;
  for (const [x, wz] of GAUSS) {
    const along = x * el.width / 2;
    for (const [s, w] of DISC) { const r2 = (s + 1) / 2; ring(inner * Math.sqrt(r2), Math.PI * inner * inner * w * el.turns * wz, along, 0); }
    for (let i = 0; i < NR; i++) {       // annulus i is linked by the turns outside it (half of those level with it)
      const r0 = inner + i * step, r1 = r0 + step, share = (NR - i - 0.5) / NR;
      ring((r0 + r1) / 2, Math.PI * (r1 * r1 - r0 * r0) * el.turns * share * wz, along, 0);
    }
  }
  return pts;
}

/** Flux linked by one coil over half an electrical period, at the given extra gap. Returns samples and the tooth's mean |B|^2. */
function fluxSamples(p, el, extraGap) {
  const q = { ...p, gapMm: p.gapMm + extraGap }, magnets = buildMagnets(q, el), f = coilFrame(q, el), pts = samplePoints(q, el), { pp } = rotorLayout(q);
  // the second disc's gap moves with the first, so the coil stays put between them
  const near = Math.cos(Math.min(Math.PI, (el.outer + 70) / q.radiusMm + 2 * TAU / pp));   // far magnets all but cancel
  const flux = [], b2 = [];
  for (let i = 0; i < SAMPLES; i++) {
    const phi = Math.PI * i / SAMPLES / pp, tip = [0, 0], areaOf = [0, 0];
    let total = 0;
    for (const [u, v, n, w, slot] of pts) {
      const P = add(add(add(f.c, f.u, u), f.v, v), f.n, n).map((x) => x / 1000);
      const bn = dot(rotorField(magnets, P, phi, near), f.n);
      if (q.stator === 'iron') { tip[slot] += w * bn; areaOf[slot] += w; } else total += w * bn;
    }
    if (q.stator === 'iron') {
      const mean = [0, 1].filter((s) => areaOf[s]).map((s) => tip[s] / areaOf[s] * 2);       // field at the iron surface
      const area = Math.PI * (q.toothRadiusMm / 1000) ** 2, B = mean.reduce((t, x) => t + x, 0) / mean.length;
      total = el.turns * area * Math.max(-q.bsat, Math.min(q.bsat, B));
      b2.push(mean.map((x) => x * x));
    }
    flux.push(total);
  }
  return { flux, b2 };
}

/** Odd-harmonic fit of half a period: [{ n, a, b }] with f(x) = sum a cos(nx) + b sin(nx). */
export function fit(half) {
  return HARMONICS.map((n) => {
    let a = 0, b = 0;
    half.forEach((v, i) => { const x = Math.PI * i / half.length; a += v * Math.cos(n * x); b += v * Math.sin(n * x); });
    return { n, a: a * 2 / half.length, b: b * 2 / half.length };
  });
}
export const value = (h, x) => h.reduce((t, k) => t + k.a * Math.cos(k.n * x) + k.b * Math.sin(k.n * x), 0);
export const slope = (h, x) => h.reduce((t, k) => t + k.n * (k.b * Math.cos(k.n * x) - k.a * Math.sin(k.n * x)), 0);

/** Which phase each coil belongs to and which way round it is wired (star of slots). */
export function windingPlan(coils, pp) {
  return Array.from({ length: coils }, (_, k) => {
    const angle = (TAU * pp * k / coils) % TAU;
    let best = null;
    for (let phase = 0; phase < 3; phase++) for (const sign of [1, -1]) {
      const d = Math.abs(Math.atan2(Math.sin(angle - phase * TAU / 3 - (sign < 0 ? Math.PI : 0)), Math.cos(angle - phase * TAU / 3 - (sign < 0 ? Math.PI : 0))));
      if (!best || d < best.d - 1e-9) best = { phase, sign, d, angle };
    }
    return best;
  });
}

export function motorErrors(p, el) {
  const out = [], pos = ['radiusMm', 'magnetWidthMm', 'magnetThickMm', 'magnetDepthMm', 'br', 'volts', 'ampLimit'];
  if (!el) return ['the coil design has no turns'];
  if (pos.some((k) => !(p[k] > 0)) || !(p.gapMm >= 0) || !Number.isFinite(p.rpm) || !Number.isFinite(p.advanceDeg) || !Number.isFinite(p.ambientC)) return ['fill in every size (above 0)'];
  if (!(p.coils >= 3 && p.coils <= 96 && p.coils % 3 === 0)) out.push('the number of coils must be a multiple of 3, from 3 to 96');
  if (p.magnets === 'alternating' && !(p.fillPct > 0 && p.fillPct <= 100)) out.push('pole fill must be between 1 and 100 %');
  if (rotorLayout(p).pp > 60) out.push('too many poles: use wider magnets or a smaller radius');
  if (p.type === 'radial' && p.rotor === 'outrunner' && p.radiusMm - p.gapMm - el.width <= 1) out.push('the coil is longer than the radius allows: enlarge the radius or shorten the bobbin');
  if (p.type === 'radial' && p.rotor === 'inrunner' && p.radiusMm - p.magnetThickMm <= 0) out.push('the magnets are thicker than the radius');
  if (p.stator === 'iron' && !(p.toothRadiusMm > 0 && p.toothRadiusMm <= el.surface && p.bsat > 0)) out.push(`the iron tooth must fit inside the winding (radius up to ${el.surface.toFixed(1)} mm)`);
  return out;
}

/** Everything about the motor. design: a bobbin from the designer; p: DEFAULT_MOTOR fields. */
export function solveMotor(design, p) {
  const el = coilElectrics(design, { ...p, boreMm: Math.min(4, p.toothRadiusMm || 4) }), errors = motorErrors(p, el);
  if (errors.length) return { errors };
  const layout = rotorLayout(p), { pp } = layout, dg = 0.2, ambient = p.ambientC;
  const s0 = fluxSamples(p, el, 0), s1 = fluxSamples(p, el, dg);
  const flux = fit(s0.flux), fluxFar = fit(s1.flux);
  const plan = windingPlan(p.coils, pp), perPhase = p.coils / 3;
  // flux of each phase as a function of the electrical angle, and its slope
  const phaseSlope = (j, x) => plan.reduce((t, c) => t + (c.phase === j ? c.sign * slope(flux, x - c.angle) : 0), 0);
  const fundamental = (j) => {                             // phasor of d(phase flux)/dx: amplitude and angle of cos(x + arg)
    let re = 0, im = 0; const N = 72;
    for (let i = 0; i < N; i++) { const x = TAU * i / N, v = phaseSlope(j, x); re += v * Math.cos(x); im -= v * Math.sin(x); }
    return { amp: 2 * Math.hypot(re, im) / N, arg: Math.atan2(im, re) };
  };
  const ph = [0, 1, 2].map(fundamental);
  const counts = [0, 1, 2].map((j) => plan.filter((c) => c.phase === j).length);
  const balanced = counts.every((n) => n === perPhase) && (p.coils / gcd(p.coils, pp)) % 3 === 0;
  const amp = (ph[0].amp + ph[1].amp + ph[2].amp) / 3;
  const omega = p.rpm * TAU / 60, omegaE = omega * pp;
  const coilL = inductance(el, { core: p.stator, coreLengthMm: null, coreRadiusMm: p.toothRadiusMm, mur: 200 }), Rph = el.R * perPhase, Lph = coilL * perPhase;
  const E = amp * Math.abs(omegaE);                       // peak phase back-EMF
  // current the supply can push at this speed: |E + I(R + jwL)| <= V / sqrt(3), with I in phase with E
  const Vph = p.volts / Math.sqrt(3), X = Math.abs(omegaE) * Lph, a = Rph * Rph + X * X, b = 2 * E * Rph, c = E * E - Vph * Vph;
  const reachable = c >= 0 ? 0 : (-b + Math.sqrt(b * b - 4 * a * c)) / (2 * a);
  const sine = p.drive === 'sine';
  const I = sine ? Math.min(p.ampLimit, reachable) : Math.min(p.ampLimit, p.volts / el.R);
  const adv = p.advanceDeg * Math.PI / 180;
  const current = (j, x) => I * Math.cos(x + ph[j].arg + adv);                      // sine commutation, locked to the back-EMF

  const N = 72, curves = { angle: [], torque: [], emf: [[], [], []], force: [], axial: [] };
  for (let i = 0; i <= N; i++) {
    const x = TAU * i / N;
    curves.angle.push(x / pp * 180 / Math.PI);                                      // rotor degrees
    if (sine) {
      let T = 0, F = 0;
      for (let j = 0; j < 3; j++) T += current(j, x) * pp * phaseSlope(j, x);
      for (const k of plan) F += current(k.phase, x) * k.sign * (value(fluxFar, x - k.angle) - value(flux, x - k.angle)) / (dg / 1000);
      curves.torque.push(T); curves.axial.push(F);
    } else {
      curves.force.push(I * pp * slope(flux, x) / (p.radiusMm / 1000));             // one coil, along the direction of travel
      curves.axial.push(I * (value(fluxFar, x) - value(flux, x)) / (dg / 1000));    // + pushes the coil and magnets apart
    }
    for (let j = 0; j < 3; j++) curves.emf[j].push(phaseSlope(j, x) * omegaE);
  }
  const mean = (a) => a.slice(0, -1).reduce((t, v) => t + v, 0) / (a.length - 1), peak = (a) => Math.max(...a.map(Math.abs));
  const T = sine ? mean(curves.torque) : 0, ripple = sine && Math.abs(T) > 1e-12 ? (Math.max(...curves.torque) - Math.min(...curves.torque)) / Math.abs(T) : 0;
  const linePeak = Math.sqrt(3) * E, kv = linePeak > 0 ? Math.abs(p.rpm) / linePeak : 0;
  const copper = sine ? 1.5 * I * I * Rph : I * I * el.R, mech = T * omega;
  const coilRms = sine ? I / Math.SQRT2 : I, riseC = el.P > 0 ? el.riseC * (coilRms * coilRms * el.R) / el.P : 0;
  // steady pull of the magnets on the iron teeth (two discs pull against each other)
  let pull = 0;
  if (p.stator === 'iron') {
    const area = Math.PI * (p.toothRadiusMm / 1000) ** 2, per = s0.b2.reduce((t, v) => t + (v.length > 1 ? v[0] - v[1] : v[0]), 0) / s0.b2.length;
    pull = Math.abs(per) * area / (2 * MU0) * p.coils;
  }
  // do neighbouring coils fit?
  const inner = p.type === 'axial' ? p.radiusMm : p.rotor === 'inrunner' ? p.radiusMm + p.gapMm : p.radiusMm - p.gapMm - el.width;
  // the finished width of the coil across the ring, against the room between neighbours
  const build = el.outer - el.surface, across = design.shape === 'trapezoid' ? (design.trapInnerMm + design.trapOuterMm) / 2 + 2 * build
    : design.shape === 'rect' ? design.rectHeightMm + 2 * build : 2 * el.outer;
  const overlap = across - (design.shape === 'trapezoid' ? 2 * p.radiusMm * Math.tan(Math.PI / p.coils) : 2 * (p.type === 'axial' ? p.radiusMm : inner) * Math.sin(Math.PI / p.coils));
  const notes = [];
  if (overlap > 0) notes.push(`neighbouring coils overlap by ${overlap.toFixed(1)} mm: use fewer coils, a larger radius or a thinner winding`);
  if (!balanced) {
    const ok = Array.from({ length: 32 }, (_, i) => 3 * (i + 1)).filter((n) => (n / gcd(n, pp)) % 3 === 0 && n !== 2 * pp);
    const nearest = ok.sort((a, b) => Math.abs(a - p.coils) - Math.abs(b - p.coils)).slice(0, 3).sort((a, b) => a - b);
    notes.push(`${p.coils} coils with ${pp * 2} poles does not make a balanced three-phase winding` + (nearest.length ? `: try ${nearest.join(' or ')} coils, or change the radius` : ': change the radius or magnet width'));
  }
  if (sine && I < p.ampLimit * 0.999) notes.push(I === 0 ? 'back-EMF is above what the supply can overcome at this speed: no current flows' : 'the supply voltage limits the current at this speed');
  if (ambient + riseC > 130) notes.push('the estimated coil temperature is above common enamel ratings');
  if (p.stator === 'iron') notes.push('iron teeth: figures are rough, and cogging torque is not estimated');
  return {
    errors: [], notes, overlap, el, layout, plan, balanced, I, sine, curves, flux, ph,
    speedMs: omega * p.radiusMm / 1000, electricalHz: omegaE / TAU,
    torque: T, ripple, emfPeak: E, linePeak, kv, kt: sine && I > 0 ? T / I : amp * pp * 1.5,
    noLoadRpm: kv * p.volts, phaseR: Rph, phaseL: Lph, copper, mech, efficiency: mech > 0 ? mech / (mech + copper) : 0,
    tempC: ambient + riseC, forcePeak: sine ? 0 : peak(curves.force), axialPeak: peak(curves.axial), axialMean: mean(curves.axial), pull, fluxPeak: peak(s0.flux),
  };
}
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
