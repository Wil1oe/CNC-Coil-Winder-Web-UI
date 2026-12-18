// <machine-setup>: everything that describes the real machine rather than a coil: pin wiring, mechanics, the firmware's timer
// and array settings, motion limits, manual moves and homing, and (with the simulator) which firmware is built.
//
// Properties: sim (boolean: the simulator is on), settings (the designer's job: rail and reach come from it), status (the
//             simulator's /api/status), config (derived, what the simulator is sent), machine (the firmware's step constants).
// Events:     'machine-change' {config, machine, errors}, 'machine-command' {kind: 'run'|'home'|'reset-home'|'save-home'|'stop'}.
import { Machine, DEFAULT_CONFIG, ESP_LEFT, ESP_RIGHT, ESP_NOTE, DRIVER_PINS, SWITCH_PINS, gpioNum, moveRail, RAIL_START_MM, RAIL_LENGTH_MM } from '/sim/model.js';
import { deriveFirmware, DEFAULT_FW } from '/sim/fwconfig.js';
import { buildMotion, DEFAULT_MOTION } from '/sim/scurve.js';
import { REACH_MM } from './coil.js';
import { BASE_CSS, v } from './theme.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const KEY = 'coilMachine';
const MECH = [['nearTripMm', 'Near switch trips at (mm, model)'], ['startMm', 'Carriage at power-on (mm, model)'], ['hardStopMarginMm', 'Crash margin past a switch (mm)'], ['stepAngleDeg', 'Motor step angle (°)'], ['leadMm', 'Lead screw lead (mm)']];
const FWFIELDS = [['homeSps', 'Homing speed (steps/s)'], ['backoffMm', 'Back-off after home (mm)'], ['maxHomeMm', 'Max homing travel (mm)'],
  ['timerHz', 'GPTimer resolution (Hz)'], ['mpMax', 'Profile array capacity (elements)'], ['timeoutS', 'Run timeout (s)']];
const BIGGER_IS_SHORTER = ['jerk', 'accMax', 'decJerk', 'decAccMax'];             // raising these shortens the ramps

const CSS = `
  :host{display:grid;grid-template-columns:minmax(0,1.25fr) minmax(0,1fr) minmax(0,1fr);gap:14px;align-items:start}
  .col{display:flex;flex-direction:column;gap:14px;min-width:0}
  #wiring{width:100%;height:auto;display:block;background:${v('inset')};border:1px solid ${v('line')};border-radius:6px;touch-action:none}
  .term{cursor:crosshair} .term circle{fill:${v('panel')};stroke:${v('muted')};stroke-width:1.5}
  .term:hover circle{stroke:${v('accent')}} .term.used circle{fill:${v('muted')}} .term.target circle{stroke:${v('highlight')};stroke-width:3.5}
  .tlabel{fill:${v('text')};font-size:11px;pointer-events:none}
  .box{fill:${v('panel')};stroke:${v('btn-line')}} .boxt{fill:${v('muted')};font-size:10.5px;letter-spacing:.04em}
  .wire{fill:none;stroke-width:2.4;stroke-linecap:round} .wirehit{fill:none;stroke:transparent;stroke-width:12;cursor:pointer} .wirehit:hover + .wire{stroke-width:4.5}
  .pull{fill:${v('muted')};font-size:11px;cursor:pointer} .pull:hover{fill:${v('accent')}}
  input[type=checkbox]{width:auto}
  .buttons{display:flex;flex-wrap:wrap;gap:4px;margin:8px 0} button.go{background:${v('go')};color:${v('go-text')}}
  progress{width:100%} #mpplot{height:140px;margin-top:6px}
  @media(max-width:1500px){:host{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}} @media(max-width:1000px){:host{grid-template-columns:minmax(0,1fr)}}
`;

const HTML = `
  <div class="col">
  <section part="wiring"><h2>Wiring</h2>
    <svg id="wiring" viewBox="0 0 640 560"></svg>
    <div class="hint">Drag from one terminal to another; click a wire to delete it. Click ↑ ↓ – next to a GPIO to set its input pull.
    Red = high, blue = low. TMC2208 MS2,MS1: 00 → 1/8, 01 → 1/2, 10 → 1/4, 11 → 1/16.</div>
    <div id="pinErrors"></div>
    <div class="buttons"><button id="restore">Restore default wiring</button><button id="export">Save to file</button><button id="import">Load file</button></div>
  </section>
  </div>
  <div class="col">
  <section id="fwBox"><h2>Firmware</h2><label>Project <select id="fwsel"></select></label><div id="fwdesc" class="hint"></div></section>
  <section part="mechanics"><h2>Mechanics</h2><div id="mech"></div>
    <div class="hint">The rail, carriage reach and rod are under Machine on the left; the switches follow them.</div></section>
  <section part="firmware"><h2>Firmware and timer settings</h2><div id="fwset"></div></section>
  </div>
  <div class="col">
  <section part="moves"><h2>Manual moves and homing</h2>
    <b>Carriage</b><div id="mvC"></div><b>Spindle</b><div id="mvS"></div>
    <div id="mpwarn" class="err"></div><div id="mpinfo" class="hint"></div><svg id="mpplot" viewBox="0 0 600 150"></svg>
    <div class="buttons"><button id="homebtn">⌂ Home</button><button id="savehomebtn" title="remember the measured travel and this position">Save home</button><button id="resethomebtn">↺ Reset to home</button><button id="runbtn" class="go">▶ Run move</button><button id="stopbtn" disabled>■ Stop</button></div>
    <div id="note" class="warn"></div>
    <div id="offline" class="warn">The hardware is not connected yet, so moves cannot be sent.</div>
    <progress id="progress" max="1" value="0"></progress><div id="runstate" class="hint"></div><div id="homeinfo" class="hint"></div>
  </section>
  <section part="limits"><h2>Motion limits (S-curve)</h2>
    <div class="hint">Acceleration starts at the start value, rises at the jerk up to the maximum, holds, then falls to zero at the cruise velocity. Leave a deceleration field blank to mirror the acceleration. Spindle limits are linear values at the base radius.</div>
    <b>Carriage</b><div id="scC"></div><b>Spindle</b><div id="scS"></div>
  </section>
  </div>
`;

class MachineSetup extends HTMLElement {
  #root; #c; #sim = false; #settings = {}; #status = null; #machine = new Machine(); #drag = null; #hover = null; #live = null; #labels = {}; #cap = null; #motionBad = false;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `<style>${BASE_CSS}${CSS}</style>${HTML}`;
    let saved = {};
    try { saved = JSON.parse(localStorage[KEY] || '{}'); } catch { /* unreadable: start afresh */ }
    this.#c = this.#complete(saved);
  }
  connectedCallback() {
    if (this.#live !== null) return;
    this.#live = false;
    this.#build(); this.#wirePointer(); this.#changed();
    this.sim = this.#sim;
  }

  get sim() { return this.#sim; }
  set sim(on) {
    this.#sim = !!on;
    this.#$('fwBox').hidden = !this.#sim; this.#$('offline').hidden = this.#sim;
    this.#buttons();
    if (this.#sim) this.#loadFirmwares();
  }
  set settings(s) { const key = (o) => [o.railStartMm, o.railLengthMm, o.reachMm].join(); const same = key(s) === key(this.#settings); this.#settings = s; if (!same) this.#changed(); }
  /** The stored setup with the rail, switches and reach put where the designer's machine settings say. */
  get config() {
    const c = clone(this.#c), s = this.#settings, num = (x, d) => (Number.isFinite(x) ? x : d);
    const mech = moveRail({ ...c.mech, railStartMm: RAIL_START_MM }, num(s.railStartMm, RAIL_START_MM));
    mech.railLengthMm = num(s.railLengthMm, RAIL_LENGTH_MM);
    mech.spacingMm = Math.round((num(s.reachMm, REACH_MM) + num(c.fw.backoffMm, 3)) * 1000) / 1000;
    return { ...c, mech };
  }
  /** What is missing or wrong in the wiring and numbers, as sentences (empty when the machine can be driven). */
  get errors() { return deriveFirmware(this.config).errors; }
  /** What a coil designer needs to build structs for this wiring, or null if the wiring is not usable. */
  get machine() {
    const d = deriveFirmware(this.config);
    if (d.errors.length) return null;
    return { timer_hz: d.defs.TIMER_HZ, mp_max: d.defs.MP_MAX, steps_per_rev: d.defs.FULL_STEPS_REV * d.defs.S_MICROSTEPS, carriage_steps_per_mm: d.defs.FULL_STEPS_REV * d.defs.C_MICROSTEPS * 1000 / d.defs.LEAD_UM };
  }
  set status(s) { this.#status = s; this.#showStatus(); }
  /** A line about the last command, under the move buttons. */
  note(text) { this.#$('note').textContent = text; }
  /** Colour the wires from a machine model that is following a run. */
  paint(machine) { this.#root.querySelectorAll('[data-wi]').forEach((p) => { const w = this.#c.wires[+p.dataset.wi]; if (!w) return; const l = machine.probe(w[0]); p.setAttribute('stroke', l === 1 ? '#c0392b' : l === 0 ? '#2f6fbf' : '#8a8178'); }); }

  #$(id) { return this.#root.getElementById(id); }
  #complete(s) {
    return { wires: s.wires || clone(DEFAULT_CONFIG.wires), pulls: s.pulls || clone(DEFAULT_CONFIG.pulls), firmware: s.firmware || 'reference',
      mech: { ...DEFAULT_CONFIG.mech, ...s.mech }, fw: { ...DEFAULT_FW, ...s.fw },
      motion: { carriage: { ...DEFAULT_MOTION.carriage, ...s.motion?.carriage }, spindle: { ...DEFAULT_MOTION.spindle, ...s.motion?.spindle } } };
  }
  #changed() {
    if (this.#live === null) return;
    localStorage[KEY] = JSON.stringify(this.#c);
    const config = this.config;
    this.#machine = new Machine(config);
    this.#drawWiring(); this.paint(this.#machine); this.#refreshMotion();
    const errors = deriveFirmware(config).errors;
    this.#$('pinErrors').innerHTML = errors.map((e) => `<div class="err">${e}</div>`).join('');
    this.dispatchEvent(new CustomEvent('machine-change', { bubbles: true, composed: true, detail: { config, machine: this.machine, errors } }));
  }
  #command(kind) { this.dispatchEvent(new CustomEvent('machine-command', { bubbles: true, composed: true, detail: { kind } })); }

  async #loadFirmwares() {
    const list = await fetch('/api/firmwares').then((r) => r.json()).catch(() => []), sel = this.#$('fwsel');
    sel.replaceChildren(...list.map((f) => Object.assign(document.createElement('option'), { value: f.name, textContent: f.name })));
    if (!list.some((f) => f.name === this.#c.firmware)) this.#c.firmware = list[0]?.name || 'reference';
    sel.value = this.#c.firmware;
    const desc = () => { this.#$('fwdesc').textContent = list.find((f) => f.name === sel.value)?.description || ''; };
    desc(); sel.onchange = () => { this.#c.firmware = sel.value; desc(); this.#changed(); };
  }

  // ------------------------------------------------------------ fields
  #field(parent, label, input) {
    const l = document.createElement('label'), span = document.createElement('span'); span.textContent = label; l.append(span, input); this.#$(parent).appendChild(l); return span;
  }
  #number(value, onchange) { const i = Object.assign(document.createElement('input'), { type: 'number', step: 'any', value: value ?? '' }); i.onchange = () => onchange(i.value === '' ? null : +i.value, i); return i; }
  #check(on, onchange) { const i = Object.assign(document.createElement('input'), { type: 'checkbox', checked: on }); i.onchange = () => onchange(i.checked); return i; }
  #select(options, value, onchange) {
    const i = document.createElement('select');
    for (const [val, text] of options) i.appendChild(Object.assign(document.createElement('option'), { value: val, textContent: text }));
    i.value = value; i.onchange = () => onchange(isNaN(+i.value) ? i.value : +i.value); return i;
  }
  #build() {
    for (const id of ['mech', 'fwset', 'mvC', 'mvS', 'scC', 'scS']) this.#$(id).replaceChildren();
    const c = this.#c, set = (obj, k) => (x) => { obj[k] = x; this.#changed(); };
    for (const [k, label] of MECH) this.#field('mech', label, this.#number(c.mech[k], set(c.mech, k)));
    for (const [k, label] of [['carriageDirHighAway', 'Carriage: DIR=1 moves away from motors'], ['spindleDirHighPositive', 'Spindle: DIR=1 is positive rotation']]) this.#field('mech', label, this.#check(c.mech[k], set(c.mech, k)));
    for (const [k, label] of FWFIELDS) this.#field('fwset', label, this.#number(c.fw[k], set(c.fw, k)));
    for (const [k, label] of [['cDirHighIsAway', 'Firmware: carriage DIR=1 is away from motors'], ['sDirHighIsPlus', 'Firmware: spindle DIR=1 is positive']]) this.#field('fwset', label, this.#check(c.fw[k], set(c.fw, k)));

    const mc = c.motion.carriage, ms = c.motion.spindle, lab = this.#labels;
    const num = (where, obj, k, label) => this.#field(where, label, this.#number(obj[k], (x, i) => this.#setChecked(obj, k, x, i)));
    lab.cSteps = num('mvC', mc, 'steps', 'Steps');
    this.#field('mvC', 'Direction', this.#select([[1, '+ (away from motors)'], [0, '− (toward motors)']], mc.dir, set(mc, 'dir')));
    this.#field('mvC', 'Velocity unit', this.#select([['mm/s', 'mm/s'], ['steps/s', 'steps/s']], mc.velUnit, set(mc, 'velUnit')));
    lab.cVel = num('mvC', mc, 'vel', 'Velocity');
    num('mvS', ms, 'turns', 'Rotations');
    this.#field('mvS', 'Direction', this.#select([[1, '+ (positive)'], [0, '− (negative)']], ms.dir, set(ms, 'dir')));
    num('mvS', ms, 'vel', 'Velocity (mm/s at base radius)'); num('mvS', ms, 'radiusMm', 'Base radius (mm)');
    num('mvS', ms, 'wireDiameterMm', 'Wire diameter (mm, sent only)'); num('mvS', ms, 'layerCount', 'Layer count (sent only)');
    for (const [where, obj, p] of [['scC', mc, 'c'], ['scS', ms, 's']]) {
      for (const [k, label] of [['jerk', 'Jerk'], ['accMax', 'Max acceleration'], ['acc0', 'Start acceleration'], ['decJerk', 'Decel jerk'], ['decAccMax', 'Max deceleration'], ['decAcc0', 'End deceleration']]) {
        lab[p + k] = num(where, obj, k, label); lab[p + k].dataset.base = label;
        if (k.startsWith('dec')) lab[p + k].nextSibling.placeholder = '= accel';
      }
    }
    this.#$('restore').onclick = () => { c.wires = clone(DEFAULT_CONFIG.wires); c.pulls = clone(DEFAULT_CONFIG.pulls); this.#changed(); };
    this.#$('export').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(this.#c, null, 2)], { type: 'application/json' })); a.download = 'coil-winder-setup.json'; a.click(); };
    this.#$('import').onclick = () => {
      const i = Object.assign(document.createElement('input'), { type: 'file', accept: '.json' });
      i.onchange = async () => {
        try {
          const j = JSON.parse(await i.files[0].text());
          if (!Array.isArray(j.wires) || !j.wires.every((w) => Array.isArray(w) && w.length === 2)) throw new Error('no wiring in it');
          this.#c = this.#complete(j); this.#build(); this.#changed(); if (this.#sim) this.#loadFirmwares();
        } catch (e) { this.#$('pinErrors').innerHTML = `<div class="err">Could not load that file: ${String(e.message).replace(/</g, '&lt;')}</div>`; }
      };
      i.click();
    };
    for (const [id, kind] of [['homebtn', 'home'], ['runbtn', 'run'], ['resethomebtn', 'reset-home'], ['savehomebtn', 'save-home'], ['stopbtn', 'stop']]) this.#$(id).onclick = () => this.#command(kind);
  }
  /** A motion setting is rejected (and the field reverted) when it would make a ramp longer than the array capacity. */
  #setChecked(obj, k, x, input) {
    if (obj === this.#c.motion.carriage && k === 'steps' && this.#cap != null && x > this.#cap) { input.value = obj[k]; this.#$('mpwarn').textContent = `Rejected: the carriage can only move ${this.#cap} steps (the homed travel between the switches minus the back-off).`; return; }
    const tooLong = () => { const d = deriveFirmware(this.config); if (d.errors.length) return null; return buildMotion(this.#c.motion, d.defs).errors.find((e) => /array holds/.test(e)) || null; };
    const old = obj[k]; obj[k] = x; const err = tooLong();
    if (!err) { this.#$('mpwarn').textContent = ''; this.#changed(); return; }
    let hint = '';
    const fits = (y) => { obj[k] = y; return !tooLong(); };
    if (BIGGER_IS_SHORTER.includes(k) && x !== null) {                               // smallest value that still fits
      let lo = x, hi = Math.max(x, 1) * 1e4; if (fits(hi)) { for (let n = 0; n < 50; n++) { const mid = (lo + hi) / 2; fits(mid) ? (hi = mid) : (lo = mid); } hint = ` The lowest value that fits is about ${Math.ceil(hi * 100) / 100}.`; }
    } else if (k === 'vel') { let lo = 0, hi = x; for (let n = 0; n < 50; n++) { const mid = (lo + hi) / 2; fits(mid) ? (lo = mid) : (hi = mid); } hint = ` The highest velocity that fits is about ${Math.floor(lo * 100) / 100}.`; }
    obj[k] = old; input.value = old ?? '';
    this.#$('mpwarn').textContent = `Rejected: ${err}.${hint}`;
  }
  #refreshMotion() {
    const d = deriveFirmware(this.config), mc = this.#c.motion.carriage, lab = this.#labels, u = mc.velUnit === 'steps/s' ? 'steps/s' : 'mm/s';
    const units = { jerk: '³', accMax: '²', acc0: '²', decJerk: '³', decAccMax: '²', decAcc0: '²' };
    lab.cVel.textContent = `Velocity (${u})`;
    for (const [k, n] of Object.entries(units)) { lab['c' + k].textContent = `${lab['c' + k].dataset.base} (${u}${n})`; lab['s' + k].textContent = `${lab['s' + k].dataset.base} (mm/s${n})`; }
    lab.cSteps.textContent = this.#cap != null ? `Steps (max ${this.#cap}, homed)` : 'Steps (home to find the limit)';
    const mo = d.errors.length ? null : buildMotion(this.#c.motion, d.defs), info = this.#$('mpinfo');
    if (mo && this.#cap != null && mc.steps > this.#cap) mo.errors.push(`carriage: ${mc.steps} steps exceed the homed travel limit of ${this.#cap}`);
    this.#motionBad = !mo || mo.errors.length > 0;
    if (!mo) info.textContent = 'Fix the wiring first.';
    else if (mo.errors.length) info.innerHTML = mo.errors.map((e) => `<span class="err">${e}</span>`).join('<br>');
    else {
      const c = mo.stats.carriage, s = mo.stats.spindle, f = (x, n = 2) => x.toFixed(n);
      info.innerHTML = `Carriage: ${c.steps} steps, accel ${c.accelSteps} + cruise ${c.cruiseSteps} + decel ${c.decelSteps}, ${f(c.vEff / mo.cSpMm)} mm/s${c.reduced ? ' (slowed: move too short)' : ''}, ${f(c.tTotal)} s<br>` +
        `Spindle: ${s.steps} steps, accel ${s.accelSteps} + cruise ${s.cruiseSteps} + decel ${s.decelSteps}, ${f(s.rpm, 1)} rpm${s.reduced ? ' (slowed: move too short)' : ''}, ${f(s.tTotal)} s`;
    }
    this.#plot(mo);
    this.#buttons();
  }
  #plot(mo) {
    const svg = this.#$('mpplot'); svg.replaceChildren(); svg.style.display = mo?.carriage ? '' : 'none';
    if (!mo?.carriage) return;
    const pts = []; let tMax = 0, vMax = 0;
    for (const [colour, p] of [[v('accent'), mo.carriage], [v('copper'), mo.spindle]]) {
      const hz = p.timerHz, P = [[0, 0]]; let t = 0;
      for (const per of p.accel) { t += per / hz; P.push([t, hz / per]); }
      const cp = p.cruisePeriod || Math.round(hz / (p.velocityUmS / p.radiusUm * mo.sSpRev / (2 * Math.PI))); if (p.cruiseSteps) { t += p.cruiseSteps * cp / hz; P.push([t, hz / cp]); }
      for (const per of p.decel) { t += per / hz; P.push([t, hz / per]); }
      P.push([t, 0]); pts.push([colour, P]); tMax = Math.max(tMax, t); for (const q of P) vMax = Math.max(vMax, q[1]);
    }
    const X = (t) => 40 + 550 * t / (tMax || 1), Y = (s) => 135 - 120 * s / (vMax || 1);
    const mk = (n, at) => { const e = document.createElementNS('http://www.w3.org/2000/svg', n); for (const k in at) e.setAttribute(k, at[k]); svg.appendChild(e); return e; };
    mk('path', { d: 'M40 15V135H590', style: `stroke:${v('muted')};fill:none` });
    for (const [colour, P] of pts) mk('polyline', { points: P.filter((_, i) => i % Math.ceil(P.length / 400) === 0 || i === P.length - 1).map(([t, s]) => `${X(t).toFixed(1)},${Y(s).toFixed(1)}`).join(' '), style: `fill:none;stroke:${colour};stroke-width:1.5` });
    mk('text', { x: 42, y: 12, style: `fill:${v('muted')};font-size:12px` }).textContent = `step rate, max ${Math.round(vMax)}/s · carriage dark, spindle copper`;
    mk('text', { x: 590, y: 148, 'text-anchor': 'end', style: `fill:${v('muted')};font-size:12px` }).textContent = `${tMax.toFixed(2)} s`;
  }

  // ------------------------------------------------------------ run state
  #buttons() {
    const s = this.#status, busy = s && (s.state === 'building' || s.state === 'running'), off = !this.#sim || busy, bad = !this.machine;
    this.#$('homebtn').disabled = off || bad; this.#$('runbtn').disabled = off || this.#motionBad;
    this.#$('savehomebtn').disabled = off || !s?.atHome; this.#$('resethomebtn').disabled = off || bad || !s?.savedHome;
    this.#$('resethomebtn').title = s?.savedHome ? `restore the saved home: carriage at ${s.savedHome.carriageMm.toFixed(2)} mm, ${s.savedHome.cap} steps` : 'no saved home yet: press Home, then Save home';
    this.#$('stopbtn').disabled = !this.#sim || !(busy || s?.state === 'ready');
    this.#$('stopbtn').textContent = s?.state === 'ready' ? '■ End session' : '■ Stop';
  }
  #showStatus() {
    const s = this.#status, cap = s?.homed ? s.homed.cap : null;
    if (cap !== this.#cap) { this.#cap = cap; this.#refreshMotion(); }
    this.#buttons();
    if (!s) return;
    this.#$('progress').value = s.progress || 0;
    this.#$('runstate').textContent = s.state === 'idle' ? 'no session' : s.error ? `${s.phase}: ${s.error}` : `${s.phase || s.state}${s.result ? ' · ' + s.result : ''}`;
    this.#$('homeinfo').textContent = s.homed ? `${s.homed.restored ? 'Reset to saved home' : 'Homed'}: ${s.homed.steps} steps (${s.homed.mm.toFixed(2)} mm) between the switches; moves are capped at ${s.homed.cap} steps.` : '';
  }

  // ------------------------------------------------------------ wiring editor
  #el(tag, attrs, parent, text) { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; }
  #terms = {};
  #path(a, b) { if (!a || !b) return null; const k = 70; return `M${a.x},${a.y} C${a.x + a.dx * k},${a.y + a.dy * k} ${b.x + b.dx * k},${b.y + b.dy * k} ${b.x},${b.y}`; }
  #drawWiring() {
    const svg = this.#$('wiring'), c = this.#c, el = (tag, attrs, parent = svg, text) => this.#el(tag, attrs, parent, text);
    svg.replaceChildren(); this.#terms = {};
    const term = (id, x, y, dx, dy, label, side) => {
      this.#terms[id] = { x, y, dx, dy };
      const g = el('g', { class: 'term', 'data-id': id });
      el('circle', { cx: x, cy: y, r: 6 }, g);
      el('text', { class: 'tlabel', x: x + (side === 'l' ? -11 : 11), y: y + 4, 'text-anchor': side === 'l' ? 'end' : 'start' }, g, label);
    };
    const box = (x, y, w, h, title) => { el('rect', { class: 'box', x, y, width: w, height: h, rx: 6 }); el('text', { class: 'boxt', x: x + 8, y: y + 14 }, svg, title); };
    const pull = (g, x, y) => {
      const t = el('text', { class: 'pull', x, y: y + 4, 'text-anchor': 'middle' }, svg, { up: '↑', down: '↓' }[c.pulls[g]] || '–');
      el('title', {}, t, `GPIO${g} input pull (set to match your firmware): click to change`);
      t.addEventListener('click', () => { c.pulls[g] = { up: 'down', down: 'none' }[c.pulls[g]] || 'up'; this.#changed(); });
    };
    box(235, 30, 170, 390, 'ESP32-C3 DevKitM-1');
    el('text', { class: 'boxt', x: 320, y: 64, 'text-anchor': 'middle' }, svg, 'USB');
    const name = (p) => ESP_NOTE[p] || p.replace('GPIO', 'IO');
    ESP_LEFT.forEach((p, i) => { const y = 100 + i * 31, id = `esp.${p}`; term(id, 235, y, -1, 0, name(p), 'r'); if (gpioNum(id) !== null) pull(gpioNum(id), 307, y); });
    ESP_RIGHT.forEach((p, i) => { const y = 100 + i * 31, id = `esp.${p}`; term(id, 405, y, 1, 0, name(p), 'l'); if (gpioNum(id) !== null) pull(gpioNum(id), 333, y); });
    for (const [id, title, y] of [['swNear', 'Limit switch · near (home)', 60], ['swFar', 'Limit switch · far', 220]]) { box(10, y, 130, 110, title); SWITCH_PINS.forEach((p, i) => term(`${id}.${p}`, 140, y + 40 + i * 26, 1, 0, p, 'l')); }
    for (const [id, title, y] of [['drvC', 'TMC2208 · carriage', 30], ['drvS', 'TMC2208 · spindle', 230]]) { box(500, y, 130, 170, title); DRIVER_PINS.forEach((p, i) => term(`${id}.${p}`, 500, y + 38 + i * 30, -1, 0, p, 'r')); }
    box(235, 480, 170, 60, 'Power rails');
    term('rail.3V3', 285, 480, 0, -1, '3V3', 'r'); term('rail.GND', 365, 480, 0, -1, 'GND', 'r');
    const wires = el('g', {});
    c.wires.forEach((w, i) => {
      const d = this.#path(this.#terms[w[0]], this.#terms[w[1]]); if (!d) return;
      el('path', { class: 'wirehit', d, 'data-w': i }, wires);
      el('path', { class: 'wire', d, 'data-wi': i, stroke: '#8a8178' }, wires);
    });
    const used = new Set(c.wires.flat());
    svg.querySelectorAll('.term').forEach((g) => { g.classList.toggle('used', used.has(g.dataset.id)); svg.appendChild(g); });   // terminals on top
  }
  #wirePointer() {
    const svg = this.#$('wiring');
    const point = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
    const under = (e) => this.#root.elementFromPoint(e.clientX, e.clientY)?.closest?.('.term') || null;
    const hover = (g) => { if (this.#hover === g) return; this.#hover?.classList.remove('target'); this.#hover = g; g?.classList.add('target'); };
    svg.addEventListener('pointerdown', (e) => {
      const t = e.target.closest('.term');
      if (t) { svg.setPointerCapture(e.pointerId); this.#drag = { from: t.dataset.id, a: this.#terms[t.dataset.id], p: this.#el('path', { class: 'wire', stroke: '#a4452a', 'stroke-dasharray': '5 4', d: '' }, svg) }; e.preventDefault(); return; }
      const w = e.target.closest('.wirehit'); if (w) { this.#c.wires.splice(+w.dataset.w, 1); this.#changed(); }
    });
    svg.addEventListener('pointermove', (e) => {
      if (!this.#drag) return;
      const t = under(e); hover(t && t.dataset.id !== this.#drag.from ? t : null);
      const p = this.#hover ? this.#terms[this.#hover.dataset.id] : point(e);
      this.#drag.p.setAttribute('d', this.#path(this.#drag.a, { x: p.x, y: p.y, dx: 0, dy: 0 }));
    });
    svg.addEventListener('pointerup', (e) => {
      if (!this.#drag) return;
      const d = this.#drag; this.#drag = null; d.p.remove(); hover(null);
      const to = under(e)?.dataset.id;
      if (!to || to === d.from || this.#c.wires.some(([a, b]) => (a === d.from && b === to) || (a === to && b === d.from))) return;
      this.#c.wires.push([d.from, to]); this.#changed();
    });
  }
}
customElements.define('machine-setup', MachineSetup);
