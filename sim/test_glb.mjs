// Verifies the node names / transforms the viewer relies on, using three's loader (no GPU needed).
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from './web/vendor/three/examples/jsm/loaders/GLTFLoader.js';
import assert from 'node:assert/strict';
const buf = fs.readFileSync(new URL('./web/model.glb', import.meta.url));
const gltf = await new Promise((res, rej) => new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res, rej));
const scene = gltf.scene; scene.updateMatrixWorld(true);
const get = (n) => scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n));
const need = ['carriage_group', 'lead-screw_29', 'Rigid-Shaft-Coupler_19', 'Rigid-Shaft-Coupler (1)_23', '8mm-Steel-Rod_24', 'Shaft-Collar (1)_25', 'Limit-Switch_16', 'Limit-Switch_Right_18',
  'M3_Washer_58', 'M3x8_Bolt_59', '2020_M3_Tnut_60', 'M3_Washer_61', 'M3x8_Bolt_62', '2020_M3_Tnut_63', 'M3_Washer_64', 'M3x8_Bolt_65', '2020_M3_Tnut_66', 'M3_Washer_67', 'M3x8_Bolt_68', '2020_M3_Tnut_69'];
for (const n of need) assert.ok(get(n), 'missing node ' + n);
// rotation axis of lead screw & spindle rod must pass through the node origin along X: check mesh bbox centre (local) has y,z ~ 0
for (const n of ['lead-screw_29', '8mm-Steel-Rod_24', 'Rigid-Shaft-Coupler_19']) {
  const o = get(n); const bb = new THREE.Box3(); o.traverse(m => { if (m.isMesh) { m.geometry.computeBoundingBox(); bb.union(m.geometry.boundingBox); } });
  const c = bb.getCenter(new THREE.Vector3()); console.log(n.padEnd(26), 'local bbox centre', c.toArray().map(v => +v.toFixed(2)).join(', '));
  assert.ok(Math.abs(c.y) < 0.5 && Math.abs(c.z) < 0.5, n + ' not centred on its X axis');
}
// world positions of the carriage nut at both ends
const g = get('carriage_group'); const nut = get('Lead-Screw-Nut_33');
for (const x of [54.5, 190.3]) { g.position.x = x; scene.updateMatrixWorld(true); console.log('carriage_group x=', x, ' nut world x=', new THREE.Vector3().setFromMatrixPosition(nut.matrixWorld).x.toFixed(2)); }
// spindle end mount must clear the lead-screw end support after the viewer's model edit
import { applySpindleEndShift, SPINDLE_END_SHIFT_MM } from './web/modelmods.js';
const san = THREE.PropertyBinding.sanitizeNodeName.bind(THREE.PropertyBinding);
const box = (n) => new THREE.Box3().setFromObject(get(n));
const before = box('End-Bearing-Mount_4').intersectsBox(box('End-Support_5'));
const missing = applySpindleEndShift(scene, san); scene.updateMatrixWorld(true);
assert.deepEqual(missing, [], 'nodes missing for the spindle end shift: ' + missing);
const mountBox = box('End-Bearing-Mount_4'), supBox = box('End-Support_5'), rodBox = box('8mm-Steel-Rod_24');
console.log('end mount overlaps lead-screw end support: before', before, ' after', mountBox.intersectsBox(supBox), ' X gap', (supBox.min.x - mountBox.max.x).toFixed(1), 'mm; rod x', rodBox.min.x.toFixed(1), '..', rodBox.max.x.toFixed(1));
assert.ok(before && !mountBox.intersectsBox(supBox) && supBox.min.x - mountBox.max.x >= 1, 'mount still conflicts with the lead-screw end support');
assert.ok(Math.abs(rodBox.min.x - 106) < 0.5 && Math.abs(rodBox.max.x - (356 + SPINDLE_END_SHIFT_MM)) < 0.5, 'rod end should follow the mount');
for (const n of ['Shaft-Collar_27', 'Steel-Rod-Bearing-Spacer_26']) assert.ok(box(n).max.x <= rodBox.max.x + 0.5, n + ' beyond the rod end');
console.log('GLB checks passed');
