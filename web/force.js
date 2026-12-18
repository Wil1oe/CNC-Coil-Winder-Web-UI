// Rough magnetic estimate for one bobbin, treated as axisymmetric: every turn is a circular current loop (exact field through
// elliptic integrals). Iron and magnets are represented by equivalent surface currents. SI units; z is the coil axis, 0 at mid-coil.
import { perimeterMm, awgDiameterMm, insulatedDiameterMm, END } from './coil.js';

export const MU0 = 4e-7 * Math.PI, RHO_CU = 1.72e-8, ALPHA_CU = 0.00393;
export const DEFAULT_FORCE = {
  target: 'plunger', volts: 12, ampLimit: 0.5, ambientC: 20,
  core: 'air', coreRadiusMm: 3.9, coreLengthMm: null, mur: 200, bsat: 1.6,          // coreLength null = bobbin length incl. flanges
  boreMm: 4, pieceRadiusMm: 3.8, pieceLengthMm: 25, plateRadiusMm: 20, plateThickMm: 4, br: 1.32, polarity: 1,
  distanceMm: 2,                                                                    // bobbin end face -> near end of the piece (< 0: inside)
  halbachWMm: 6, halbachHMm: 6, halbachDMm: 20, offsetMm: -6, pieceOffsetMm: 0,          // piece off the coil's axis                       // block width, thickness, depth; coil position across the array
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

// ---------------------------------------------------------------- one repeating unit of a Halbach array
/** Magnetisation of the five blocks, along the array (x) and along the coil axis (z, + away from the coil). Turning this way round
 *  puts the strong field on the coil's side. */
export const HALBACH = [[1, 0], [0, -1], [-1, 0], [0, 1], [1, 0]];
/** H/sigma of a uniformly charged rectangle |v| < a, |w| < b in the plane u = 0, at (u, v, w): [normal, along v, along w]. */
function charged(u, v, w, a, b) {
  let hu = 0, hv = 0, hw = 0;
  const ln = (t, R, rest) => Math.log(Math.max(1e-30, t >= 0 ? t + R : rest / (R - t)));       // ln(t + R), stable for t < 0
  for (const i of [1, -1]) for (const j of [1, -1]) {
    const X = v + i * a, Y = w + j * b, R = Math.hypot(u, X, Y), s = i * j;
    if (u) hu += s * Math.atan(X * Y / (u * R));
    hv -= s * ln(Y, R, u * u + X * X); hw -= s * ln(X, R, u * u + Y * Y);
  }
  return [hu / (4 * Math.PI), hv / (4 * Math.PI), hw / (4 * Math.PI)];
}
/** B (T) outside a block {x, y, z (centre), w, d, h (full sizes), mx, mz (A/m)}, metres. */
export function blockField(k, x, y, z) {
  let bx = 0, by = 0, bz = 0;
  const px = x - k.x, py = y - k.y, pz = z - k.z;
  for (const s of [1, -1]) {                                       // the two pole faces carry charge +M and -M
    if (k.mx) { const [u, v, w] = charged(px - s * k.w / 2, py, pz, k.d / 2, k.h / 2); bx += s * k.mx * u; by += s * k.mx * v; bz += s * k.mx * w; }
    if (k.mz) { const [u, v, w] = charged(pz - s * k.h / 2, px, py, k.w / 2, k.d / 2); bz += s * k.mz * u; bx += s * k.mz * v; by += s * k.mz * w; }
  }
  return [MU0 * bx, MU0 * by, MU0 * bz];
}
/** The blocks in the coil's frame: near face at z = near, the unit's middle at x = -offset. */
export function halbachBlocks(p, near) {
  const w = p.halbachWMm / 1000, h = p.halbachHMm / 1000, d = p.halbachDMm / 1000, M = p.br / MU0;
  return HALBACH.map(([mx, mz], i) => ({ x: (i - 2) * w - p.offsetMm / 1000, y: 0, z: near + h / 2, w, d, h, mx: mx * M, mz: mz * M }));
}
/** Lorentz force (N) on current loops round the z axis from the blocks: [across (x), along the axis (z)]. */
export function loopForce(loops, blocks, n = 24) {
  let fx = 0, fz = 0;
  for (const L of loops) for (let i = 0; i < n; i++) {
    const t = 2 * Math.PI * (i + 0.5) / n, c = Math.cos(t), sn = Math.sin(t), ds = L.I * L.a * 2 * Math.PI / n;
    let bx = 0, by = 0, bz = 0;
    for (const k of blocks) { const b = blockField(k, L.a * c, L.a * sn, L.z); bx += b[0]; by += b[1]; bz += b[2]; }
    fx += ds * c * bz; fz -= ds * (c * bx + sn * by);
  }
  return [fx, fz];
}

// ---------------------------------------------------------------- a piece off the coil's axis
/** Points round a circle of radius a centred at x = o: [cos, sin, distance from the coil axis, x / that distance]. Half a turn: the
 *  other half mirrors it, so sums over these are doubled. */
const around = (o, a, n) => Array.from({ length: n }, (_, i) => { const t = Math.PI * (i + 0.5) / n, c = Math.cos(t), s = Math.sin(t), x = o + a * c, y = a * s, r = Math.hypot(x, y) || 1e-12; return [c, s, r, x / r, y / r]; });
// The radial field is a small difference of large terms, so forces must not use the drawing's softening near a wire.
const SHARP = 1e-14;
/** Lorentz force (N) on loops that are centred at x = o, in the field of loops round the coil axis: [across (x), along (z)]. */
export function offsetForce(loops, source, o, n = 10) {
  let fx = 0, fz = 0;
  for (const L of loops) {
    const ds = 2 * L.I * L.a * Math.PI / n;
    for (const [c, s, r, ux, uy] of around(o, L.a, n)) { const [br, bz] = field(source, r, L.z, SHARP); fx += ds * c * bz; fz -= ds * br * (c * ux + s * uy); }
  }
  return [fx, fz];
}
/** Extra sideways force on soft iron from being magnetised across itself: the change of (chi/2 mu0) x the integral of Bx^2. */
function transverseForce(source, a, z0, z1, o, mur, bsat) {
  const N = (1 - demag((z1 - z0) / (2 * a))) / 2, chi = (mur - 1) / (1 + N * (mur - 1)), nz = 10, n = 10;
  let sum = 0, top = 0;
  for (let i = 0; i < nz; i++) for (const [c, , r, ux] of around(o, a, n)) { const bx = field(source, r, z0 + (z1 - z0) * (i + 0.5) / nz, SHARP)[0] * ux; sum += bx * bx * c; top = Math.max(top, Math.abs(bx)); }
  return chi / (2 * MU0) * sum * 2 * a * (Math.PI / n) * (z1 - z0) / nz * Math.min(1, bsat / Math.max(1e-12, chi * top));
}
/** Sideways force on a finite iron plate (radius R, face at z) from how much of the coil's field it covers: its face is pulled with
 *  (2 Bz)^2 / 2 mu0 (the mirror doubles the normal field), and moving it sideways gains or loses that at the rim. */
function plateSide(source, R, z, o) {
  const n = 16, nz = 14, depth = 0.06;
  let sum = 0;
  for (const [c, , r] of around(o, R, n)) {
    let g = 0;
    for (let i = 0; i < nz; i++) { const t = (i + 0.5) / nz, bz = field(source, r, z + depth * t * t)[1]; g += (2 * bz) ** 2 / (2 * MU0) * depth * 2 * t / nz; }
    sum += g * c;
  }
  return sum * 2 * R * Math.PI / n;
}
/** How far off the axis the piece may sit (mm) with its near end at `distanceMm`: inside the bore, only the clearance. */
export function maxOffset(design, p, distanceMm) {
  const el = coilElectrics(design, p);
  if (!el) return 0;
  if (p.target === 'plate') return el.outer + p.plateRadiusMm + 4;
  if (distanceMm < 0) return Math.max(0, p.boreMm - p.pieceRadiusMm);
  return el.outer + (p.target === 'backed' ? p.plateRadiusMm : p.pieceRadiusMm) + 4;
}

/** Force (N, + pushes the piece away from the coil) with the piece's near end `distanceMm` from the bobbin end face.
 *  Also returns the loops that make the field, for drawing. fine = more sample points. */
export function solve(design, p, distanceMm, fine = false) {
  const el = coilElectrics(design, p);
  if (!el) return null;
  const coil = coilLoops(el, el.I, fine ? 30 : 14, fine ? 12 : 6), face = el.faceZ / 1000, near = face + distanceMm / 1000, notes = [];
  const coreLen = (p.coreLengthMm || 2 * el.faceZ) / 1000, coreR = p.coreRadiusMm / 1000;
  const plane = p.target === 'plate' ? near : p.target === 'backed' ? near + p.pieceLengthMm / 1000 : null;   // iron face
  let core = [];
  if (p.core === 'iron') {
    const src = plane === null ? coil : [...coil, ...mirror(coil, plane)];
    const m = induced(src, coreR, -coreLen / 2, coreLen / 2, p.mur, p.bsat);
    core = sheet(coreR, -coreLen / 2, coreLen / 2, m.M * coreLen, fine ? 30 : 14);
    if (m.saturated) notes.push('the core is saturated');
  }
  const source = [...coil, ...core];
  let force = 0, side = 0, piece = [], saturated = false, images = [], blocks = [];
  const half = p.target === 'halbach' || p.target === 'none' ? 0 : maxOffset(design, p, distanceMm);
  const offsetMm = Math.max(-half, Math.min(half, p.pieceOffsetMm || 0)), o = offsetMm / 1000;
  if (p.target === 'halbach') {
    blocks = halbachBlocks(p, near);
    const [fx, fz] = loopForce(source, blocks, fine ? 36 : 24);
    side = fx; force = -fz;                                        // side: on the coil; force: on the array
  } else if (p.target === 'backed') {
    // magnet on a plate of iron: the plate acts as mirror images of the magnet and of the coil (method of images)
    const a = p.pieceRadiusMm / 1000, len = p.pieceLengthMm / 1000, n = fine ? 30 : 14;
    piece = sheet(a, near, plane, p.polarity * p.br / MU0 * len, n);
    images = mirror([...piece, ...source], plane);
    const [fx, fz] = offsetForce([...piece, ...mirror(piece, plane)], source, o);   // the magnet and its image, in the coil's field
    side = fx; force = fz;
    const own = mirror(source, plane);                             // and the coil's pull on the bare iron
    for (const L of source) force += L.I * 2 * Math.PI * L.a * field(own, L.a, L.z)[0];
    const inPlate = Math.abs(faceB([...piece, ...mirror(piece, plane)], a, plane)) * a / (2 * p.plateThickMm / 1000);
    if (inPlate > p.bsat) { saturated = true; notes.push(`the plate is too thin to carry the magnet's flux (about ${inPlate.toFixed(1)} T in it): make it thicker`); }
  } else if (p.target === 'plate') {
    images = mirror(source, plane);
    for (const L of source) force += -L.I * 2 * Math.PI * L.a * field(images, L.a, L.z)[0];     // axial force on each loop, reversed onto the plate
    force = -Math.abs(force);
    side = o ? plateSide(source, p.plateRadiusMm / 1000, plane, o) : 0;
    const bAt = Math.abs(field([...source, ...images], p.core === 'iron' ? coreR * 0.5 : 0, plane)[1]);
    const cap = p.bsat ** 2 * Math.PI * (el.outer / 1000) ** 2 / (2 * MU0);
    if (bAt > p.bsat) { saturated = true; notes.push('the plate is saturated at this gap: the real force is lower'); const k = Math.min(1, cap / Math.abs(force)); force *= k; side *= k; }
  } else if (p.target === 'plunger' || p.target === 'magnet') {
    const a = p.pieceRadiusMm / 1000, z0 = near, z1 = near + p.pieceLengthMm / 1000;
    let M;
    if (p.target === 'magnet') M = p.polarity * p.br / MU0;
    else {
      const m = induced(source, a, z0, z1, p.mur, p.bsat); M = m.M; saturated = m.saturated;
      if (o) {                                                    // off the axis: take the field where the plunger really is
        let b = 0;
        for (let i = 0; i < 9; i++) for (const f of [0.2, 0.5, 0.8]) for (const [, , r] of around(o, a * Math.sqrt(f), 4)) b += field(source, r, z0 + (z1 - z0) * (i + 0.5) / 9)[1] / 108;
        const max = p.bsat / MU0; M = m.chi * b / MU0; saturated = Math.abs(M) > max; M = Math.max(-max, Math.min(max, M));
      }
      if (saturated) notes.push('the plunger is saturated');
    }
    piece = sheet(a, z0, z1, M * (z1 - z0), fine ? 30 : 14);
    [side, force] = offsetForce(piece, source, o);
    if (p.target === 'plunger' && o) side += transverseForce(source, a, z0, z1, o, p.mur, p.bsat);
  }
  return { force, side, el, offsetMm, loops: [...source, ...piece, ...images], axial: [...source, ...(p.target === 'backed' ? mirror(source, plane) : p.target === 'plate' ? images : [])],
    moved: p.target === 'backed' ? [...piece, ...mirror(piece, plane)] : piece, blocks, notes, saturated, z0: near };
}
/** Nearest the piece can physically get (mm, relative to the bobbin end face). */
export function minDistance(design, p) {
  const el = coilElectrics(design, p);
  if (!el || p.target === 'plate' || p.target === 'halbach') return 0;
  const coreEnd = p.core === 'iron' ? Math.max(0, (p.coreLengthMm || 2 * el.faceZ) / 2 - el.faceZ) : null;
  if (coreEnd !== null) return coreEnd;                                    // cannot enter a bore filled by the core
  if (p.pieceRadiusMm > p.boreMm) return 0;                                // too wide for the bore
  const middle = -(2 * el.faceZ + p.pieceLengthMm) / 2;
  return p.target === 'backed' ? Math.max(middle, -p.pieceLengthMm) : middle;   // the plate stops at the bobbin
}
export function forceCurve(design, p, maxMm = 25, points = 48) {
  const lo = minDistance(design, p);
  return Array.from({ length: points }, (_, i) => { const d = lo + (maxMm - lo) * i / (points - 1); return { d, f: solve(design, p, d).force }; });
}
/** Sideways force against offset: on the coil across a Halbach array, on the piece off the axis otherwise. */
export function sideCurve(design, p, halfMm, points = 48) {
  const key = p.target === 'halbach' ? 'offsetMm' : 'pieceOffsetMm';
  return Array.from({ length: points }, (_, i) => { const d = -halfMm + 2 * halfMm * i / (points - 1); return { d, f: solve(design, { ...p, [key]: d }, p.distanceMm).side }; });
}
export function inductance(el, p) {
  if (p.core !== 'iron') return el.Lair;
  const len = (p.coreLengthMm || 2 * el.faceZ), N = demag(len / (2 * p.coreRadiusMm)), chi = (p.mur - 1) / (1 + N * (p.mur - 1));
  return el.Lair * (1 + chi * (p.coreRadiusMm / el.rMean) ** 2);
}
