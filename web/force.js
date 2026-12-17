// Rough magnetic estimate for one bobbin, treated as axisymmetric: every turn is a circular current loop (exact field through
// elliptic integrals). Iron and magnets are represented by equivalent surface currents. SI units; z is the coil axis, 0 at mid-coil.
import { perimeterMm, awgDiameterMm, insulatedDiameterMm, END } from './coil.js';

export const MU0 = 4e-7 * Math.PI, RHO_CU = 1.72e-8, ALPHA_CU = 0.00393;
export const DEFAULT_FORCE = {
  target: 'plunger', volts: 12, ampLimit: 0.5, ambientC: 20,
  core: 'air', coreRadiusMm: 3.9, coreLengthMm: null, mur: 200, bsat: 1.6,          // coreLength null = bobbin length incl. flanges
  boreMm: 4, pieceRadiusMm: 3.8, pieceLengthMm: 25, plateRadiusMm: 20, plateThickMm: 4, br: 1.32, polarity: 1,
  distanceMm: 2,                                                                    // bobbin end face -> near end of the piece (< 0: inside)
};
export const FLANGE_MM = END;                     // the bobbin's face is the outside of its clamp

/** Complete elliptic integrals K(m), E(m), m = k^2, by the arithmetic-geometric mean. */
export function ellip(m) {
  let a = 1, b = Math.sqrt(1 - m), c = Math.sqrt(m), sum = c * c / 2, p = 1;
  for (let i = 0; i < 12 && c > 1e-12; i++) { const an = (a + b) / 2; c = (a - b) / 2; b = Math.sqrt(a * b); a = an; sum += p * c * c; p *= 2; }
  const K = Math.PI / (2 * a); return [K, K * (1 - sum)];
}
/** Field of loops [{a, z, I}] at (r, z) -> [Br, Bz, psi]; psi = r * A_phi, whose contours are the field lines. */
export function field(loops, r, z, soft = 1e-8) {
  let br = 0, bz = 0, psi = 0;
  const rr = Math.abs(r);
  for (const L of loops) {
    const dz = z - L.z, a = L.a;
    if (rr < 1e-7) { bz += MU0 * L.I * a * a / (2 * (a * a + dz * dz) ** 1.5); continue; }
    const q = (a + rr) ** 2 + dz * dz, near = (a - rr) ** 2 + dz * dz + soft, m = Math.min(1 - 1e-12, 4 * a * rr / q), [K, E] = ellip(m), s = Math.sqrt(q), c = MU0 * L.I / (2 * Math.PI);
    bz += c / s * (K + (a * a - rr * rr - dz * dz) / near * E);
    br += c * dz / (rr * s) * (-K + (a * a + rr * rr + dz * dz) / near * E);
    const k = Math.sqrt(m); psi += MU0 * L.I / (Math.PI * k) * Math.sqrt(a * rr) * ((1 - m / 2) * K - E);
  }
  return [r < 0 ? -br : br, bz, psi];
}
/** A cylinder surface current (solenoid / magnetised rod): total ampere-turns spread over n loops. */
export const sheet = (a, z0, z1, ampTurns, n = 30) => Array.from({ length: n }, (_, i) => ({ a, z: z0 + (z1 - z0) * (i + 0.5) / n, I: ampTurns / n }));
/** Demagnetising factor along the axis of a cylinder, from the equivalent spheroid with aspect length / diameter. */
export function demag(aspect) {
  const m = Math.max(aspect, 0.05);
  if (Math.abs(m - 1) < 1e-3) return 1 / 3;
  if (m > 1) { const s = Math.sqrt(m * m - 1); return (m / s * Math.log(m + s) - 1) / (m * m - 1); }
  const s = Math.sqrt(1 - m * m); return (1 - m / s * Math.acos(m)) / (1 - m * m);
}
/** Average external Bz over a cylinder's cross-section at height z. */
const faceB = (loops, a, z) => [0.2, 0.5, 0.8].reduce((t, f) => t + field(loops, a * Math.sqrt(f), z)[1], 0) / 3;
/** Magnetisation (A/m) a soft-iron cylinder takes in the field of `loops`, limited by saturation. */
function induced(loops, a, z0, z1, mur, bsat) {
  let b = 0; const n = 9;
  for (let i = 0; i < n; i++) b += faceB(loops, a, z0 + (z1 - z0) * (i + 0.5) / n) / n;
  const N = demag((z1 - z0) / (2 * a)), chi = (mur - 1) / (1 + N * (mur - 1));
  const M = chi * b / MU0, max = bsat / MU0;
  return { M: Math.max(-max, Math.min(max, M)), saturated: Math.abs(M) > max, chi };
}

/** Geometry and electrics of the winding. design: a bobbin from the designer; p: DEFAULT_FORCE fields. */
export function coilElectrics(design, p) {
  const bare = awgDiameterMm(design.awg), wire = design.insulatedMm || insulatedDiameterMm(design.awg);
  const tpl = Math.floor(design.lengthMm / wire), layers = design.layers, turns = tpl * layers, surface = perimeterMm(design) / (2 * Math.PI);
  if (!(turns >= 1) || !(surface > 0)) return null;
  const width = tpl * wire, radii = Array.from({ length: layers }, (_, l) => surface + wire * (l + 0.5));
  const lengthM = radii.reduce((t, r) => t + tpl * 2 * Math.PI * r, 0) / 1000;
  const R = RHO_CU * (1 + ALPHA_CU * (p.ambientC - 20)) * lengthM / (Math.PI * (bare / 2000) ** 2);
  const I = Math.min(p.volts / R, p.ampLimit), P = I * I * R;
  const outer = surface + layers * wire, area = (2 * Math.PI * outer * width + 2 * Math.PI * (outer ** 2 - p.boreMm ** 2)) * 1e-6;   // m^2, still air
  const riseC = P / (12 * area);
  const rMean = surface + layers * wire / 2, inch = (mm) => mm / 25.4;
  const Lair = 0.8 * inch(rMean) ** 2 * turns ** 2 / (6 * inch(rMean) + 9 * inch(width) + 10 * inch(layers * wire)) * 1e-6;       // Wheeler
  return { bare, wire, tpl, layers, turns, surface, outer, width, rMean, lengthM, R, I, P, limited: p.volts / R > p.ampLimit, V: I * R,
    density: I / (Math.PI * (bare / 2) ** 2), riseC, tempC: p.ambientC + riseC, Lair, faceZ: width / 2 + FLANGE_MM };
}
/** Current loops of the winding itself (sampled: at most 12 radii x 24 positions, ampere-turns preserved). */
export function coilLoops(el, I, nz = 24, nr = 12) {
  const out = [], rn = Math.min(el.layers, nr), zn = Math.min(el.tpl, nz), amp = I * el.turns / (rn * zn);
  for (let l = 0; l < rn; l++) {
    const a = (el.surface + el.wire * (el.layers * (l + 0.5) / rn)) / 1000;
    for (let i = 0; i < zn; i++) out.push({ a, z: (-el.width / 2 + el.width * (i + 0.5) / zn) / 1000, I: amp });
  }
  return out;
}
const mirror = (loops, plane) => loops.map((l) => ({ a: l.a, z: 2 * plane - l.z, I: l.I }));   // image in a high-permeability plate

/** Force (N, + pushes the piece away from the coil) with the piece's near end `distanceMm` from the bobbin end face.
 *  Also returns the loops that make the field, for drawing. fine = more sample points. */
export function solve(design, p, distanceMm, fine = false) {
  const el = coilElectrics(design, p);
  if (!el) return null;
  const coil = coilLoops(el, el.I, fine ? 30 : 14, fine ? 12 : 6), face = el.faceZ / 1000, near = face + distanceMm / 1000, notes = [];
  const coreLen = (p.coreLengthMm || 2 * el.faceZ) / 1000, coreR = p.coreRadiusMm / 1000;
  const plane = p.target === 'plate' ? near : null;
  let core = [];
  if (p.core === 'iron') {
    const src = plane === null ? coil : [...coil, ...mirror(coil, plane)];
    const m = induced(src, coreR, -coreLen / 2, coreLen / 2, p.mur, p.bsat);
    core = sheet(coreR, -coreLen / 2, coreLen / 2, m.M * coreLen, fine ? 30 : 14);
    if (m.saturated) notes.push('the core is saturated');
  }
  const source = [...coil, ...core];
  let force = 0, piece = [], saturated = false, images = [];
  if (p.target === 'plate') {
    images = mirror(source, plane);
    for (const L of source) force += -L.I * 2 * Math.PI * L.a * field(images, L.a, L.z)[0];     // axial force on each loop, reversed onto the plate
    force = -Math.abs(force);
    const bAt = Math.abs(field([...source, ...images], p.core === 'iron' ? coreR * 0.5 : 0, plane)[1]);
    const cap = p.bsat ** 2 * Math.PI * (el.outer / 1000) ** 2 / (2 * MU0);
    if (bAt > p.bsat) { saturated = true; notes.push('the plate is saturated at this gap: the real force is lower'); force = -Math.min(Math.abs(force), cap); }
  } else if (p.target === 'plunger' || p.target === 'magnet') {
    const a = p.pieceRadiusMm / 1000, z0 = near, z1 = near + p.pieceLengthMm / 1000;
    let M;
    if (p.target === 'magnet') M = p.polarity * p.br / MU0;
    else { const m = induced(source, a, z0, z1, p.mur, p.bsat); M = m.M; saturated = m.saturated; if (saturated) notes.push('the plunger is saturated'); }
    // pole model: equal and opposite magnetic "charges" M*A on the two end faces
    force = M * Math.PI * a * a * (faceB(source, a, z1) - faceB(source, a, z0));
    piece = sheet(a, z0, z1, M * (z1 - z0), fine ? 30 : 14);
  }
  return { force, el, loops: [...source, ...piece, ...images], notes, saturated, z0: near };
}
/** Nearest the piece can physically get (mm, relative to the bobbin end face). */
export function minDistance(design, p) {
  const el = coilElectrics(design, p);
  if (!el || p.target === 'plate') return 0;
  const coreEnd = p.core === 'iron' ? Math.max(0, (p.coreLengthMm || 2 * el.faceZ) / 2 - el.faceZ) : null;
  if (coreEnd !== null) return coreEnd;                                    // cannot enter a bore filled by the core
  if (p.pieceRadiusMm > p.boreMm) return 0;                                // too wide for the bore
  return -(2 * el.faceZ + p.pieceLengthMm) / 2;                            // to the middle of the coil
}
export function forceCurve(design, p, maxMm = 25, points = 48) {
  const lo = minDistance(design, p);
  return Array.from({ length: points }, (_, i) => { const d = lo + (maxMm - lo) * i / (points - 1); return { d, f: solve(design, p, d).force }; });
}
export function inductance(el, p) {
  if (p.core !== 'iron') return el.Lair;
  const len = (p.coreLengthMm || 2 * el.faceZ), N = demag(len / (2 * p.coreRadiusMm)), chi = (p.mur - 1) / (1 + N * (p.mur - 1));
  return el.Lair * (1 + chi * (p.coreRadiusMm / el.rMean) ** 2);
}
