// End-to-end without QEMU: design -> struct -> frame -> reference firmware logic on the PC -> machine model.
// Needs the simulator next door (SIM_DIR, default ../sim) and gcc.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildCoil, outline, perimeterMm, sequenceHeader, DEFAULT_DESIGN } from './web/coil.js';

const here = path.dirname(fileURLToPath(import.meta.url)), sim = path.resolve(process.env.SIM_DIR || path.join(here, '..', 'sim'));
const { sCurveSteps, buildWindFrame, buildHome, buildHomeFrame, validateCoil, crc32 } = await import(path.join(sim, 'web/scurve.js'));
const { Machine, DEFAULT_CONFIG } = await import(path.join(sim, 'web/model.js'));
const { deriveFirmware } = await import(path.join(sim, 'web/fwconfig.js'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coil-'));
const fw = path.join(sim, 'firmware'), exe = path.join(tmp, 'fw_host');
execFileSync('gcc', ['-O1', '-I' + path.join(fw, 'host_test/stubs'), '-I' + path.join(fw, 'main'), '-include', 'stdlib.h', '-o', exe, path.join(fw, 'main/main.c'), path.join(fw, 'host_test/harness.c'), '-lm']);
const machine = { timer_hz: 1e6, mp_max: 2048, steps_per_rev: 800, carriage_steps_per_mm: 800 };

// geometry: the sampled outline has the perimeter the formula says, for circles and rounded polygons with an offset
for (const d of [{ shape: 'circle', radiusMm: 12 }, { shape: 'polygon', sides: 4, insetMm: 10, filletMm: 3 }, { shape: 'polygon', sides: 6, insetMm: 9, filletMm: 0 }]) {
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
run({ shape: 'polygon', sides: 3, insetMm: 8, filletMm: 1, awg: 32, lengthMm: 4, layers: 4, spindleDir: 0, velocityMmS: 200 });
// the bobbin may be as small as the 8 mm shaft, not smaller
for (const [d, ok] of [[{ radiusMm: 4 }, true], [{ radiusMm: 3.5 }, false], [{ shape: 'polygon', insetMm: 4, filletMm: 1 }, true], [{ shape: 'polygon', insetMm: 3.9, filletMm: 1 }, false]]) {
  const b = buildCoil({ ...DEFAULT_DESIGN, ...d }, machine, sCurveSteps);
  assert.equal(b.errors.some((e) => /radius must be/.test(e)), !ok, JSON.stringify(d) + ' ' + b.errors);
}
// three bobbins: coil, move, coil, move, coil in one firmware session
{
  const { buildSequence } = await import('./web/coil.js'), { buildMoveFrame, validateMove } = await import(path.join(sim, 'web/scurve.js'));
  const bobbins = [{ ...DEFAULT_DESIGN, radiusMm: 8, awg: 24, lengthMm: 8, layers: 2, velocityMmS: 200 },
    { ...DEFAULT_DESIGN, shape: 'polygon', sides: 4, insetMm: 7, filletMm: 1, awg: 26, lengthMm: 6, layers: 1, velocityMmS: 200, spindleDir: 0 },
    { ...DEFAULT_DESIGN, radiusMm: 10, awg: 28, lengthMm: 5, layers: 3, velocityMmS: 200 }];
  const q = buildSequence(bobbins, { offsetMm: 10, gapMm: 5 }, machine, sCurveSteps);
  assert.deepEqual(q.errors, []); assert.deepEqual(q.steps.map((s) => s.type), ['wind', 'move', 'wind', 'move', 'wind']);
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
  assert.ok(Math.abs(m.carriageMm - (54.5 + c.startMm + c.stats.travelMm)) < 0.05, `carriage ended at ${m.carriageMm}`);
  assert.ok(Math.abs(b.startMm - (a.startMm + a.stats.travelMm + 5)) < 1e-9);
  assert.match(sequenceHeader(q.steps), /move_to_coil_2[\s\S]*coil_3/);
  assert.match(buildSequence(bobbins, { offsetMm: 10, gapMm: 2 }, machine, sCurveSteps).errors.join(), /gap/);
  assert.match(buildSequence(Array(8).fill({ ...DEFAULT_DESIGN, lengthMm: 30 }), {}, machine, sCurveSteps).errors.join(), /cannot reach/);
  console.log(`sequence ok: 3 bobbins, carriage ended at ${m.carriageMm.toFixed(3)} mm`);
}
console.log('coil designer tests passed');
