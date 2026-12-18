// <coil-motor>: a rough three-phase BLDC built from one bobbin design. Inputs, the motor seen along its axis with the rotor
// turning, torque / back-EMF graphs and the numbers. Set .design to a bobbin from <coil-bobbins>.
// Event 'motor-shape': {shape, ...fields}, the bobbin shape the motor wants (the page applies it to the selected bobbin).
// Event 'motor-simulate', from the "Export to sim" button: {design, coils}, the coil and how many the motor needs.
import { BASE_CSS, themeValue, v } from './theme.js';
import { DEFAULT_DESIGN, outline, CONVEX } from './coil.js';
import { DEFAULT_MOTOR, solveMotor, coilShapeFor } from './motor.js';

const TEXT = ['type', 'rotor', 'magnets', 'stator', 'drive', 'autoShape'];
const NUM = ['discs', 'toothRadiusMm', 'bsat', 'radiusMm', 'gapMm', 'magnetWidthMm', 'fillPct', 'magnetThickMm', 'magnetDepthMm', 'br', 'coils', 'coilGapMm', 'coilCornerMm', 'coilLengthMm', 'coilHeightMm', 'rpm', 'volts', 'ampLimit', 'ambientC', 'advanceDeg'];
const fmt = (n) => { const a = Math.abs(n); if (a < 1e-12) return '0 '; for (const [m, s] of [[1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n']]) if (a >= m || m === 1e-9) return `${(n / m).toPrecision(3)} ${s}`; };

const CSS = `
  :host{display:flex;flex-direction:column;gap:12px;min-height:100%}
  .drawings{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:12px}
  .box{position:relative;border:1px solid ${v('line')};border-radius:6px;overflow:hidden;background:${v('inset')}}
  canvas{display:block;width:100%;height:100%}
  #rotorBox{height:440px} .graphs{display:flex;flex-direction:column;gap:12px;height:440px;min-width:0} .graphs .box{flex:1;min-height:0}
  #pause{position:absolute;right:8px;top:8px;margin:0}
  .col{display:flex;flex-direction:column;gap:12px;min-width:0}
  .panel{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.3fr);gap:12px;align-items:start}
  #simulate.wip{position:relative;background:#c9bfae;color:#7a6f60;text-decoration:line-through;cursor:not-allowed}
  #simulate.wip::after{content:'WIP';position:absolute;top:-7px;right:8px;background:#b8860b;color:#fff;font-size:10px;font-weight:700;letter-spacing:.08em;padding:1px 6px;border-radius:3px;text-decoration:none}
  #simulate{width:100%;margin:10px 0 0;padding:10px;background:${v('go')};color:${v('go-text')};border:0;font-weight:700}
  .big{font-size:24px} #result h2:not(:first-child){margin-top:12px;border-radius:0;border-top:1px solid ${v('line')}}
  @media(max-width:1100px){.drawings,.panel{grid-template-columns:minmax(0,1fr)}}
`;

const HTML = `
  <div class="drawings" part="drawings">
    <div class="box" id="rotorBox"><canvas id="rotorView"></canvas><button id="pause">❚❚</button></div>
    <div class="graphs"><div class="box"><canvas id="g1"></canvas></div><div class="box"><canvas id="g2"></canvas></div></div>
  </div>
  <div class="panel" part="panel">
    <div class="col">
    <section part="motor">
      <h2>Motor</h2>
      <label>Flux <select id="f_type"><option value="axial">axial</option><option value="radial">normal (radial)</option></select></label>
      <label data-for="type:radial">Rotor <select id="f_rotor"><option value="outrunner">outrunner</option><option value="inrunner">inrunner</option></select></label>
      <label data-for="type:axial">Magnet discs <select id="f_discs"><option value="1">one</option><option value="2">two</option></select></label>
      <label>Magnets <select id="f_magnets"><option value="halbach">Halbach</option><option value="alternating">alternating N-S</option></select></label>
      <label>Coils sit on <select id="f_stator"><option value="air">coreless</option><option value="iron">iron teeth</option></select></label>
      <label data-for="stator:iron">Tooth radius (mm) <input id="f_toothRadiusMm" type="number" step="0.5"></label>
      <label data-for="stator:iron">Iron saturation (T) <input id="f_bsat" type="number" step="0.1"></label>
      <label>Coils (×3) <input id="f_coils" type="number" step="3" min="3" title="Each one is the selected bobbin"></label>
    </section>
    <section part="coil-shape">
      <h2>Coil shape</h2>
      <label>Shape <select id="f_autoShape"><option value="motor">follows the motor</option><option value="bobbin">as the bobbin is</option></select></label>
      <div data-for="autoShape:motor">
      <label data-for="type:axial">Gap between coils (mm) <input id="f_coilGapMm" type="number" step="0.5" min="0"></label>
      <label data-for="type:radial">Length along the shaft (mm) <input id="f_coilLengthMm" type="number" step="0.5"></label>
      <label data-for="type:radial">Height across (mm) <input id="f_coilHeightMm" type="number" step="0.5"></label>
      <label>Corner radius (mm) <input id="f_coilCornerMm" type="number" step="0.5" min="0"></label>
      </div>
      <div class="hint" id="shapeInfo"></div>
    </section>
    </div>
    <section part="magnets">
      <h2>Magnets</h2>
      <label><span id="radiusLabel">Radius (mm)</span> <input id="f_radiusMm" type="number" step="1"></label>
      <label>Air gap (mm) <input id="f_gapMm" type="number" step="0.5" title="magnet face to the winding, or to the iron tooth tip"></label>
      <label>Magnet width (mm) <input id="f_magnetWidthMm" type="number" step="0.5" title="nominal: the blocks are fitted to a whole number of periods"></label>
      <label data-for="magnets:alternating">Pole fill (%) <input id="f_fillPct" type="number" step="5"></label>
      <label>Magnet thickness (mm) <input id="f_magnetThickMm" type="number" step="0.5"></label>
      <label><span id="depthLabel">Magnet length (mm)</span> <input id="f_magnetDepthMm" type="number" step="1"></label>
      <label>Remanence Br (T) <input id="f_br" type="number" step="0.01" title="N35 1.17, N42 1.32, N52 1.45"></label>
    </section>
    <section part="drive">
      <h2>Drive</h2>
      <label>Speed (RPM) <input id="f_rpm" type="number" step="10"></label>
      <label>Drive <select id="f_drive"><option value="sine">three-phase AC</option><option value="dc">constant current</option></select></label>
      <label data-for="drive:sine">Phase advance (°) <input id="f_advanceDeg" type="number" step="5"></label>
      <label>Supply voltage (V) <input id="f_volts" type="number" step="0.5"></label>
      <label>Current limit (A) <input id="f_ampLimit" type="number" step="0.1" title="peak per phase"></label>
      <label>Ambient (°C) <input id="f_ambientC" type="number" step="1"></label>
      <button id="simulate" disabled>Export to sim ▶</button>
      <div class="hint err" id="blockMsg"></div>
      <div class="hint">Winds this motor's coils in the firmware simulator, as many at a time as fit on the shaft.</div>
    </section>
    <section id="result" part="result" style="padding-top:0"></section>
  </div>`;

const fit = (c) => { const r = window.devicePixelRatio || 1, w = c.parentNode.clientWidth, h = c.parentNode.clientHeight; c.width = w * r; c.height = h * r; const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); return [g, w, h]; };

class CoilMotor extends HTMLElement {
  #root; #p = null; #design = { ...DEFAULT_DESIGN }; #used = this.#design; #s = null; #wip = false; #block = ''; #timer = 0; #frame = 0; #x = 0; #last = 0; #paused = false; #plots = [];

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `<style>${BASE_CSS}${CSS}</style>${HTML}`;
  }
  connectedCallback() {
    if (!this.#p) {
      if (Object.hasOwn(this, 'design')) { const d = this.design; delete this.design; this.design = d; }
      let saved = {};
      try { saved = JSON.parse(localStorage[this.#key] || '{}'); } catch { /* unreadable: start afresh */ }
      this.#p = { ...DEFAULT_MOTOR, ...saved };
      const p = this.#p;
      for (const k of [...TEXT, ...NUM]) {
        const e = this.#$('f_' + k); e.value = p[k] ?? '';
        e.oninput = () => { p[k] = TEXT.includes(k) ? e.value : e.value === '' ? NaN : +e.value; this.#update(); };
      }
      this.#$('simulate').onclick = () => this.dispatchEvent(new CustomEvent('motor-simulate', { bubbles: true, composed: true, detail: { design: this.design, coils: p.coils } }));
      this.#$('pause').onclick = () => { this.#paused = !this.#paused; this.#$('pause').textContent = this.#paused ? '▶' : '❚❚'; };
      // fires when the tab is shown, and when the width changes
      new ResizeObserver(() => (this.#s ? this.#paint() : this.#update())).observe(this);
    }
    const tick = (t) => {
      this.#frame = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (t - this.#last) / 1000);
      if (dt < 1 / 30) return;
      this.#last = t;
      if (this.#paused || !this.#s || !this.clientWidth) return;
      this.#x = (this.#x + dt * 2 * Math.PI / 4) % (2 * Math.PI);          // one electrical period every 4 s
      this.#drawRotor(); this.#drawGraphs();
    };
    this.#frame = requestAnimationFrame(tick);
  }
  disconnectedCallback() { cancelAnimationFrame(this.#frame); }
  get design() { return { ...this.#design }; }
  set exportLabel(text) { this.#$('simulate').textContent = text; }
  /** Why exporting is not possible right now (text from the page), or '' when it is. */
  set exportBlock(text) { this.#block = text || ''; this.#gate(); }
  #gate() {
    const s = this.#s, why = this.#block || (s?.overlap > 0 ? `Neighbouring coils overlap by ${s.overlap.toFixed(1)} mm: use fewer coils, a lower coil, a shorter winding or a larger radius.` : '');
    this.#$('simulate').disabled = this.#wip || !!why || !s;
    this.#$('blockMsg').textContent = why;
  }
  set exportWip(on) { const b = this.#$('simulate'); b.classList.toggle('wip', on); b.title = on ? 'Work in progress: exporting to the machine does not work yet' : ''; if (on) b.disabled = true; this.#wip = on; }
  set design(d) {
    const next = { ...DEFAULT_DESIGN, ...d };
    if (JSON.stringify(next) === JSON.stringify(this.#design)) return;
    this.#design = next; this.#s = null; if (this.#p) this.#update();
  }

  get #key() { return this.getAttribute('storage-key') || 'coilMotor'; }
  #$(id) { return this.#root.getElementById(id); }
  #update() { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.#refresh(), 150); }

  #refresh() {
    if (!this.clientWidth) return;                                   // hidden: work it out when shown
    const p = this.#p;
    localStorage[this.#key] = JSON.stringify(p);
    for (const l of this.#root.querySelectorAll('[data-for]')) { const [k, want] = l.dataset.for.split(':'); l.hidden = String(p[k]) !== want; }
    this.#$('radiusLabel').textContent = p.type === 'axial' ? 'Coil circle radius (mm)' : 'Air-gap radius (mm)';
    this.#$('depthLabel').textContent = p.type === 'axial' ? 'Magnet radial length (mm)' : 'Magnet axial length (mm)';
    const want = p.autoShape === 'motor' ? coilShapeFor(p, this.#design) : null;
    const capped = want && !want.error && want.lengthMm !== undefined;
    this.#$('shapeInfo').innerHTML = want?.error ? `<span class="err">${want.error}</span>` : want ? `The bobbin is ${want.shape === 'trapezoid' ? `a trapezoid ${want.trapInnerMm} to ${want.trapOuterMm} mm wide and ${want.trapHeightMm} mm high` : `a rounded rectangle ${want.rectLengthMm} by ${want.rectHeightMm} mm`}; the finished coil fills the space.${capped ? ` The winding length is capped at ${want.lengthMm} mm so the inner ends of neighbouring coils clear each other.` : ''}`
      : 'The bobbin keeps the shape drawn on the left.';
    if (want && !want.error && Object.entries(want).some(([k, x]) => this.#design[k] !== x)) {
      this.dispatchEvent(new CustomEvent('motor-shape', { bubbles: true, composed: true, detail: want }));
    }
    this.#used = want && !want.error ? { ...this.#design, ...want } : this.#design;
    const s = solveMotor(this.#used, p);                              // the page changes the bobbin and it comes back through .design
    this.#s = s.errors.length ? null : s;
    this.#gate();
    this.#$('result').innerHTML = this.#s ? this.#report(s) : `<h2>Motor</h2><div class="err">${s.errors.join('<br>')}</div>`;
    this.#paint();                                                   // after the report: it can change the width
  }

  #report(s) {
    const p = this.#p, L = s.layout, big = (value_, unit, text) => `<div class="big">${fmt(value_)}${unit}</div><div>${text}</div>`;
    const top = s.sine
      ? `<h2>Torque at ${p.rpm} RPM</h2>${big(s.torque, 'Nm', `average · ripple ${(s.ripple * 100).toFixed(1)} %`)}` +
        `${big(s.mech, 'W', `at the shaft · copper loss ${fmt(s.copper)}W · ${(s.efficiency * 100).toFixed(0)} % (copper only)`)}`
      : `<h2>One coil on constant current</h2>${big(s.forcePeak, 'N', 'peak force along the direction of travel')}${big(s.axialPeak, 'N', 'peak force across the air gap')}`;
    return top +
      `<h2>Back-EMF</h2>phase peak ${fmt(s.emfPeak)}V · line to line ${fmt(s.linePeak)}V<br>KV about ${s.kv.toFixed(0)} RPM/V · no-load ${s.noLoadRpm.toFixed(0)} RPM on ${p.volts} V<br>electrical frequency ${s.electricalHz.toFixed(1)} Hz · magnet speed ${s.speedMs.toFixed(2)} m/s` +
      `<h2>Winding</h2>${L.pp * 2} poles (${L.count} blocks ${L.width.toFixed(1)} mm wide${+p.discs === 2 && p.type === 'axial' ? ' per disc' : ''}) · ${p.coils} coils<br>` +
      `coils in order: <b>${s.plan.map((c) => (c.sign > 0 ? 'ABC' : 'abc')[c.phase]).join(' ')}</b> <span class="hint">(small letter: connect reversed)</span><br>` +
      `${s.el.turns} turns a coil · phase ${fmt(s.phaseR)}Ω, ${fmt(s.phaseL)}H<br>current ${fmt(s.I)}A${s.sine ? ' peak per phase' : ''} · coil ${s.tempC > 200 ? 'over 200 °C if held: it would burn out' : `about ${s.tempC.toFixed(0)} °C if held`}` +
      (s.sine ? `<br>Kt ${fmt(s.kt)}Nm/A · net force across the gap ${fmt(s.axialPeak)}N` : '') +
      (p.stator === 'iron' ? `<br>magnets pull on the iron with about ${fmt(s.pull)}N${+p.discs === 2 && p.type === 'axial' ? ' net' : ' in total'}` : '') +
      s.notes.map((w) => `<div class="warn">${w}</div>`).join('') + '<div class="hint">Rough estimate: star-connected, no iron or eddy losses, no coupling between coils. Expect tens of percent error.</div>';
  }

  #paint() { if (!this.clientWidth) return; this.#drawRotor(); this.#drawGraphs(); }

  /** The motor seen along its axis. */
  #drawRotor() {
    const [g, w, h] = fit(this.#$('rotorView')), s = this.#s, p = this.#p, c = (n) => themeValue(this, n);
    if (!s) { g.clearRect(0, 0, w, h); return; }
    const { pp, count, width } = s.layout, el = s.el, x = this.#x, phi = x / pp, axial = p.type === 'axial', inward = p.rotor === 'inrunner';
    const d = this.#used, build = el.outer - el.surface;
    const R = p.radiusMm, T = p.magnetThickMm, D = p.magnetDepthMm, coil0 = inward ? R + p.gapMm : R - p.gapMm - el.width;
    const outer = axial ? R + Math.max(D / 2, el.outer) : inward ? Math.max(coil0 + el.width, R) : R + T;
    const k = Math.min(w, h - 36) / (2 * outer * 1.06), cx = w / 2, cy = (h - 18) / 2;
    g.fillStyle = c('inset'); g.fillRect(0, 0, w, h);
    const colours = [c('accent'), c('ok'), '#2f6fbf'];
    // magnets
    const sweep = width / (axial ? R : inward ? R - T / 2 : R + T / 2);
    const [r0, r1] = axial ? [R - D / 2, R + D / 2] : inward ? [R - T, R] : [R, R + T];
    for (let i = 0; i < count; i++) {
      const a = 2 * Math.PI * i / count + phi, mid = (r0 + r1) / 2;
      let mx = 0, mz = i % 2 ? -1 : 1;
      if (p.magnets === 'halbach') [mx, mz] = [[1, 0], [0, -1], [-1, 0], [0, 1]][i % 4];
      g.beginPath(); g.arc(cx, cy, r1 * k, a - sweep / 2, a + sweep / 2); g.arc(cx, cy, r0 * k, a + sweep / 2, a - sweep / 2, true); g.closePath();
      g.fillStyle = mx ? c('metal') : mz < 0 ? '#c0392b' : '#2f6fbf'; g.globalAlpha = axial ? .55 : 1; g.fill(); g.globalAlpha = 1; g.strokeStyle = c('text'); g.lineWidth = .7; g.stroke();
      const px = cx + Math.cos(a) * mid * k, py = cy + Math.sin(a) * mid * k;
      if (mx || !axial) {
        // magnetisation in the plane of the drawing: tangent for mx, toward or away from the coil for mz
        const dirT = [-Math.sin(a), Math.cos(a)], away = axial ? [0, 0] : inward ? [-Math.cos(a), -Math.sin(a)] : [Math.cos(a), Math.sin(a)];
        const dx = mx * dirT[0] + mz * away[0], dy = mx * dirT[1] + mz * away[1], len = Math.min(width, axial ? D : T) * k * .36;
        g.strokeStyle = g.fillStyle = mx ? c('text') : '#fff'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(px - dx * len, py - dy * len); g.lineTo(px + dx * len, py + dy * len); g.stroke();
        g.beginPath(); g.arc(px + dx * len, py + dy * len, 2.2, 0, 7); g.fill();
      }
    }
    // coils, shaded by the current in them
    s.plan.forEach((coil, n) => {
      const a = 2 * Math.PI * n / p.coils, i = s.sine ? coil.sign * s.I * Math.cos(x + s.ph[coil.phase].arg + p.advanceDeg * Math.PI / 180) : s.I;
      const level = s.I > 0 ? Math.abs(i) / s.I : 0;
      g.save(); g.translate(cx, cy); g.rotate(a);
      g.beginPath();
      if (axial && d.shape === 'trapezoid') {
        // the finished coil: the bobbin's outline pushed out by the winding, its middle at the coil radius, pointing outward
        const ring = outline(d, build, 90), mid = (Math.min(...ring.map((q) => q[0])) + Math.max(...ring.map((q) => q[0]))) / 2;
        ring.forEach(([u, v], j) => g[j ? 'lineTo' : 'moveTo']((R + u - mid) * k, v * k)); g.closePath();
        const hole = outline(d, 0, 90); hole.forEach(([u, v], j) => g[j ? 'lineTo' : 'moveTo']((R + u - mid) * k, v * k)); g.closePath();
      } else if (axial) { g.arc(R * k, 0, el.outer * k, 0, 7); g.arc(R * k, 0, el.surface * k, 0, 7, true); }
      else if (d.shape === 'rect') { const half = (d.rectHeightMm / 2 + build) * k; g.rect(coil0 * k, -half, el.width * k, 2 * half); }
      else g.rect(coil0 * k, -el.outer * k, el.width * k, 2 * el.outer * k);
      g.fillStyle = colours[coil.phase]; g.globalAlpha = .15 + .65 * level; g.fill('evenodd'); g.globalAlpha = 1;
      g.strokeStyle = colours[coil.phase]; g.lineWidth = 1.5; g.stroke();
      if (p.stator === 'iron') { g.fillStyle = c('metal'); g.beginPath(); if (axial) g.arc(R * k, 0, p.toothRadiusMm * k, 0, 7); else g.rect(coil0 * k, -p.toothRadiusMm * k, el.width * k, 2 * p.toothRadiusMm * k); g.fill(); }
      g.restore();
      const at = (axial ? R : coil0 + el.width / 2) * k;
      g.fillStyle = c('text'); g.font = '600 12px system-ui'; g.textAlign = 'center'; g.fillText((coil.sign > 0 ? 'ABC' : 'abc')[coil.phase], cx + Math.cos(a) * at, cy + Math.sin(a) * at + 4);
    });
    g.fillStyle = c('muted'); g.font = '12px system-ui'; g.textAlign = 'left';
    g.fillText(`seen along the motor axis · ${axial ? 'magnet disc drawn see-through over the coils' : (inward ? 'magnets inside' : 'magnets outside') + ' the coils'}`, 10, h - 22);
    g.fillText(`slowed for viewing: one electrical period every 4 s (real speed ${p.rpm} RPM)`, 10, h - 7);
  }

  #drawGraphs() {
    const s = this.#s, c = (n) => themeValue(this, n);
    const list = !s ? [null, null] : [
      s.sine ? { title: 'torque (Nm) over one electrical period, rotor angle (°)', lines: [[s.curves.torque, c('accent')]], zero: true }
        : { title: 'one coil: force along travel (brown) and across the gap (green), N', lines: [[s.curves.force, c('accent')], [s.curves.axial, c('ok')]] },
      { title: 'back-EMF of phases A, B, C (V)', lines: [[s.curves.emf[0], c('accent')], [s.curves.emf[1], c('ok')], [s.curves.emf[2], '#2f6fbf']] },
    ];
    ['g1', 'g2'].forEach((id, n) => {
      const [g, w, h] = fit(this.#$(id)), d = list[n];
      g.fillStyle = c('inset'); g.fillRect(0, 0, w, h);
      if (!d) return;
      const top = Math.max(...d.lines.flatMap(([y]) => y.map(Math.abs)), 1e-12) * 1.15, L = 58, R = w - 12, T = 20, B = h - 22;
      const span = s.curves.angle.at(-1), X = (a) => L + a / span * (R - L);
      const low = d.zero && d.lines.every(([y]) => y.every((q) => q >= 0)) ? 0 : -1;     // torque that never reverses sits on a zero baseline
      const Yv = (y) => (low === 0 ? B - y / top * (B - T) : (T + B) / 2 - y / top * (B - T) / 2);
      g.strokeStyle = c('line'); g.fillStyle = c('muted'); g.font = '11px system-ui';
      for (const f of low === 0 ? [0, .25, .5, .75, 1] : [-1, -.5, 0, .5, 1]) { const y = f * top; g.beginPath(); g.moveTo(L, Yv(y)); g.lineTo(R, Yv(y)); g.stroke(); g.textAlign = 'right'; g.fillText(y === 0 ? '0' : Math.abs(y) < 0.001 || Math.abs(y) >= 1000 ? y.toExponential(1) : y.toPrecision(2), L - 6, Yv(y) + 4); }
      g.textAlign = 'center'; for (let i = 0; i <= 4; i++) g.fillText((span * i / 4).toFixed(1), X(span * i / 4), h - 7);
      g.textAlign = 'left'; g.fillText(d.title, L, 13);
      for (const [y, colour] of d.lines) { g.strokeStyle = colour; g.lineWidth = 2; g.beginPath(); y.forEach((q, i) => (i ? g.lineTo(X(s.curves.angle[i]), Yv(q)) : g.moveTo(X(s.curves.angle[i]), Yv(q)))); g.stroke(); g.lineWidth = 1; }
      g.strokeStyle = c('highlight'); const at = X(this.#x / (2 * Math.PI) * span); g.beginPath(); g.moveTo(at, T); g.lineTo(at, B); g.stroke();
    });
  }
}
customElements.define('coil-motor', CoilMotor);
