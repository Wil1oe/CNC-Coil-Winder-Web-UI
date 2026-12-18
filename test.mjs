// End-to-end without QEMU: design -> struct -> frame -> reference firmware logic on the PC -> machine model.
// Needs the simulator next door (SIM_DIR, default ./sim) and gcc.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildCoil, outline, perimeterMm, sequenceHeader, DEFAULT_DESIGN } from './web/coil.js';

const here = path.dirname(fileURLToPath(import.meta.url)), sim = path.resolve(process.env.SIM_DIR || path.join(here, 'sim'));
const { sCurveSteps, buildWindFrame, buildHome, buildHomeFrame, validateCoil, crc32 } = await import(path.join(sim, 'web/scurve.js'));
const { Machine, DEFAULT_CONFIG } = await import(path.join(sim, 'web/model.js'));
const { deriveFirmware } = await import(path.join(sim, 'web/fwconfig.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coil-'));
const fw = path.join(sim, 'firmware'), exe = path.join(tmp, 'fw_host');
execFileSync('gcc', ['-O1', '-I' + path.join(fw, 'host_test/stubs'), '-I' + path.join(fw, 'main'), '-include', 'stdlib.h', '-o', exe, path.join(fw, 'main/main.c'), path.join(fw, 'host_test/harness.c'), '-lm']);
const machine = { timer_hz: 1e6, mp_max: 2048, steps_per_rev: 800, carriage_steps_per_mm: 800 };

// geometry: the sampled outline has the perimeter the formula says, for circles and rounded polygons with an offset
for (const d of [{ shape: 'circle', radiusMm: 12 }, { shape: 'polygon', sides: 4, insetMm: 10, filletMm: 3 }, { shape: 'polygon', sides: 6, insetMm: 9, filletMm: 0 },
  { shape: 'trapezoid', trapInnerMm: 15, trapOuterMm: 25, trapHeightMm: 20, filletMm: 3 }, { shape: 'trapezoid', trapInnerMm: 12, trapOuterMm: 12, trapHeightMm: 20, filletMm: 0 }, { shape: 'rect', rectLengthMm: 20, rectHeightMm: 14, filletMm: 3 }]) {
  for (const h of [0, 2]) {
    const p = outline(d, h, 4000); let len = 0; p.forEach((a, i) => { const b = p[(i + 1) % p.length]; len += Math.hypot(b[0] - a[0], b[1] - a[1]); });
    assert.ok(Math.abs(len - (perimeterMm(d) + 2 * Math.PI * h)) < 0.05, `perimeter of ${d.shape} h=${h}: ${len}`);
  }
}

function run(design) {
  const b = buildCoil({ ...DEFAULT_DESIGN, ...design }, machine, sCurveSteps);
  assert.deepEqual(b.errors, []); assert.equal(validateCoil(b.coil, 2048), null);
  const d = deriveFirmware(DEFAULT_CONFIG), home = buildHomeFrame(buildHome({ homeSps: 3000, backoffMm: 3, maxHomeMm: 450 }, d.defs));
  fs.writeFileSync(path.join(tmp, 'in.bin'), Buffer.concat([home, buildWindFrame(b.coil)]));
  execFileSync(exe, ['trace.txt', 'in.bin', 'reply.bin'], { cwd: tmp });
  const reply = fs.readFileSync(path.join(tmp, 'reply.bin')), last = reply.subarray(reply.length - 34);
  // the final reply after RUN_DONE is the idle READY, so look for the RUN_DONE one
  let done = null;
  for (let i = 0; i + 34 <= reply.length; i++) if (reply.toString('latin1', i, i + 4) === 'CWMR') { const body = reply.subarray(i + 8, i + 30); assert.equal(crc32(body), reply.readUInt32LE(i + 30)); if (body.readUInt16LE(0) & 16) done = body; }
  assert.ok(done, 'no RUN_DONE reply');
  const m = new Machine(DEFAULT_CONFIG);
  let windStart = null, layerEnds = [], lastDir = null, spindle = 0;
  for (const line of fs.readFileSync(path.join(tmp, 'trace.txt'), 'utf8').split('\n')) {
    if (!line) continue; const [t, pin, lvl] = line.split(' ').map(Number);
    const before = m.spindleDeg; m.gpioOut(t, pin, lvl);
    if (m.spindleDeg !== before) { if (windStart === null) windStart = m.carriageMm; spindle = Math.abs(m.spindleDeg) / 360; }
  }
  const c = b.coil, total = c.turns_per_layer * c.layer_count, travel = c.turns_per_layer * c.wire_diameter_um / 1000;
  assert.equal(done.readUInt16LE(0) & (32 | 64), 32, 'firmware did not pass');
  assert.equal(done.readUInt32LE(10), total * 800); assert.equal(done.readUInt32LE(6), Math.round(travel * 800) * c.layer_count);
  assert.deepEqual(m.failures, []);
  assert.ok(Math.abs(spindle - total) < 1e-6, `spindle ${spindle} turns, expected ${total}`);
  const expected = 54.5 + c.start_offset_steps / 800 + (c.layer_count % 2 ? travel : 0);
  assert.ok(Math.abs(m.carriageMm - expected) < 0.05, `carriage ended at ${m.carriageMm}, expected ${expected}`);
  assert.ok(sequenceHeader([{ type: 'wind', index: 0, coil: c }]).includes('coil_1'));
  console.log(`coil ok: ${design.shape} AWG${c ? design.awg : ''} ${c.layer_count}x${c.turns_per_layer} turns, carriage ended at ${m.carriageMm.toFixed(3)} mm, ${b.stats.rpmFirst.toFixed(0)}->${b.stats.rpmLast.toFixed(0)} rpm`);
}
run({ shape: 'circle', radiusMm: 12, awg: 24, lengthMm: 10, layers: 3, velocityMmS: 300 });
run({ shape: 'polygon', sides: 4, insetMm: 10, filletMm: 2, awg: 18, lengthMm: 12, layers: 2, velocityMmS: 300 });   // thick wire: carriage faster than one step per spindle step
run({ shape: 'trapezoid', trapInnerMm: 14, trapOuterMm: 24, trapHeightMm: 18, filletMm: 2, awg: 26, lengthMm: 10, layers: 3, velocityMmS: 200 });
run({ shape: 'rect', rectLengthMm: 20, rectHeightMm: 14, filletMm: 3, awg: 28, lengthMm: 8, layers: 2, velocityMmS: 200 });
run({ shape: 'polygon', sides: 3, insetMm: 8, filletMm: 1, awg: 32, lengthMm: 4, layers: 4, spindleDir: 0, velocityMmS: 200 });
// wall: none (wound on the 8 mm rod, round only) or at least 1 mm
for (const [d, ok] of [[{ radiusMm: 4 }, true], [{ radiusMm: 3.5 }, false], [{ radiusMm: 4.5 }, false], [{ radiusMm: 5 }, true], [{ shape: 'polygon', insetMm: 5, filletMm: 1 }, true], [{ shape: 'polygon', insetMm: 4, filletMm: 1 }, false]]) {
  const b = buildCoil({ ...DEFAULT_DESIGN, ...d }, machine, sCurveSteps);
  assert.equal(b.errors.some((e) => /radius must be/.test(e)), !ok, JSON.stringify(d) + ' ' + b.errors);
}
// three bobbins: coil, move, coil, move, coil in one firmware session
{
  const { buildSequence } = await import('./web/coil.js'), { buildMoveFrame, validateMove } = await import(path.join(sim, 'web/scurve.js'));
  const bobbins = [{ ...DEFAULT_DESIGN, radiusMm: 8, awg: 24, lengthMm: 8, layers: 3, velocityMmS: 200 },
    { ...DEFAULT_DESIGN, shape: 'polygon', sides: 4, insetMm: 7, filletMm: 1, awg: 26, lengthMm: 6, layers: 1, velocityMmS: 200, spindleDir: 0 },
    { ...DEFAULT_DESIGN, radiusMm: 10, awg: 28, lengthMm: 5, layers: 2, velocityMmS: 200 }];
  const q = buildSequence(bobbins, { offsetMm: 10, spacerMm: 5 }, machine, sCurveSteps);
  assert.deepEqual(q.errors, []);
  { // verify movements: the planned sequence passes; a short travel, a wrong move and a short spindle turn do not
    const { verifyMovements } = await import('./web/verify.js'), cap = Math.round(132.8 * q.steps[0].coil.carriage_steps_per_mm);
    const ok = await verifyMovements(q.steps, q.bobbins, { capSteps: cap }); assert.ok(ok.ok, ok.issues.join('; ')); assert.ok(ok.seconds > 0);
    assert.ok(!(await verifyMovements(q.steps, q.bobbins, { capSteps: 1000 })).ok, 'travel too short');
    const wrong = structuredClone(q.steps); wrong.find((s) => s.type === 'move').move.cruise_steps += 40;
    assert.ok(!(await verifyMovements(wrong, q.bobbins, { capSteps: cap })).ok, 'move lands elsewhere');
  }
  assert.equal(q.parts.length, 15);                               // 12 bobbin halves, 2 spacers between and one from the coupler
  assert.equal(q.parts[0].kind, 'spacer'); assert.ok(q.parts[0].lead && Math.abs(q.parts[0].spec.lengthMm - (28.3 + 10 - 9.5)) < 1e-6 && q.parts[0].file === '01_spacer-coupler-1.step'); assert.deepEqual(q.coils.map((c) => c.file), ['01_coil-1.step', '02_coil-2.step', '03_coil-3.step']); assert.ok(q.coils.every((c) => c.spec.buildMm > 0 && c.spec.widthMm > 0 && c.spec.widthMm <= c.spec.lengthMm)); assert.equal(q.parts[1].file, '02_bobbin-1_left_top.step'); assert.equal(q.parts[5].file, '06_spacer-1-2.step'); assert.deepEqual(q.steps.map((s) => s.type), ['wind', 'move', 'wind', 'move', 'wind']);
  assert.ok(q.steps.filter((s) => s.type === 'wind').every((s, i) => (i === 0) === (s.coil.start_offset_steps > 0)));
  for (const s of q.steps) assert.equal(s.coil ? validateCoil(s.coil, 2048) : validateMove(s.move, 2048), null);
  const d = deriveFirmware(DEFAULT_CONFIG), home = buildHomeFrame(buildHome({ homeSps: 3000, backoffMm: 3, maxHomeMm: 450 }, d.defs));
  fs.writeFileSync(path.join(tmp, 'in.bin'), Buffer.concat([home, ...q.steps.map((s) => Buffer.from(s.coil ? buildWindFrame(s.coil) : buildMoveFrame(s.move)))]));
  execFileSync(exe, ['trace.txt', 'in.bin', 'reply.bin'], { cwd: tmp });
  const reply = fs.readFileSync(path.join(tmp, 'reply.bin'));
  let passes = 0;
  for (let i = 0; i + 34 <= reply.length; i++) if (reply.toString('latin1', i, i + 4) === 'CWMR') { const f = reply.readUInt16LE(i + 8); assert.ok(!(f & (4 | 64)), 'NAK or FAULT'); if ((f & 48) === 48) passes++; }
  assert.equal(passes, 5);
  const m = new Machine(DEFAULT_CONFIG);
  let net = 0, prev = m.spindleDeg;
  for (const line of fs.readFileSync(path.join(tmp, 'trace.txt'), 'utf8').split('\n')) { if (!line) continue; const [t, pin, lvl] = line.split(' ').map(Number); m.gpioOut(t, pin, lvl); }
  assert.deepEqual(m.failures, []);
  const [a, b, c] = q.bobbins, turns = (x) => x.coil.turns_per_layer * x.coil.layer_count;
  assert.ok(Math.abs(m.spindleDeg / 360 - (turns(a) - turns(b) + turns(c))) < 1e-6, 'net spindle turns');
  assert.ok(Math.abs(m.carriageMm - (54.5 + c.startMm)) < 0.05, `carriage ended at ${m.carriageMm}`);
  assert.ok(Math.abs(b.startMm - (a.startMm + 8 + 2 * 9.5 + 5)) < 1e-9);   // winding length + two clamped ends + spacer
  assert.match(sequenceHeader(q.steps), /move_to_coil_2[\s\S]*coil_3/);
  const errors = (list, j = {}) => buildSequence(list, j, machine, sCurveSteps).errors.join();
  assert.match(errors(bobbins, { spacerMm: 1 }), /spacer/);
  assert.match(errors([{ ...bobbins[0], layers: 2 }, bobbins[1]]), /odd number of layers/);
  assert.match(errors([{ ...DEFAULT_DESIGN, radiusMm: 40 }]), /too big to turn/);
  assert.deepEqual(buildSequence([{ ...DEFAULT_DESIGN, radiusMm: 40 }], {}, machine, sCurveSteps).parts, []);
  assert.match(errors(Array(5).fill(DEFAULT_DESIGN)), /cannot reach|does not fit/);
  console.log(`sequence ok: 3 bobbins, carriage ended at ${m.carriageMm.toFixed(3)} mm`);
}
// the number of bobbins is capped by the carriage reach and the rod length
{
  const { buildSequence, roomFor, newLengthMm, bobbinSpec } = await import('./web/coil.js');
  const d = { ...DEFAULT_DESIGN };
  assert.equal(roomFor([], {}, d), 2);                                   // two 30 mm coils in 132.8 mm of reach
  assert.equal(roomFor([d, d], {}, d), 0);
  assert.ok(newLengthMm([d, d], {}) < 30);
  assert.equal(roomFor([], { reachMm: 220, rodLengthMm: 330, railLengthMm: 320 }, d), 4);   // longer machine, more coils
  assert.equal(roomFor([], { reachMm: 220, rodLengthMm: 120, railLengthMm: 320 }, d), 1);   // the rod is then the limit
  for (const job of [{}, { reachMm: 220, rodLengthMm: 330, railLengthMm: 320 }, { reachMm: 220, rodLengthMm: 150, spacerMm: 2, railLengthMm: 320 }]) {   // the cap agrees with the full check
    const n = roomFor([], job, d);
    assert.deepEqual(buildSequence(Array(n).fill(d), job, machine, sCurveSteps).errors, [], JSON.stringify(job));
    assert.match(buildSequence(Array(n + 1).fill(d), job, machine, sCurveSteps).errors.join(), /cannot reach|does not fit/, JSON.stringify(job));
  }
  // the rail: its position shifts the windings along the spindle, its length limits the reach
  const errors = (j, list = [d]) => buildSequence(list, j, machine, sCurveSteps).errors.join();
  assert.match(errors({ reachMm: 165 }), /off a 250 mm rail/);
  assert.equal(errors({ reachMm: 165, railLengthMm: 300 }), '');
  assert.match(errors({ railStartMm: 160 }), /extrusion/);
  assert.match(errors({ railStartMm: 40 }), /coupler/);
  assert.equal(roomFor([], { railStartMm: 140, rodLengthMm: 150 }, d), 1);   // rail further out: less rod left beyond home
  assert.equal(roomFor([], { rodLengthMm: 150 }, d), 2);
  assert.ok(bobbinSpec({ ...d, radiusMm: 4 }, 8, 0.45).grooveFloor >= 4.1 + 2.5, 'narrow clamps keep 2.5 mm under the groove');
  console.log('cap ok');
}
// force estimate against textbook results
{
  const F = await import('./web/force.js');
  const [K, E] = F.ellip(0.5); assert.ok(Math.abs(K - 1.8540746773) < 1e-8 && Math.abs(E - 1.3506438810) < 1e-8, 'elliptic integrals');
  // a long solenoid: B at the centre = mu0 N I / sqrt(L^2 + 4 a^2)
  const sol = F.sheet(0.01, -0.02, 0.02, 500, 200), exact = F.MU0 * 500 / Math.hypot(0.04, 0.02);
  assert.ok(Math.abs(F.field(sol, 0, 0)[1] / exact - 1) < 0.002, 'solenoid centre field');
  // field components agree with the flux function: Bz = (1/r) dpsi/dr
  const r = 0.004, z = 0.013, h = 1e-6, dpsi = (F.field(sol, r + h, z)[2] - F.field(sol, r - h, z)[2]) / (2 * h);
  assert.ok(Math.abs(dpsi / r / F.field(sol, r, z)[1] - 1) < 1e-4, 'psi vs Bz');
  const d = { ...DEFAULT_DESIGN, radiusMm: 8, awg: 28, lengthMm: 10, layers: 4 };
  const P = { ...F.DEFAULT_FORCE, target: 'magnet', pieceRadiusMm: 1, pieceLengthMm: 2 };
  // far away a small magnet and the coil are two dipoles: F = 3 mu0 m1 m2 / (2 pi x^4)
  const s = F.solve(d, P, 150, true), el = s.el, m1 = el.I * el.tpl * Array.from({ length: el.layers }, (_, l) => Math.PI * ((el.surface + el.wire * (l + 0.5)) / 1000) ** 2).reduce((a, b) => a + b);
  const x = (el.faceZ + 150 + 1) / 1000, m2 = P.br / F.MU0 * Math.PI * 1e-6 * 0.002, dip = 3 * F.MU0 * m1 * m2 / (2 * Math.PI * x ** 4);
  assert.ok(Math.abs(Math.abs(s.force) / dip - 1) < 0.02, `dipole limit ${s.force} vs ${dip}`);
  assert.ok(s.force < 0 && F.solve(d, { ...P, polarity: -1 }, 150).force > 0, 'attract / repel');
  const Q = { ...F.DEFAULT_FORCE };
  const mid = -(2 * el.faceZ + Q.pieceLengthMm) / 2;
  assert.ok(Math.abs(F.solve(d, Q, mid, true).force) < 1e-6, 'a centred plunger feels no force');
  assert.ok(F.solve(d, Q, 2).force < 0, 'a plunger outside is pulled in');
  const air = F.solve(d, { ...Q, target: 'plate' }, 1).force, iron = F.solve(d, { ...Q, target: 'plate', core: 'iron' }, 1).force;
  assert.ok(air < 0 && iron < air, 'plate is attracted, more with an iron core');
  assert.ok(Math.abs(el.R - F.RHO_CU * el.lengthM / (Math.PI * (el.bare / 2000) ** 2)) < 1e-9 && el.I <= Q.ampLimit);
  // the magnet with no plate, by forces on the coil, agrees with the pole model used for a bare magnet
  {
    const N = { ...P, target: 'magnet', pieceRadiusMm: 5, pieceLengthMm: 10 }, bare = F.solve(d, N, 5, true);
    const near = (bare.el.faceZ + 5) / 1000, sheetLoops = F.sheet(0.005, near, near + 0.01, N.br / F.MU0 * 0.01, 30);
    const coil = F.coilLoops(bare.el, bare.el.I, 30, 12), lorentz = coil.reduce((t, L) => t + L.I * 2 * Math.PI * L.a * F.field(sheetLoops, L.a, L.z)[0], 0);
    assert.ok(Math.abs(lorentz / bare.force - 1) < 0.03, `reciprocity ${lorentz} vs ${bare.force}`);
    const backed = F.solve(d, { ...N, target: 'backed', plateRadiusMm: 15, plateThickMm: 4 }, 5, true);
    assert.ok(Math.sign(backed.force) === Math.sign(bare.force) && Math.abs(backed.force) > Math.abs(bare.force), `back iron strengthens ${backed.force} vs ${bare.force}`);
    assert.ok(F.solve(d, { ...N, target: 'backed', plateRadiusMm: 15, plateThickMm: 0.5 }, 5).notes.some((n) => /thin/.test(n)), 'thin plate warns');
    assert.ok(F.solve(d, { ...N, target: 'backed', plateRadiusMm: 15, plateThickMm: 4, volts: 1e-9 }, 2).force > -1e-6, 'no current, (almost) no force');
  }
  // pieces off the axis: sideways force
  {
    const N = { ...P, target: 'magnet', pieceRadiusMm: 3, pieceLengthMm: 6, pieceOffsetMm: 5 };
    for (const target of ['plunger', 'plate', 'magnet', 'backed']) {
      const q = { ...N, target, plateRadiusMm: 14, plateThickMm: 4 }, on = F.solve(d, { ...q, pieceOffsetMm: 0 }, 3), up = F.solve(d, q, 3), down = F.solve(d, { ...q, pieceOffsetMm: -5 }, 3);
      assert.ok(Math.abs(on.side) < 1e-9, `${target}: no sideways force on the axis (${on.side})`);
      assert.ok(Math.abs(up.side + down.side) < 1e-6 * Math.abs(up.side) + 1e-12 && Math.abs(up.side) > 0, `${target}: mirror symmetry ${up.side} ${down.side}`);
      const near = F.solve(d, { ...q, pieceOffsetMm: 0.001 }, 3);
      assert.ok(Math.abs(near.force / on.force - 1) < 0.02, `${target}: axial force is continuous ${near.force} vs ${on.force}`);
      if (target !== 'magnet' && target !== 'backed') assert.ok(up.side < 0, `${target}: iron outside the coil is pulled back to the axis (${up.side})`);
    }
    // the magnet's sideways force is the change of the coil's flux through it (virtual work)
    const s = F.solve(d, N, 3, true), coil = F.coilLoops(s.el, s.el.I, 14, 6), near = (s.el.faceZ + 3) / 1000, M = N.br / F.MU0;
    const flux = (o) => { let sum = 0; for (let k = 0; k < 14; k++) for (let i = 0; i < 40; i++) for (let j = 0; j < 60; j++) { const r = 0.003 * (i + 0.5) / 40, t = 2 * Math.PI * (j + 0.5) / 60; sum += F.field(coil, Math.hypot(o + r * Math.cos(t), r * Math.sin(t)), near + 0.006 * (k + 0.5) / 14)[1] * r * (0.003 / 40) * (2 * Math.PI / 60) * (0.006 / 14); } return sum; };
    const want = M * (flux(0.005 + 1e-5) - flux(0.005 - 1e-5)) / 2e-5;
    assert.ok(Math.abs(s.side / want - 1) < 0.02, `magnet sideways ${s.side} vs ${want}`);
    // inside the bore the offset is limited to the clearance
    const inside = F.solve(d, { ...N, target: 'plunger', pieceOffsetMm: 5 }, -4);
    assert.ok(Math.abs(inside.offsetMm - (N.boreMm - 3)) < 1e-9 && F.maxOffset(d, N, 3) > 5, `offset in the bore ${inside.offsetMm}`);
    console.log('sideways ok');
  }
  // one repeating unit of a Halbach array
  {
    const H = { ...P, target: 'halbach', br: 1.2, halbachWMm: 6, halbachHMm: 6, halbachDMm: 20, offsetMm: 0 };
    const blocks = F.halbachBlocks(H, 0);
    const mag = (x, z) => Math.hypot(...blocks.map((k) => F.blockField(k, x, 0, z)).reduce((t, b) => t.map((v, i) => v + b[i]), [0, 0, 0]));
    const xs = Array.from({ length: 21 }, (_, i) => -0.009 + i * 0.0009), strong = xs.reduce((t, x) => t + mag(x, -0.003), 0), weak = xs.reduce((t, x) => t + mag(x, 0.009), 0);
    assert.ok(strong > 2 * weak, `strong side faces the coil: ${strong / weak}`);
    // a block agrees with its surface-current cylinder far away (dipole), and its field has no divergence
    const k = { x: 0, y: 0, z: 0, w: 0.004, d: 0.004, h: 0.004, mx: 0, mz: 1e6 }, far = F.blockField(k, 0, 0, 0.1)[2], m = 1e6 * 0.004 ** 3;
    assert.ok(Math.abs(far / (F.MU0 * m / (2 * Math.PI * 0.1 ** 3)) - 1) < 0.01, 'dipole limit of a block');
    const h = 1e-6, at = [0.003, 0.002, -0.005], div = [0, 1, 2].reduce((t, i) => { const a = [...at], b = [...at]; a[i] += h; b[i] -= h; return t + (F.blockField(k, ...a)[i] - F.blockField(k, ...b)[i]) / (2 * h); }, 0);
    assert.ok(Math.abs(div) < 1e-3, 'div B ' + div);
    // same answer for the sideways-magnetised faces
    const kx = { ...k, mx: 1e6, mz: 0 };
    assert.ok(Math.abs(F.blockField(kx, 0.1, 0, 0)[0] / far - 1) < 0.01);
    const centre = F.solve(d, H, 2), left = F.solve(d, { ...H, offsetMm: -6 }, 2), right = F.solve(d, { ...H, offsetMm: 6 }, 2);
    assert.ok(Math.abs(centre.force) < 1e-3 * Math.abs(left.force), 'no push under the sideways middle block');
    assert.ok(Math.abs(left.force + right.force) < 1e-6 * Math.abs(left.force) + 1e-12 && Math.abs(left.side - right.side) < 1e-6 * Math.abs(left.side) + 1e-12, 'mirror symmetry');
    assert.ok(Math.abs(centre.side) > 0);
    // both forces agree with force = current x change of the magnets' flux through the coil (virtual work)
    const loop = [{ a: 0.008, z: 0, I: 1 }], three = F.halbachBlocks({ ...H, offsetMm: -2 }, 0.004);
    const flux = (dx, dz) => { let sum = 0; const nr = 60, nt = 120; for (let i = 0; i < nr; i++) for (let j = 0; j < nt; j++) { const r = 0.008 * (i + 0.5) / nr, t = 2 * Math.PI * (j + 0.5) / nt; for (const k of three) sum += F.blockField(k, dx + r * Math.cos(t), r * Math.sin(t), dz)[2] * r * (0.008 / nr) * (2 * Math.PI / nt); } return sum; };
    const e = 1e-5, [fx, fz] = F.loopForce(loop, three, 180);
    for (const [name, got, want] of [['across', fx, (flux(e, 0) - flux(-e, 0)) / (2 * e)], ['along', fz, (flux(0, e) - flux(0, -e)) / (2 * e)]]) assert.ok(Math.abs(got / want - 1) < 0.01, `${name}: ${got} vs ${want}`);
    console.log(`halbach ok: strong/weak side ${(strong / weak).toFixed(1)}, push ${left.force.toExponential(2)} N, sideways ${centre.side.toExponential(2)} N`);
  }
  console.log(`force ok: plunger ${F.solve(d, Q, 0).force.toExponential(2)} N, plate air/iron ${air.toExponential(2)}/${iron.toExponential(2)} N`);
}
// ---------------------------------------------------------------- motor
{
  const M = await import('./web/motor.js'), { coilElectrics } = await import('./web/force.js'), { DEFAULT_DESIGN } = await import('./web/coil.js');
  const design = { ...DEFAULT_DESIGN, radiusMm: 8, awg: 28, lengthMm: 8, layers: 7 };
  const p = { ...M.DEFAULT_MOTOR, rpm: 300 }, el = coilElectrics(design, { ...p, boreMm: 4 });
  // Halbach: the strong side faces the coil
  const mags = M.buildMagnets(p, el), z = (el.width / 2 + p.gapMm) / 1000, back = z + (p.magnetThickMm + 2 * p.gapMm) / 1000;
  const peakB = (h) => Math.max(...Array.from({ length: 40 }, (_, i) => Math.hypot(...M.rotorField(mags, [p.radiusMm / 1000, 0, h], i * Math.PI / 200))));
  assert.ok(peakB(z) > 4 * peakB(back), 'strong side toward the coil');
  // flux slope against the force on the wire: torque on the turns = -I dflux/dangle of the rotor
  for (const magnets of ['halbach', 'alternating']) {
    const q = { ...p, magnets }, ms = M.buildMagnets(q, el), s = M.solveMotor(design, q), pp = s.layout.pp;
    const x = 0.7, phi = x / pp, R = q.radiusMm / 1000, NA = 36, NR = 10, NL = 10;
    let torque = 0;
    for (let l = 0; l < NR; l++) for (let k = 0; k < NL; k++) for (let i = 0; i < NA; i++) {
      const a = (el.surface + (el.outer - el.surface) * (l + 0.5) / NR) / 1000, zz = (-el.width / 2 + el.width * (k + 0.5) / NL) / 1000, t = 2 * Math.PI * (i + 0.5) / NA;
      const P = [R + a * Math.cos(t), a * Math.sin(t), zz], B = M.rotorField(ms, P, phi), ds = 2 * Math.PI * a / NA * el.turns / (NR * NL), dl = [-Math.sin(t) * ds, Math.cos(t) * ds, 0];
      const F = [dl[1] * B[2] - dl[2] * B[1], dl[2] * B[0] - dl[0] * B[2], dl[0] * B[1] - dl[1] * B[0]];
      torque += P[0] * F[1] - P[1] * F[0];
    }
    const virtual = -pp * M.slope(s.flux, x);
    assert.ok(Math.abs(torque - virtual) < 0.04 * Math.abs(virtual), `${magnets}: force ${torque} against flux slope ${virtual}`);
  }
  // a balanced winding, a steady torque, and power that adds up
  const s = M.solveMotor(design, p);
  assert.ok(s.balanced && s.torque > 0 && s.ripple < 0.05, `torque ${s.torque} ripple ${s.ripple}`);
  assert.deepEqual([0, 1, 2].map((j) => s.plan.filter((c) => c.phase === j).length), [4, 4, 4]);
  const inPower = 1.5 * s.I * s.emfPeak;
  assert.ok(Math.abs(inPower - s.mech) < 0.03 * s.mech, `electrical ${inPower} against mechanical ${s.mech}`);
  assert.ok(Math.abs(M.solveMotor(design, { ...p, advanceDeg: 60 }).torque / s.torque - 0.5) < 0.05, 'phase advance');
  assert.ok(M.solveMotor(design, { ...p, rpm: 1e5 }).I === 0, 'no current above the supply');
  assert.ok(M.solveMotor(design, { ...p, coils: 10 }).errors.length === 1);
  for (const o of [{ discs: 2 }, { stator: 'iron' }, { type: 'radial' }, { type: 'radial', rotor: 'inrunner' }, { drive: 'dc' }]) {
    const r = M.solveMotor(design, { ...p, ...o });
    assert.ok(!r.errors.length && r.emfPeak > 0 && Number.isFinite(r.axialPeak), JSON.stringify(o));
  }
  // the coil shape follows the motor: it fills its sector, and a wire build that does not fit is refused
  {
    const t = M.coilShapeFor(p, design), h = design.layers * M.insulatedFor(design);
    assert.equal(t.shape, 'trapezoid');
    assert.ok(t.trapInnerMm > 0 && t.trapInnerMm < 60, `inner ${t.trapInnerMm}`);
    assert.ok(t.trapOuterMm > t.trapInnerMm && Math.abs(t.trapHeightMm + 2 * h - p.magnetDepthMm) < 0.02);
    const dense = M.solveMotor({ ...design, ...t }, p);
    assert.ok(!dense.errors.length && dense.notes.every((n) => !/overlap/.test(n)), JSON.stringify(dense.notes));
    assert.ok(M.coilShapeFor({ ...p, coils: 90 }, design).error, 'too many coils for the winding');
    const r = M.coilShapeFor({ ...p, type: 'radial' }, design);
    assert.equal(r.shape, 'rect'); assert.ok(Math.abs(r.rectLengthMm + 2 * h - p.coilLengthMm) < 0.02 && Math.abs(r.rectHeightMm + 2 * h - p.coilHeightMm) < 0.02);
    assert.ok(!M.solveMotor({ ...design, ...r }, { ...p, type: 'radial' }).errors.length);
    // the outrunner's coils point at the shaft: a long winding is capped so the inner ends clear each other
    const capped = M.coilShapeFor({ ...p, type: 'radial', rotor: 'outrunner' }, { ...design, lengthMm: 60 });
    assert.ok(capped.lengthMm > 1 && capped.lengthMm < 60, `cap ${capped.lengthMm}`);
    const fit = M.solveMotor({ ...design, ...capped }, { ...p, type: 'radial', rotor: 'outrunner' });
    assert.ok(!fit.errors.length && !(fit.overlap > 0), `still overlaps ${fit.overlap}`);
    assert.ok(M.coilShapeFor({ ...p, type: 'radial', rotor: 'outrunner', radiusMm: 8 }, design).error, 'radius too small for the coils');
  }
  console.log(`motor ok: ${(s.torque * 1000).toFixed(1)} mNm, ${s.kv.toFixed(0)} rpm/V`);
}
console.log('coil designer tests passed');
