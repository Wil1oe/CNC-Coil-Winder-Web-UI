import assert from 'node:assert/strict';
import { Machine, DEFAULT_CONFIG, moveRail } from './web/model.js';
const clone = (o) => JSON.parse(JSON.stringify(o));
let t = 0;
function pulses(m, step, n, dir, dirPin) {
  m.gpioOut(t, dirPin, dir);
  for (let i = 0; i < n; i++) { m.gpioOut(t += 50e3, step, 1); m.gpioOut(t += 50e3, step, 0); }
}
const C = { step: 4, dir: 5, en: 6 }, S = { step: 7, dir: 10, en: 1 };
const enable = (m) => { m.gpioOut(0, C.en, 0); m.gpioOut(0, S.en, 0); };

// 1. defaults: 4 microsteps -> 800 steps/mm, spindle 800 steps/rev
let m = new Machine(); enable(m);
assert.equal(m.microsteps('drvC'), 4);
pulses(m, C.step, 800, 1, C.dir); assert.ok(Math.abs(m.carriageMm - 101) < 1e-9, m.carriageMm);
pulses(m, S.step, 800, 1, S.dir); assert.ok(Math.abs(m.spindleDeg - 360) < 1e-9);

// 2. switches: NO->GPIO with pull-up. idle high, pressed (carriage at near trip) low
m = new Machine(); enable(m);
assert.equal(m.gpioInput(0), 1); assert.equal(m.gpioInput(3), 1);
pulses(m, C.step, 800 * 46, 0, C.dir);                 // 100 -> 54.0 mm  (past near trip 54.5)
assert.equal(m.gpioInput(0), 0, 'near switch should read low'); assert.equal(m.gpioInput(3), 1);
pulses(m, C.step, 800 * 2, 1, C.dir);                  // back off
assert.equal(m.gpioInput(0), 1);
// far switch at 54.5+135.8 = 190.3
pulses(m, C.step, Math.round(800 * 137), 1, C.dir);    // -> ~191
assert.equal(m.gpioInput(3), 0);
assert.ok(!m.crashed);

// 3. crash flagged when overrunning the far end (margin 5 mm)
pulses(m, C.step, 800 * 6, 1, C.dir); assert.ok(m.crashed, 'expected crash'); console.log(m.failures[0]);

// 4. direction toggle inverts motion
let c = clone(DEFAULT_CONFIG); c.mech.carriageDirHighAway = false;
m = new Machine(c); enable(m); pulses(m, C.step, 800, 1, C.dir);
assert.ok(Math.abs(m.carriageMm - 99) < 1e-9);

// 5. microstep pins: MS1=3V3, MS2=GND -> 1/2 ; floating -> 1/8 ; MS from a GPIO
c = clone(DEFAULT_CONFIG);
c.wires = c.wires.filter(w => !w.includes('drvC.MS1') && !w.includes('drvC.MS2'));
m = new Machine(c); assert.equal(m.microsteps('drvC'), 8, 'floating MS = 00 = 1/8');
c.wires.push(['rail.3V3', 'drvC.MS1'], ['rail.GND', 'drvC.MS2']); m = new Machine(c); assert.equal(m.microsteps('drvC'), 2);
c.wires = c.wires.filter(w => !w.includes('drvC.MS1') && !w.includes('drvC.MS2')); c.wires.push(['esp.GPIO2', 'drvC.MS1'], ['rail.3V3', 'drvC.MS2']);
m = new Machine(c); m.gpioOut(0, 2, 1); assert.equal(m.microsteps('drvC'), 16); m.gpioOut(0, 2, 0); assert.equal(m.microsteps('drvC'), 4);

// 6. STEP while driver disabled does nothing; unwired STEP does nothing
m = new Machine(); m.gpioOut(0, C.en, 1); pulses(m, C.step, 100, 1, C.dir);
assert.equal(m.carriageMm, 100); assert.ok(m.warnings.length);

// 7. NC switch wiring reads inverted
c = clone(DEFAULT_CONFIG); c.wires = c.wires.filter(w => !w.includes('swNear.NO')); c.wires.push(['esp.GPIO0', 'swNear.NC']);
m = new Machine(c); assert.equal(m.gpioInput(0), 0, 'NC closed to GND when released'); enable(m);
pulses(m, C.step, 800 * 46, 0, C.dir); assert.equal(m.gpioInput(0), 1);
// 8. the linear rail: switches travel with it, and the carriage must stay on it
{
  const moved = moveRail(DEFAULT_CONFIG.mech, 93.1);
  assert.equal(moved.nearTripMm, 74.5); assert.equal(moved.startMm, 120); assert.equal(moved.spacingMm, 135.8);
  assert.deepEqual(moveRail(moved, 73.1), DEFAULT_CONFIG.mech);
  c = clone(DEFAULT_CONFIG); c.mech = moved; m = new Machine(c); enable(m);
  pulses(m, C.step, 800 * 46, 0, C.dir); assert.equal(m.gpioInput(0), 0, 'near switch trips 20 mm further out'); assert.deepEqual(m.failures, []);
  c = clone(DEFAULT_CONFIG); c.mech.railLengthMm = 180; m = new Machine(c); enable(m);       // block right edge: 100 + 113 = 213, rail ends at 253.1
  pulses(m, C.step, 800 * 41, 1, C.dir); assert.match(m.failures.join(), /ran off the far end of the rail/);
}
console.log('all model tests passed');
