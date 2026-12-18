// The printed bobbin parts and the wound coils as CAD solids (OpenCascade through replicad). `r` is the replicad module, already given its kernel.
// Frame: the rod is the x axis, +y is the wire groove. A bobbin half has x = 0 at the middle of the winding.
import { FLANGE, CLAMP, PEG_R, PEG_LEN, CONVEX, cornerArcs } from './coil.js';

const box = (r, x0, x1, y0, y1, z0, z1) => r.makeBox([x0, y0, z0], [x1, y1, z1]);
const rod = (r, radius, x0, x1, y = 0, z = 0) => r.makeCylinder(radius, x1 - x0, [x0, y, z], [1, 0, 0]);
const tube = (r, ro, ri, x0, x1) => rod(r, ro, x0, x1).cut(rod(r, ri, x0 - 1, x1 + 1));

/** Wire groove from radius `floor` outwards between x0 and x1, flaring at both ends so the wire leads in and out. */
function groove(r, s, x0, x1) {
  const lead = Math.min(2.5, (x1 - x0) / 2);
  const half = (x) => s.grooveHalf + (s.grooveFlare - s.grooveHalf) * Math.max(0, 1 - Math.min(x - x0, x1 - x) / lead) ** 2;
  const xs = [x0 - 0.01, ...Array.from({ length: 41 }, (_, i) => x0 + (x1 - x0) * i / 40), x1 + 0.01];
  // the ZX plane's local axes are (z, x) and it extrudes towards +y
  let pen = r.draw([half(x0), xs[0]]);
  for (const x of xs.slice(1)) pen = pen.lineTo([half(Math.min(x1, Math.max(x0, x))), x]);
  for (const x of [...xs].reverse()) pen = pen.lineTo([-half(Math.min(x1, Math.max(x0, x))), x]);
  return pen.close().sketchOnPlane('ZX', s.grooveFloor).extrude(s.outer + 2 - s.grooveFloor);
}

/** Barrel cross-section in (y, z): the same outline the wire is wound on, with a flat at the top. */
function barrel(r, s, x0, x1, h = 0) {
  let d;
  if (s.shape === 'circle') return rod(r, s.radiusMm + h, x0, x1);
  if (CONVEX.includes(s.shape)) {                                          // straight edges joined by arcs, pushed out by h
    for (const a of cornerArcs(s, h)) {
      d = d ? d.lineTo(a.p0) : r.draw(a.p0);
      if (a.r > 0.01) d = d.threePointsArcTo(a.p1, a.mid);                // a sharp corner has p0 = p1
    }
    return d.close().sketchOnPlane('YZ', x0).extrude(x1 - x0);
  }
  if (h) s = { ...s, insetMm: s.insetMm + h, filletMm: s.filletMm + h };
  const n = s.sides, f = s.filletMm, a = s.insetMm, half = Math.PI / n, rc = (a - f) / Math.cos(half);
  if (a - f < 0.05) return rod(r, a, x0, x1);                              // fully rounded: a circle
  const at = (k, g, rad) => { const c = 2 * Math.PI * k / n + half; return [rc * Math.cos(c) + rad * Math.cos(g), rc * Math.sin(c) + rad * Math.sin(g)]; };
  for (let k = 0; k < n; k++) {
    const c = 2 * Math.PI * k / n + half, p0 = at(k, c - half, f), p1 = at(k, c + half, f);
    if (!d) d = r.draw(p0);
    else d = d.lineTo(p0);
    if (f > 0.01) d = d.threePointsArcTo(p1, at(k, c, f));
  }
  return d.close().sketchOnPlane('YZ', x0).extrude(x1 - x0);
}

/** One of the four pieces of a bobbin. */
export function halfSolid(r, s, side, which) {
  const mid = s.lengthMm / 2, F = mid + FLANGE, C = F + CLAMP, R = s.outer;
  let body = rod(r, R, mid, C);
  if (!s.bare) body = body.fuse(barrel(r, s, 0, mid));
  const top = which === 'top', big = 3 * R + 5;
  body = body.cut(rod(r, s.ri, -1, C + 1)).intersect(box(r, -1, C + 1, top ? 0 : -big, top ? big : 0, -big, big));
  for (const sz of [-1, 1]) body = body.cut(box(r, F, C + 1, top ? s.seat : -R - 1, top ? R + 1 : -s.seat, sz > 0 ? s.step : -R - 1, sz > 0 ? R + 1 : -s.step));
  for (const z of [-s.boltZ, s.boltZ]) body = body.cut(r.makeCylinder(1.7, 2 * R + 2, [F + CLAMP / 2, -R - 1, z], [0, 1, 0]));   // M3 through holes
  if (top) body = body.cut(groove(r, s, mid, C));
  else body = body.cut(rod(r, PEG_R + 0.1, C - PEG_LEN - 0.6, C + 1, -s.seat, 0));       // socket for the spacer's peg
  return side === 'left' ? body.mirror('YZ') : body;
}

export function spacerSolid(r, s) {
  const h = s.lengthMm / 2;
  let body = tube(r, s.outer, s.ri, -h, h).cut(groove(r, s, -h, h));
  for (const [x0, x1] of s.noLeftPeg ? [[h, h + PEG_LEN]] : [[h, h + PEG_LEN], [-h - PEG_LEN, -h]]) body = body.fuse(rod(r, PEG_R, x0, x1, -s.seat, 0));
  return body;
}

/** The wound wire as one solid: the barrel outline grown by the winding build, minus the barrel. It starts at the left flange. */
export function coilSolid(r, s) {
  const x0 = -s.lengthMm / 2, x1 = x0 + s.widthMm, h = s.buildMm;
  const outer = barrel(r, s, x0, x1, h);
  return outer.cut(s.bare ? rod(r, s.rodMm / 2, x0 - 1, x1 + 1) : barrel(r, s, x0 - 1, x1 + 1));
}

export const partSolid = (r, p) => p.kind === 'coil' ? coilSolid(r, p.spec) : p.kind === 'spacer' ? spacerSolid(r, p.spec) : halfSolid(r, p.spec, p.side, p.half);
