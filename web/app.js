import * as THREE from 'three';
import { OrbitControls } from '/sim/vendor/three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from '/sim/vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { applySpindleEndShift } from '/sim/modelmods.js';
import { sCurveSteps, buildWindFrame } from '/sim/scurve.js';
import { buildCoil, coilHeader, outline, DEFAULT_DESIGN } from './coil.js';

const $ = (id) => document.getElementById(id);
const design = { ...DEFAULT_DESIGN, ...JSON.parse(localStorage.coilDesign || '{}') };
let machine = { timer_hz: 1000000, mp_max: 2048, steps_per_rev: 800, carriage_steps_per_mm: 800 };   // replaced by /api/machine
let built = null, status = null;

// ---------------------------------------------------------------- form
const NUMS = ['radiusMm', 'sides', 'insetMm', 'filletMm', 'awg', 'insulatedMm', 'lengthMm', 'layers', 'offsetMm', 'velocityMmS', 'jerk', 'accMax', 'acc0', 'offsetSps', 'spindleDir'];
for (const k of [...NUMS, 'shape']) {
  const el = $(k); el.value = design[k] ?? '';
  el.oninput = () => { design[k] = k === 'shape' ? el.value : el.value === '' ? (k === 'insulatedMm' ? null : NaN) : +el.value; update(); };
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
  el('circle', { cx: 0, cy: 0, r: 4, fill: '#14171c' });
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
    const v = Math.max(4, Math.min(100, half(x)));
    if (design.shape === 'circle') design.radiusMm = v; else { design.insetMm = v; design.filletMm = Math.min(design.filletMm, v); }
  } else {
    const a = Math.PI / design.sides, rc = x * Math.cos(a) + y * Math.sin(a), sharp = design.insetMm / Math.cos(a);   // corner distance along its bisector
    design.filletMm = Math.max(0, Math.min(design.insetMm, half((sharp - rc) / (1 / Math.cos(a) - 1))));
  }
  for (const k of ['radiusMm', 'insetMm', 'filletMm']) $(k).value = design[k];
  update();
});
svg.addEventListener('pointerup', () => { drag = null; update(); });

// ---------------------------------------------------------------- struct + stats
let updateTimer = 0;
function update() { clearTimeout(updateTimer); drawSection(); updateTimer = setTimeout(rebuild, 60); }
function rebuild() {
  localStorage.coilDesign = JSON.stringify(design);
  built = buildCoil(design, machine, sCurveSteps);
  drawSection();
  const s = built.stats;
  $('stats').innerHTML = s ? `${s.turnsPerLayer} turns per layer, ${s.totalTurns} total<br>wire ${s.wireMm.toFixed(3)} mm (bare ${s.bareMm.toFixed(3)}), ${s.lengthM.toFixed(2)} m<br>` +
    `winding width ${s.travelMm.toFixed(2)} mm, outer radius ${s.outerMm.toFixed(1)} mm<br>spindle ${s.rpmFirst.toFixed(0)} rpm → ${s.rpmLast.toFixed(0)} rpm<br>` +
    `winding time ${s.seconds.toFixed(1)} s (simulating takes about ${Math.ceil((s.seconds + 100) * 3 / 60)} min with homing)` : '';
  const msg = [...built.errors.map((e) => `<div class="err">${e}</div>`), ...built.warnings.map((w) => `<div class="warn">${w}</div>`)];
  if (s && clearance && s.outerMm > clearance) msg.push(`<div class="warn">outer radius ${s.outerMm.toFixed(1)} mm would hit the frame below the spindle (about ${clearance.toFixed(1)} mm clear)</div>`);
  $('msg').innerHTML = msg.join('');
  const c = built.coil;
  const short = (a) => `[${a.length}] ${a.slice(0, 6).join(', ')}${a.length > 6 ? ', …, ' + a.slice(-2).join(', ') : ''}`;
  $('struct').textContent = c ? Object.entries(c).map(([k, v]) => `${k.padEnd(22)} ${Array.isArray(v) ? short(v) : v}`).join('\n') : '';
  buttons();
}
const busy = () => status && (status.state === 'building' || status.state === 'running');
function buttons() { const ok = !!built?.coil; $('run').disabled = !ok || busy(); for (const id of ['dljson', 'dlh', 'dlbin']) $(id).disabled = !ok; }
function download(name, data) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([data])); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
$('dljson').onclick = () => download('coil.json', JSON.stringify({ design, coil: built.coil }, null, 1));
$('dlh').onclick = () => download('coil_design.h', coilHeader(built.coil));
$('dlbin').onclick = () => download('coil_wind.bin', buildWindFrame(built.coil));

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
const sanitize = THREE.PropertyBinding.sanitizeNodeName.bind(THREE.PropertyBinding);
let carriage = null, screw = null, spindle = [], feedX = 90, clearance = 0;
const std = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: .6, metalness: .2, ...extra });

// wire feed stand-in: a post + arm on the carriage ending in an eyelet, fed from a spool that rides along
const feed = new THREE.Group(); scene.add(feed);
const EYE = new THREE.Vector3(0, 48, -38), SPOOL = new THREE.Vector3(0, 30, 40);
const box = (w, h, d, x, y, z, m) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); feed.add(b); return b; };
const green = std(0x57a773);
box(8, 40, 8, 0, 28, 0, green); box(6, 6, 40, 0, 48, -16, green);
const eye = new THREE.Mesh(new THREE.TorusGeometry(3, 1, 10, 24), std(0xd0d6dd)); eye.position.copy(EYE); eye.rotation.y = Math.PI / 2; feed.add(eye);
const spool = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 12, 24), std(0xb8732f)); spool.position.copy(SPOOL); spool.rotation.z = Math.PI / 2; feed.add(spool);
box(4, 4, 34, 0, 30, 22, green);
const wireMat = new THREE.LineBasicMaterial({ color: 0xffb35c });
const lead = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]), wireMat); lead.frustumCulled = false; scene.add(lead);

let bobbin = null, wound = null;                                  // {group, mesh, turns, contact outline}
function removeBobbin() { if (bobbin) { scene.remove(bobbin.group); bobbin.group.traverse((o) => o.geometry?.dispose()); bobbin = null; } }
/** Adds the bobbin for `job` (design + struct as sent) to the model, with its wire geometry ready to be revealed. */
function addBobbin(job) {
  removeBobbin();
  const { design: d, coil: c } = job, wire = c.wire_diameter_um / 1000, length = c.turns_per_layer * wire;
  const group = new THREE.Group(); group.position.set(feedX + c.start_offset_steps / c.carriage_steps_per_mm, AXIS.y, AXIS.z);
  const solid = (h, x0, x1, color) => {                           // extrude the outline (in the y-z plane) from x0 to x1
    const shape = new THREE.Shape(outline(d, h, 120).map(([u, v]) => new THREE.Vector2(u, v)));
    shape.holes.push(new THREE.Path().absarc(0, 0, 3.98, 0, 2 * Math.PI, true));
    const g = new THREE.ExtrudeGeometry(shape, { depth: x1 - x0, bevelEnabled: false });
    g.applyMatrix4(new THREE.Matrix4().set(0, 0, 1, x0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1));   // (u, v, w) -> (x = w, y = u, z = v)
    group.add(new THREE.Mesh(g, std(color)));
  };
  solid(0, 0, length, 0x8c99a8);
  const flange = Math.max(1.5, c.layer_count * wire + 1);
  solid(flange, -1.5, 0, 0xaeb9c6); solid(flange, length, length + 1.5, 0xaeb9c6);
  // wire: one tube along every turn of every layer, in the bobbin's frame
  const per = Math.max(12, Math.min(48, Math.floor(40000 / (c.turns_per_layer * c.layer_count)))), sign = c.spindle_dir ? 1 : -1, pts = [];
  for (let l = 0; l < c.layer_count; l++) {
    const ring = outline(d, wire * (l + 0.5), 360);
    for (let i = 0; i < c.turns_per_layer * per; i++) {
      const turn = i / per, frac = turn - Math.floor(turn);
      const contact = contactPoint(ring, sign * frac * 2 * Math.PI);          // where the wire meets the bobbin at this angle
      const x = l % 2 ? length - wire / 2 - turn * wire : wire / 2 + turn * wire;
      pts.push(new THREE.Vector3(Math.max(0, Math.min(length, x)), contact[0], contact[1]));
    }
  }
  const curve = new THREE.Curve(); curve.getPoint = (t, target = new THREE.Vector3()) => { const f = t * (pts.length - 1), i = Math.floor(f); return target.copy(pts[i]).lerp(pts[Math.min(i + 1, pts.length - 1)], f - i); };
  curve.getPointAt = curve.getPoint; curve.getTangentAt = (t, target) => curve.getTangent(t, target);
  const tube = new THREE.TubeGeometry(curve, pts.length - 1, Math.max(wire / 2, 0.08), 5, false);
  const mesh = new THREE.Mesh(tube, std(0xd9822b, { metalness: .6, roughness: .35 })); mesh.frustumCulled = false; group.add(mesh);
  scene.add(group);
  bobbin = { group, mesh, turns: c.turns_per_layer * c.layer_count, c, d, wire, length };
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
  const frame = new THREE.Box3().setFromObject(get('2020-Extrusion_1'));
  if (frame.min.z < AXIS.z && frame.max.z > AXIS.z) clearance = AXIS.y - frame.max.y;
  $('hud').textContent = 'Model ready'; rebuild();
}, undefined, (e) => { $('hud').textContent = 'Model failed to load: ' + e.message; });

// ---------------------------------------------------------------- simulation: send, follow the timeline, replay
let TL = { t: [], x: [], a: [], p: [] }, runId = 0, events = 0, polling = false;
let job = null;                                                  // {design, coil, baseN, a0}
const play = { t: 0, playing: false, speed: 1 };
let token = localStorage.coilToken || '';

async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: token ? { 'x-token': token } : {} });
  if (r.status === 401) { const t = prompt('Access token (COIL_TOKEN):'); if (t) { token = localStorage.coilToken = t; return api(url, opts); } }
  const text = await r.text(); let body; try { body = JSON.parse(text); } catch { body = { ok: false, error: text }; }
  return { ok: r.ok, body };
}
$('run').onclick = async () => {
  if (!built?.coil) return;
  $('run').disabled = true; $('result').textContent = '';
  const sent = { design: structuredClone(design), coil: built.coil };
  await poll();                                                  // so the new run starts at the end of what is recorded
  const before = { n: TL.t.length, run: runId, a0: TL.a.at(-1) ?? 0 };
  const r = await api('/api/wind', { method: 'POST', body: JSON.stringify({ coil: sent.coil }) });
  if (!r.ok) { $('result').innerHTML = `<div class="err">${r.body.error}</div>`; buttons(); return; }
  job = { ...sent, baseN: r.body.reused ? before.n : 0, a0: r.body.reused ? before.a0 : 0, run: r.body.reused ? before.run : null, live: true };
  removeBobbin(); play.t = 0; play.playing = false;
};
$('stop').onclick = async () => { await api('/api/stop', { method: 'POST' }); if (job) job.live = false; };

async function poll() {
  if (polling) return; polling = true;
  try {
    const s = await api('/api/status'); if (s.ok) status = s.body;
    const r = await api(`/api/timeline?from=${TL.t.length}&run=${runId}`);
    if (r.ok) {
      const j = r.body;
      if (j.run !== runId) { runId = j.run; TL = { t: [], x: [], a: [], p: [] }; if (job) { if (job.run === null) job.run = j.run; else if (job.run !== j.run) job = null; } }
      if (j.from === TL.t.length) for (const k of ['t', 'x', 'a', 'p']) for (const v of j[k]) TL[k].push(v);
      events = j.events;
    }
  } finally { polling = false; }
}
async function tick() {
  await poll();
  const s = status;
  if (s) {
    $('progress').value = s.progress || 0;
    $('phase').textContent = `${s.phase || s.state}${s.state === 'building' || s.state === 'running' ? ` · ${Math.round(s.elapsedMs / 1000)} s` : ''}`;
    $('console').textContent = (s.state === 'building' ? (s.buildLog || []).join('\n') : s.uart || '').slice(-4000);
    if (job?.live) {
      if (!bobbin && carriage && (s.state === 'running' && s.cmd !== 'boot')) { addBobbin(job); play.playing = true; }   // simulation is running: fit the bobbin
      if (s.state === 'ready' && s.result || s.state === 'error' || s.state === 'stopped') { job.live = false; report(s); }
    }
  }
  buttons();
  setTimeout(tick, 700);
}
function report(s) {
  if (!bobbin && carriage) addBobbin(job);
  const c = job.coil, r = s.runReply, fails = s.sim?.failures || [];
  const pass = s.result === 'PASS' && !fails.length;
  const end = TL.a.at(-1) ?? 0, turns = Math.abs(end - job.a0) / 360;
  $('result').innerHTML = `<h2 class="${pass ? 'ok' : 'err'}">${pass ? 'PASS' : 'FAIL'}</h2>` + (s.error ? `<div class="err">${s.error}</div>` : '') + fails.map((f) => `<div class="err">${f}</div>`).join('') +
    `spindle turned ${turns.toFixed(2)} of ${c.turns_per_layer * c.layer_count} turns<br>` +
    (r ? `firmware: carriage ${r.cDone}/${r.cExpected} steps, spindle ${r.sDone}/${r.sExpected} steps` : 'no run reply from the firmware');
  play.t = TL.t[job.baseN] ?? 0; play.playing = true;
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
  let x = NEAR_X + 45.5, angle = 0, turns = 0;
  if (have) {
    const [t0, t1] = range();
    if (play.t < t0) play.t = t0;
    if (play.playing && !seeking) { play.t = Math.min(t1, play.t + dt * 1e9 * play.speed); if (play.t >= t1 && !job.live) { play.playing = false; play.t = t0; } }
    const i = sampleAt(play.t);
    x = TL.x[i]; angle = TL.a[i]; turns = Math.abs(angle - job.a0) / 360;
    if (!seeking) $('seek').value = Math.round((play.t - t0) / (t1 - t0) * 1000);
    $('time').textContent = `${((play.t - t0) / 1e9).toFixed(1)} / ${((t1 - t0) / 1e9).toFixed(1)} s`;
    const c = job.coil, layer = Math.min(c.layer_count, Math.floor(turns / c.turns_per_layer) + 1);
    $('hud').textContent = `turns ${turns.toFixed(2)} / ${c.turns_per_layer * c.layer_count}\nlayer ${layer} / ${c.layer_count}\ncarriage ${(x - NEAR_X).toFixed(2)} mm from home\nplayback ${(play.speed)}×`;
  }
  $('play').textContent = play.playing ? '⏸' : '▶';
  if (carriage) {
    carriage.position.x = x;
    screw.rotation.x = x * Math.PI * 2;
    for (const s of spindle) s.rotation.x = angle * Math.PI / 180;
    const fx = feedX + (x - NEAR_X);
    feed.position.set(fx, 0, 0);
    const eyeW = new THREE.Vector3(fx, EYE.y, EYE.z), end = eyeW.clone();
    if (bobbin) {
      const rad = angle * Math.PI / 180; bobbin.group.rotation.x = rad;
      bobbin.mesh.geometry.setDrawRange(0, Math.floor(Math.min(1, turns / bobbin.turns) * (bobbin.mesh.geometry.index.count / 30)) * 30);
      const layer = Math.min(bobbin.c.layer_count - 1, Math.floor(turns / bobbin.c.turns_per_layer));
      const p = contactPoint(outline(bobbin.d, bobbin.wire * (layer + .5), 180), rad);
      end.set(Math.max(bobbin.group.position.x, Math.min(bobbin.group.position.x + bobbin.length, fx)),
        AXIS.y + p[0] * Math.cos(rad) - p[1] * Math.sin(rad), AXIS.z + p[0] * Math.sin(rad) + p[1] * Math.cos(rad));
    }
    lead.visible = !!bobbin;
    lead.geometry.setFromPoints([new THREE.Vector3(fx, SPOOL.y + 9, SPOOL.z), eyeW, end]);
  }
  if (renderer) {
    const w = viewEl.clientWidth, h = viewEl.clientHeight, size = renderer.getSize(new THREE.Vector2());
    if (size.x !== w || size.y !== h) { renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
}

const m = await api('/api/machine').catch(() => null);
if (m?.ok) machine = m.body;
rebuild(); requestAnimationFrame(frame); tick();
