import * as THREE from 'three';
import { createForceView } from './forceview.js';
import { OrbitControls } from '/sim/vendor/three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from '/sim/vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { applySpindleEndShift, SPINDLE_END_PARTS, SPINDLE_END_SHIFT_MM } from '/sim/modelmods.js';
import { sCurveSteps, buildWindFrame, buildMoveFrame } from '/sim/scurve.js';
import { buildSequence, sequenceHeader, outline, DEFAULT_DESIGN, DEFAULT_JOB, END, FLANGE, CLAMP, roomFor, newLengthMm, rodEndMm, ROD_LENGTH_MM, REACH_MM, RAIL_START_MM, RAIL_LENGTH_MM } from './coil.js';

const $ = (id) => document.getElementById(id);
const saved = JSON.parse(localStorage.coilJob || 'null') || { bobbins: [JSON.parse(localStorage.coilDesign || '{}')] };
const settings = { ...DEFAULT_JOB, ...saved, bobbins: saved.bobbins.map((b) => ({ ...DEFAULT_DESIGN, ...b })) };
let selected = 0, design = settings.bobbins[0];                  // `design`: the bobbin being edited
let machine = { timer_hz: 1000000, mp_max: 2048, steps_per_rev: 800, carriage_steps_per_mm: 800 };   // replaced by /api/machine
let seq = null, built = null, status = null;                     // built: the selected bobbin's part of seq

// ---------------------------------------------------------------- form
const NUMS = ['radiusMm', 'sides', 'insetMm', 'filletMm', 'awg', 'insulatedMm', 'lengthMm', 'layers', 'velocityMmS', 'jerk', 'accMax', 'acc0', 'offsetSps', 'spindleDir'];
const JOB = ['offsetMm', 'spacerMm', 'rodMm', 'rodLengthMm', 'reachMm', 'railStartMm', 'railLengthMm', 'maxRadiusMm', 'moveMmS', 'moveJerk', 'moveAccMax', 'moveAcc0', 'runMode'];
function fillForm() { for (const k of [...NUMS, 'shape']) $(k).value = design[k] ?? ''; }
for (const k of [...NUMS, 'shape']) $(k).oninput = () => { const e = $(k); design[k] = k === 'shape' ? e.value : e.value === '' ? (k === 'insulatedMm' ? null : NaN) : +e.value; update(); };
for (const k of JOB) { $(k).value = settings[k]; $(k).oninput = () => { const e = $(k); settings[k] = k === 'runMode' ? e.value : e.value === '' ? NaN : +e.value; update(); }; }
function select(i) { selected = i; design = settings.bobbins[i]; fillForm(); rebuild(); }
$('add').onclick = () => { const lengthMm = newLengthMm(settings.bobbins, settings); if (lengthMm) { settings.bobbins.push({ ...DEFAULT_DESIGN, lengthMm }); select(settings.bobbins.length - 1); } };
$('copy').onclick = () => { if (roomFor(settings.bobbins, settings, design)) { settings.bobbins.splice(selected + 1, 0, { ...design }); select(selected + 1); } };
$('del').onclick = () => { if (settings.bobbins.length > 1) { settings.bobbins.splice(selected, 1); select(Math.max(0, selected - 1)); } };
function drawTabs() {
  $('tabs').replaceChildren(...settings.bobbins.map((_, i) => { const b = document.createElement('button'); b.textContent = i + 1; b.className = i === selected ? 'sel' : ''; b.onclick = () => select(i); return b; }));
  $('btitle').textContent = `Bobbin ${selected + 1}`;
  const n = settings.bobbins.length, more = roomFor(settings.bobbins, settings, design), length = newLengthMm(settings.bobbins, settings);
  $('copy').disabled = !more; $('add').disabled = !length;
  $('count').textContent = `${n} of ${n + more} bobbins (counting copies of bobbin ${selected + 1})` + (more ? '' : length ? `; "+ new" fits a ${length} mm one` : '; the shaft is full');
}
/** Side view of the shaft: distances from the home position, bobbins to scale. */
function drawShaft() {
  const g = $('shaft'); g.replaceChildren();
  const add = (tag, a) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); g.appendChild(e); return e; };
  const reach = settings.reachMm, rodEnd = rodEndMm(settings.rodLengthMm, settings.railStartMm), wide = Math.max(145, reach, rodEnd) + 6;
  g.setAttribute('viewBox', `0 0 ${wide} 40`);
  add('rect', { x: 0, y: 18, width: rodEnd, height: 4, fill: '#c9d1d9' });
  add('line', { x1: reach, y1: 4, x2: reach, y2: 36, stroke: '#ff7b72', 'stroke-dasharray': '2 2', 'stroke-width': .7 });
  (seq?.bobbins || []).forEach((b, i) => {
    if (!b.stats) return;
    const h = Math.min(18, b.stats.outerMm), r = add('rect', { x: b.startMm, y: 20 - h, width: b.stats.travelMm, height: 2 * h, fill: '#b8732f', stroke: i === selected ? '#4ea1ff' : '#6c7a89', 'stroke-width': i === selected ? 1.5 : .7, style: 'cursor:pointer' });
    r.onclick = () => select(i);
    for (const x of [b.startMm - END, b.startMm + b.spec?.lengthMm]) if (b.spec) add('rect', { x, y: 20 - Math.min(18, b.spec.outer), width: END, height: 2 * Math.min(18, b.spec.outer), fill: '#6c7a89' });
    add('text', { x: b.startMm + b.stats.travelMm / 2, y: 22, fill: '#fff', 'font-size': 7, 'text-anchor': 'middle' }).textContent = i + 1;
  });
}

// ---------------------------------------------------------------- cross-section editor
const svg = $('section'), NS = 'http://www.w3.org/2000/svg';
let view = 30, drag = null;
const el = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); svg.appendChild(e); return e; };
const path = (pts) => 'M' + pts.map(([u, v]) => `${u.toFixed(2)},${(-v).toFixed(2)}`).join('L') + 'Z';
function drawSection() {
  const circle = design.shape === 'circle';
  for (const c of ['circle', 'polygon']) for (const l of document.querySelectorAll('label.' + c)) l.hidden = (c === 'circle') !== circle;
  const wire = built?.stats?.wireMm || 0, outer = (built?.stats?.outerMm || (circle ? design.radiusMm : design.insetMm * 1.4)) || 20;
  if (!drag) view = Math.max(15, outer * 1.25);
  svg.setAttribute('viewBox', `${-view} ${-view} ${2 * view} ${2 * view}`); svg.replaceChildren();
  const px = view / 130;
  const valid = circle ? design.radiusMm > 0 : design.sides >= 3 && design.insetMm > 0 && design.filletMm >= 0 && design.filletMm <= design.insetMm;
  if (!valid) return;
  if (built?.coil) el('path', { d: path(outline(design, design.layers * wire)), fill: '#b8732f', opacity: .75 });
  el('path', { d: path(outline(design, 0)), fill: '#6c7a89', stroke: '#c9d1d9', 'stroke-width': px });
  el('circle', { cx: 0, cy: 0, r: settings.rodMm / 2 || 4, fill: '#14171c' });
  const dot = (x, y, color, name) => { const c = el('circle', { cx: x, cy: -y, r: 5 * px, fill: color, style: 'cursor:grab' }); c.dataset.h = name; };
  if (circle) { el('line', { x1: 0, y1: 0, x2: design.radiusMm, y2: 0, stroke: '#4ea1ff', 'stroke-width': px }); dot(design.radiusMm, 0, '#4ea1ff', 'size'); }
  else {
    el('line', { x1: 0, y1: 0, x2: design.insetMm, y2: 0, stroke: '#4ea1ff', 'stroke-width': px }); dot(design.insetMm, 0, '#4ea1ff', 'size');
    // the fillet handle sits on the middle of the first rounded corner
    const n = design.sides, a = Math.PI / n, rc = (design.insetMm - design.filletMm) / Math.cos(a) + design.filletMm;
    dot(rc * Math.cos(a), rc * Math.sin(a), '#f0a030', 'fillet');
  }
}
const toSvg = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, -q.y]; };
svg.addEventListener('pointerdown', (e) => { if (e.target.dataset.h) { drag = e.target.dataset.h; svg.setPointerCapture(e.pointerId); } });
svg.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const [x, y] = toSvg(e), half = (v) => Math.round(v * 2) / 2;
  if (drag === 'size') {
    const rod = settings.rodMm / 2 || 4, v = Math.max(design.shape === 'circle' ? rod : rod + 1, Math.min(100, half(x)));
    if (design.shape === 'circle') design.radiusMm = v; else { design.insetMm = v; design.filletMm = Math.min(design.filletMm, v); }
  } else {
    const a = Math.PI / design.sides, rc = x * Math.cos(a) + y * Math.sin(a), sharp = design.insetMm / Math.cos(a);   // corner distance along its bisector
    design.filletMm = Math.max(0, Math.min(design.insetMm, half((sharp - rc) / (1 / Math.cos(a) - 1))));
  }
  for (const k of ['radiusMm', 'insetMm', 'filletMm']) $(k).value = design[k];
  update();
});
svg.addEventListener('pointerup', () => { drag = null; update(); });

// ---------------------------------------------------------------- tabs
const forceView = createForceView(() => design);
for (const [id, on] of [['tabWind', false], ['tabForce', true]]) $(id).onclick = () => {
  document.body.classList.toggle('force', on); $('tabForce').classList.toggle('sel', on); $('tabWind').classList.toggle('sel', !on); forceView.show(on);
};

// ---------------------------------------------------------------- struct + stats
let updateTimer = 0;
function update() { clearTimeout(updateTimer); drawSection(); updateTimer = setTimeout(rebuild, 60); }
function rebuild() {
  localStorage.coilJob = JSON.stringify(settings);
  seq = buildSequence(settings.bobbins, settings, machine, sCurveSteps);
  built = seq.bobbins[selected] || null;
  if (!seq.errors.some((e) => /rod|reach|rail/.test(e))) fitMachine();
  drawTabs(); drawShaft(); drawSection();
  const s = built?.stats, all = seq.bobbins.filter((b) => b.stats);
  const time = all.reduce((t, b) => t + b.stats.seconds, 0);
  $('stats').innerHTML = (s ? `<b>bobbin ${selected + 1}</b> at ${built.startMm.toFixed(1)} mm from home<br>${s.turnsPerLayer} turns per layer, ${s.totalTurns} total<br>wire ${s.wireMm.toFixed(3)} mm (bare ${s.bareMm.toFixed(3)}), ${s.lengthM.toFixed(2)} m<br>` +
    `winding width ${s.travelMm.toFixed(2)} mm, outer radius ${s.outerMm.toFixed(1)} mm<br>spindle ${s.rpmFirst.toFixed(0)} rpm → ${s.rpmLast.toFixed(0)} rpm<br>` : '') +
    (all.length ? `${all.length} bobbin${all.length > 1 ? 's' : ''}: winding time ${time.toFixed(1)} s (simulating takes about ${Math.ceil((time + 100) * 3 / 60)} min with homing)` : '');
  const msg = [...seq.errors.map((e) => `<div class="err">${e}</div>`), ...seq.warnings.map((w) => `<div class="warn">${w}</div>`)];
  $('msg').innerHTML = msg.join('');
  const short = (a) => `[${a.length}] ${a.slice(0, 6).join(', ')}${a.length > 6 ? ', …, ' + a.slice(-2).join(', ') : ''}`;
  $('struct').textContent = seq.steps.map((st) => `// ${st.type === 'wind' ? `coil ${st.index + 1}: coil_profile_t` : `move to bobbin ${st.index + 1}: carriage_profile_t`}\n` +
    Object.entries(st.coil || st.move).map(([k, v]) => `${k.padEnd(22)} ${Array.isArray(v) ? short(v) : v}`).join('\n')).join('\n\n');
  forceView.update();
  if (!exporting) $('exportInfo').textContent = exportInfo();
  buttons();
}
const busy = () => status && (status.state === 'building' || status.state === 'running');
function buttons() {
  const ok = !!seq?.steps.length, active = !!job?.live;
  $('export').disabled = !seq?.parts.length || exporting;
  $('run').disabled = !ok || active || busy(); for (const id of ['dljson', 'dlh', 'dlbin']) $(id).disabled = !ok;
  $('next').hidden = !job?.waiting; $('next').disabled = busy();
  if (job?.waiting) $('next').textContent = `▶ Next bobbin (${job.steps[job.i].index + 1} of ${job.bobbins.length})`;
}
// ---------------------------------------------------------------- CAD: the printed parts (in a worker, so the page stays responsive)
const cad = new Worker(new URL('./cad.worker.js', import.meta.url), { type: 'module' }), waiting = new Map();
let cadId = 0, exporting = false;
cad.onmessage = ({ data }) => {
  const w = waiting.get(data.id);
  if (!w) return;
  if (data.progress) { w.onProgress?.(data.progress); return; }
  waiting.delete(data.id);
  data.error ? w.reject(new Error(data.error)) : w.resolve(data);
};
cad.onerror = (e) => { for (const w of waiting.values()) w.reject(new Error('CAD library did not load (run npm install in coil-designer) ' + (e.message || ''))); waiting.clear(); };
const cadRun = (op, parts, onProgress) => new Promise((resolve, reject) => { waiting.set(++cadId, { resolve, reject, onProgress }); cad.postMessage({ id: cadId, op, parts }); });
function exportInfo() {
  const n = settings.bobbins.length, specs = seq?.bobbins.map((b) => b.spec) || [];
  if (!seq?.parts.length) return 'Fix the errors above to export.';
  const bolts = Object.entries(specs.reduce((t, s) => ({ ...t, [s.boltMm]: (t[s.boltMm] || 0) + 4 }), {})).map(([l, c]) => `${c}× M3×${l}`);
  return `${seq.parts.length} STEP files, numbered from the motor end. Hardware: ${bolts.join(', ')} socket head bolts and ${4 * n} M3 nuts. Mount every groove facing the wire feed.`;
}
$('export').onclick = async () => {
  const parts = seq.parts, b = $('export');
  exporting = true; buttons(); $('exportInfo').textContent = 'Loading the CAD library…';
  try {
    const { zip } = await cadRun('zip', parts, (p) => { $('exportInfo').textContent = `Making STEP files… ${Math.round(p * 100)} %`; });
    download('bobbins.zip', zip);
    $('exportInfo').textContent = exportInfo();
  } catch (e) { $('exportInfo').innerHTML = ''; $('exportInfo').textContent = 'Export failed: ' + e.message; }
  finally { exporting = false; buttons(); }
};
function download(name, data) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data])); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
$('dljson').onclick = () => download('coils.json', JSON.stringify({ settings, steps: seq.steps }, null, 1));
$('dlh').onclick = () => download('coil_design.h', sequenceHeader(seq.steps));
$('dlbin').onclick = () => download('coil_frames.bin', new Blob(seq.steps.map((s) => s.type === 'wind' ? buildWindFrame(s.coil) : buildMoveFrame(s.move))));

// ---------------------------------------------------------------- 3D: the simulator's winder model + bobbin + wire feed
const viewEl = $('view');
let renderer = null;
try { renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); renderer.setPixelRatio(devicePixelRatio); viewEl.appendChild(renderer.domElement); }
catch (e) { $('hud').textContent = 'WebGL unavailable: no 3D view. ' + e.message; }
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x14171c);
const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000); camera.position.set(315, 140, 95);
const controls = new OrbitControls(camera, renderer?.domElement || viewEl); controls.target.set(188, 12, -48); controls.update();
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(200, 400, 300); scene.add(dl);
scene.add(new THREE.GridHelper(800, 40, 0x2c343f, 0x20262e).translateY(-35).translateX(200));

const AXIS = { y: 4, z: -65 };                                    // spindle rod axis in the model
const NEAR_X = 54.5;                                              // carriage position of the near switch in the default wiring
const SPINDLE = ['Rigid-Shaft-Coupler_19', 'Shaft-Coupler-Bearing-Piece_20', 'Bearing-Shaft-End_21', 'Hardened-Steel-Rod-Coupler_22', 'Rigid-Shaft-Coupler (1)_23', '8mm-Steel-Rod_24', 'Shaft-Collar (1)_25', 'Steel-Rod-Bearing-Spacer_26', 'Shaft-Collar_27'];
const FAR_SWITCH = ['Limit-Switch-Mount_Right_17', 'Limit-Switch_Right_18', 'M3_Washer_64', 'M3x8_Bolt_65', '2020_M3_Tnut_66', 'M3_Washer_67', 'M3x8_Bolt_68', '2020_M3_Tnut_69'];
const NEAR_SWITCH = ['Limit-Switch-Mount_15', 'Limit-Switch_16', 'M3_Washer_58', 'M3x8_Bolt_59', '2020_M3_Tnut_60', 'M3_Washer_61', 'M3x8_Bolt_62', '2020_M3_Tnut_63'];
const sanitize = THREE.PropertyBinding.sanitizeNodeName.bind(THREE.PropertyBinding);
let carriage = null, screw = null, spindle = [], feedX = 90, homeX = NEAR_X, rodMesh = null, fitMachine = () => {};
const std = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: .6, metalness: .2, ...extra });

// PLACEHOLDER wire feed: see-through, outlined and labelled, so it is not mistaken for a designed part
const feed = new THREE.Group(); scene.add(feed);
const EYE = new THREE.Vector3(0, 48, -38), SPOOL = new THREE.Vector3(0, 30, 40);
const ghost = new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: .12, depthWrite: false }), outlineMat = new THREE.LineDashedMaterial({ color: 0xffd23f, dashSize: 3, gapSize: 2 });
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
label.scale.set(28, 7, 1); label.position.set(0, 64, -10); feed.add(label);
const wireMat = new THREE.LineBasicMaterial({ color: 0xffb35c });
const lead = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]), wireMat); lead.frustumCulled = false; scene.add(lead);

let shown = [];                                                  // bobbins fitted to the model, each with its spacer
function removeBobbins() { for (const { group } of shown) { scene.remove(group); group.traverse((o) => o.geometry?.dispose()); } shown = []; }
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
  shown.push({ group, mesh, turns: c.turns_per_layer * c.layer_count, c, d, wire, length, turn });
}
/** The printed pieces and their hardware arrive from the CAD worker a moment after the windings. */
async function addParts(mine, turn) {
  const list = mine.parts, groups = shown.slice();
  let meshes;
  try { ({ meshes } = await mine.meshes); } catch (e) { $('hud').textContent = e.message; return; }
  if (job !== mine || shown[0] !== groups[0]) return;              // another run has started since
  list.forEach((p, i) => {
    const b = mine.bobbins[p.index], holder = new THREE.Group(), mesh = cadMesh(meshes[i], p.kind === 'spacer' ? 0xc9d1d9 : COLORS[p.index % 3][p.half === 'top' ? 0 : 1]);
    holder.rotation.x = turn; holder.add(mesh);
    if (p.kind === 'spacer') {
      holder.position.set(b.spec.lengthMm + END + p.spec.lengthMm / 2, 0, 0);
    } else {
      holder.position.set(b.spec.lengthMm / 2, 0, 0);
      const x = (p.side === 'left' ? -1 : 1) * (b.spec.lengthMm / 2 + FLANGE + CLAMP / 2), top = p.half === 'top', metal = std(0x8d99a8, { metalness: .7 });
      for (const z of [-b.spec.boltZ, b.spec.boltZ]) {             // bolt heads on the top flats, nuts under the bottom ones
        const h = new THREE.Mesh(new THREE.CylinderGeometry(2.75, 2.75, top ? 3 : 2.4, top ? 20 : 6), metal);
        h.position.set(x, top ? b.spec.seat + 1.5 : -b.spec.seat - 1.2, z); holder.add(h);
      }
    }
    groups[p.index].group.add(holder);
  });
}
function fitBobbins() {
  removeBobbins();
  let phase = job.a0;
  // every winding is a whole number of turns, so one mounting angle puts all grooves toward the wire feed between windings
  const a = phase * Math.PI / 180, dy = EYE.y - AXIS.y, dz = EYE.z - AXIS.z;
  const turn = Math.atan2(-dy * Math.sin(a) + dz * Math.cos(a), dy * Math.cos(a) + dz * Math.sin(a));
  job.bobbins.forEach((b) => { addBobbin(b.design, b.coil, b.startMm, phase, turn); phase += (b.coil.spindle_dir ? 1 : -1) * b.coil.turns_per_layer * b.coil.layer_count * 360; });
  addParts(job, turn);
}
/** Point of the outline (in bobbin coordinates) that faces the eyelet when the bobbin has turned by `angle`. */
function contactPoint(ring, angle) {
  const dy = EYE.y - AXIS.y, dz = EYE.z - AXIS.z, L = Math.hypot(dy, dz), cos = Math.cos(angle), sin = Math.sin(angle);
  const u = (dy * cos + dz * sin) / L, v = (-dy * sin + dz * cos) / L;   // eyelet direction rotated into the bobbin frame
  let best = ring[0], bd = -Infinity;
  for (const p of ring) { const s = p[0] * u + p[1] * v; if (s > bd) { bd = s; best = p; } }
  return best;
}

if (renderer) new GLTFLoader().load('/sim/model.glb', (gltf) => {
  scene.add(gltf.scene); applySpindleEndShift(scene, sanitize);
  const get = (n) => scene.getObjectByName(sanitize(n));
  carriage = get('carriage_group'); screw = get('lead-screw_29'); spindle = SPINDLE.map(get).filter(Boolean);
  gltf.scene.updateMatrixWorld(true);
  const cb = new THREE.Box3().setFromObject(carriage);
  feedX = (cb.min.x + cb.max.x) / 2 - carriage.position.x + NEAR_X;      // feed position when the carriage is at home
  rodMesh = get('8mm-Steel-Rod_24');
  // the model has a 192.5 mm clear rod and 132.8 mm of reach: move its far end and far switch to the numbers typed in
  const far = SPINDLE_END_PARTS.map(get).filter(Boolean), sw = FAR_SWITCH.map(get).filter(Boolean);
  const near = NEAR_SWITCH.map(get).filter(Boolean), rail = get('MGN9-Guide-Rail-INACCURATE-HOLES_2'), feedAtModel = feedX;
  const base = new Map([...far, ...sw, ...near, rodMesh].map((o) => [o, o.position.x])), rodScale = rodMesh.scale.x;
  fitMachine = () => {
    const dl = (settings.rodLengthMm || ROD_LENGTH_MM) - ROD_LENGTH_MM, dr = (settings.reachMm || REACH_MM) - REACH_MM;
    const ds = (settings.railStartMm ?? RAIL_START_MM) - RAIL_START_MM, length = settings.railLengthMm || RAIL_LENGTH_MM;
    for (const o of far) o.position.x = base.get(o) + dl;
    for (const o of sw) o.position.x = base.get(o) + dr + ds;
    for (const o of near) o.position.x = base.get(o) + ds;
    rail.scale.x = length / RAIL_LENGTH_MM; rail.position.x = RAIL_START_MM + ds + length / 2;
    feedX = feedAtModel + ds; homeX = NEAR_X + ds;                  // home moves with the near switch
    const whole = 250 + SPINDLE_END_SHIFT_MM;                       // the rod mesh is 250 mm long at scale 1
    rodMesh.scale.x = rodScale * (whole + dl) / whole; rodMesh.position.x = base.get(rodMesh) + dl / 2;
    rodMesh.scale.y = rodMesh.scale.z = (settings.rodMm || 8) / 8;
  };
  $('hud').textContent = 'Model ready'; rebuild();
}, undefined, (e) => { $('hud').textContent = 'Model failed to load: ' + e.message; });

// ---------------------------------------------------------------- simulation: send, follow the timeline, replay
let TL = { t: [], x: [], a: [], p: [] }, runId = 0, events = 0, polling = false;
let job = null;                                                  // {steps, i, bobbins, marks, baseN, a0, live, waiting}
const play = { t: 0, playing: false, speed: 1 };
let token = localStorage.coilToken || '';

async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: token ? { 'x-token': token } : {} });
  if (r.status === 401) { const t = prompt('Access token (COIL_TOKEN):'); if (t) { token = localStorage.coilToken = t; return api(url, opts); } }
  const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = { ok: false, error: text }; }
  return { ok: r.ok, body };
}
/** Sends the next struct of the job (a coil or a carriage move). */
async function send() {
  const j = job, step = j.steps[j.i];
  j.waiting = false; j.sending = true; buttons();
  await poll();                                                  // so the step starts at the end of what is recorded
  const before = { n: TL.t.length, t: TL.t.at(-1) ?? 0, run: runId, a: TL.a.at(-1) ?? 0 };
  const r = await api(step.type === 'wind' ? '/api/wind' : '/api/move', { method: 'POST',
    body: JSON.stringify(step.type === 'wind' ? { coil: step.coil, continue: j.i > 0, ...j.machine } : { move: step.move, continue: true, ...j.machine }) });
  if (job !== j) return;
  j.sending = false;
  if (!r.ok) { fail(r.body.error); return; }
  if (j.i === 0) { j.baseN = r.body.reused ? before.n : 0; j.a0 = r.body.reused ? before.a : 0; j.run = r.body.reused ? before.run : null; }
  if (step.type === 'wind') j.marks[step.index] = { t0: j.i === 0 && !r.body.reused ? 0 : before.t, t1: Infinity };
  status = null; await poll();                                   // only a status read after the send may end this step
  if (job !== j) return;
  j.sent = true; buttons();
}
function fail(msg) { job.live = false; job.waiting = false; $('result').insertAdjacentHTML('beforeend', `<h2 class="err">FAIL</h2><div class="err">${msg}</div>`); buttons(); }
$('run').onclick = () => {
  if (!seq?.steps.length) return;
  $('result').textContent = '';
  const bobbins = seq.bobbins.map((b, i) => ({ design: structuredClone(settings.bobbins[i]), coil: seq.steps.find((s) => s.type === 'wind' && s.index === i).coil, startMm: b.startMm, spec: b.spec }));
  const parts = structuredClone(seq.parts), meshes = cadRun('mesh', parts);   // built while the firmware boots
  meshes.catch(() => {});
  job = { steps: structuredClone(seq.steps), i: 0, bobbins, parts, meshes, machine: { reachMm: settings.reachMm, railStartMm: settings.railStartMm, railLengthMm: settings.railLengthMm }, marks: [], baseN: 0, a0: 0, run: null, live: true, fitted: false };
  removeBobbins(); play.t = 0; play.playing = false;
  send(); buttons();
};
$('next').onclick = () => { if (job?.waiting) send(); };
$('stop').onclick = async () => { await api('/api/stop', { method: 'POST' }); if (job) { job.live = false; job.waiting = false; } buttons(); };

async function poll() {
  if (polling) { await new Promise((r) => setTimeout(r, 100)); return poll(); }
  polling = true;
  try {
    const s = await api('/api/status'); if (s.ok) status = s.body;
    const r = await api(`/api/timeline?from=${TL.t.length}&run=${runId}`);
    if (r.ok) {
      const j = r.body;
      if (j.run !== runId) { runId = j.run; TL = { t: [], x: [], a: [], p: [] }; if (job?.sent) { if (job.run === null) job.run = j.run; else if (job.run !== j.run) job = null; } }
      if (j.from === TL.t.length) for (const k of ['t', 'x', 'a', 'p']) for (const v of j[k]) TL[k].push(v);
      events = j.events;
    }
  } finally { polling = false; }
}
/** A step of the job has ended: record it and go on. */
function stepDone(s) {
  const step = job.steps[job.i], r = s.runReply, fails = s.sim?.failures || [];
  const pass = s.result === 'PASS' && !fails.length;
  const name = step.type === 'wind' ? `bobbin ${step.index + 1}` : `move to bobbin ${step.index + 1}`;
  if (step.type === 'wind') job.marks[step.index].t1 = TL.t.at(-1) ?? 0;
  if (!fitted() && carriage) { fitBobbins(); job.fitted = true; }
  $('result').insertAdjacentHTML('beforeend', `<div class="${pass ? 'ok' : 'err'}">${pass ? '✓' : '✗'} ${name}` + (r ? `: carriage ${r.cDone}/${r.cExpected}, spindle ${r.sDone}/${r.sExpected} steps` : '') + '</div>');
  if (!pass) { fail([s.error, ...fails].filter(Boolean).join('; ') || 'the run did not pass'); return; }
  job.i++; job.sent = false;
  if (job.i >= job.steps.length) { job.live = false; finished(); return; }
  if (settings.runMode === 'step' && step.type === 'wind') { job.waiting = true; return; }   // pause after each bobbin
  send();
}
const fitted = () => job.fitted;
function finished() {
  const turns = job.bobbins.reduce((n, b) => n + b.coil.turns_per_layer * b.coil.layer_count, 0);
  $('result').insertAdjacentHTML('beforeend', `<h2 class="ok">PASS</h2>${job.bobbins.length} bobbin${job.bobbins.length > 1 ? 's' : ''}, ${turns} turns`);
  play.t = TL.t[job.baseN] ?? 0; play.playing = true;
}
async function tick() {
  await poll();
  const s = status;
  if (s) {
    $('progress').value = s.progress || 0;
    $('phase').textContent = `${s.phase || s.state}${s.state === 'building' || s.state === 'running' ? ` · ${Math.round(s.elapsedMs / 1000)} s` : ''}`;
    $('console').textContent = (s.state === 'building' ? (s.buildLog || []).join('\n') : s.uart || '').slice(-4000);
    if (job?.live && job.sent) {
      if (!job.fitted && carriage && s.state === 'running' && s.cmd !== 'boot') { fitBobbins(); job.fitted = true; play.playing = true; }   // simulation is running: fit the bobbins
      if (s.state === 'ready' && s.result || s.state === 'error' || s.state === 'stopped') stepDone(s);
    }
  }
  buttons();
  setTimeout(tick, 700);
}

// ---------------------------------------------------------------- player
$('play').onclick = () => { play.playing = !play.playing; };
$('speed').onchange = () => { play.speed = +$('speed').value; };
let seeking = false; $('seek').addEventListener('pointerdown', () => { seeking = true; }); addEventListener('pointerup', () => { seeking = false; });
const range = () => { const t0 = TL.t[job?.baseN ?? 0] ?? 0; return [t0, Math.max(TL.t.at(-1) ?? 0, t0 + 1)]; };
$('seek').oninput = () => { const [a, b] = range(); play.t = a + $('seek').value / 1000 * (b - a); };
$('live').onclick = () => { play.t = range()[1]; };
function sampleAt(t) { let lo = 0, hi = TL.t.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (TL.t[m] <= t) lo = m; else hi = m - 1; } return lo; }

let last = performance.now();
function frame(now) {
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  const have = job && TL.t.length > job.baseN;
  let x = homeX + 45.5, angle = 0;
  if (have) {
    const [t0, t1] = range();
    if (play.t < t0) play.t = t0;
    if (play.playing && !seeking) { play.t = Math.min(t1, play.t + dt * 1e9 * play.speed); if (play.t >= t1 && !job.live) { play.playing = false; play.t = t0; } }
    const i = sampleAt(play.t);
    x = TL.x[i]; angle = TL.a[i];
    if (!seeking) $('seek').value = Math.round((play.t - t0) / (t1 - t0) * 1000);
    $('time').textContent = `${((play.t - t0) / 1e9).toFixed(1)} / ${((t1 - t0) / 1e9).toFixed(1)} s`;
  }
  $('play').textContent = play.playing ? '⏸' : '▶';
  if (carriage) {
    carriage.position.x = x;
    screw.rotation.x = x * Math.PI * 2;
    for (const s of spindle) s.rotation.x = angle * Math.PI / 180;
    const fx = feedX + (x - homeX), rad = angle * Math.PI / 180;
    feed.position.set(fx, 0, 0);
    const eyeW = new THREE.Vector3(fx, EYE.y, EYE.z), end = eyeW.clone();
    let winding = null, turnsNow = 0, phaseDeg = job?.a0 ?? 0, hud = [];
    shown.forEach((b, i) => {
      const mark = job?.marks[i], sign = b.c.spindle_dir ? 1 : -1;
      let turns = 0;
      if (mark && have && play.t >= mark.t0) turns = play.t >= mark.t1 ? b.turns : Math.max(0, Math.min(b.turns, sign * (angle - phaseDeg) / 360));
      if (mark && have && play.t >= mark.t0 && play.t < mark.t1) { winding = b; turnsNow = turns; hud = [`bobbin ${i + 1} / ${shown.length}`]; }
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
    if (have) $('hud').textContent = [...hud, `carriage ${(x - homeX).toFixed(2)} mm from home`, `playback ${play.speed}×`].join('\n');
    lead.visible = !!winding;
    lead.geometry.setFromPoints([new THREE.Vector3(fx, SPOOL.y + 9, SPOOL.z), eyeW, end]);
  }
  if (renderer) {
    const w = viewEl.clientWidth, h = viewEl.clientHeight, size = renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) { renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}

fillForm();
const m = await api('/api/machine').catch(() => null);
if (m?.ok) machine = m.body;
rebuild(); requestAnimationFrame(frame); tick();
