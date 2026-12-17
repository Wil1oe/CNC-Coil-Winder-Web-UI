import assert from 'node:assert/strict';
import fs from 'node:fs';
// The printed parts, built with the real CAD kernel in Node.
import * as r from 'replicad';
import init from 'replicad-opencascadejs';
import { bobbinSpec, partList, DEFAULT_DESIGN, END, FLANGE, CLAMP } from './web/coil.js';
import { partSolid } from './web/bobbin.js';
import { zip, crc32 } from './web/zip.js';
r.setOC(await init({ wasmBinary: fs.readFileSync(new URL(import.meta.resolve('replicad-opencascadejs/wasm'))) }));
const cases = [
  ['round default', {}, 8, 0.45], ['no barrel', { radiusMm: 4 }, 8, 0.45], ['1mm wall', { radiusMm: 5 }, 8, 0.2], ['big round', { radiusMm: 25, layers: 5 }, 8, 0.45],
  ['triangle small', { shape: 'polygon', sides: 3, insetMm: 5, filletMm: 0.5 }, 8, 0.45], ['square sharp', { shape: 'polygon', sides: 4, insetMm: 12, filletMm: 0 }, 8, 1.1],
  ['hex fully round', { shape: 'polygon', sides: 6, insetMm: 14, filletMm: 14 }, 8, 2.7], ['pentagon big', { shape: 'polygon', sides: 5, insetMm: 18, filletMm: 4 }, 8, 0.45],
  ['24 sides', { shape: 'polygon', sides: 24, insetMm: 10, filletMm: 2 }, 8, 0.45], ['rod 4', { radiusMm: 3 }, 4, 0.45], ['rod 12', { radiusMm: 10 }, 12, 0.45], ['short', { lengthMm: 2 }, 8, 0.45],
];
for (const [name, design, rod, wire] of cases) {
  const spec = bobbinSpec({ ...DEFAULT_DESIGN, ...design }, rod, wire), parts = partList([spec, spec], 2), solids = parts.map((p) => partSolid(r, p));
  for (const [i, s] of solids.entries()) {
    const m = s.mesh({ tolerance: 0.05 }), id = new Map(), up = [];                 // connected pieces of the surface
    const root = (k) => { while (up[k] !== k) k = up[k] = up[up[k]]; return k; };
    const key = (v) => { const t = m.vertices.slice(3 * v, 3 * v + 3).map((c) => c.toFixed(3)).join(); if (!id.has(t)) { id.set(t, up.length); up.push(up.length); } return id.get(t); };
    for (let t = 0; t < m.triangles.length; t += 3) { const [a, b, c] = [0, 1, 2].map((j) => key(m.triangles[t + j])); up[root(a)] = root(b); up[root(b)] = root(c); }
    const n = new Set(up.map((_, k) => root(k))).size;
    assert.equal(n, 1, `${name}: ${parts[i].file} is ${n} pieces`);
    assert.ok(r.measureVolume(s) > 0, `${name}: ${parts[i].file} empty`);
  }
  // put them on the rod and check nothing overlaps
  const C = spec.lengthMm / 2 + END, pitch = 2 * C + 2;
  const placed = parts.map((p, i) => solids[i].clone().translate([p.index * pitch + (p.kind === 'spacer' ? C + 1 : 0), 0, 0]));
  const vol = (a, b) => r.measureVolume(a.intersect(b));
  for (let i = 0; i < placed.length; i++) for (let k = i + 1; k < placed.length; k++) assert.ok(vol(placed[i], placed[k]) < 1e-3, `${name}: ${parts[i].file} overlaps ${parts[k].file} by ${vol(placed[i], placed[k])}`);
  // hardware and rod go through without touching plastic
  const x = spec.lengthMm / 2 + FLANGE + CLAMP / 2;
  for (const z of [-spec.boltZ, spec.boltZ]) {
    const bolt = r.makeCylinder(1.5, spec.boltMm, [x, spec.seat - spec.boltMm, z], [0, 1, 0]);
    const head = r.makeCylinder(2.75, 3, [x, spec.seat, z], [0, 1, 0]), nut = r.makeCylinder(2.75, 2.4, [x, -spec.seat - 2.4, z], [0, 1, 0]);
    for (const h of [bolt, head, nut]) for (let i = 0; i < 8; i++) assert.ok(vol(placed[i], h) < 1e-3, `${name}: hardware hits ${parts[i].file}`);
  }
  const shaft = r.makeCylinder(rod / 2, 500, [-100, 0, 0], [1, 0, 0]);
  placed.forEach((s, i) => assert.ok(vol(s, shaft) < 1e-3, `${name}: rod hits ${parts[i].file}`));
  const bb = placed[0].boundingBox.bounds;
  console.log('ok', name.padEnd(16), 'R', spec.outer, 'swing', spec.swing.toFixed(1), 'M3x' + spec.boltMm, 'x', bb[0][0].toFixed(1), bb[1][0].toFixed(1));
}
// the export: one STEP file per part, in a zip
{
  const parts = partList([bobbinSpec(DEFAULT_DESIGN, 8, 0.45), bobbinSpec({ ...DEFAULT_DESIGN, radiusMm: 6 }, 8, 0.45)], 6), files = [];
  for (const p of parts) {
    const data = new Uint8Array(await partSolid(r, p).blobSTEP().arrayBuffer());
    assert.equal(new TextDecoder().decode(data.slice(0, 13)), 'ISO-10303-21;');
    files.push({ name: p.file, data });
  }
  const z = zip(files), v = new DataView(z.buffer), end = z.length - 22;
  assert.equal(v.getUint32(end, true), 0x06054b50); assert.equal(v.getUint16(end + 10, true), 9);
  assert.equal(v.getUint32(14, true), crc32(files[0].data));
  if (process.argv[2]) fs.writeFileSync(process.argv[2], z);
  console.log(`export ok: ${files.length} STEP files, ${(z.length / 1024).toFixed(0)} kB`);
}
