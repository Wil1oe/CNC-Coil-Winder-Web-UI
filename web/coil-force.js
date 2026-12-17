// <coil-force>: a rough estimate of the force a coil makes. Inputs, a side cut-away with field lines and the other piece (draggable),
// and force vs distance, in its own shadow DOM.
//
//   <script type="module" src="coil-force.js"></script>  <coil-force></coil-force>
//
// Property:  design - the bobbin to estimate (see DEFAULT_DESIGN in coil.js), e.g. from <coil-bobbins>'s 'coil-change' event.
// Attribute: storage-key - localStorage key the inputs are kept in (default 'coilForce').
// Give the element a height; the drawings fill it.
import { DEFAULT_FORCE, FLANGE_MM, solve, forceCurve, minDistance, inductance, field } from './force.js';
import { perimeterMm, DEFAULT_DESIGN } from './coil.js';
import { BASE_CSS, v, themeValue } from './theme.js';

const NUM = ['volts', 'ampLimit', 'ambientC', 'coreRadiusMm', 'coreLengthMm', 'mur', 'bsat', 'boreMm', 'pieceRadiusMm', 'pieceLengthMm', 'plateRadiusMm', 'plateThickMm', 'br', 'polarity'];
const fmt = (n) => { const a = Math.abs(n); if (a === 0) return '0 '; for (const [m, s] of [[1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n']]) if (a >= m || m === 1e-9) return `${(n / m).toPrecision(3)} ${s}`; };

const CSS = `
  :host{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;height:100%;min-height:640px;gap:12px}
  .drawings{display:flex;flex-direction:column;gap:12px;min-height:0;min-width:0}
  #section2d,#graph{min-height:0;width:100%;touch-action:none;border:1px solid ${v('line')};border-radius:6px} #section2d{flex:3;cursor:ew-resize} #graph{flex:2} canvas{display:block}
  .panel{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.3fr);gap:12px;align-items:stretch;overflow:auto;max-height:400px}
  #fresult h2:not(:first-child){margin-top:12px;border-radius:0;border-top:1px solid ${v('line')}}
  #fresult{background:${v('panel')};border:1px solid ${v('line')};border-radius:6px;padding:0 14px 12px}
  @media(max-width:1000px){:host{grid-template-rows:520px auto;height:auto}.panel{grid-template-columns:minmax(0,1fr);max-height:none}}
`;

const HTML = `
  <div class="drawings" part="drawings"><canvas id="section2d"></canvas><canvas id="graph"></canvas></div>
  <div class="panel" part="panel">
    <section part="piece" id="s-piece">
    <h2>Force estimate for the selected bobbin</h2>
    <label>Other piece <select id="f_target"><option value="plunger">iron plunger</option><option value="plate">iron plate</option><option value="magnet">permanent magnet</option><option value="none">field only</option></select></label>
    <label data-for="plunger magnet">Piece radius (mm) <input id="f_pieceRadiusMm" type="number" step="0.1"></label>
    <label data-for="plunger magnet">Piece length (mm) <input id="f_pieceLengthMm" type="number" step="1"></label>
    <label data-for="plate">Plate radius (mm) <input id="f_plateRadiusMm" type="number" step="1"></label>
    <label data-for="plate">Plate thickness (mm) <input id="f_plateThickMm" type="number" step="0.5"></label>
    <label data-for="magnet">Magnet remanence Br (T) <input id="f_br" type="number" step="0.01" title="N35 1.17, N42 1.32, N52 1.45"></label>
    <label data-for="magnet">North pole <select id="f_polarity"><option value="1">away from coil</option><option value="-1">toward coil</option></select></label>
    </section>
    <section part="drive" id="s-drive">
    <h2>Drive</h2>
    <label>Supply voltage (V) <input id="f_volts" type="number" step="0.5"></label>
    <label>Current limit (A) <input id="f_ampLimit" type="number" step="0.1"></label>
    <label>Ambient (°C) <input id="f_ambientC" type="number"></label>
    </section>
    <section part="iron" id="s-iron">
    <h2>Core and iron</h2>
    <label>Core <select id="f_core"><option value="air">air</option><option value="iron">iron</option></select></label>
    <div id="f_coreBox">
      <label data-for="iron">Core radius (mm) <input id="f_coreRadiusMm" type="number" step="0.1"></label>
      <label data-for="iron">Core length (mm) <input id="f_coreLengthMm" type="number" step="1" placeholder="bobbin"></label>
    </div>
    <label>Bore radius (mm) <input id="f_boreMm" type="number" step="0.1"></label>
    <label>Iron permeability μr <input id="f_mur" type="number" step="50"></label>
    <label>Iron saturation (T) <input id="f_bsat" type="number" step="0.1"></label>
    </section>
    <div id="fresult" part="result"></div>
  </div>
`;

const fit = (c) => { const r = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; c.width = w * r; c.height = h * r; const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); return [g, w, h]; };

class CoilForce extends HTMLElement {
  #root; #p = null; #design = { ...DEFAULT_DESIGN }; #curve = []; #scale = null; #drag = null; #timer = 0;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `<style>${BASE_CSS}${CSS}</style>${HTML}`;
  }
  connectedCallback() {
    if (this.#p) return;
    if (Object.hasOwn(this, 'design')) { const d = this.design; delete this.design; this.design = d; }   // set before upgrade
    let saved = {};
    try { saved = JSON.parse(localStorage[this.#key] || '{}'); } catch { /* unreadable: start afresh */ }
    this.#p = { ...DEFAULT_FORCE, ...saved };
    const p = this.#p;
    for (const k of [...NUM, 'target', 'core']) {
      const e = this.#$('f_' + k); e.value = p[k] ?? '';
      e.oninput = () => { p[k] = k === 'target' || k === 'core' ? e.value : e.value === '' ? (k === 'coreLengthMm' ? null : NaN) : +e.value; this.#update(); };
    }
    this.#wirePointer();
    // also fires when the element is shown after being hidden
    new ResizeObserver(() => this.#update()).observe(this.#$('section2d'));
  }
  get design() { return { ...this.#design }; }
  set design(d) { this.#design = { ...DEFAULT_DESIGN, ...d }; if (this.#p) this.#update(); }

  get #key() { return this.getAttribute('storage-key') || 'coilForce'; }
  #$(id) { return this.#root.getElementById(id); }
  #update() { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.#refresh(), 80); }
  #valid() {
    const p = this.#p, need = ['volts', 'ampLimit', 'ambientC', 'boreMm'], pos = ['volts', 'ampLimit', 'boreMm'];
    if (p.core === 'iron') pos.push('coreRadiusMm', 'mur', 'bsat');
    if (p.target === 'plunger') pos.push('pieceRadiusMm', 'pieceLengthMm', 'mur', 'bsat');
    if (p.target === 'magnet') pos.push('pieceRadiusMm', 'pieceLengthMm', 'br');
    if (p.target === 'plate') pos.push('plateRadiusMm', 'plateThickMm', 'bsat');
    return need.every((k) => Number.isFinite(p[k])) && pos.every((k) => p[k] > 0) && (p.coreLengthMm === null || p.coreLengthMm > 0) && (p.core !== 'iron' || p.coreRadiusMm <= p.boreMm);
  }
  #refresh() {
    if (!this.#$('section2d').clientWidth) return;                    // hidden: nothing to draw on
    const p = this.#p, d = this.#design;
    localStorage[this.#key] = JSON.stringify(p);
    for (const l of this.#root.querySelectorAll('[data-for]')) l.hidden = !l.dataset.for.split(' ').includes(l.closest('#f_coreBox') ? p.core : p.target);
    if (!this.#valid() || !solve(d, p, 0)) {
      this.#$('fresult').innerHTML = '<div class="err">Check the inputs (all must be above 0, and the core must fit the bore).</div>';
      this.#curve = [];
      for (const id of ['section2d', 'graph']) { const c = this.#$(id); c.getContext('2d').clearRect(0, 0, c.width, c.height); }
      return;
    }
    p.distanceMm = Math.max(minDistance(d, p), Math.min(25, p.distanceMm));
    this.#curve = p.target === 'none' ? [] : forceCurve(d, p);
    this.#draw();
  }

  #draw() {
    const p = this.#p, d = this.#design, s = solve(d, p, p.distanceMm, true), el = s.el;
    this.#drawSection(d, s); this.#drawGraph();
    const L = inductance(el, p), F = s.force, centreB = Math.hypot(...field(s.loops, 0, 0).slice(0, 2));
    const word = Math.abs(F) < 1e-6 ? '' : F < 0 ? 'pulls toward the coil' : 'pushes away';
    const warn = [...s.notes];
    if (el.density > 8) warn.push(`current density ${el.density.toFixed(0)} A/mm²: only for short pulses`);
    if (el.tempC > 130) warn.push('the estimated temperature is above common enamel ratings');
    if (d.shape === 'polygon') warn.push(`polygon treated as a circle of the same perimeter (radius ${(perimeterMm(d) / 2 / Math.PI).toFixed(1)} mm)`);
    this.#$('fresult').innerHTML =
      (p.target === 'none' ? '' : `<h2>Force at ${p.distanceMm.toFixed(1)} mm</h2><div style="font-size:26px">${fmt(Math.abs(F))}N</div><div>${word}${Math.abs(F) > 0.001 ? ` · holds about ${fmt(Math.abs(F) / 9.81 * 1000)}g` : ''}</div>`) +
      `<h2>Electrical</h2>${el.turns} turns, ${el.lengthM.toFixed(2)} m<br>resistance ${fmt(el.R)}Ω<br>current ${fmt(el.I)}A at ${el.V.toFixed(2)} V${el.limited ? ' (current limit)' : ''}<br>power ${fmt(el.P)}W · ${fmt(el.turns * el.I)}ampere-turns<br>` +
      `current density ${el.density.toFixed(1)} A/mm²<br>temperature ${el.tempC > 200 ? 'over 200 °C: it would burn out' : 'about ' + el.tempC.toFixed(0) + ' °C'} if left on<br>inductance ${fmt(L)}H · time constant ${fmt(L / el.R)}s<br>field at centre ${fmt(centreB)}T` +
      warn.map((w) => `<div class="warn">${w}</div>`).join('') + '<div class="hint">Rough estimate (axisymmetric, linear iron with a saturation cap, no leakage or eddy effects). Expect tens of percent error where iron is involved.</div>';
  }
  /** Side cut through the axis: x = along the axis, y = radius (mirrored). */
  #drawSection(d, s) {
    const p = this.#p, curve = this.#curve, [g, w, h] = fit(this.#$('section2d')), el = s.el, face = el.faceZ, c = (n) => themeValue(this, n);
    const x0 = -face - 14, x1 = face + Math.max(30, p.target === 'plunger' || p.target === 'magnet' ? p.pieceLengthMm + 14 : 18);
    const k = Math.min(w / (x1 - x0), h / (2 * Math.max(el.outer * 1.8, p.target === 'plate' ? p.plateRadiusMm * 1.15 : 0, 18)));
    const ox = (w - (x1 - x0) * k) / 2 - x0 * k, X = (z) => ox + z * k, Y = (r) => h / 2 - r * k;
    this.#scale = { k, ox };
    g.fillStyle = c('inset'); g.fillRect(0, 0, w, h);
    // field lines: contours of psi = r*A_phi on a grid (marching squares)
    const step = 7, nx = Math.ceil(w / step) + 1, ny = Math.ceil(h / 2 / step) + 1, psi = [];
    for (let j = 0; j < ny; j++) { const row = []; for (let i = 0; i < nx; i++) row.push(field(s.loops, Math.max(1e-6, j * step / k / 1000), (i * step - ox) / k / 1000)[2]); psi.push(row); }
    const all = psi.flat().map(Math.abs).sort((a, b) => a - b), top = all[Math.floor(all.length * 0.985)] || 1;
    g.save(); g.beginPath();                                          // behind an iron plate the image solution is not physical: clip
    g.rect(0, 0, p.target === 'plate' ? X(el.faceZ + p.distanceMm) : w, h); g.clip();
    g.strokeStyle = c('accent'); g.globalAlpha = .6; g.lineWidth = 1; g.beginPath();
    for (let n = 1; n <= 14; n++) for (const sign of [1, -1]) {
      const level = sign * top * (n / 14) ** 1.6;
      for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
        const q4 = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], val = q4.map(([a, b]) => psi[b][a] - level), cut = [];
        for (let e = 0; e < 4; e++) { const f = (e + 1) % 4; if ((val[e] < 0) !== (val[f] < 0)) { const t = val[e] / (val[e] - val[f]); cut.push([(q4[e][0] + (q4[f][0] - q4[e][0]) * t) * step, (q4[e][1] + (q4[f][1] - q4[e][1]) * t) * step]); } }
        for (let q = 0; q + 1 < cut.length; q += 2) for (const m of [1, -1]) { g.moveTo(cut[q][0], h / 2 - m * cut[q][1]); g.lineTo(cut[q + 1][0], h / 2 - m * cut[q + 1][1]); }
      }
    }
    g.stroke(); g.restore(); g.globalAlpha = 1;
    const rect = (z0, z1, r0, r1, fill, stroke) => { g.fillStyle = fill; g.fillRect(X(z0), Y(r1), (z1 - z0) * k, (r1 - r0) * k); if (stroke) { g.strokeStyle = stroke; g.strokeRect(X(z0), Y(r1), (z1 - z0) * k, (r1 - r0) * k); } };
    const both = (z0, z1, r0, r1, fill, stroke) => { rect(z0, z1, r0, r1, fill, stroke); rect(z0, z1, -r1, -r0, fill, stroke); };
    const half = el.width / 2;
    both(-face, face, p.boreMm, el.surface, c('core'));                                                   // bobbin core
    for (const z of [-face, half]) both(z, z + FLANGE_MM, el.surface, el.outer + 1, c('metal'));             // flanges
    g.globalAlpha = .33; both(-half, half, el.surface, el.outer, c('copper')); g.globalAlpha = 1;
    const stepT = Math.max(1, Math.ceil(el.tpl / 60)), stepL = Math.max(1, Math.ceil(el.layers / 20)), rw = Math.max(1, el.wire / 2 * k);
    for (let l = 0; l < el.layers; l += stepL) for (let i = 0; i < el.tpl; i += stepT) for (const m of [1, -1]) {
      const x = X(-half + el.wire * (i + 0.5)), y = Y(m * (el.surface + el.wire * (l + 0.5)));
      g.fillStyle = c('copper'); g.beginPath(); g.arc(x, y, rw, 0, 7); g.fill();
      if (rw > 3) { g.strokeStyle = '#111'; g.beginPath(); if (m > 0) { g.arc(x, y, 1, 0, 7); } else { g.moveTo(x - rw / 2, y - rw / 2); g.lineTo(x + rw / 2, y + rw / 2); g.moveTo(x + rw / 2, y - rw / 2); g.lineTo(x - rw / 2, y + rw / 2); } g.stroke(); }
    }
    if (p.core === 'iron') { const L = p.coreLengthMm || 2 * face; rect(-L / 2, L / 2, -p.coreRadiusMm, p.coreRadiusMm, c('core'), c('metal')); }
    const z = face + p.distanceMm;
    if (p.target === 'plunger') rect(z, z + p.pieceLengthMm, -p.pieceRadiusMm, p.pieceRadiusMm, c('muted'), c('text'));
    if (p.target === 'magnet') {
      const mid = z + p.pieceLengthMm / 2, nLeft = p.polarity < 0;                                       // +1: magnetised along +z (north on the far end)
      rect(z, mid, -p.pieceRadiusMm, p.pieceRadiusMm, nLeft ? '#c0392b' : '#2f6fbf', '#fff'); rect(mid, z + p.pieceLengthMm, -p.pieceRadiusMm, p.pieceRadiusMm, nLeft ? '#2f6fbf' : '#c0392b', '#fff');
      g.fillStyle = '#fff'; g.font = '13px system-ui'; g.textAlign = 'center'; g.fillText(nLeft ? 'N' : 'S', X((z + mid) / 2), Y(0) + 4); g.fillText(nLeft ? 'S' : 'N', X((mid + z + p.pieceLengthMm) / 2), Y(0) + 4);
    }
    if (p.target === 'plate') rect(z, z + p.plateThickMm, -p.plateRadiusMm, p.plateRadiusMm, c('muted'), c('text'));
    if (p.target !== 'none' && Math.abs(s.force) > 1e-6) {                                                // force arrow on the piece
      const len = 28 + 60 * Math.min(1, Math.abs(s.force) / Math.max(...curve.map((c) => Math.abs(c.f)), 1e-9)), dir = Math.sign(s.force);
      const ax = X(z + (p.target === 'plate' ? p.plateThickMm : p.pieceLengthMm) / 2), ay = Y(p.target === 'plate' ? p.plateRadiusMm * 0.6 : p.pieceRadiusMm) - 16;
      g.strokeStyle = g.fillStyle = c('ok'); g.lineWidth = 4; g.beginPath(); g.moveTo(ax - dir * len / 2, ay); g.lineTo(ax + dir * len / 2, ay); g.stroke();
      g.beginPath(); g.moveTo(ax + dir * (len / 2 + 10), ay); g.lineTo(ax + dir * (len / 2 - 4), ay - 8); g.lineTo(ax + dir * (len / 2 - 4), ay + 8); g.fill(); g.lineWidth = 1;
    }
    g.fillStyle = c('muted'); g.font = '12px system-ui'; g.textAlign = 'left';
    g.fillText('cut through the axis · ⊙ current out of the page, ⊗ in' + (p.target === 'none' ? '' : ' · drag the piece'), 10, h - 10);
  }
  #drawGraph() {
    const p = this.#p, curve = this.#curve, graph = this.#$('graph'), c = (n) => themeValue(this, n);
    const [g, w, h] = fit(graph); g.fillStyle = c('inset'); g.fillRect(0, 0, w, h); g.font = '11px system-ui';
    const d = this.#design;
    const field1 = p.target === 'none';
    const s = solve(d, p, 0, true), data = field1 ? Array.from({ length: 80 }, (_, i) => { const z = -40 + i * 80 / 79; return { d: z, f: field(s.loops, 0, z / 1000)[1] * 1000 }; }) : curve;
    const lo = data[0].d, hi = data.at(-1).d, max = Math.max(...data.map((q) => Math.abs(q.f)), 1e-9) * 1.1, L = 52, B = 26, T = 18;
    const X = (v) => L + (v - lo) / (hi - lo) * (w - L - 10), Y = (v) => h - B - v / max * (h - B - T);
    g.strokeStyle = c('line'); g.fillStyle = c('muted');
    for (let i = 0; i <= 4; i++) { const v = max * i / 4; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - 10, Y(v)); g.stroke(); g.textAlign = 'right'; g.fillText(v >= 10 ? v.toFixed(0) : v && v < 0.001 ? v.toExponential(1) : v.toPrecision(2), L - 6, Y(v) + 4); }
    for (let i = 0; i <= 5; i++) { const v = lo + (hi - lo) * i / 5; g.textAlign = 'center'; g.fillText(v.toFixed(0), X(v), h - 10); }
    g.textAlign = 'left'; g.fillText(field1 ? 'field on the axis (mT) vs position from mid-coil (mm)' : 'force size (N) vs distance from the bobbin end face (mm); negative = inside', L, 12);
    g.strokeStyle = c('accent'); g.lineWidth = 2; g.beginPath(); data.forEach((q, i) => (i ? g.lineTo(X(q.d), Y(Math.abs(q.f))) : g.moveTo(X(q.d), Y(Math.abs(q.f))))); g.stroke(); g.lineWidth = 1;
    if (!field1) {
      const f = Math.abs(solve(d, p, p.distanceMm).force);
      g.strokeStyle = c('highlight'); g.beginPath(); g.moveTo(X(p.distanceMm), T); g.lineTo(X(p.distanceMm), h - B); g.stroke(); g.fillStyle = c('highlight'); g.beginPath(); g.arc(X(p.distanceMm), Y(f), 4, 0, 7); g.fill();
    }
    graph.dataset.lo = lo; graph.dataset.hi = hi;
  }

  // drag the piece in the cut-away, or click / drag on the graph
  #wirePointer() {
    const view = this.#$('section2d'), graph = this.#$('graph'), p = this.#p;
    const move = (mm) => { p.distanceMm = Math.round(Math.max(minDistance(this.#design, p), Math.min(25, mm)) * 10) / 10; localStorage[this.#key] = JSON.stringify(p); this.#draw(); };
    view.onpointerdown = (e) => { if (!this.#curve.length) return; this.#drag = { x: e.offsetX, d: p.distanceMm }; view.setPointerCapture(e.pointerId); };
    view.onpointermove = (e) => { if (this.#drag) move(this.#drag.d + (e.offsetX - this.#drag.x) / this.#scale.k); };
    view.onpointerup = () => { this.#drag = null; };
    const fromGraph = (e) => { const lo = +graph.dataset.lo, hi = +graph.dataset.hi; move(lo + (e.offsetX - 52) / (graph.clientWidth - 62) * (hi - lo)); };
    graph.onpointerdown = (e) => { if (this.#curve.length) { fromGraph(e); graph.setPointerCapture(e.pointerId); graph.onpointermove = fromGraph; } };
    graph.onpointerup = () => { graph.onpointermove = null; };
  }
}
customElements.define('coil-force', CoilForce);
