// The Firmware testing tab (server started with --sim): the 3D winder, runs of the designed coils on the simulated firmware, manual
// moves and homing sent from the Setup tab, and the replay of what the machine did.
import * as THREE from 'three';
import { cadRun, download } from './cad.js';
import { themeValue } from './theme.js';
import { api, post } from './api.js';
import { describeStructs } from './spindle-view.js';
import { OrbitControls } from '/sim/vendor/three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from '/sim/vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { applySpindleEndShift, SPINDLE_END_PARTS, SPINDLE_END_SHIFT_MM } from '/sim/modelmods.js';
import { buildWindFrame, buildMoveFrame } from '/sim/scurve.js';
import { Machine } from '/sim/model.js';
import { deriveFirmware } from '/sim/fwconfig.js';
import { sequenceHeader, outline, END, FLANGE, CLAMP, ROD_LENGTH_MM, RAIL_START_MM, RAIL_LENGTH_MM } from './coil.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** shown: {settings, seq, loaded} - what the page wants run. -> the last tab's {show, clear, busy, active, configure, command} */
export function createSimTab({ shown, loadBatch, setupUi }) {
let status = null, config = setupUi.config;
const machine = new Machine(config);

// ---------------------------------------------------------------- what is loaded
let fitted3d = '';                                              // the view is re-framed when the machine's measurements change
const machineKey = () => [shown.settings?.rodLengthMm, config.mech.railStartMm, config.mech.railLengthMm, config.mech.spacingMm].join();
function refit() { const k = machineKey(); fitMachine(); if (fitted3d !== k) { fitted3d = k; framed = false; } }
function describe() {
  const { seq, loaded } = shown, n = seq.bobbins.length, m = loaded?.from === 'motor' ? loaded : null;
  const what = m ? `Motor coils: ${m.total} needed, ${m.done} wound. ${m.done >= m.total ? 'All done.' : job?.finished ? `Unload these, then wind the other ${m.total - m.done} in the next batch${Math.ceil((m.total - m.done) / m.size) > 1 ? 'es' : ''}.` : `This batch: ${n} (${n > 1 ? `coils ${m.done + 1} to ${m.done + n}` : `coil ${m.done + 1}`}), ${Math.ceil(m.total / m.size)} batches of up to ${m.size}.`}`
    : loaded ? `${n} bobbin${n > 1 ? 's' : ''} exported from the Coil tab.` : `Following the Coil tab: ${n} bobbin${n > 1 ? 's' : ''}.`;
  $('loaded').innerHTML = what + seq.errors.map((e) => `<div class="err">${e}</div>`).join('');
}
/** What a run would fit on the spindle: the bobbins with their windings and printed parts. */
function planJob(seq, settings) {
  const bobbins = seq.bobbins.map((b, i) => ({ design: structuredClone(settings.bobbins[i]), coil: seq.steps.find((s) => s.type === 'wind' && s.index === i).coil, startMm: b.startMm, spec: b.spec }));
  const parts = structuredClone(seq.parts), meshes = cadRun('mesh', parts);   // built while the firmware boots
  meshes.catch(() => {});
  return { bobbins, parts, meshes, a0: 0, key: JSON.stringify([seq.steps, seq.parts, settings.bobbins]) };
}
let preview = null;                                             // the bobbins shown on the spindle as soon as something is exported
function showPreview() {
  const { seq, settings, loaded } = shown;
  if (job || !loaded || !seq?.steps.length || seq.errors.length) return;
  const key = JSON.stringify([seq.steps, seq.parts, settings.bobbins]);
  if (preview?.key === key && shownBobbins.length) return;
  preview = planJob(seq, settings); fitBobbins(preview);
}
function show() {
  if (!shown.seq) return;
  if (!shown.seq.errors.some((m) => /rod|reach|rail/.test(m))) refit();
  $('struct').textContent = describeStructs(shown.seq.steps);
  describe(); buttons(); showPreview();
}
$('dljson').onclick = () => download('coils.json', JSON.stringify({ settings: shown.settings, steps: shown.seq.steps }, null, 1));
$('dlh').onclick = () => download('coil_design.h', sequenceHeader(shown.seq.steps));
$('dlbin').onclick = () => download('coil_frames.bin', new Blob(shown.seq.steps.map((s) => s.type === 'wind' ? buildWindFrame(s.coil) : buildMoveFrame(s.move))));
$('runMode').value = localStorage.coilRunMode || 'all';
$('runMode').onchange = () => { localStorage.coilRunMode = $('runMode').value; };
$('jumps').onclick = () => { if (tl.failAt == null) return; play.t = Math.max(TL.t[0] ?? 0, tl.failAt - 1e9); play.playing = true; };

// ---------------------------------------------------------------- 3D: the simulator's winder model + bobbin + wire feed
const viewEl = $('view');
let renderer = null;
try { renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(devicePixelRatio); viewEl.appendChild(renderer.domElement); }
catch (e) { $('hud').textContent = 'WebGL unavailable: no 3D view. ' + e.message; }
const scene = new THREE.Scene(); scene.background = new THREE.Color(themeValue(document.body, 'inset'));
// the whole machine from the front and above; it can be turned, but not dragged or zoomed
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 4000);
const controls = new OrbitControls(camera, renderer?.domElement || viewEl); controls.enablePan = false; controls.enableZoom = false;
const VIEW = new THREE.Vector3(0.3, 0.62, 0.72).normalize();
let model = null, framed = false, home = true;                    // home: nobody has turned it yet
/** Fits the machine into the window, above the player, seen from the current direction. */
function frameView(w, h) {
  const box = new THREE.Box3();
  if (model) box.setFromObject(model).expandByObject(feed); else box.set(new THREE.Vector3(0, -40, -100), new THREE.Vector3(400, 60, 60));
  const mid = box.getCenter(new THREE.Vector3()), dir = home ? VIEW : camera.position.clone().sub(controls.target).normalize();
  const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize(), up = dir.clone().cross(right);
  let wide = 1, tall = 1;                                          // half sizes of the box as seen
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    const p = new THREE.Vector3(x, y, z).sub(mid); wide = Math.max(wide, Math.abs(p.dot(right))); tall = Math.max(tall, Math.abs(p.dot(up)));
  }
  const PLAYER = 52, unit = 1.05 * Math.max(2 * wide / w, 2 * tall / Math.max(1, h - PLAYER));   // mm per pixel
  camera.left = -w * unit / 2; camera.right = w * unit / 2; camera.top = h * unit / 2; camera.bottom = -h * unit / 2; camera.zoom = 1;
  const target = mid.addScaledVector(up, -PLAYER * unit / 2);
  controls.target.copy(target); camera.position.copy(target).addScaledVector(dir, 1500); camera.updateProjectionMatrix(); controls.update();
  framed = true;
}
controls.addEventListener('start', () => { home = false; });
$('reset').onclick = () => { home = true; framed = false; };
const maximise = (on) => { viewEl.parentElement.classList.toggle('max', on); $('backdrop').hidden = !on; $('max').textContent = on ? '✕' : '⤢'; $('max').title = on ? 'Close' : 'Enlarge the 3D view'; };
$('max').onclick = () => maximise(!viewEl.parentElement.classList.contains('max'));
$('backdrop').onclick = () => maximise(false);
addEventListener('keydown', (e) => { if (e.key === 'Escape') maximise(false); });
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(200, 400, 300); scene.add(dl);
scene.add(new THREE.GridHelper(800, 40, themeValue(document.body, 'line'), themeValue(document.body, 'line')).translateY(-35).translateX(200));

const AXIS = { y: 4, z: -65 };                                    // spindle rod axis in the model
const NEAR_X = 54.5, FAR_X = 190.3;                               // carriage positions at which the model's switches trip
const SPINDLE = ['Rigid-Shaft-Coupler_19', 'Shaft-Coupler-Bearing-Piece_20', 'Bearing-Shaft-End_21', 'Hardened-Steel-Rod-Coupler_22', 'Rigid-Shaft-Coupler (1)_23', '8mm-Steel-Rod_24', 'Shaft-Collar (1)_25', 'Steel-Rod-Bearing-Spacer_26', 'Shaft-Collar_27'];
const FAR_SWITCH = ['Limit-Switch-Mount_Right_17', 'Limit-Switch_Right_18', 'M3_Washer_64', 'M3x8_Bolt_65', '2020_M3_Tnut_66', 'M3_Washer_67', 'M3x8_Bolt_68', '2020_M3_Tnut_69'];
const NEAR_SWITCH = ['Limit-Switch-Mount_15', 'Limit-Switch_16', 'M3_Washer_58', 'M3x8_Bolt_59', '2020_M3_Tnut_60', 'M3_Washer_61', 'M3x8_Bolt_62', '2020_M3_Tnut_63'];
const sanitize = THREE.PropertyBinding.sanitizeNodeName.bind(THREE.PropertyBinding);
let carriage = null, screw = null, spindle = [], switches = [], feedX = 90, homeX = NEAR_X, rodMesh = null, fitMachine = () => {};
const std = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: .6, metalness: .2, ...extra });

// PLACEHOLDER wire feed: see-through, outlined and labelled, so it is not mistaken for a designed part
const feed = new THREE.Group(); scene.add(feed);
const EYE = new THREE.Vector3(0, 48, -38), SPOOL = new THREE.Vector3(0, 30, 40);
const ghost = new THREE.MeshBasicMaterial({ color: 0xd79a12, transparent: true, opacity: .22, depthWrite: false }), outlineMat = new THREE.LineDashedMaterial({ color: 0x9a6b00, dashSize: 3, gapSize: 2 });
const stand = (geometry, position) => {
  const m = new THREE.Mesh(geometry, ghost), edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), outlineMat);
  edges.computeLineDistances(); m.add(edges); m.position.copy(position); feed.add(m); return m;
};
const at = (x, y, z) => new THREE.Vector3(x, y, z);
stand(new THREE.BoxGeometry(8, 40, 8), at(0, 28, 0)); stand(new THREE.BoxGeometry(6, 6, 40), at(0, 48, -16));
stand(new THREE.TorusGeometry(3, 1, 8, 16), EYE).rotation.y = Math.PI / 2;
stand(new THREE.CylinderGeometry(9, 9, 12, 16), SPOOL).rotation.z = Math.PI / 2;
stand(new THREE.BoxGeometry(4, 4, 34), at(0, 30, 22));
const tag = document.createElement('canvas'); tag.width = 512; tag.height = 128;
const pen = tag.getContext('2d');
pen.fillStyle = '#ffd23f'; pen.fillRect(0, 0, 512, 128); pen.fillStyle = '#14171c'; pen.textAlign = 'center';
pen.font = 'bold 52px system-ui, sans-serif'; pen.fillText('PLACEHOLDER', 256, 58); pen.font = '34px system-ui, sans-serif'; pen.fillText('wire feed not designed yet', 256, 104);
const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(tag), depthTest: false }));
label.scale.set(28, 7, 1); label.position.set(0, 64, 56); feed.add(label);
const wireMat = new THREE.LineBasicMaterial({ color: themeValue(document.body, 'copper') });
const lead = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]), wireMat); lead.frustumCulled = false; scene.add(lead);

let shownBobbins = [];                                           // bobbins fitted to the model, each with its spacer
/** A blurred panel over part of the 3D view while something loads; the dots cycle. */
const veils = $('veils');
function makeVeil(title, sub, full) {
  const el = document.createElement('div'); el.className = 'veil' + (full ? ' full' : '');
  el.innerHTML = `<b>${title}<span class="dots"></span></b>${sub ? `<small>${sub}</small>` : ''}`; veils.append(el); return el;
}
let pending = null;                                              // {list: [{el, b}]}: a blurred section over each bobbin whose parts are still being built
function clearPending(p = pending) { if (!p || pending !== p) return; for (const { el } of p.list) el.remove(); pending = null; }
function showPending(j) {
  clearPending();
  pending = { list: j.bobbins.map((b, i) => ({ el: makeVeil(`bobbin ${i + 1}`, 'loading', false), b })) }; return pending;
}
const corner = new THREE.Vector3();
/** Puts each blurred section over where its bobbin will be, as the camera sees it. */
function placeVeils() {
  if (!pending) return;
  const w = viewEl.clientWidth, h = viewEl.clientHeight;
  for (const { el, b } of pending.list) {
    const x0 = feedX + b.startMm - FLANGE - CLAMP, x1 = feedX + b.startMm + b.spec.lengthMm + FLANGE + CLAMP, r = b.spec.swing;
    let l = Infinity, t = Infinity, rt = -Infinity, bt = -Infinity;
    for (const x of [x0, x1]) for (const dy of [-r, r]) for (const dz of [-r, r]) {
      corner.set(x, AXIS.y + dy, AXIS.z + dz).project(camera);
      const px = (corner.x * .5 + .5) * w, py = (1 - (corner.y * .5 + .5)) * h;
      l = Math.min(l, px); rt = Math.max(rt, px); t = Math.min(t, py); bt = Math.max(bt, py);
    }
    Object.assign(el.style, { left: l + 'px', top: t + 'px', width: rt - l + 'px', height: bt - t + 'px' });
  }
}
function removeBobbins() { clearPending(); for (const { group } of shownBobbins) { scene.remove(group); group.traverse((o) => o.geometry?.dispose()); } shownBobbins = []; }
function cadMesh(m, color) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(m.vertices, 3)); g.setIndex(m.triangles);
  const flat = g.toNonIndexed(); g.dispose(); flat.computeVertexNormals();
  return new THREE.Mesh(flat, std(color, { side: THREE.DoubleSide }));
}
const COLORS = [[0xf09a52, 0xc96f2e], [0x6fb4ff, 0x3d7fcf], [0x7fd08a, 0x4ea35a]];
/** Adds one bobbin's winding (design + struct as sent) at startMm from the home feed position. phase: spindle angle (deg) when its winding
 *  starts; turn: how the bobbin is mounted, so that its groove faces the wire feed then. */
function addBobbin(d, c, startMm, phase, turn) {
  const wire = c.wire_diameter_um / 1000, length = c.turns_per_layer * wire;
  const group = new THREE.Group(); group.position.set(feedX + startMm, AXIS.y, AXIS.z);
  // wire: one tube along every turn of every layer, in the bobbin's frame
  const per = Math.max(12, Math.min(48, Math.floor(40000 / (c.turns_per_layer * c.layer_count)))), sign = c.spindle_dir ? 1 : -1, pts = [];
  const cos = Math.cos(turn), sin = Math.sin(turn);
  for (let l = 0; l < c.layer_count; l++) {
    const ring = outline(d, wire * (l + 0.5), 360).map(([u, v]) => [u * cos - v * sin, u * sin + v * cos]);
    for (let i = 0; i < c.turns_per_layer * per; i++) {
      const turns = i / per, total = l * c.turns_per_layer + turns;
      const contact = contactPoint(ring, phase * Math.PI / 180 + sign * total * 2 * Math.PI);   // where the wire meets the bobbin then
      const x = l % 2 ? length - wire / 2 - turns * wire : wire / 2 + turns * wire;
      pts.push(new THREE.Vector3(Math.max(0, Math.min(length, x)), contact[0], contact[1]));
    }
  }
  const curve = new THREE.Curve(); curve.getPoint = (t, target = new THREE.Vector3()) => { const f = t * (pts.length - 1), i = Math.floor(f); return target.copy(pts[i]).lerp(pts[Math.min(i + 1, pts.length - 1)], f - i); };
  curve.getPointAt = curve.getPoint; curve.getTangentAt = (t, target) => curve.getTangent(t, target);
  const tube = new THREE.TubeGeometry(curve, pts.length - 1, Math.max(wire / 2, 0.08), 5, false);
  const mesh = new THREE.Mesh(tube, std(0xd9822b, { metalness: .6, roughness: .35 })); mesh.frustumCulled = false; group.add(mesh);
  mesh.geometry.setDrawRange(0, 0);
  scene.add(group);
  shownBobbins.push({ group, mesh, turns: c.turns_per_layer * c.layer_count, c, d, wire, length, turn });
}
/** The printed pieces and their hardware arrive from the CAD worker a moment after the windings. */
async function addParts(mine, turn) {
  const list = mine.parts, groups = shownBobbins.slice(), wait = showPending(mine);
  let meshes;
  try { ({ meshes } = await mine.meshes); } catch (e) { clearPending(wait); $('hud').textContent = e.message; return; }
  clearPending(wait);
  if (shownBobbins[0] !== groups[0]) return;                               // other bobbins have been fitted since
  list.forEach((p, i) => {
    const b = mine.bobbins[Math.max(0, p.index)], holder = new THREE.Group(), mesh = cadMesh(meshes[i], p.kind === 'spacer' ? 0xc9d1d9 : COLORS[p.index % 3][p.half === 'top' ? 0 : 1]);
    holder.rotation.x = turn; holder.add(mesh);
    if (p.kind === 'spacer') {
      holder.position.set(p.lead ? -END - p.spec.lengthMm / 2 : b.spec.lengthMm + END + p.spec.lengthMm / 2, 0, 0);
    } else {
      holder.position.set(b.spec.lengthMm / 2, 0, 0);
      const x = (p.side === 'left' ? -1 : 1) * (b.spec.lengthMm / 2 + FLANGE + CLAMP / 2), top = p.half === 'top', metal = std(0x8d99a8, { metalness: .7 });
      for (const z of [-b.spec.boltZ, b.spec.boltZ]) {             // bolt heads on the top flats, nuts under the bottom ones
        const h = new THREE.Mesh(new THREE.CylinderGeometry(2.75, 2.75, top ? 3 : 2.4, top ? 20 : 6), metal);
        h.position.set(x, top ? b.spec.seat + 1.5 : -b.spec.seat - 1.2, z); holder.add(h);
      }
    }
    groups[Math.max(0, p.index)].group.add(holder);
  });
}
function fitBobbins(j = job) {
  removeBobbins();
  let phase = j.a0;
  // every winding is a whole number of turns, so one mounting angle puts all grooves toward the wire feed between windings
  const a = phase * Math.PI / 180, dy = EYE.y - AXIS.y, dz = EYE.z - AXIS.z;
  const turn = Math.atan2(-dy * Math.sin(a) + dz * Math.cos(a), dy * Math.cos(a) + dz * Math.sin(a));
  j.bobbins.forEach((b) => { addBobbin(b.design, b.coil, b.startMm, phase, turn); phase += (b.coil.spindle_dir ? 1 : -1) * b.coil.turns_per_layer * b.coil.layer_count * 360; });
  addParts(j, turn);
}
/** Point of the outline (in bobbin coordinates) that faces the eyelet when the bobbin has turned by `angle`. */
function contactPoint(ring, angle) {
  const dy = EYE.y - AXIS.y, dz = EYE.z - AXIS.z, L = Math.hypot(dy, dz), cos = Math.cos(angle), sin = Math.sin(angle);
  const u = (dy * cos + dz * sin) / L, v = (-dy * sin + dz * cos) / L;   // eyelet direction rotated into the bobbin frame
  let best = ring[0], bd = -Infinity;
  for (const p of ring) { const s = p[0] * u + p[1] * v; if (s > bd) { bd = s; best = p; } }
  return best;
}

const modelVeil = renderer ? makeVeil('Loading', 'the winder model', true) : null;
if (renderer) new GLTFLoader().load('/sim/model.glb', (gltf) => {
  modelVeil.remove();
  scene.add(gltf.scene); applySpindleEndShift(scene, sanitize);
  const get = (n) => scene.getObjectByName(sanitize(n));
  carriage = get('carriage_group'); screw = get('lead-screw_29'); spindle = SPINDLE.map(get).filter(Boolean);
  gltf.scene.updateMatrixWorld(true);
  const cb = new THREE.Box3().setFromObject(carriage);
  feedX = (cb.min.x + cb.max.x) / 2 - carriage.position.x + NEAR_X;      // feed position when the carriage is at home
  rodMesh = get('8mm-Steel-Rod_24');
  model = gltf.scene; framed = false;
  // the model has a 192.5 mm clear rod and 132.8 mm of reach: move its far end and far switch to the numbers typed in
  const far = SPINDLE_END_PARTS.map(get).filter(Boolean), sw = FAR_SWITCH.map(get).filter(Boolean);
  const near = NEAR_SWITCH.map(get).filter(Boolean), rail = get('MGN9-Guide-Rail-INACCURATE-HOLES_2'), feedAtModel = feedX;
  const base = new Map([...far, ...sw, ...near, rodMesh].map((o) => [o, o.position.x])), rodScale = rodMesh.scale.x;
  fitMachine = () => {
    const settings = shown.settings, m = machine.cfg.mech;
    if (!settings) return;
    const dl = (settings.rodLengthMm || ROD_LENGTH_MM) - ROD_LENGTH_MM, ds = (m.railStartMm ?? RAIL_START_MM) - RAIL_START_MM, length = m.railLengthMm || RAIL_LENGTH_MM;
    for (const o of far) o.position.x = base.get(o) + dl;
    for (const o of near) o.position.x = base.get(o) + m.nearTripMm - NEAR_X;              // the switches sit where they trip
    for (const o of sw) o.position.x = base.get(o) + m.nearTripMm + m.spacingMm - FAR_X;
    rail.scale.x = length / RAIL_LENGTH_MM; rail.position.x = RAIL_START_MM + ds + length / 2;
    feedX = feedAtModel + ds; homeX = NEAR_X + ds;                  // home moves with the near switch
    const whole = 250 + SPINDLE_END_SHIFT_MM;                       // the rod mesh is 250 mm long at scale 1
    rodMesh.scale.x = rodScale * (whole + dl) / whole; rodMesh.position.x = base.get(rodMesh) + dl / 2;
    rodMesh.scale.y = rodMesh.scale.z = (settings.rodMm || 8) / 8;
  };
  // each switch gets a material of its own, so it can flash when it trips
  switches = ['Limit-Switch_16', 'Limit-Switch_Right_18'].map((n) => { const meshes = []; get(n)?.traverse((o) => { if (o.isMesh) { o.material = std(0x3a8f5a); meshes.push(o); } }); return meshes; });
  $('hud').textContent = 'Model ready'; fitMachine(); framed = false;
}, undefined, (e) => { modelVeil.remove(); $('hud').textContent = 'Model failed to load: ' + e.message; });

// ---------------------------------------------------------------- simulation: send, follow the timeline, replay
const emptyTL = () => ({ t: [], x: [], a: [], p: [], o: [], d: [] });
let TL = emptyTL(), tl = { failures: [], warnings: [], failAt: null, done: false, simNs: 0, wallMs: 0 }, runId = 0, polling = false;
let job = null;                                                  // {steps, i, bobbins, marks, baseN, a0, live, waiting}
let manual = { baseN: 0 };                                       // without a job: what a move or homing from the Setup tab recorded
const play = { t: 0, playing: false, speed: 1 };
const busy = () => status && (status.state === 'building' || status.state === 'running');

function buttons() {
  const { seq, loaded } = shown, ok = !!seq?.steps.length, active = !!job?.live;
  $('run').disabled = !ok || active || busy(); for (const id of ['dljson', 'dlh', 'dlbin']) $(id).disabled = !ok;
  $('wire').hidden = !job?.atHome; $('wire').disabled = busy();
  $('next').hidden = !job?.waiting; $('next').disabled = busy();
  const m = loaded?.from === 'motor' ? loaded : null;
  $('batch').hidden = !(m && job?.finished && m.done < m.total); $('batch').disabled = busy();
  if (m && !$('batch').hidden) $('batch').textContent = `▶ Next batch (${Math.floor(m.done / m.size) + 1} of ${Math.ceil(m.total / m.size)})`;
  if (m && job?.finished) $('run').disabled = true;                   // this batch is wound: go on to the next
  if (job?.waiting) $('next').textContent = `▶ Next bobbin (${job.steps[job.i].index + 1} of ${job.bobbins.length})`;
  $('stop').disabled = !(job?.live || busy() || status?.state === 'ready');
  $('stop').textContent = status?.state === 'ready' ? '■ End session' : '■ Stop';
  $('rst').disabled = !!busy() || active;
}
const note = (html) => $('result').insertAdjacentHTML('beforeend', html);
/** Ready for something new to be exported, unless a run is still going. */
function clear() {
  if (job?.live || busy()) { $('result').insertAdjacentHTML('afterbegin', '<div class="warn">A run is still going: press "End session" first, then export again.</div>'); return false; }
  job = null; removeBobbins(); $('result').textContent = ''; play.t = 0; play.playing = false;
  return true;
}
function configure(c) {
  config = c; machine.setConfig(c);
  if (model) refit();
}

/** Sends the next struct of the job (a coil or a carriage move). */
async function send() {
  const j = job, step = j.steps[j.i];
  j.waiting = false; j.sending = true; buttons();
  if (j.i === 0) {                                               // the wiring, firmware and limits set on the Setup tab
    const c = await post('/api/config', config);
    if (job !== j) return;
    if (!c.ok || c.body.error !== 'ok') { j.sending = false; fail(c.body.error); return; }
  }
  await poll();                                                  // so the step starts at the end of what is recorded
  const before = { n: TL.t.length, t: TL.t.at(-1) ?? 0, run: runId, a: TL.a.at(-1) ?? 0 };
  const r = await post(step.type === 'wind' ? '/api/wind' : '/api/move',
    step.type === 'wind' ? { coil: step.coil, continue: true, ...j.machine } : { move: step.move, continue: true, ...j.machine });
  if (job !== j) return;
  j.sending = false;
  if (!r.ok) { fail(r.body.error); return; }
  if (j.i === 0) { j.a0 = before.a; j.run = before.run; if (j.a0 && j.fitted) fitBobbins(j); }   // the session is already running: the homing came first
  if (step.type === 'wind') j.marks[step.index] = { t0: j.i === 0 && !r.body.reused ? 0 : before.t, t1: Infinity };
  status = null; await poll();                                   // only a status read after the send may end this step
  if (job !== j) return;
  j.stepA = before.a; j.sent = true; buttons();
}
function fail(msg) { job.live = false; job.waiting = false; note(`<h2 class="err">FAIL</h2><div class="err">${esc(msg)}</div>`); jumpLink(); buttons(); }
function jumpLink() { $('jumps').hidden = tl.failAt == null; if (tl.failAt != null) $('jumps').textContent = `First failure at ${(tl.failAt / 1e9).toFixed(3)} s: jump there`; }
$('run').onclick = () => {
  const { seq, settings } = shown;
  if (!seq?.steps.length) return;
  $('result').textContent = ''; $('jumps').hidden = true; jog.on = false;
  const plan = preview?.key === JSON.stringify([seq.steps, seq.parts, settings.bobbins]) ? preview : null, mine = plan || planJob(seq, settings);
  job = { steps: structuredClone(seq.steps), i: 0, bobbins: mine.bobbins, parts: mine.parts, meshes: mine.meshes, machine: { reachMm: settings.reachMm, railStartMm: settings.railStartMm, railLengthMm: settings.railLengthMm }, marks: [], baseN: 0, a0: 0, run: null, live: true, fitted: false };
  if (!(shown.loaded && shownBobbins.length && preview?.key === mine.key)) removeBobbins(); else job.fitted = true;   // the exported bobbins stay on the spindle
  play.t = 0; play.playing = false;
  homeFirst(); buttons();
};
/** Boots the firmware and homes, then waits: the wire is attached by hand before winding starts, as it will be on the real machine. */
async function homeFirst() {
  const j = job; j.homing = true; buttons();
  const c = await post('/api/config', config);
  if (job !== j) return;
  if (!c.ok || c.body.error !== 'ok') { j.homing = false; fail(c.body.error); return; }
  await poll();
  const before = TL.t.length;
  const r = await post('/api/home', config);
  if (job !== j) return;
  if (!r.ok || r.body.ok === false) { j.homing = false; fail(r.body.error); return; }
  j.baseN = r.body.reused ? before : 0;                           // the time bar starts with the homing
  status = null; await poll();                                   // only a status read after the send may end the homing
  if (job !== j) return;
  j.homeSent = true; buttons();
}
$('wire').onclick = () => { if (job?.atHome) { job.atHome = false; $('result').textContent = ''; send(); } };
$('next').onclick = () => { if (job?.waiting) send(); };
$('batch').onclick = () => { job = null; removeBobbins(); loadBatch(); $('run').disabled = false; $('run').click(); };
$('stop').onclick = () => command('stop');
$('rst').onclick = async () => { jog.on = false; jog.task = null; machine.reset(); job = null; removeBobbins(); $('result').textContent = ''; $('jumps').hidden = true; await post('/api/reset'); show(); };

/** A button of the Setup tab's manual moves: 'run' | 'home' | 'reset-home' | 'save-home' | 'stop'. */
async function command(kind) {
  if (kind === 'stop') { await post('/api/stop'); if (job) { job.live = false; job.waiting = false; job.atHome = false; job.homeSent = false; } buttons(); return; }
  if (job?.live) { setupUi.note('A winding run is in progress: end it on the Firmware testing tab first.'); return; }
  if (kind !== 'save-home') { job = null; removeBobbins(); jog.on = false; manual = { baseN: Math.max(0, TL.t.length - 1) }; $('jumps').hidden = true; $('result').textContent = ''; }
  const r = await post('/api/' + kind, kind === 'save-home' ? undefined : config);
  const good = r.ok && r.body.ok !== false;
  const msg = !good ? r.body.error : kind === 'save-home' ? 'Home saved.' : kind === 'reset-home' ? 'Carriage reset to the saved home.' : 'Started: watch it on the Firmware testing tab.';
  if (!good || kind === 'save-home' || kind === 'reset-home') $('result').innerHTML = `<div class="${good ? 'ok' : 'err'}">${esc(msg)}</div>`;
  setupUi.note(msg);
}

async function poll() {
  if (polling) { await new Promise((r) => setTimeout(r, 100)); return poll(); }
  polling = true;
  try {
    const s = await api('/api/status'); if (s.ok) status = s.body;
    const r = await api(`/api/timeline?from=${TL.t.length}&run=${runId}`);
    if (r.ok) {
      const j = r.body;
      if (j.run !== runId) { runId = j.run; TL = emptyTL(); manual = { baseN: 0 }; if (job?.sent) { if (job.run === null) job.run = j.run; else if (job.run !== j.run) job = null; } }
      if (j.from === TL.t.length) { if (j.t.length && TL.t.length) jog.on = false; for (const k of Object.keys(TL)) for (const v of j[k]) TL[k].push(v); }
      tl = { failures: j.failures, warnings: j.warnings, failAt: j.failAt, done: j.done, simNs: j.simNs, wallMs: j.wallMs };
    }
  } finally { polling = false; }
}
/** A step of the job has ended: record it and go on. */
function stepDone(s) {
  const step = job.steps[job.i], r = s.runReply, fails = s.sim?.failures || [];
  let pass = s.result === 'PASS' && !fails.length, grooveMsg = '';
  if (step.type === 'wind' && job.stepA != null) {
    // the coil must end with its groove back at the wire feed: never short of it (the spindle only turns on, so an overspin would be fine, an underspin is not)
    const tol = 1.5 * 360 / step.coil.steps_per_rev, off = (((TL.a.at(-1) - job.stepA) % 360) + 360) % 360, short = off > tol && 360 - off > tol, under = off > 180 && 360 - off > tol;
    if (short) { pass = false; grooveMsg = ` ✗ ended ${under ? (360 - off).toFixed(1) + '° short of' : off.toFixed(1) + '° past'} the groove`; }
    else grooveMsg = ' · ends at the groove';
  }
  const name = step.type === 'wind' ? `bobbin ${step.index + 1}` : `move to bobbin ${step.index + 1}`;
  if (step.type === 'wind') job.marks[step.index].t1 = TL.t.at(-1) ?? 0;
  if (!job.fitted && carriage) { fitBobbins(); job.fitted = true; }
  note(`<div class="${pass ? 'ok' : 'err'}">${pass ? '✓' : '✗'} ${name}` + (r ? `: carriage ${r.cDone}/${r.cExpected}, spindle ${r.sDone}/${r.sExpected} steps` : '') + grooveMsg + '</div>');
  if (!pass) { fail([s.error, ...fails].filter(Boolean).join('; ') || (grooveMsg ? 'the coil did not end at the groove: ' + grooveMsg.replace(/^ ✗ /, '') : 'the run did not pass')); return; }
  job.i++; job.sent = false;
  if (job.i >= job.steps.length) { job.live = false; finished(); return; }
  if ($('runMode').value === 'step' && step.type === 'wind') { job.waiting = true; return; }   // pause after each bobbin
  send();
}
function finished() {
  job.finished = true;
  if (shown.loaded?.from === 'motor') { shown.loaded.done += job.bobbins.length; describe(); }
  const turns = job.bobbins.reduce((n, b) => n + b.coil.turns_per_layer * b.coil.layer_count, 0);
  note(`<h2 class="ok">PASS</h2>${job.bobbins.length} bobbin${job.bobbins.length > 1 ? 's' : ''}, ${turns} turns`);
  play.t = TL.t[job.baseN] ?? 0; play.playing = true;
}
/** How a move or homing from the Setup tab ended. */
function manualDone(s) {
  const r = s.sim, pass = s.result !== 'FAIL' && !r?.failures.length;
  if (s.state === 'stopped' && pass) { note('<div>Session ended.</div>'); return; }
  if (s.state !== 'error' && s.cmd === 'home' && pass) { note('<div class="ok">Homed. Press Save home on the Setup tab to keep it.</div>'); return; }
  note(s.state === 'error' ? `<h2 class="err">ERROR</h2>` : `<h2 class="${pass ? 'ok' : 'err'}">${pass ? 'PASS' : 'FAIL'}</h2>`);
  if (s.error) note(`<div class="err">${esc(s.error)}</div>`);
  for (const f of r?.failures || []) note(`<div class="err">✗ ${esc(f)}</div>`);
  for (const w of r?.warnings || []) note(`<div class="warn">${esc(w)}</div>`);
  if (r) note(`<div class="hint">carriage ${r.carriageMm.toFixed(2)} mm, spindle ${r.spindleTurns.toFixed(2)} turns, ${(r.simNs / 1e9).toFixed(2)} s simulated in ${r.wallSeconds.toFixed(0)} s</div>`);
  jumpLink();
}
let prevState = '';
async function tick() {
  try {
    await poll();
    const s = status;
    if (s) {
      setupUi.status = s;
      $('progress').value = s.progress || 0;
      const rate = tl.wallMs > 0 && tl.simNs > 0 ? ` · sim speed ${(tl.simNs / 1e6 / tl.wallMs).toFixed(2)}× real time` : '';
      $('phase').textContent = `${s.phase || s.state}${s.state === 'building' ? ` (compile ${s.buildPct}%)` : ''}${busy() ? ` · ${Math.round(s.elapsedMs / 1000)} s` : ''}${rate}`;
      $('console').textContent = (s.state === 'building' || s.state === 'error' ? (s.buildLog || []).join('\n') : s.uart || '').slice(-4000);
      if (job?.live && job.sent) {
        if (!job.fitted && carriage && s.state === 'running' && s.cmd !== 'boot') { fitBobbins(); job.fitted = true; play.playing = true; }   // simulation is running: fit the bobbins
        if (s.state === 'ready' && s.result || s.state === 'error' || s.state === 'stopped') stepDone(s);
      } else if (job?.live && job.homeSent) {
        if (s.state === 'ready' && s.atHome) { job.homeSent = false; job.homing = false; job.atHome = true; job.homeEndT = TL.t.at(-1) ?? 0; note('<div class="ok">✓ homed</div><div>Attach the wire to the bobbin, then press "Wire attached" to start winding.</div>'); buttons(); }
        else if (s.state === 'error' || s.state === 'stopped' || (s.state === 'ready' && !s.atHome)) { job.homeSent = false; job.homing = false; fail(s.error || (s.sim?.failures || []).join('; ') || 'homing did not finish'); }
      } else if (!job && prevState) {
        if (s.state === 'running' && prevState !== 'running') { play.playing = true; play.t = TL.t.at(-1) ?? 0; }   // follow the live machine
        if (prevState === 'running' && s.state !== 'running' && s.cmd !== 'boot' || s.state !== prevState && ['error', 'stopped'].includes(s.state)) manualDone(s);
      }
      prevState = s.state;
    }
    buttons();
  } catch (e) { console.warn(e); }                              // the server has gone: try again
  setTimeout(tick, 700);
}

// ---------------------------------------------------------------- manual test driver: pulses on the model's pins, no firmware
const jog = { on: false, task: null, t: 0 };
{
  const wired = deriveFirmware(config).defs || {}, pins = {};
  for (const [key, def] of [['cStep', 'PIN_C_STEP'], ['cDir', 'PIN_C_DIR'], ['cEn', 'PIN_C_EN'], ['sStep', 'PIN_S_STEP'], ['sDir', 'PIN_S_DIR'], ['sEn', 'PIN_S_EN']]) {
    const label = document.createElement('label'), input = Object.assign(document.createElement('input'), { type: 'number', value: wired[def] ?? 0 });
    pins[key] = input; label.append(`${key[0] === 'c' ? 'Carriage' : 'Spindle'} ${key.slice(1).toUpperCase()} GPIO`, input); $('jogpins').appendChild(label);
  }
  const emit = (pin, level) => machine.gpioOut(jog.t, pin, level);
  for (const [label, ax, mm, dir] of [['Carriage +1 mm', 'c', 1, 1], ['Carriage −1 mm', 'c', 1, 0], ['Carriage +20 mm', 'c', 20, 1], ['Carriage −20 mm', 'c', 20, 0], ['Spindle +1 rev', 's', 0, 1], ['Spindle −1 rev', 's', 0, 0]]) {
    const b = document.createElement('button'); b.textContent = label;
    b.onclick = () => {
      if (job?.live || busy()) return;
      if (!jog.on) { jog.on = true; machine.reset(); job = null; removeBobbins(); }
      const perRev = 360 / machine.cfg.mech.stepAngleDeg * machine.microsteps(ax === 'c' ? 'drvC' : 'drvS');
      jog.task = { n: Math.round(ax === 's' ? perRev : mm / machine.cfg.mech.leadMm * perRev), rate: ax === 'c' ? 6000 : 4000, step: +pins[ax + 'Step'].value };
      emit(+pins[ax + 'En'].value, 0); emit(+pins[ax + 'Dir'].value, dir);
    };
    $('jog').appendChild(b);
  }
  const stop = document.createElement('button'); stop.textContent = 'Stop'; stop.onclick = () => { jog.task = null; }; $('jog').appendChild(stop);
}
function jogStep(dt) {
  const j = jog.task;
  if (!j) return;
  const n = Math.min(j.n, Math.max(1, Math.round(j.rate * dt)));
  for (let i = 0; i < n; i++) for (const level of [1, 0]) { jog.t += 1e9 / j.rate / 2; machine.gpioOut(jog.t, j.step, level); }
  j.n -= n; if (j.n <= 0) jog.task = null;
}

// ---------------------------------------------------------------- player
$('play').onclick = () => { play.playing = !play.playing; };
$('speed').onchange = () => { play.speed = +$('speed').value; };
let seeking = false; $('seek').addEventListener('pointerdown', () => { seeking = true; }); addEventListener('pointerup', () => { seeking = false; });
const base = () => (job ?? manual).baseN;
const range = () => { const t0 = TL.t[base()] ?? 0; return [t0, Math.max(TL.t.at(-1) ?? 0, t0 + 1)]; };
$('seek').oninput = () => { const [a, b] = range(); play.t = a + $('seek').value / 1000 * (b - a); };
$('homemark').onclick = () => { if (job?.homeEndT != null) play.t = job.homeEndT; };
$('live').onclick = () => { play.t = range()[1]; };
function sampleAt(t) { let lo = 0, hi = TL.t.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (TL.t[m] <= t) lo = m; else hi = m - 1; } return lo; }
/** Puts the model's machine in the state of sample i. */
function applySample(i) {
  machine.carriageMm = TL.x[i]; machine.spindleDeg = TL.a[i];
  machine.pressed = { swNear: !!(TL.p[i] & 1), swFar: !!(TL.p[i] & 2) }; machine._swKey = null; machine._build();
  machine.out = new Map(); for (let pin = 0; pin < 22; pin++) if ((TL.d[i] >> pin) & 1) machine.out.set(pin, (TL.o[i] >> pin) & 1);
}

let last = performance.now(), slow = 0, visible = false;
function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  const have = !jog.on && TL.t.length > base() && (!!job || TL.t.length > 1);
  if (jog.on) jogStep(dt);
  else if (have) {
    const [t0, t1] = range();
    if (play.t < t0) play.t = t0;
    if (play.playing && !seeking) { play.t = Math.min(t1, play.t + dt * 1e9 * play.speed); if (play.t >= t1 && !job?.live && !busy()) { play.playing = false; play.t = t0; } }
    applySample(sampleAt(play.t));
    if (!seeking) $('seek').value = Math.round((play.t - t0) / (t1 - t0) * 1000);
    $('time').textContent = `${((play.t - t0) / 1e9).toFixed(1)} / ${((t1 - t0) / 1e9).toFixed(1)} s`;
    const he = job?.homeEndT, mark = $('homemark');
    if (he != null && he > t0 && he <= t1) { mark.hidden = false; mark.style.left = (he - t0) / (t1 - t0) * 100 + '%'; } else mark.hidden = true;
  } else { machine.carriageMm = machine.cfg.mech.startMm; machine.spindleDeg = 0; machine.out = new Map(); machine._syncSwitches(); $('time').textContent = 'no run yet'; }
  const x = machine.carriageMm, angle = machine.spindleDeg;
  $('play').textContent = play.playing ? '⏸' : '▶';
  if ((slow += dt) > .1) { slow = 0; setupUi.paint(machine); }
  if (!visible) { requestAnimationFrame(frame); return; }
  if (carriage) {
    carriage.position.x = x;
    screw.rotation.x = x * Math.PI * 2 / machine.cfg.mech.leadMm;
    for (const s of spindle) s.rotation.x = angle * Math.PI / 180;
    const fx = feedX + (x - homeX), rad = angle * Math.PI / 180;
    feed.position.set(fx, 0, 0);
    const eyeW = new THREE.Vector3(fx, EYE.y, EYE.z), end = eyeW.clone();
    let winding = null, turnsNow = 0, phaseDeg = job?.a0 ?? 0, hud = [];
    shownBobbins.forEach((b, i) => {
      const mark = job?.marks[i], sign = b.c.spindle_dir ? 1 : -1;
      let turns = 0;
      if (mark && have && play.t >= mark.t0) turns = play.t >= mark.t1 ? b.turns : Math.max(0, Math.min(b.turns, sign * (angle - phaseDeg) / 360));
      if (mark && have && play.t >= mark.t0 && play.t < mark.t1) { winding = b; turnsNow = turns; hud = [`<b>bobbin ${i + 1} / ${shownBobbins.length}</b>`]; }
      phaseDeg += sign * b.turns * 360;
      b.group.rotation.x = rad;
      b.mesh.geometry.setDrawRange(0, Math.floor(turns / b.turns * (b.mesh.geometry.index.count / 30)) * 30);
    });
    if (winding) {
      const layer = Math.min(winding.c.layer_count - 1, Math.floor(turnsNow / winding.c.turns_per_layer));
      hud.push(`turns ${turnsNow.toFixed(2)} / ${winding.turns}`, `layer ${layer + 1} / ${winding.c.layer_count}`);
      const p = contactPoint(outline(winding.d, winding.wire * (layer + .5), 180).map(([u, v]) => [u * Math.cos(winding.turn) - v * Math.sin(winding.turn), u * Math.sin(winding.turn) + v * Math.cos(winding.turn)]), rad);
      end.set(Math.max(winding.group.position.x, Math.min(winding.group.position.x + winding.length, fx)),
        AXIS.y + p[0] * Math.cos(rad) - p[1] * Math.sin(rad), AXIS.z + p[0] * Math.sin(rad) + p[1] * Math.cos(rad));
    }
    lead.visible = !!winding;
    lead.geometry.setFromPoints([new THREE.Vector3(fx, SPOOL.y + 9, SPOOL.z), eyeW, end]);
    const blink = Math.floor(now / 140) % 2 === 0;                       // flash while a switch is triggered
    [machine.pressed.swNear, machine.pressed.swFar].forEach((on, i) => (switches[i] || []).forEach((m) => {
      m.material.color.setHex(on ? (blink ? 0xff2a1a : 0xffe8a0) : 0x3a8f5a); m.material.emissive.setHex(on ? (blink ? 0xaa1000 : 0x554400) : 0);
    }));
    const dot = (on) => `<i class="sw${on ? ' on' : ''}"></i>`, drv = (id) => `1/${machine.microsteps(id)} ${machine.enabled(id) ? 'on' : 'off'}`;
    hud.push(`carriage ${(x - homeX).toFixed(2)} mm from home, ${(x - machine.cfg.mech.nearTripMm).toFixed(2)} from the near switch`,
      `spindle ${angle.toFixed(1)}° (${(angle / 360).toFixed(3)} turns)`, `drivers: carriage ${drv('drvC')}, spindle ${drv('drvS')}`,
      `switches ${dot(machine.pressed.swNear)} near ${dot(machine.pressed.swFar)} far`, jog.on ? 'manual test driver' : `playback ${play.speed}×`);
    const html = hud.join('<br>'); if (html !== shownHud) $('hud').innerHTML = shownHud = html;
  }
  const failures = jog.on ? machine.failures : tl.failAt != null && play.t >= tl.failAt ? tl.failures : [];
  const warnings = jog.on ? machine.warnings : tl.done && have && play.t >= range()[1] ? tl.warnings : [];
  const banner = failures.length ? 'TEST FAIL: ' + failures[0] : warnings.length ? 'Warning: ' + warnings.at(-1) : '';
  $('banner').hidden = !banner; $('banner').className = failures.length ? 'fail' : 'warn'; if ($('banner').textContent !== banner) $('banner').textContent = banner;
  if (renderer) {
    const w = viewEl.clientWidth, h = viewEl.clientHeight, size = renderer.getSize(new THREE.Vector2());
    if (w && h && (size.x !== w || size.y !== h || !framed)) { renderer.setSize(w, h); frameView(w, h); }
    renderer.render(scene, camera); placeVeils();
  }
  requestAnimationFrame(frame);
}
let shownHud = '';

requestAnimationFrame(frame); tick();
return { show, clear, busy: () => !!(job?.live || busy()), active: (on) => { visible = on; if (!on) maximise(false); else framed = false; }, configure, command };
}
