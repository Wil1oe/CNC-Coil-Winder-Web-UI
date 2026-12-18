// <coil-force>: a rough estimate of the force a coil makes. Inputs, a side cut-away with field lines and the other piece (draggable),
// and force vs distance, in its own shadow DOM.
//
//   <script type="module" src="coil-force.js"></script>  <coil-force></coil-force>
//
// Property:  design - the bobbin to estimate (see DEFAULT_DESIGN in coil.js), e.g. from <coil-bobbins>'s 'coil-change' event.
// Attribute: storage-key - localStorage key the inputs are kept in (default 'coilForce').
// Give the element a height; the drawings fill it.
import { DEFAULT_FORCE, FLANGE_MM, solve, forceCurve, sideCurve, minDistance, inductance, field, blockField } from './force.js';
import { perimeterMm, DEFAULT_DESIGN } from './coil.js';
import { BASE_CSS, v, themeValue } from './theme.js';

const NUM = ['volts', 'ampLimit', 'ambientC', 'coreRadiusMm', 'coreLengthMm', 'mur', 'bsat', 'boreMm', 'pieceRadiusMm', 'pieceLengthMm', 'plateRadiusMm', 'plateThickMm', 'br', 'polarity', 'halbachWMm', 'halbachHMm', 'halbachDMm', 'offsetMm'];
const fmt = (n) => { const a = Math.abs(n); if (a === 0) return '0 '; for (const [m, s] of [[1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n']]) if (a >= m || m === 1e-9) return `${(n / m).toPrecision(3)} ${s}`; };

const CSS = `
  :host{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto;height:100%;min-height:640px;gap:12px}
  .drawings{display:flex;flex-direction:column;gap:12px;min-height:0;min-width:0}
  #section2d,#graph{min-height:0;width:100%;touch-action:none;border:1px solid ${v('line')};border-radius:6px} #section2d{flex:3;cursor:ew-resize} #graph{flex:2} canvas{display:block}
  .panel{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.3fr);gap:12px;align-items:stretch;overflow:auto;max-height:400px}
  #fresult h2:not(:first-child){margin-top:12px;border-radius:0;border-top:1px solid ${v('line')}}
  #fresult{background:${v('panel')};border:1px solid ${v('line')};border-radius:6px;padding:0 14px 12px}
  /* the array view needs height: it takes what it needs and the page scrolls */
  :host([array]){grid-template-rows:minmax(640px,1fr) auto;height:auto;min-height:100%} :host([array]) #section2d{flex:5} :host([array]) .panel{max-height:none}
  @media(max-width:1000px){:host{grid-template-rows:520px auto;height:auto}.panel{grid-template-columns:minmax(0,1fr);max-height:none}}
`;

const HTML = `
  <div class="drawings" part="drawings"><canvas id="section2d"></canvas><canvas id="graph"></canvas></div>
  <div class="panel" part="panel">
    <section part="piece" id="s-piece">
    <h2>Force estimate for the selected bobbin</h2>
    <label>Other piece <select id="f_target"><option value="plunger">iron plunger</option><option value="plate">iron plate</option><option value="magnet">permanent magnet</option><option value="backed">magnet on iron plate</option><option value="halbach">Halbach array unit</option><option value="none">field only</option></select></label>
    <label data-for="plunger magnet backed">Piece radius (mm) <input id="f_pieceRadiusMm" type="number" step="0.1"></label>
    <label data-for="plunger magnet backed">Piece length (mm) <input id="f_pieceLengthMm" type="number" step="1"></label>
    <label data-for="plate backed">Plate radius (mm) <input id="f_plateRadiusMm" type="number" step="1"></label>
    <label data-for="plate backed">Plate thickness (mm) <input id="f_plateThickMm" type="number" step="0.5"></label>
    <label data-for="magnet backed halbach">Magnet remanence Br (T) <input id="f_br" type="number" step="0.01" title="N35 1.17, N42 1.32, N52 1.45"></label>
    <label data-for="magnet backed">North pole <select id="f_polarity"><option value="1">away from coil</option><option value="-1">toward coil</option></select></label>
    <label data-for="halbach">Block width (mm) <input id="f_halbachWMm" type="number" step="0.5" title="along the array; the unit is 5 blocks"></label>
    <label data-for="halbach">Block thickness (mm) <input id="f_halbachHMm" type="number" step="0.5"></label>
    <label data-for="halbach">Block depth (mm) <input id="f_halbachDMm" type="number" step="0.5"></label>
    <label data-for="halbach">Coil across array (mm) <input id="f_offsetMm" type="number" step="0.5" title="0: coil under the middle block"></label>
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
  #root; #p = null; #design = { ...DEFAULT_DESIGN }; #curve = []; #side = []; #plots = []; #scale = null; #drag = null; #timer = 0;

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
    if (p.target === 'backed') pos.push('pieceRadiusMm', 'pieceLengthMm', 'br', 'plateRadiusMm', 'plateThickMm', 'bsat');
    if (p.target === 'halbach') { pos.push('halbachWMm', 'halbachHMm', 'halbachDMm', 'br'); need.push('offsetMm'); }
    if (p.target === 'backed' && !(p.plateRadiusMm >= p.pieceRadiusMm)) return false;
    return need.every((k) => Number.isFinite(p[k])) && pos.every((k) => p[k] > 0) && (p.coreLengthMm === null || p.coreLengthMm > 0) && (p.core !== 'iron' || p.coreRadiusMm <= p.boreMm);
  }
  #refresh() {
    if (!this.#$('section2d').clientWidth) return;                    // hidden: nothing to draw on
    const p = this.#p, d = this.#design;
    localStorage[this.#key] = JSON.stringify(p);
    this.toggleAttribute('array', p.target === 'halbach');
    for (const l of this.#root.querySelectorAll('[data-for]')) l.hidden = !l.dataset.for.split(' ').includes(l.closest('#f_coreBox') ? p.core : p.target);
    if (!this.#valid() || !solve(d, p, 0)) {
      this.#$('fresult').innerHTML = '<div class="err">Check the inputs (sizes must be above 0, the core must fit the bore, and a magnet must fit on its plate).</div>';
      this.#curve = [];
      for (const id of ['section2d', 'graph']) { const c = this.#$(id); c.getContext('2d').clearRect(0, 0, c.width, c.height); }
      return;
    }
    p.distanceMm = Math.max(minDistance(d, p), Math.min(25, p.distanceMm));
    this.#curve = p.target === 'none' ? [] : forceCurve(d, p);
    this.#side = p.target === 'halbach' ? sideCurve(d, p, this.#half()) : [];
    this.#draw();
  }

  /** Half the sideways travel plotted: from one end of the Halbach unit to the other. */
  #half() { return Math.round(2.5 * this.#p.halbachWMm + 6); }
  #draw() {
    const p = this.#p, d = this.#design, s = solve(d, p, p.distanceMm, p.target !== 'halbach'), el = s.el;    // the array is slow to work out: fewer loops
    if (p.target === 'halbach') this.#drawArray(d, s); else this.#drawSection(d, s);
    this.#drawGraph();
    const L = inductance(el, p), F = s.force, centreB = Math.hypot(...field(s.loops, 0, 0).slice(0, 2));
    const word = Math.abs(F) < 1e-6 ? '' : F < 0 ? 'pulls toward the coil' : 'pushes away';
    const piece = p.target === 'halbach' ? 'the array ' : '';
    const warn = [...s.notes];
    if (el.density > 8) warn.push(`current density ${el.density.toFixed(0)} A/mm²: only for short pulses`);
    if (el.tempC > 130) warn.push('the estimated temperature is above common enamel ratings');
    if (d.shape === 'polygon') warn.push(`polygon treated as a circle of the same perimeter (radius ${(perimeterMm(d) / 2 / Math.PI).toFixed(1)} mm)`);
    this.#$('fresult').innerHTML =
      (p.target === 'none' ? '' : p.target === 'halbach'
        ? `<h2>Force at ${p.distanceMm.toFixed(1)} mm gap</h2><div style="font-size:24px">${fmt(Math.abs(F))}N</div><div>along the coil axis${word ? ': ' + piece + word : ''}</div>` +
          `<div style="font-size:24px">${fmt(Math.abs(s.side))}N</div><div>sideways, coil pushed ${Math.abs(s.side) < 1e-9 ? 'neither way' : s.side > 0 ? 'right' : 'left'} (coil at ${p.offsetMm} mm)</div>`
        : `<h2>Force at ${p.distanceMm.toFixed(1)} mm</h2><div style="font-size:26px">${fmt(Math.abs(F))}N</div><div>${word}${Math.abs(F) > 0.001 ? ` · holds about ${fmt(Math.abs(F) / 9.81 * 1000)}g` : ''}</div>`) +
      `<h2>Electrical</h2>${el.turns} turns, ${el.lengthM.toFixed(2)} m<br>resistance ${fmt(el.R)}Ω<br>current ${fmt(el.I)}A at ${el.V.toFixed(2)} V${el.limited ? ' (current limit)' : ''}<br>power ${fmt(el.P)}W · ${fmt(el.turns * el.I)}ampere-turns<br>` +
      `current density ${el.density.toFixed(1)} A/mm²<br>temperature ${el.tempC > 200 ? 'over 200 °C: it would burn out' : 'about ' + el.tempC.toFixed(0) + ' °C'} if left on<br>inductance ${fmt(L)}H · time constant ${fmt(L / el.R)}s<br>field at centre ${fmt(centreB)}T` +
      warn.map((w) => `<div class="warn">${w}</div>`).join('') + '<div class="hint">Rough estimate (axisymmetric, linear iron with a saturation cap, no leakage or eddy effects). Expect tens of percent error where iron is involved.</div>';
  }
  /** Side cut through the axis: x = along the axis, y = radius (mirrored). */
  #drawSection(d, s) {
    const p = this.#p, curve = this.#curve, [g, w, h] = fit(this.#$('section2d')), el = s.el, face = el.faceZ, c = (n) => themeValue(this, n);
    const x0 = -face - 14, x1 = face + Math.max(30, p.target === 'plunger' || p.target === 'magnet' ? p.pieceLengthMm + 14 : p.target === 'backed' ? p.pieceLengthMm + p.plateThickMm + 14 : 18);
    const k = Math.min(w / (x1 - x0), h / (2 * Math.max(el.outer * 1.8, p.target === 'plate' || p.target === 'backed' ? p.plateRadiusMm * 1.15 : 0, 18)));
    const ox = (w - (x1 - x0) * k) / 2 - x0 * k, X = (z) => ox + z * k, Y = (r) => h / 2 - r * k;
    this.#scale = { k, ox };
    g.fillStyle = c('inset'); g.fillRect(0, 0, w, h);
    // field lines: contours of psi = r*A_phi on a grid (marching squares)
    const step = 7, nx = Math.ceil(w / step) + 1, ny = Math.ceil(h / 2 / step) + 1, psi = [];
    for (let j = 0; j < ny; j++) { const row = []; for (let i = 0; i < nx; i++) row.push(field(s.loops, Math.max(1e-6, j * step / k / 1000), (i * step - ox) / k / 1000)[2]); psi.push(row); }
    const all = psi.flat().map(Math.abs).sort((a, b) => a - b), top = all[Math.floor(all.length * 0.985)] || 1;
    g.save(); g.beginPath();                                          // behind an iron plate the image solution is not physical: clip
    g.rect(0, 0, p.target === 'plate' ? X(el.faceZ + p.distanceMm) : p.target === 'backed' ? X(el.faceZ + p.distanceMm + p.pieceLengthMm) : w, h); g.clip();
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
    if (p.target === 'magnet' || p.target === 'backed') {
      const mid = z + p.pieceLengthMm / 2, nLeft = p.polarity < 0;                                       // +1: magnetised along +z (north on the far end)
      rect(z, mid, -p.pieceRadiusMm, p.pieceRadiusMm, nLeft ? '#c0392b' : '#2f6fbf', '#fff'); rect(mid, z + p.pieceLengthMm, -p.pieceRadiusMm, p.pieceRadiusMm, nLeft ? '#2f6fbf' : '#c0392b', '#fff');
      g.fillStyle = '#fff'; g.font = '13px system-ui'; g.textAlign = 'center'; g.fillText(nLeft ? 'N' : 'S', X((z + mid) / 2), Y(0) + 4); g.fillText(nLeft ? 'S' : 'N', X((mid + z + p.pieceLengthMm) / 2), Y(0) + 4);
    }
    if (p.target === 'plate') rect(z, z + p.plateThickMm, -p.plateRadiusMm, p.plateRadiusMm, c('muted'), c('text'));
    if (p.target === 'backed') rect(z + p.pieceLengthMm, z + p.pieceLengthMm + p.plateThickMm, -p.plateRadiusMm, p.plateRadiusMm, c('muted'), c('text'));
    if (p.target !== 'none' && Math.abs(s.force) > 1e-6) {                                                // force arrow on the piece
      const len = 28 + 60 * Math.min(1, Math.abs(s.force) / Math.max(...curve.map((c) => Math.abs(c.f)), 1e-9)), dir = Math.sign(s.force);
      const ax = X(z + (p.target === 'plate' ? p.plateThickMm : p.pieceLengthMm) / 2), ay = Y(p.target === 'plate' ? p.plateRadiusMm * 0.6 : p.pieceRadiusMm) - 16;
      g.strokeStyle = g.fillStyle = c('ok'); g.lineWidth = 4; g.beginPath(); g.moveTo(ax - dir * len / 2, ay); g.lineTo(ax + dir * len / 2, ay); g.stroke();
      g.beginPath(); g.moveTo(ax + dir * (len / 2 + 10), ay); g.lineTo(ax + dir * (len / 2 - 4), ay - 8); g.lineTo(ax + dir * (len / 2 - 4), ay + 8); g.fill(); g.lineWidth = 1;
    }
    g.fillStyle = c('muted'); g.font = '12px system-ui'; g.textAlign = 'left';
    g.fillText('cut through the axis · ⊙ current out of the page, ⊗ in' + (p.target === 'none' ? '' : ' · drag the piece'), 10, h - 10);
  }
  /** Halbach: side view with the coil below (axis upright) and the five blocks above; across = the screen's x. */
  #drawArray(d, s) {
    const p = this.#p, [g, w, h] = fit(this.#$('section2d')), el = s.el, face = el.faceZ, c = (n) => themeValue(this, n);
    const bw = p.halbachWMm, bh = p.halbachHMm, half = this.#half(), reach = el.outer + 4;
    const gap = this.#drag ? this.#drag.d : p.distanceMm;                  // no rescaling under the pointer
    const low = -face - 6, high = face + gap + bh + 9, k = Math.min(w / (2 * (half + reach)), h / (high - low));
    const X = (x) => w / 2 + x * k, Y = (z) => h - 4 - (z - low) * k - (h - 8 - (high - low) * k) / 2;
    this.#scale = { k, array: true };
    g.fillStyle = c('inset'); g.fillRect(0, 0, w, h);
    const near = face + p.distanceMm, at = p.offsetMm;              // the array stays put on screen; the coil moves across it
    const blocks = s.blocks, inside = (x, z) => z > near - 0.35 && z < near + bh + 0.35 && Math.abs(x) < 2.5 * bw + 0.35;   // stop at the faces
    // field lines of coil and magnets together, traced in the plane through the axis
    const B = (x, z) => {                                             // x: across from the array's middle, mm
      const r = (x - at) / 1000, [br, bz] = field(s.loops, Math.max(1e-6, Math.abs(r)), z / 1000);
      let bx = r < 0 ? -br : br, by = bz;
      for (const k2 of blocks) { const b = blockField(k2, r, 0, z / 1000); bx += b[0]; by += b[2]; }
      return [bx, by];
    };
    g.strokeStyle = c('accent'); g.globalAlpha = .6; g.lineWidth = 1;
    const step = 4 / k, seeds = [];
    for (let i = 0; i < 20; i++) seeds.push([-2.5 * bw + 5 * bw * (i + 0.5) / 20, near - 0.6]);    // across the gap, just under the array
    for (let i = 0; i < 9; i++) seeds.push([at - el.outer - 3 + (2 * el.outer + 6) * i / 8, 0]);       // and across the middle of the coil
    for (const [x0, z0] of seeds) for (const sense of [1, -1]) {
      let x = x0, z = z0;
      g.beginPath(); g.moveTo(X(x), Y(z));
      for (let n = 0; n < 260; n++) {
        const [ax, az] = B(x, z), m = Math.hypot(ax, az) || 1, [mx, mz] = B(x + sense * step / 2 * ax / m, z + sense * step / 2 * az / m), mm = Math.hypot(mx, mz) || 1;
        x += sense * step * mx / mm; z += sense * step * mz / mm; g.lineTo(X(x), Y(z));
        if (inside(x, z) || X(x) < 0 || X(x) > w || Y(z) < 0 || Y(z) > h) break;
      }
      g.stroke();
    }
    g.globalAlpha = 1;
    const rect = (x0, x1, z0, z1, fill, stroke) => { g.fillStyle = fill; g.fillRect(X(x0), Y(z1), (x1 - x0) * k, (z1 - z0) * k); if (stroke) { g.strokeStyle = stroke; g.strokeRect(X(x0), Y(z1), (x1 - x0) * k, (z1 - z0) * k); } };
    const arrow = (x0, y0, x1, y1, color, width) => {                  // screen coordinates
      const a = Math.atan2(y1 - y0, x1 - x0), t = width * 2.5;
      g.strokeStyle = g.fillStyle = color; g.lineWidth = width; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1 - Math.cos(a) * t, y1 - Math.sin(a) * t); g.stroke();
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x1 - t * Math.cos(a - .55), y1 - t * Math.sin(a - .55)); g.lineTo(x1 - t * Math.cos(a + .55), y1 - t * Math.sin(a + .55)); g.fill(); g.lineWidth = 1;
    };
    // the coil: barrel, flanges, turns (and core)
    for (const side of [-1, 1]) {
      const band = (r0, r1, z0, z1, fill) => rect(at + Math.min(side * r0, side * r1), at + Math.max(side * r0, side * r1), z0, z1, fill);
      band(p.boreMm, el.surface, -face, face, c('core'));
      for (const z of [-face, el.width / 2]) band(el.surface, el.outer + 1, z, z + FLANGE_MM, c('metal'));
      g.globalAlpha = .33; band(el.surface, el.outer, -el.width / 2, el.width / 2, c('copper')); g.globalAlpha = 1;
    }
    const stepT = Math.max(1, Math.ceil(el.tpl / 60)), stepL = Math.max(1, Math.ceil(el.layers / 20)), rw = Math.max(1, el.wire / 2 * k);
    g.fillStyle = c('copper');
    for (let l = 0; l < el.layers; l += stepL) for (let i = 0; i < el.tpl; i += stepT) for (const m of [1, -1]) { g.beginPath(); g.arc(X(at + m * (el.surface + el.wire * (l + 0.5))), Y(-el.width / 2 + el.wire * (i + 0.5)), rw, 0, 7); g.fill(); }
    if (p.core === 'iron') { const L = p.coreLengthMm || 2 * face; rect(at - p.coreRadiusMm, at + p.coreRadiusMm, -L / 2, L / 2, c('core'), c('metal')); }
    blocks.forEach((b, i) => {
      const x = (i - 2) * bw, m = Math.hypot(b.mx, b.mz), len = Math.min(bw, bh) * k * .7, cx = X(x), cy = Y(near + bh / 2);
      rect(x - bw / 2, x + bw / 2, near, near + bh, c('metal'), c('text'));
      arrow(cx - b.mx / m * len / 2, cy + b.mz / m * len / 2, cx + b.mx / m * len / 2, cy - b.mz / m * len / 2, c('accent'), 3);
    });
    const green = c('ok'), max = (list) => Math.max(...list.map((q) => Math.abs(q.f)), 1e-12);
    if (Math.abs(s.side) > 1e-9) { const n = 24 + 50 * Math.min(1, Math.abs(s.side) / max(this.#side)); arrow(X(at), Y(-face) + 14, X(at) + Math.sign(s.side) * n, Y(-face) + 14, green, 4); }
    if (Math.abs(s.force) > 1e-9) {                                  // on the array: + away from the coil (up)
      const n = 18 + 30 * Math.min(1, Math.abs(s.force) / max(this.#curve)), y = Y(near + bh) - 8 - (s.force < 0 ? n : 0), x = X(2.5 * bw) + 18;
      arrow(x, s.force > 0 ? y : y, x, s.force > 0 ? y - n : y + n, green, 4);
    }
    g.fillStyle = c('muted'); g.font = '12px system-ui'; g.textAlign = 'left';
    g.fillText('cut through the axis · red: magnetisation · green: force · drag the coil across, or up and down', 10, h - 8);
  }
  #drawGraph() {
    const p = this.#p, curve = this.#curve, graph = this.#$('graph'), c = (n) => themeValue(this, n);
    const [g, w, h] = fit(graph); g.fillStyle = c('inset'); g.fillRect(0, 0, w, h); g.font = '11px system-ui';
    if (p.target === 'halbach') { this.#drawPair(g, w, h); return; }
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

  /** Halbach: along the axis against gap (left half), sideways against position (right half). */
  #drawPair(g, w, h) {
    const p = this.#p, c = (n) => themeValue(this, n);
    const panel = (data, x0, width, mark, title) => {
      const lo = data[0].d, hi = data.at(-1).d, top = Math.max(...data.map((q) => Math.abs(q.f)), 1e-9) * 1.15, L = x0 + 56, R = x0 + width - 12, T = 18, B = h - 24;
      const X = (n) => L + (n - lo) / (hi - lo) * (R - L), Y = (n) => (T + B) / 2 - n / top * (B - T) / 2;
      g.strokeStyle = c('line'); g.fillStyle = c('muted'); g.textAlign = 'right';
      for (const n of [-top, -top / 2, 0, top / 2, top]) { g.beginPath(); g.moveTo(L, Y(n)); g.lineTo(R, Y(n)); g.stroke(); g.fillText(n === 0 ? '0' : Math.abs(n) < 0.001 || Math.abs(n) >= 1000 ? n.toExponential(1) : n.toPrecision(2), L - 5, Y(n) + 4); }
      g.textAlign = 'center'; for (let i = 0; i <= 4; i++) { const n = lo + (hi - lo) * i / 4; g.fillText(n.toFixed(0), X(n), h - 8); }
      g.textAlign = 'left'; g.fillText(title, L, 12);
      g.strokeStyle = c('accent'); g.lineWidth = 2; g.beginPath(); data.forEach((q, i) => (i ? g.lineTo(X(q.d), Y(q.f)) : g.moveTo(X(q.d), Y(q.f)))); g.stroke(); g.lineWidth = 1;
      g.strokeStyle = c('highlight'); g.beginPath(); g.moveTo(X(mark), T); g.lineTo(X(mark), B); g.stroke();
      return { left: L, right: R, lo, hi };
    };
    this.#plots = [panel(this.#curve, 0, w / 2, p.distanceMm, 'along the axis (N) vs gap (mm); + pushes apart'), panel(this.#side, w / 2, w / 2, p.offsetMm, 'sideways on the coil (N) vs position (mm); + right')];
  }

  // drag the piece in the cut-away, or click / drag on the graph
  #wirePointer() {
    const view = this.#$('section2d'), graph = this.#$('graph'), p = this.#p;
    const save = () => { localStorage[this.#key] = JSON.stringify(p); };
    const move = (mm) => { p.distanceMm = Math.round(Math.max(minDistance(this.#design, p), Math.min(25, mm)) * 10) / 10; };
    const slide = (mm) => { const half = this.#half(); p.offsetMm = Math.round(Math.max(-half, Math.min(half, mm)) * 10) / 10; this.#$('f_offsetMm').value = p.offsetMm; };
    let pending = false;                                             // the Halbach drawing is slow enough to draw once per frame
    const redraw = (whole) => { save(); if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; if (whole) this.#refresh(); else this.#draw(); }); };
    view.onpointerdown = (e) => { if (!this.#curve.length) return; this.#drag = { x: e.offsetX, y: e.offsetY, d: p.distanceMm, o: p.offsetMm }; view.setPointerCapture(e.pointerId); };
    view.onpointermove = (e) => {
      if (!this.#drag) return;
      const k = this.#scale.k;
      if (this.#scale.array) { slide(this.#drag.o + (e.offsetX - this.#drag.x) / k); move(this.#drag.d - (e.offsetY - this.#drag.y) / k); redraw(false); }
      else { move(this.#drag.d + (e.offsetX - this.#drag.x) / k); redraw(false); }
    };
    view.onpointerup = () => { if (this.#drag && this.#scale.array) this.#update(); this.#drag = null; };   // then redo the curves
    const fromGraph = (e) => {
      if (p.target === 'halbach') {
        const i = e.offsetX < graph.clientWidth / 2 ? 0 : 1, q = this.#plots[i], n = q.lo + (e.offsetX - q.left) / (q.right - q.left) * (q.hi - q.lo);
        if (i) slide(n); else move(n);
        redraw(true); return;
      }
      const lo = +graph.dataset.lo, hi = +graph.dataset.hi; move(lo + (e.offsetX - 52) / (graph.clientWidth - 62) * (hi - lo)); redraw(false);
    };
    graph.onpointerdown = (e) => { if (this.#curve.length) { fromGraph(e); graph.setPointerCapture(e.pointerId); graph.onpointermove = fromGraph; } };
    graph.onpointerup = () => { graph.onpointermove = null; };
  }
}
customElements.define('coil-force', CoilForce);
