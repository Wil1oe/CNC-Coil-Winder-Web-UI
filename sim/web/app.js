import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { deriveFirmware, DEFAULT_FW } from './fwconfig.js';
import { buildMotion, DEFAULT_MOTION } from './scurve.js';
import { applySpindleEndShift } from './modelmods.js';
import { Machine, DEFAULT_CONFIG, ESP_LEFT, ESP_RIGHT, ESP_NOTE, DRIVER_PINS, SWITCH_PINS, gpioNum, moveRail, RAIL_LENGTH_MM } from './model.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const $ = (id) => document.getElementById(id);
const KEY = 'coilwinder.cfg.v1', JKEY = 'coilwinder.jog.v1';
let cfg = (() => { try { return JSON.parse(localStorage[KEY]); } catch { return clone(DEFAULT_CONFIG); } })();
cfg.fw = { ...DEFAULT_FW, ...(cfg.fw || {}) };
cfg.motion = { carriage: { ...DEFAULT_MOTION.carriage, ...(cfg.motion?.carriage || {}) }, spindle: { ...DEFAULT_MOTION.spindle, ...(cfg.motion?.spindle || {}) } };
const jogPins = (() => { try { return JSON.parse(localStorage[JKEY]); } catch { return { cStep: 4, cDir: 5, cEn: 6, sStep: 7, sDir: 10, sEn: 1 }; } })();
const machine = new Machine(cfg);
let simT = 0;                                       // simulated time, ns
const save = () => { localStorage[KEY] = JSON.stringify(cfg); localStorage[JKEY] = JSON.stringify(jogPins); };
let bridgeMode = false;
let TL = { run: 0, t: [], x: [], a: [], p: [], o: [], d: [] }, tlInfo = { qemu: false, done: false, simNs: 0, wallMs: 0, events: 0 };
const play = { t: 0, speed: 1, playing: true, init: false };
let prevRestored = false, statusState = 'idle', capSteps = null, prevCmd = null, prevState = '';
let cfgBad = false, busyNow = false, wiringBad = false, capLabel = () => {};
const TOKEN_KEY = 'coilwinder.token';
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'x-token': localStorage[TOKEN_KEY] || '' }, body: body === undefined ? '' : JSON.stringify(body) });
const pushCfg = () => { if (bridgeMode) post('/api/config', cfg); };
let apply = () => { save(); machine.setConfig(cfg); drawWiring(); positionSwitches(); pushCfg(); };
let polling = false;
async function pollTimeline() {
  if (polling) return; polling = true;                      // overlapping requests would append the same samples twice (looping playback)
  try {
    const r = await fetch(`/api/timeline?from=${TL.t.length}&run=${TL.run}`); if (!r.ok) return; const j = await r.json();
    if (j.run === TL.run && j.from !== TL.t.length) return;  // stale response
    if (j.run !== TL.run || j.from === 0) { TL = { run: j.run, t: [], x: [], a: [], p: [], o: [], d: [] }; play.init = false; }
    for (const k of ['t', 'x', 'a', 'p', 'o', 'd']) { const src = j[k], dst = TL[k]; for (let i = 0; i < src.length; i++) dst.push(src[i]); }
    tlInfo = j;
    if (!play.init && TL.t.length) { play.t = TL.t[0]; play.init = true; }
  } catch { /* server gone */ } finally { polling = false; }
}
async function initBridge() {
  try { const r = await fetch('/api/state'); if (!r.ok) return; await r.json(); } catch { return; }
  bridgeMode = true; pushCfg(); $('player').style.display = 'flex';
  pollTimeline(); setInterval(pollTimeline, 250);
}
const tlEnd = () => (TL.t.length ? TL.t[TL.t.length - 1] : 0);
/** Show the machine as it was at virtual time play.t (interpolating position between samples). */
function applyTimeline() {
  const n = TL.t.length; if (!n) return;
  let lo = 0, hi = n - 1; const t = Math.min(Math.max(play.t, TL.t[0]), TL.t[n - 1]);
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (TL.t[mid] <= t) lo = mid; else hi = mid - 1; }
  const i = lo, j = Math.min(i + 1, n - 1), f = TL.t[j] > TL.t[i] ? (t - TL.t[i]) / (TL.t[j] - TL.t[i]) : 0;
  machine.carriageMm = TL.x[i] + (TL.x[j] - TL.x[i]) * f; machine.spindleDeg = TL.a[i] + (TL.a[j] - TL.a[i]) * f;
  const pb = TL.p[i]; machine.pressed = { swNear: !!(pb & 1), swFar: !!(pb & 2) }; machine._swKey = null; machine._syncSwitches();
  machine.out = new Map(); for (let pin = 0; pin < 22; pin++) if ((TL.d[i] >> pin) & 1) machine.out.set(pin, (TL.o[i] >> pin) & 1);
  const failed = tlInfo.failAt !== null && tlInfo.failAt !== undefined && play.t >= tlInfo.failAt;
  machine.failures = failed ? tlInfo.failures : []; machine.warnings = tlInfo.done && play.t >= tlEnd() ? tlInfo.warnings : [];
}
// ---------------------------------------------------------------- bridge (QEMU / trace replay)
let ws = null;
const wsUrl = new URLSearchParams(location.search).get('ws');
function sendInputs(changes) { if (ws && ws.readyState === 1 && changes.length) ws.send(JSON.stringify({ in: changes })); }
if (wsUrl) {
  ws = new WebSocket(wsUrl);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.pin !== undefined) { simT = m.t ?? simT; sendInputs(machine.gpioOut(simT, m.pin, m.level)); } };
  ws.onopen = () => sendInputs(Object.entries(machine.inputs()).map(([g, l]) => [+g, l]));
}
const emit = (pin, level) => sendInputs(machine.gpioOut(simT, pin, level));

// ---------------------------------------------------------------- wiring editor
const svg = $('wiring'), NS = 'http://www.w3.org/2000/svg';
const T = {};                                        // terminal id -> {x,y,dx,dy}
const el = (tag, attrs = {}, parent = svg, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; };
function term(id, x, y, dx, dy, label, labelSide) {
  T[id] = { x, y, dx, dy };
  const g = el('g', { class: 'term', 'data-id': id });
  el('circle', { cx: x, cy: y, r: 6 }, g);
  const anchor = labelSide === 'l' ? 'end' : 'start';
  el('text', { class: 'tlabel', x: x + (labelSide === 'l' ? -11 : 11), y: y + 4, 'text-anchor': anchor }, g, label);
}
function box(x, y, w, h, title) { el('rect', { class: 'box', x, y, width: w, height: h, rx: 6 }); el('text', { class: 'boxt', x: x + 8, y: y + 14 }, svg, title); }
const PULL_NEXT = { undefined: 'up', none: 'up', up: 'down', down: 'none' }, PULL_SYM = { up: '↑', down: '↓', none: '–', undefined: '–' };

function drawWiring() {
  svg.innerHTML = ''; for (const k in T) delete T[k];
  // ESP32-C3 board
  box(235, 30, 170, 390, 'ESP32-C3 DevKitM-1');
  el('rect', { x: 295, y: 46, width: 50, height: 28, rx: 4, fill: '#2a3340' });
  el('text', { class: 'boxt', x: 320, y: 64, 'text-anchor': 'middle' }, svg, 'USB');
  const lab = (p) => ESP_NOTE[p] || p.replace('GPIO', 'IO');
  ESP_LEFT.forEach((p, i) => { const y = 100 + i * 31, id = `esp.${p}`; term(id, 235, y, -1, 0, lab(p), 'r'); const g = gpioNum(id); if (g !== null) pullTag(g, 307, y); });
  ESP_RIGHT.forEach((p, i) => { const y = 100 + i * 31, id = `esp.${p}`; term(id, 405, y, 1, 0, lab(p), 'l'); const g = gpioNum(id); if (g !== null) pullTag(g, 333, y); });
  // limit switches (left)
  [['swNear', 'Limit switch · near (home)', 60], ['swFar', 'Limit switch · far', 220]].forEach(([id, title, y]) => {
    box(10, y, 130, 110, title); SWITCH_PINS.forEach((p, i) => term(`${id}.${p}`, 140, y + 40 + i * 26, 1, 0, p, 'l'));
  });
  // TMC2208 drivers (right)
  [['drvC', 'TMC2208 · carriage', 30], ['drvS', 'TMC2208 · spindle', 230]].forEach(([id, title, y]) => {
    box(500, y, 130, 170, title); DRIVER_PINS.forEach((p, i) => term(`${id}.${p}`, 500, y + 38 + i * 30, -1, 0, p, 'r'));
  });
  // power rails (bottom)
  box(235, 480, 170, 60, 'Power rails');
  term('rail.3V3', 285, 480, 0, -1, '3V3', 'r'); term('rail.GND', 365, 480, 0, -1, 'GND', 'r');
  // wires
  const wg = el('g', {}, svg);
  cfg.wires.forEach((w, i) => {
    const d = path(T[w[0]], T[w[1]]); if (!d) return;
    el('path', { class: 'wirehit', d, 'data-w': i }, wg);
    el('path', { class: 'wire', d, 'data-wi': i, stroke: '#777' }, wg);
  });
  // terminals on top
  svg.querySelectorAll('.term').forEach((g) => svg.appendChild(g));
  const used = new Set(cfg.wires.flat()); svg.querySelectorAll('.term').forEach((g) => g.classList.toggle('used', used.has(g.dataset.id)));
}
function pullTag(g, x, y) {
  const t = el('text', { class: 'pull', x, y: y + 4, 'text-anchor': 'middle' }, svg, PULL_SYM[cfg.pulls[g]]);
  const title = el('title', {}, t, `GPIO${g} input pull (set to match your firmware): click to change`);
  t.addEventListener('click', () => { cfg.pulls[g] = PULL_NEXT[cfg.pulls[g]]; apply(); });
}
function path(a, b) {
  if (!a || !b) return null; const k = 70;
  return `M${a.x},${a.y} C${a.x + a.dx * k},${a.y + a.dy * k} ${b.x + b.dx * k},${b.y + b.dy * k} ${b.x},${b.y}`;
}
const svgPt = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
let drag = null;
svg.addEventListener('pointerdown', (e) => {
  const t = e.target.closest('.term');
  if (t) { svg.setPointerCapture(e.pointerId); const a = T[t.dataset.id]; drag = { from: t.dataset.id, p: el('path', { class: 'wire', stroke: '#4fb3ff', 'stroke-dasharray': '5 4', d: '' }) }; drag.a = a; e.preventDefault(); return; }
  const w = e.target.closest('.wirehit'); if (w) { cfg.wires.splice(+w.dataset.w, 1); apply(); }
});
let hoverT = null;
const setHover = (g) => { if (hoverT === g) return; hoverT?.classList.remove('target'); hoverT = g; hoverT?.classList.add('target'); };
svg.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.term') || null; setHover(t && t.dataset.id !== drag.from ? t : null);
  const p = hoverT ? T[hoverT.dataset.id] : svgPt(e); drag.p.setAttribute('d', path(drag.a, { x: p.x, y: p.y, dx: 0, dy: 0 }));
});
svg.addEventListener('pointerup', (e) => {
  if (!drag) return; const d = drag; drag = null; d.p.remove(); setHover(null);
  const t = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.term'); if (!t) return;
  const to = t.dataset.id; if (to === d.from) return;
  if (cfg.wires.some(([a, b]) => (a === d.from && b === to) || (a === to && b === d.from))) return;
  cfg.wires.push([d.from, to]); apply();
});
function colorWires() {
  svg.querySelectorAll('[data-wi]').forEach((p) => { const w = cfg.wires[+p.dataset.wi]; if (!w) return; const l = machine.probe(w[0]); p.setAttribute('stroke', l === 1 ? '#ff6b5e' : l === 0 ? '#4f9dff' : '#777'); });
}

// ---------------------------------------------------------------- settings
const mechFields = [['nearTripMm', 'Near switch trip (mm)'], ['spacingMm', 'Switch spacing (mm)'], ['startMm', 'Start position (mm)'], ['hardStopMarginMm', 'Crash margin (mm)'], ['stepAngleDeg', 'Step angle (°)'], ['leadMm', 'Lead screw lead (mm)'], ['railStartMm', 'Rail start from motor end (mm)'], ['railLengthMm', 'Rail length (mm)']];
const mechEl = $('mech'), mechInputs = {};
cfg.mech = { ...DEFAULT_CONFIG.mech, ...cfg.mech };              // settings saved before a field existed
for (const [k, label] of mechFields) {
  const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.type = 'number'; i.step = 'any'; i.value = cfg.mech[k];
  mechInputs[k] = i;
  i.onchange = () => {
    if (k === 'railStartMm') {                                    // the switches and the carriage move with the rail
      cfg.mech = moveRail(cfg.mech, +i.value);
      for (const [n, e] of Object.entries(mechInputs)) e.value = cfg.mech[n];
      machine.carriageMm = cfg.mech.startMm;
    } else { cfg.mech[k] = +i.value; if (k === 'startMm') machine.carriageMm = +i.value; }
    apply();
  }; l.appendChild(i); mechEl.appendChild(l);
}
for (const [k, label] of [['carriageDirHighAway', 'Carriage: DIR=1 moves away from motors'], ['spindleDirHighPositive', 'Spindle: DIR=1 is positive rotation']]) {
  const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.type = 'checkbox'; i.checked = cfg.mech[k];
  i.onchange = () => { cfg.mech[k] = i.checked; apply(); }; l.appendChild(i); mechEl.appendChild(l);
}
const pinsEl = $('pins');
for (const [k, label] of [['cStep', 'Carriage STEP gpio'], ['cDir', 'Carriage DIR gpio'], ['cEn', 'Carriage EN gpio'], ['sStep', 'Spindle STEP gpio'], ['sDir', 'Spindle DIR gpio'], ['sEn', 'Spindle EN gpio']]) {
  const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.type = 'number'; i.value = jogPins[k]; i.onchange = () => { jogPins[k] = +i.value; save(); }; l.appendChild(i); pinsEl.appendChild(l);
}
let jogTask = null;
const jogEl = $('jog');
for (const [label, ax, steps, dir] of [['Carriage +1 mm', 'c', 'mm', 1], ['Carriage −1 mm', 'c', 'mm', 0], ['Carriage +20 mm', 'c', 'mm20', 1], ['Carriage −20 mm', 'c', 'mm20', 0], ['Spindle +1 rev', 's', 'rev', 1], ['Spindle −1 rev', 's', 'rev', 0]]) {
  const b = document.createElement('button'); b.textContent = label;
  b.onclick = () => {
    const micro = machine.microsteps(ax === 'c' ? 'drvC' : 'drvS'), spr = 360 / cfg.mech.stepAngleDeg * micro;
    const n = Math.round(steps === 'rev' ? spr : (steps === 'mm' ? 1 : 20) / cfg.mech.leadMm * spr);
    jogTask = { ax, n, dir, rate: ax === 'c' ? 6000 : 4000 };
    emit(ax === 'c' ? jogPins.cEn : jogPins.sEn, 0); emit(ax === 'c' ? jogPins.cDir : jogPins.sDir, dir);
  };
  jogEl.appendChild(b);
}
{ const b = document.createElement('button'); b.textContent = 'Stop'; b.onclick = () => { jogTask = null; }; jogEl.appendChild(b); }
$('reset').onclick = () => { cfg.wires = clone(DEFAULT_CONFIG.wires); cfg.pulls = clone(DEFAULT_CONFIG.pulls); apply(); };
$('rst').onclick = () => { if (bridgeMode) { post('/api/reset'); } else { machine.reset(); apply(); } };
$('export').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' })); a.download = 'coil-winder-config.json'; a.click(); };
$('import').onclick = () => { const i = document.createElement('input'); i.type = 'file'; i.onchange = async () => { cfg = JSON.parse(await i.files[0].text()); machine.cfg = clone(cfg); apply(); location.reload(); }; i.click(); };

// ---------------------------------------------------------------- 3D view
const view = $('view');
addEventListener('error', (e) => { const b = $('banner'); b.className = 'fail'; b.textContent = 'Script error: ' + e.message; });
addEventListener('unhandledrejection', (e) => { const b = $('banner'); b.className = 'fail'; b.textContent = 'Error: ' + (e.reason?.message || e.reason); });
drawWiring();                                        // the wiring editor works even without WebGL
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true }); renderer.setPixelRatio(devicePixelRatio); view.appendChild(renderer.domElement); }
catch (e) { renderer = { setSize() {}, render() {} }; $('banner').className = 'warn'; $('banner').textContent = 'WebGL unavailable in this browser: 3D view disabled (wiring + model still run). ' + e.message; }
const scene = new THREE.Scene(); scene.background = new THREE.Color(0x14171c);
const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000); camera.position.set(120, 260, 380);
const controls = new OrbitControls(camera, renderer.domElement); controls.target.set(190, -5, -20); controls.update();
scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
const dl = new THREE.DirectionalLight(0xffffff, 2.2); dl.position.set(200, 400, 300); scene.add(dl);
scene.add(new THREE.GridHelper(800, 40, 0x2c343f, 0x20262e).translateY(-35).translateX(200));
const part = {}; let carriage, spindleParts = [], leadScrew; const swBase = {};
const SPINDLE = ['Rigid-Shaft-Coupler_19', 'Shaft-Coupler-Bearing-Piece_20', 'Bearing-Shaft-End_21', 'Hardened-Steel-Rod-Coupler_22', 'Rigid-Shaft-Coupler (1)_23', '8mm-Steel-Rod_24', 'Shaft-Collar (1)_25', 'Steel-Rod-Bearing-Spacer_26', 'Shaft-Collar_27'];
const LEFT_SW = ['Limit-Switch-Mount_15', 'Limit-Switch_16', 'M3_Washer_58', 'M3x8_Bolt_59', '2020_M3_Tnut_60', 'M3_Washer_61', 'M3x8_Bolt_62', '2020_M3_Tnut_63'];
const RIGHT_SW = ['Limit-Switch-Mount_Right_17', 'Limit-Switch_Right_18', 'M3_Washer_64', 'M3x8_Bolt_65', '2020_M3_Tnut_66', 'M3_Washer_67', 'M3x8_Bolt_68', '2020_M3_Tnut_69'];
const byName = (n) => scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n));
new GLTFLoader().load('model.glb', (gltf) => {
  scene.add(gltf.scene);
  const missing = applySpindleEndShift(scene, THREE.PropertyBinding.sanitizeNodeName.bind(THREE.PropertyBinding)); if (missing.length) console.warn('model edit: missing nodes', missing);
  carriage = byName('carriage_group'); leadScrew = byName('lead-screw_29');
  spindleParts = SPINDLE.map(byName).filter(Boolean);
  for (const n of [...LEFT_SW, ...RIGHT_SW]) { const o = byName(n); if (o) swBase[n] = o.position.x; }
  for (const n of ['Limit-Switch_16', 'Limit-Switch_Right_18']) byName(n)?.traverse((m) => { if (m.isMesh) m.material = new THREE.MeshStandardMaterial({ color: 0x3a8f5a }); });
  positionSwitches();
  $('hud').dataset.loaded = '1';
});
// limit switches follow nearTrip/spacing (model default: carriage trips at 54.5 and 190.3)
function positionSwitches() {
  const rail = byName('MGN9-Guide-Rail-INACCURATE-HOLES_2'), r = cfg.mech;
  if (rail && r.railLengthMm > 0) { rail.scale.x = r.railLengthMm / RAIL_LENGTH_MM; rail.position.x = r.railStartMm + r.railLengthMm / 2; }
  const m = cfg.mech, dl = m.nearTripMm - 54.5, dr = m.nearTripMm + m.spacingMm - 190.3;
  for (const n of LEFT_SW) { const o = byName(n); if (o && n in swBase) o.position.x = swBase[n] + dl; }
  for (const n of RIGHT_SW) { const o = byName(n); if (o && n in swBase) o.position.x = swBase[n] + dr; }
}
const X = new THREE.Vector3(1, 0, 0);
function resize() { const w = view.clientWidth, h = view.clientHeight; renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix(); }
addEventListener('resize', resize); resize();

// ---------------------------------------------------------------- frame loop
let last = performance.now(), wireTick = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  const useTL = bridgeMode && TL.t.length > 0;
  if (useTL) {
    if (play.playing) {
      play.t = Math.min(play.t + dt * 1e9 * play.speed, tlEnd());
      if (statusState !== 'running' && statusState !== 'building' && play.t >= tlEnd() && TL.t.length) { play.t = TL.t[0]; play.playing = false; }   // finished: back to 0, paused
    }
    applyTimeline(); updatePlayerUI();
  }
  if (jogTask && !useTL) {
    const j = jogTask, c = j.ax === 'c', sp = c ? jogPins.cStep : jogPins.sStep;
    const n = Math.min(j.n, Math.max(1, Math.round(j.rate * dt)));
    for (let i = 0; i < n; i++) { simT += 1e9 / j.rate / 2; emit(sp, 1); simT += 1e9 / j.rate / 2; emit(sp, 0); }
    j.n -= n; if (j.n <= 0) jogTask = null;
  }
  if (carriage) {
    carriage.position.x = machine.carriageMm;
    leadScrew.quaternion.setFromAxisAngle(X, (machine.carriageMm - cfg.mech.startMm) / cfg.mech.leadMm * Math.PI * 2);
    const q = new THREE.Quaternion().setFromAxisAngle(X, machine.spindleDeg * Math.PI / 180);
    for (const s of spindleParts) s.quaternion.copy(q);
    const blink = Math.floor(now / 140) % 2 === 0;                       // flash while a switch is triggered
    for (const [n, p] of [['Limit-Switch_16', machine.pressed.swNear], ['Limit-Switch_Right_18', machine.pressed.swFar]]) byName(n)?.traverse((m) => {
      if (!m.isMesh) return;
      m.material.color.setHex(p ? (blink ? 0xff2a1a : 0xffe8a0) : 0x3a8f5a);
      if (m.material.emissive) m.material.emissive.setHex(p ? (blink ? 0xaa1000 : 0x554400) : 0x000000);
    });
  }
  if ((wireTick += dt) > 0.1) { wireTick = 0; colorWires(); hud(); }
  renderer.render(scene, camera); requestAnimationFrame(frame);
}
function hud() {
  const m = machine, s = m.pressed, f = (v, d = 2) => v.toFixed(d);
  $('hud').innerHTML = `<b>Carriage</b>${f(m.carriageMm)} mm &nbsp;(${f(m.carriageMm - cfg.mech.nearTripMm)} from near switch)<br>` +
    `<b>Spindle</b>${f(m.spindleDeg, 1)}° &nbsp;(${f(m.spindleDeg / 360, 3)} turns)<br>` +
    `<b>Microsteps</b>carriage 1/${m.microsteps('drvC')} &nbsp; spindle 1/${m.microsteps('drvS')}<br>` +
    `<b>Drivers</b>carriage ${m.enabled('drvC') ? 'enabled' : 'off'} &nbsp; spindle ${m.enabled('drvS') ? 'enabled' : 'off'}<br>` +
    `<b>Switches</b><span class="sw ${s.swNear ? 'on' : ''}"></span>near &nbsp;<span class="sw ${s.swFar ? 'on' : ''}"></span>far<br>` +
    `<b>Source</b>${bridgeMode ? (tlInfo.qemu ? 'QEMU running' : tlInfo.done ? 'run finished (replay)' : 'waiting for QEMU') + ` · ${tlInfo.events} pin events` : ws ? (ws.readyState === 1 ? 'ws connected' : 'ws connecting…') : 'manual driver (no QEMU)'}`;
  const b = $('banner');
  if (m.failures.length) { b.className = 'fail'; b.textContent = 'TEST FAIL — ' + m.failures[0]; }
  else if (m.warnings.length) { b.className = 'warn'; b.textContent = 'Warning — ' + m.warnings[m.warnings.length - 1]; }
  else b.className = '';
}
const pl = { btn: $('pplay'), spd: $('pspeed'), seek: $('pseek'), lbl: $('plabel'), live: $('plive'), rate: $('prate') };
pl.btn.onclick = () => { play.playing = !play.playing; };
pl.spd.onchange = () => { play.speed = +pl.spd.value; };
let seeking = false; pl.seek.addEventListener('pointerdown', () => { seeking = true; }); addEventListener('pointerup', () => { seeking = false; });
pl.seek.oninput = () => { play.t = TL.t.length ? TL.t[0] + (+pl.seek.value / 1000) * (tlEnd() - TL.t[0]) : 0; };
pl.live.onclick = () => { play.t = tlEnd(); };
function updatePlayerUI() {
  const t0 = TL.t.length ? TL.t[0] : 0, span = Math.max(tlEnd() - t0, 1);
  pl.btn.textContent = play.playing ? '⏸' : '▶';
  if (!seeking) pl.seek.value = Math.round(((play.t - t0) / span) * 1000);
  pl.lbl.textContent = `${((play.t - t0) / 1e9).toFixed(2)} s / ${(span / 1e9).toFixed(2)} s`;
  const sim = tlInfo.simNs / 1e9, wall = tlInfo.wallMs / 1000;
  pl.rate.textContent = wall > 0 ? `sim speed ${(sim / wall).toFixed(2)}× real time${tlInfo.done ? ' (finished)' : ''}` : '';
}
// ---------------------------------------------------------------- build & run panel
const FWFIELDS = [['homeSps', 'Homing speed (steps/s)'], ['backoffMm', 'Back-off after home (mm)'], ['maxHomeMm', 'Max homing travel (mm)'],
  ['timerHz', 'GPTimer resolution (Hz)'], ['mpMax', 'Profile array capacity (elements)'], ['timeoutS', 'Run timeout (s)']];
const fwEl = $('fwset');
for (const [k, label] of FWFIELDS) { const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.type = 'number'; i.value = cfg.fw[k];
  i.onchange = () => { cfg.fw[k] = +i.value; apply(); }; l.appendChild(i); fwEl.appendChild(l); }
for (const [k, label] of [['cDirHighIsAway', 'Firmware: carriage DIR=1 is away from motors'], ['sDirHighIsPlus', 'Firmware: spindle DIR=1 is positive']]) {
  const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.type = 'checkbox'; i.checked = cfg.fw[k];
  i.onchange = () => { cfg.fw[k] = i.checked; apply(); }; l.appendChild(i); fwEl.appendChild(l); }
// ---- motion inputs (the two structs are generated from these)
// A motion setting is rejected (and the field reverted) when it would make an accel/decel array longer than the array capacity.
const tooLong = () => { const d = deriveFirmware(cfg); if (d.errors.length) return null; const r = buildMotion(cfg.motion, d.defs); return r.errors.find((e) => /array holds/.test(e)) || null; };
const BIGGER_IS_SHORTER = ['jerk', 'accMax', 'decJerk', 'decAccMax'];             // raising these shortens the ramps
function setChecked(obj, k, v, input) {
  if (obj === cfg.motion.carriage && k === 'steps' && capSteps != null && v > capSteps) { input.value = obj[k]; $('mpwarn').textContent = `Rejected: the carriage can only move ${capSteps} steps (the homed travel between the switches minus the back-off).`; return; }
  const old = obj[k]; obj[k] = v; const err = tooLong();
  if (!err) { apply(); $('mpwarn').textContent = ''; return; }
  let hint = '';
  const fits = (x) => { obj[k] = x; return !tooLong(); };
  if (BIGGER_IS_SHORTER.includes(k) && v !== null) {                               // smallest value that still fits
    let lo = v, hi = Math.max(v, 1) * 1e4; if (fits(hi)) { for (let n = 0; n < 50; n++) { const mid = (lo + hi) / 2; fits(mid) ? (hi = mid) : (lo = mid); } hint = ` The lowest value that fits is about ${Math.ceil(hi * 100) / 100}.`; }
  } else if (k === 'vel' || k === 'steps' || k === 'turns') {                      // highest value that still fits (velocity); distance does not matter
    if (k === 'vel') { let lo = 0, hi = v; for (let n = 0; n < 50; n++) { const mid = (lo + hi) / 2; fits(mid) ? (lo = mid) : (hi = mid); } hint = ` The highest velocity that fits is about ${Math.floor(lo * 100) / 100}.`; }
  }
  obj[k] = old; input.value = old ?? '';
  $('mpwarn').textContent = `Rejected: ${err.replace(/^[a-z]+: /, (m) => m)}.${hint}`;
}
function field(parent, obj, k, label, type = 'number') {
  const l = document.createElement('label'); const sp = document.createElement('span'); sp.textContent = label; l.appendChild(sp);
  let i;
  if (type instanceof Array) { i = document.createElement('select'); for (const [v, t] of type) { const o = document.createElement('option'); o.value = v; o.textContent = t; i.appendChild(o); } i.value = obj[k]; i.onchange = () => { obj[k] = isNaN(+i.value) ? i.value : +i.value; apply(); refreshMotionLabels(); }; }
  else if (type === 'blank') { i = document.createElement('input'); i.type = 'number'; i.step = 'any'; i.placeholder = '= accel'; i.value = obj[k] ?? ''; i.onchange = () => setChecked(obj, k, i.value === '' ? null : +i.value, i); }
  else { i = document.createElement('input'); i.type = 'number'; i.step = 'any'; i.value = obj[k]; i.onchange = () => setChecked(obj, k, +i.value, i); }
  l.appendChild(i); parent.appendChild(l); return sp;
}
const mc = cfg.motion.carriage, ms = cfg.motion.spindle, lab = {};
lab.cSteps = field($('mvC'), mc, 'steps', 'Steps');
field($('mvC'), mc, 'dir', 'Direction', [[1, '+ (away from motors)'], [0, '− (toward motors)']]);
field($('mvC'), mc, 'velUnit', 'Velocity unit', [['mm/s', 'mm/s'], ['steps/s', 'steps/s']]);
lab.cVel = field($('mvC'), mc, 'vel', 'Velocity');
field($('mvS'), ms, 'turns', 'Rotations');
field($('mvS'), ms, 'dir', 'Direction', [[1, '+ (positive)'], [0, '− (negative)']]);
lab.sVel = field($('mvS'), ms, 'vel', 'Velocity (mm/s at base radius)');
field($('mvS'), ms, 'radiusMm', 'Base radius (mm)');
field($('mvS'), ms, 'wireDiameterMm', 'Wire diameter (mm, sent only)');
field($('mvS'), ms, 'layerCount', 'Layer count (sent only)');
lab.cJ = field($('scC'), mc, 'jerk', 'Carriage jerk'); lab.cA = field($('scC'), mc, 'accMax', 'Carriage max accel'); lab.cA0 = field($('scC'), mc, 'acc0', 'Carriage start accel');
lab.sJ = field($('scS'), ms, 'jerk', 'Spindle jerk'); lab.sA = field($('scS'), ms, 'accMax', 'Spindle max accel'); lab.sA0 = field($('scS'), ms, 'acc0', 'Spindle start accel');
lab.cDJ = field($('scC'), mc, 'decJerk', 'Carriage decel jerk', 'blank'); lab.cDA = field($('scC'), mc, 'decAccMax', 'Carriage max decel', 'blank'); lab.cDA0 = field($('scC'), mc, 'decAcc0', 'Carriage end decel', 'blank');
lab.sDJ = field($('scS'), ms, 'decJerk', 'Spindle decel jerk', 'blank'); lab.sDA = field($('scS'), ms, 'decAccMax', 'Spindle max decel', 'blank'); lab.sDA0 = field($('scS'), ms, 'decAcc0', 'Spindle end decel', 'blank');
capLabel = () => { lab.cSteps.textContent = capSteps != null ? `Steps (max ${capSteps}, homed)` : 'Steps (home to find the limit)'; };
function refreshMotionLabels() {
  const u = mc.velUnit === 'steps/s' ? 'steps/s' : 'mm/s';
  lab.cVel.textContent = `Velocity (${u})`; lab.cJ.textContent = `Carriage jerk (${u}³)`; lab.cA.textContent = `Carriage max accel (${u}²)`; lab.cA0.textContent = `Carriage start accel (${u}²)`;
  lab.cDJ.textContent = `Carriage decel jerk (${u}³)`; lab.cDA.textContent = `Carriage max decel (${u}²)`; lab.cDA0.textContent = `Carriage end decel (${u}²)`;
  lab.sDJ.textContent = 'Spindle decel jerk (mm/s³ at radius)'; lab.sDA.textContent = 'Spindle max decel (mm/s² at radius)'; lab.sDA0.textContent = 'Spindle end decel (mm/s² at radius)';
  lab.sJ.textContent = 'Spindle jerk (mm/s³ at radius)'; lab.sA.textContent = 'Spindle max accel (mm/s² at radius)'; lab.sA0.textContent = 'Spindle start accel (mm/s² at radius)';
}
refreshMotionLabels(); capLabel();
function plotProfile(r) {
  const svg = $('mpplot'); svg.innerHTML = '';
  if (!r.carriage) return;
  const series = [['#4fb3ff', r.carriage], ['#ffb347', r.spindle]], pts = [];
  let tMax = 0, vMax = 0;
  for (const [col, p] of series) {
    const hz = p.timerHz, P = []; let t = 0; P.push([0, 0]);
    for (const per of p.accel) { t += per / hz; P.push([t, hz / per]); }
    const cp = p.cruisePeriod || Math.round(hz / (p.velocityUmS / p.radiusUm * r.sSpRev / (2 * Math.PI))); if (p.cruiseSteps) { t += p.cruiseSteps * cp / hz; P.push([t, hz / cp]); }
    for (const per of p.decel) { t += per / hz; P.push([t, hz / per]); }
    P.push([t, 0]); pts.push([col, P]); tMax = Math.max(tMax, t); for (const q of P) vMax = Math.max(vMax, q[1]);
  }
  const X = (t) => 40 + 550 * t / (tMax || 1), Y = (v) => 135 - 120 * v / (vMax || 1);
  const ns = 'http://www.w3.org/2000/svg', mk = (n, at) => { const e = document.createElementNS(ns, n); for (const k in at) e.setAttribute(k, at[k]); svg.appendChild(e); return e; };
  mk('path', { d: `M40 15V135H590`, stroke: '#44566a', fill: 'none' });
  for (const [col, P] of pts) mk('polyline', { points: P.filter((_, i) => i % Math.ceil(P.length / 400) === 0 || i === P.length - 1).map(([t, v]) => `${X(t).toFixed(1)},${Y(v).toFixed(1)}`).join(' '), fill: 'none', stroke: col, 'stroke-width': 1.5 });
  mk('text', { x: 42, y: 12, fill: '#9fb3c8', 'font-size': 10 }).textContent = `step rate (steps/s), max ${Math.round(vMax)}   — blue: carriage, orange: spindle`;
  mk('text', { x: 560, y: 148, fill: '#9fb3c8', 'font-size': 10 }).textContent = `${tMax.toFixed(2)} s`;
}
function refreshFw() {
  const d = deriveFirmware(cfg), el = $('fwinfo');
  el.innerHTML = d.errors.length ? '<span style="color:#ff6b5e">' + d.errors.map((e) => '✖ ' + e).join('<br>') + '</span>'
    : 'From the wiring: ' + ['PIN_C_STEP', 'PIN_C_DIR', 'PIN_C_EN', 'PIN_S_STEP', 'PIN_S_DIR', 'PIN_S_EN'].map((n) => n.replace('PIN_', '').replace('_', ' ') + '=GPIO' + d.defs[n]).join(', ') +
      `. Microsteps carriage 1/${d.defs.C_MICROSTEPS}, spindle 1/${d.defs.S_MICROSTEPS}. ` + d.notes.join('. ') + '.';
  const mo = d.errors.length ? null : buildMotion(cfg.motion, d.defs), mi = $('mpinfo');
  if (mo && capSteps != null && cfg.motion.carriage.steps > capSteps) mo.errors.push(`carriage: steps ${cfg.motion.carriage.steps} exceed the homed travel limit of ${capSteps}`);
  if (mo && mo.errors.length) mi.innerHTML = '<span style="color:#ff6b5e">' + mo.errors.map((e) => '✖ ' + e).join('<br>') + '</span>';
  else if (mo) {
    const c = mo.stats.carriage, s = mo.stats.spindle, f = (x, n = 2) => x.toFixed(n);
    mi.innerHTML = `Carriage: ${c.steps} steps, accel ${c.accelSteps} + cruise ${c.cruiseSteps} + decel ${c.decelSteps} entries, cruise ${f(c.vEff, 0)} steps/s = ${f(c.vEff / mo.cSpMm)} mm/s${c.reduced ? ' (velocity reduced: move too short)' : ''}, ${f(c.tTotal)} s<br>` +
      `Spindle: ${s.steps} steps, accel ${s.accelSteps} + cruise ${s.cruiseSteps} + decel ${s.decelSteps} entries, cruise ${f(s.vEff, 0)} steps/s = ${f(s.mmS, 1)} mm/s at the base radius = ${f(s.rpm, 1)} rpm (${f(s.omegaRadS)} rad/s)${s.reduced ? ' (velocity reduced: move too short)' : ''}, ${f(s.tTotal)} s`;
  } else mi.textContent = '';
  plotProfile(mo || {});
  wiringBad = !!d.errors.length; cfgBad = !!(d.errors.length || (mo && mo.errors.length)); if (!busyNow) { $('runbtn').disabled = cfgBad; $('homebtn').disabled = wiringBad; }
  $('runbtn').title = cfgBad ? 'fix the errors shown first' : '';
}
const _apply = apply; apply = () => { _apply(); refreshFw(); };
refreshFw();
let lastRunState = '';
const fmtT = (ms) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
async function loadFirmwares() {
  try {
    const list = await (await fetch('/api/firmwares')).json(), sel = $('fwsel'); sel.innerHTML = '';
    for (const f of list) { const o = document.createElement('option'); o.value = f.name; o.textContent = f.name; o.title = f.description; sel.appendChild(o); }
    if (!list.some((f) => f.name === cfg.firmware)) cfg.firmware = list[0]?.name || 'reference';
    sel.value = cfg.firmware; const desc = () => { $('fwdesc').textContent = list.find((f) => f.name === sel.value)?.description || ''; }; desc();
    sel.onchange = () => { cfg.firmware = sel.value; desc(); apply(); };
  } catch { $('fwsel').parentElement.style.display = 'none'; }
}
async function pollStatus() {
  let s; try { const r = await fetch('/api/status'); if (!r.ok) return; s = await r.json(); } catch { return; }
  const busy = s.state === 'building' || s.state === 'running';
  statusState = s.state; busyNow = busy;
  const newCap = s.homed ? s.homed.cap : null;
  if (newCap !== capSteps) { capSteps = newCap; capLabel(); refreshFw(); }
  $('runbtn').disabled = busy || cfgBad; $('homebtn').disabled = busy || wiringBad;
  $('savehomebtn').disabled = busy || !s.atHome; $('resethomebtn').disabled = busy || wiringBad || !s.savedHome;
  $('resethomebtn').title = s.savedHome ? `restore the saved home: carriage at ${s.savedHome.carriageMm.toFixed(2)} mm, max ${s.savedHome.cap} steps (no homing run)` : 'no saved home yet: press Home, then Save home';
  $('stopbtn').disabled = !(busy || s.state === 'ready'); $('stopbtn').textContent = s.state === 'ready' ? '■ End session' : '■ Stop';
  $('runstate').textContent = { idle: 'no session', building: 'building…', running: s.cmd === 'home' ? 'homing…' : s.cmd === 'boot' ? 'booting…' : 'running…', ready: 'session ready', error: 'error', stopped: 'ended' }[s.state] || s.state;
  const pct = Math.round(s.progress * 100);
  $('progfill').style.width = pct + '%';
  let t = s.state === 'idle' ? '' : `${s.phase} · ${pct}% · elapsed ${fmtT(s.elapsedMs)}`;
  if (s.state === 'running' && s.cmd === 'run' && s.progress > 0.12) { const etaMs = s.elapsedMs * (1 - s.progress) / s.progress; t += ` · ~${fmtT(etaMs)} left`; }
  if (s.state === 'building') t += ` (compile ${s.buildPct}%)`;
  $('progtext').textContent = t;
  $('homeinfo').innerHTML = s.homed ? `${s.homed.restored ? 'Reset to saved home: ' : 'Homed: '}<b>${s.homed.steps}</b> steps (${s.homed.mm.toFixed(2)} mm) between the switch trip points. Carriage is parked on the near (motor-side) switch.${s.savedHome ? ` Saved home: ${s.savedHome.steps} steps.` : ''} Carriage move is capped at <b>${s.homed.cap}</b> steps (homed steps − ${s.homed.backoffSteps} back-off).` : '';
  $('uart').textContent = s.uart || ''; $('blog').textContent = s.state === 'building' || s.state === 'error' ? s.buildLog.join('\n') : '';
  if (s.state === 'running' && prevState !== 'running') { play.playing = true; play.t = tlEnd(); }          // follow the live machine
  if (prevState === 'running' && s.state !== 'running' || (s.state !== prevState && ['error', 'stopped'].includes(s.state))) {
    if (prevCmd === 'run' || s.state === 'error' || s.state === 'stopped' || s.result === 'FAIL') showResult(s, prevCmd);
    else if (prevCmd === 'home') $('runresult').innerHTML = `<div class="pass">Homed — press Save home to keep it</div>`;
  }
  if (s.state === 'building') $('runresult').innerHTML = '';
  const restored = !!(s.homed && s.homed.restored);
  if (restored && !prevRestored && s.state === 'ready') $('runresult').innerHTML = '<div class="pass">Carriage reset to the saved home</div>';
  prevRestored = restored;
  prevState = s.state; if (s.cmd) prevCmd = s.cmd;
}
async function showResult(s, cmd) {
  const r = s.sim ? { ...s.sim, n: 1, wallMs: s.sim.wallSeconds * 1000 } : null;
  const el = $('runresult'), pass = s.result === 'PASS' && !(r && r.failures.length);
  const lines = [];
  if (s.state === 'error') lines.push(`<div class="fail">ERROR — ${s.error}</div>`);
  else if (s.state === 'stopped' && s.result !== 'FAIL') lines.push('<div>Session ended.</div>');
  else lines.push(`<div class="${pass ? 'pass' : 'fail'}">${pass ? 'PASS' : 'FAIL'}${s.result ? ' — firmware reported ' + s.result : ''}${s.error ? ' — ' + s.error : ''}</div>`);
  if (r) {
    for (const f of r.failures) lines.push(`<div class="fail">✖ ${f}</div>`);
    for (const w of r.warnings) lines.push(`<div>⚠ ${w}</div>`);
    lines.push(`<div>Carriage ${r.carriageMm.toFixed(2)} mm · spindle ${r.spindleTurns.toFixed(2)} turns · ${r.events} pin events · ${(r.simNs / 1e9).toFixed(2)} s simulated in ${(r.wallMs / 1000).toFixed(0)} s wall (${(r.simNs / Math.max(r.wallMs, 1) / 1e6).toFixed(2)}× real time)</div>`);
    if (r.failAt != null) lines.push(`<div>First failure at ${(r.failAt / 1e9).toFixed(3)} s of simulated time — <a href="#" id="jumpfail">jump there</a></div>`);
  }
  lines.push('<div>Use the player above to replay the run at any speed.</div>');
  el.innerHTML = lines.join('');
  $('jumpfail')?.addEventListener('click', (e) => { e.preventDefault(); play.t = Math.max(TL.t[0] || 0, (r.failAt || 0) - 1e9); play.playing = true; });
}
async function sendCmd(kind) {
  const r = await post('/api/' + kind, cfg);
  if (r.status === 401) { const t = prompt('Access token (COIL_TOKEN):'); if (t) { localStorage[TOKEN_KEY] = t; sendCmd(kind); } return; }
  const j = await r.json(); if (!j.ok) $('runresult').innerHTML = `<div class="fail">Cannot start: ${j.error}</div>`; else $('runresult').innerHTML = '';
  pollStatus();
}
$('runbtn').onclick = () => sendCmd('run');
$('homebtn').onclick = () => sendCmd('home');
$('resethomebtn').onclick = () => sendCmd('reset-home');
$('savehomebtn').onclick = async () => { const j = await (await post('/api/save-home')).json(); $('runresult').innerHTML = j.ok ? '<div class="pass">Home saved</div>' : `<div class="fail">${j.error}</div>`; pollStatus(); };
$('stopbtn').onclick = async () => { await post('/api/stop'); pollStatus(); };
setInterval(pollStatus, 500); pollStatus(); loadFirmwares();
window.__sim = { machine, get cfg() { return cfg; }, emit };       // for headless tests
initBridge();
requestAnimationFrame(frame);
