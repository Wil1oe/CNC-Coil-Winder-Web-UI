// Replays the GPIO trace produced by firmware/run_host_test.sh through the browser's machine model
// (using the default wiring) and checks it agrees and that nothing crashed.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { Machine } from './web/model.js';
const m = new Machine();
const lines = fs.readFileSync(new URL('./firmware/build_host/trace.txt', import.meta.url), 'utf8').trim().split('\n');
let minX = 1e9, maxX = -1e9, swNearSeen = false, swFarSeen = false;
for (const l of lines) {
  const [t, pin, lvl] = l.split(' ').map(Number);
  m.gpioOut(t, pin, lvl);
  minX = Math.min(minX, m.carriageMm); maxX = Math.max(maxX, m.carriageMm);
  swNearSeen ||= m.pressed.swNear; swFarSeen ||= m.pressed.swFar;
}
console.log(`events=${lines.length} carriage=${m.carriageMm.toFixed(4)} mm  spindle=${(m.spindleDeg / 360).toFixed(4)} turns  range=${minX.toFixed(2)}..${maxX.toFixed(2)} mm`);
console.log('failures:', m.failures, ' warnings:', m.warnings);
assert.ok(!m.crashed, 'model flagged a crash');
assert.ok(swNearSeen && swFarSeen, 'homing should press both switches (it measures the travel)');
assert.ok(Math.abs(m.spindleDeg / 360 - 20) < 1e-6, 'spindle turns (default motion: 20 turns)');
assert.ok(Math.abs(m.carriageMm - 104.4987) < 0.01, 'carriage ends 40000 steps (50 mm) past the near switch');
assert.ok(minX >= 54.5 - 0.05 && maxX < 190.3 + 0.05, 'carriage stayed within the switch trip points');
assert.equal(m.warnings.length, 0);
console.log('firmware trace replay OK');
