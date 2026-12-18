// <coil-bobbins>: design the bobbins on the shaft. Bobbin list, shape and winding inputs, machine measurements, coil stats and the
// STEP exports, in its own shadow DOM.
//
//   <script type="module" src="coil-bobbins.js"></script>  <coil-bobbins></coil-bobbins>
//
// Properties: machine (the firmware's {timer_hz, mp_max, steps_per_rev, carriage_steps_per_mm}), settings (all inputs; read or
//   assign), sequence (result of buildSequence), selected (bobbin number from 0), design (the selected bobbin).
//             exportLabel (set: the text of the export button).
// Events:     'coil-change', after any change. detail: {settings, sequence, selected, design}.
//             'coil-simulate', from the "Export to sim" button, same detail. part=simulate is the button.
// Attribute:  storage-key - localStorage key the inputs are kept in (default 'coilJob').
// The host must serve /sim/scurve.js (the simulator's S-curve generator) and, for the exports, /vendor/replicad and /vendor/opencascade.
import { sCurveSteps } from '/sim/scurve.js';
import { buildSequence, outline, CONVEX, clearanceMm, roundedConvex, DEFAULT_DESIGN, DEFAULT_JOB, END, roomFor, newLengthMm, rodEndMm } from './coil.js';
import { cadRun, download } from './cad.js';
import { BASE_CSS, v } from './theme.js';

const NUMS = ['radiusMm', 'sides', 'insetMm', 'filletMm', 'trapInnerMm', 'trapOuterMm', 'trapHeightMm', 'rectLengthMm', 'rectHeightMm', 'awg', 'insulatedMm', 'lengthMm', 'layers', 'velocityMmS', 'jerk', 'accMax', 'acc0', 'offsetSps', 'spindleDir'];
const JOB = ['offsetMm', 'spacerMm', 'rodMm', 'rodLengthMm', 'reachMm', 'railStartMm', 'railLengthMm', 'maxRadiusMm', 'moveMmS', 'moveJerk', 'moveAccMax', 'moveAcc0'];

const CSS = `
  :host{display:block;container-type:inline-size}
  .layout{display:grid;gap:14px;grid-template-columns:minmax(0,1fr);grid-template-areas:'shaft' 'coil' 'bob' 'wind' 'mach'}
  section[part=shaft]{grid-area:shaft} section[part=coil]{grid-area:coil} section[part=bobbin]{grid-area:bob} section[part=winding]{grid-area:wind} section[part=machine]{grid-area:mach}
  .toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;margin-bottom:8px} #shaft{height:90px} #section{height:260px}
  @container (min-width:740px){
    .layout{grid-template-columns:minmax(0,1fr) minmax(0,1.35fr) minmax(0,1fr);grid-template-areas:'shaft shaft shaft' 'wind bob coil' 'mach bob coil';grid-template-rows:auto auto 1fr;align-items:start}
    section[part=bobbin],section[part=coil]{align-self:stretch}
    #shaft{height:120px} #section{height:380px}
  }
  .shaft-rod{fill:${v('metal')}} .reach{stroke:${v('err')};stroke-dasharray:2 2;stroke-width:.7}
  .wound{fill:${v('copper')};stroke:${v('core')};stroke-width:.7;cursor:pointer} .wound.sel{stroke:${v('accent')};stroke-width:1.5}
  .end{fill:${v('core')}} .num{fill:${v('on-copper')};font-size:7px;text-anchor:middle;pointer-events:none}
  .coil{fill:${v('copper')};opacity:.75} .barrel{fill:${v('core')};stroke:${v('metal')}} .hole{fill:${v('inset')}}
  .size{stroke:${v('accent')};fill:${v('accent')}} .fillet{fill:${v('highlight')}} [data-h]{cursor:grab}
  #msg{color:${v('muted')}} #stats{line-height:1.75}
  #simulate{width:100%;margin:10px 0 0;padding:10px;background:${v('go')};color:${v('go-text')};border:0;font-weight:700}
  #simulate.wip{position:relative;background:#c9bfae;color:#7a6f60;text-decoration:line-through;cursor:not-allowed}
  #simulate.wip::after{content:'WIP';position:absolute;top:-7px;right:8px;background:#b8860b;color:#fff;font-size:10px;font-weight:700;letter-spacing:.08em;padding:1px 6px;border-radius:3px;text-decoration:none}
  .exports button{width:100%;margin:4px 0;padding:10px;background:${v('accent')};color:${v('go-text')};border:0;font-weight:700}
`;

const HTML = `
  <div class="layout" part="layout">
  <section part="shaft" id="s-shaft">
  <h2>Bobbins on the shaft</h2>
  <div class="toolbar">
  <div id="tabs" part="bobbin-list"></div>
  <div><button id="add">+ new</button><button id="copy">copy</button><button id="del">remove</button></div>
  <div id="count" class="hint"></div>
  </div>
  <svg id="shaft" viewBox="0 0 145 40"></svg>
  <button id="simulate" part="simulate" disabled>Export to sim ▶</button>
  <div class="hint err" id="blockMsg" part="blockmsg"></div>
  </section>
  <section part="coil" id="s-coil">
  <h2>Coil</h2>
  <div id="stats"></div>
  <div id="msg"></div>
  <div class="exports" part="exports"><button id="exportBobbins" disabled>Export bobbins</button><button id="exportCoils" disabled>Export coils</button></div>
  <div id="exportInfo" class="hint"></div>
  </section>
  <section part="bobbin" id="s-bobbin">
  <h2 id="btitle">Bobbin</h2>
  <label>Shape <select id="shape"><option value="circle">circle</option><option value="polygon">polygon</option><option value="trapezoid">trapezoid</option><option value="rect">rounded rectangle</option></select></label>
  <label class="circle">Radius (mm) <input id="radiusMm" type="number" step="0.5" min="2"></label>
  <label class="polygon">Sides <input id="sides" type="number" min="3" max="24"></label>
  <label class="polygon">Inset radius (mm) <input id="insetMm" type="number" step="0.5" min="3"></label>
  <label class="polygon trapezoid rect">Corner radius (mm) <input id="filletMm" type="number" step="0.5" min="0"></label>
  <label class="trapezoid" title="the edge nearest the motor axis">Inner width (mm) <input id="trapInnerMm" type="number" step="0.1" min="1"></label>
  <label class="trapezoid" title="the edge furthest from the motor axis">Outer width (mm) <input id="trapOuterMm" type="number" step="0.1" min="1"></label>
  <label class="trapezoid">Height (mm) <input id="trapHeightMm" type="number" step="0.1" min="1"></label>
  <label class="rect" title="along the shaft of the motor">Length (mm) <input id="rectLengthMm" type="number" step="0.1" min="1"></label>
  <label class="rect" title="across the coil">Height (mm) <input id="rectHeightMm" type="number" step="0.1" min="1"></label>
  <div class="hint" id="shapeNote"></div>
  <svg id="section" viewBox="-30 -30 60 60"></svg>
  <div class="hint">Cross-section. Drag the dot on the line to size the bobbin, the gold dot to set the fillet.</div>
  </section>
  <section part="winding" id="s-winding">
  <h2>Winding</h2>
  <label>Wire (AWG) <input id="awg" type="number" min="10" max="44"></label>
  <label>Insulated diameter (mm) <input id="insulatedMm" type="number" step="0.001" placeholder="from AWG"></label>
  <label>Coil length (mm) <input id="lengthMm" type="number" step="1"></label>
  <label>Layers <input id="layers" type="number" min="1"></label>
  <label>Wire speed (mm/s) <input id="velocityMmS" type="number" step="10"></label>
  <label>Spindle direction <select id="spindleDir"><option value="1">+</option><option value="0">−</option></select></label>
  <details><summary>S-curve settings</summary>
    <label>Jerk (mm/s³) <input id="jerk" type="number"></label>
    <label>Max acceleration (mm/s²) <input id="accMax" type="number"></label>
    <label>Start acceleration (mm/s²) <input id="acc0" type="number"></label>
    <label>Approach speed (steps/s) <input id="offsetSps" type="number"></label>
  </details>
  </section>
  <section part="machine" id="s-machine">
  <h2>Machine</h2>
  <label>Start offset from home (mm) <input id="offsetMm" type="number" step="1"></label>
  <label>Spacer between bobbins (mm) <input id="spacerMm" type="number" step="1" min="2"></label>
  <label>Spindle rod diameter (mm) <input id="rodMm" type="number" step="0.5" min="4" max="12"></label>
  <label title="exposed rod from the motor-side coupler to the collar at the far bearing">Clear rod length (mm) <input id="rodLengthMm" type="number" step="0.5" min="60" max="600"></label>
  <label title="motor end of the linear rail, measured from the motor end of the 2020 extrusion; the limit switches move with it">Rail start from motor end (mm) <input id="railStartMm" type="number" step="0.1" min="0"></label>
  <label>Rail length (mm) <input id="railLengthMm" type="number" step="1" min="150"></label>
  <label title="how far the carriage travels from home: where the far limit switch sits">Carriage reach (mm) <input id="reachMm" type="number" step="0.5" min="50" max="400"></label>
  <label>Largest radius that can turn (mm) <input id="maxRadiusMm" type="number" step="1"></label>
  <details><summary>Carriage move between bobbins</summary>
    <label>Speed (mm/s) <input id="moveMmS" type="number"></label>
    <label>Jerk (mm/s³) <input id="moveJerk" type="number"></label>
    <label>Max acceleration (mm/s²) <input id="moveAccMax" type="number"></label>
    <label>Start acceleration (mm/s²) <input id="moveAcc0" type="number"></label>
  </details>
  </section>
  </div>
`;

const NS = 'http://www.w3.org/2000/svg';
const svgAdd = (parent, tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, x] of Object.entries(attrs)) e.setAttribute(k, x); parent.appendChild(e); return e; };
const path = (pts) => 'M' + pts.map(([a, b]) => `${a.toFixed(2)},${(-b).toFixed(2)}`).join('L') + 'Z';

class CoilBobbins extends HTMLElement {
  #root; #settings; #selected = 0; #seq = null; #view = 30; #drag = null; #timer = 0; #exporting = false; #wip = false; #block = '';
  #machine = { timer_hz: 1000000, mp_max: 2048, steps_per_rev: 800, carriage_steps_per_mm: 800 };

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `<style>${BASE_CSS}${CSS}</style>${HTML}`;
  }

  connectedCallback() {
    if (this.#settings) return;                                      // moved within the page
    for (const p of ['machine', 'settings']) if (Object.hasOwn(this, p)) { const x = this[p]; delete this[p]; this[p] = x; }   // set before upgrade
    if (!this.#settings) {
      let saved = null;
      try { saved = JSON.parse(localStorage[this.#key] || 'null'); } catch { /* unreadable: start afresh */ }
      this.#load(saved || { bobbins: [{}] });
    }
    this.#wire(); this.#fill(); this.#rebuild();
  }

  set exportLabel(text) { this.#$('simulate').textContent = text; }
  /** Why exporting is not possible right now (text from the page), or '' when it is. */
  set exportBlock(text) { this.#block = text || ''; if (this.#seq) this.#gate(); }
  #gate() { this.#$('simulate').disabled = this.#wip || !!this.#block || !this.#seq?.steps.length; this.#$('blockMsg').textContent = this.#block; }
  set exportWip(on) { const b = this.#$('simulate'); b.classList.toggle('wip', on); b.title = on ? 'Work in progress: exporting to the machine does not work yet' : ''; if (on) b.disabled = true; this.#wip = on; }
  get machine() { return this.#machine; }
  set machine(m) { this.#machine = m; if (this.#seq) this.#rebuild(); }
  get settings() { return structuredClone(this.#settings); }
  set settings(s) { this.#load(s); if (this.#seq) { this.#fill(); this.#rebuild(); } }
  get sequence() { return this.#seq; }
  get selected() { return this.#selected; }
  get design() { return { ...this.#design }; }
  /** Changes some fields of the selected bobbin (the motor tab sets its shape this way). */
  patchDesign(patch) {
    if (!this.#settings || Object.entries(patch).every(([k, x]) => this.#design[k] === x)) return;
    Object.assign(this.#design, patch); this.#fill(); this.#rebuild();
  }

  get #key() { return this.getAttribute('storage-key') || 'coilJob'; }
  get #design() { return this.#settings.bobbins[this.#selected]; }
  #$(id) { return this.#root.getElementById(id); }
  #load(s) {
    const bobbins = s.bobbins?.length ? s.bobbins : [{}];
    this.#settings = { ...DEFAULT_JOB, ...s, bobbins: bobbins.map((b) => ({ ...DEFAULT_DESIGN, ...b })) };
    this.#selected = Math.min(this.#selected, bobbins.length - 1);
  }

  #wire() {
    for (const k of [...NUMS, 'shape']) this.#$(k).oninput = () => {
      const e = this.#$(k);
      this.#design[k] = k === 'shape' ? e.value : e.value === '' ? (k === 'insulatedMm' ? null : NaN) : +e.value;
      this.#update();
    };
    for (const k of JOB) this.#$(k).oninput = () => { const e = this.#$(k); this.#settings[k] = e.value === '' ? NaN : +e.value; this.#update(); };
    const s = this.#settings;
    this.#$('add').onclick = () => { const s = this.#settings, lengthMm = newLengthMm(s.bobbins, s); if (lengthMm) { s.bobbins.push({ ...DEFAULT_DESIGN, lengthMm }); this.#select(s.bobbins.length - 1); } };
    this.#$('copy').onclick = () => { const s = this.#settings; if (roomFor(s.bobbins, s, this.#design)) { s.bobbins.splice(this.#selected + 1, 0, { ...this.#design }); this.#select(this.#selected + 1); } };
    this.#$('del').onclick = () => { const s = this.#settings; if (s.bobbins.length > 1) { s.bobbins.splice(this.#selected, 1); this.#select(Math.max(0, this.#selected - 1)); } };
    this.#$('simulate').onclick = () => this.#emit('coil-simulate');
    this.#$('exportBobbins').onclick = () => this.#export('bobbins.zip', this.#seq.parts);
    this.#$('exportCoils').onclick = () => this.#export('coils.zip', this.#seq.coils);
    this.#wireSection();
  }
  #fill() {
    for (const k of [...NUMS, 'shape']) this.#$(k).value = this.#design[k] ?? '';
    for (const k of JOB) this.#$(k).value = this.#settings[k];
  }
  #select(i) { this.#selected = i; this.#fill(); this.#rebuild(); }
  #update() { clearTimeout(this.#timer); this.#drawSection(); this.#timer = setTimeout(() => this.#rebuild(), 60); }

  #rebuild() {
    localStorage[this.#key] = JSON.stringify(this.#settings);
    this.#seq = buildSequence(this.#settings.bobbins, this.#settings, this.#machine, sCurveSteps);
    this.#drawList(); this.#drawShaft(); this.#drawSection(); this.#drawStats(); this.#drawExports();
    this.#gate();
    this.#emit('coil-change');
  }
  #emit(name) {
    this.dispatchEvent(new CustomEvent(name, { bubbles: true, composed: true,
      detail: { settings: this.settings, sequence: this.#seq, selected: this.#selected, design: this.design } }));
  }

  #drawList() {
    const s = this.#settings;
    this.#$('tabs').replaceChildren(...s.bobbins.map((_, i) => { const b = document.createElement('button'); b.textContent = i + 1; b.className = i === this.#selected ? 'sel' : ''; b.onclick = () => this.#select(i); return b; }));
    this.#$('btitle').textContent = `Bobbin ${this.#selected + 1}`;
    const n = s.bobbins.length, more = roomFor(s.bobbins, s, this.#design), length = newLengthMm(s.bobbins, s);
    this.#$('copy').disabled = !more; this.#$('add').disabled = !length; this.#$('del').disabled = n < 2;
    this.#$('count').textContent = `${n} of ${n + more} bobbins (counting copies of bobbin ${this.#selected + 1})` + (more ? '' : length ? `; "+ new" fits a ${length} mm one` : '; the shaft is full');
  }

  /** Side view of the shaft: distances from the home position, bobbins to scale. */
  #drawShaft() {
    const g = this.#$('shaft'), s = this.#settings; g.replaceChildren();
    const reach = s.reachMm, rodEnd = rodEndMm(s.rodLengthMm, s.railStartMm), wide = Math.max(145, reach || 0, rodEnd || 0) + 6;
    g.setAttribute('viewBox', `0 0 ${wide} 40`);
    svgAdd(g, 'rect', { x: 0, y: 18, width: Math.max(0, rodEnd || 0), height: 4, class: 'shaft-rod' });
    svgAdd(g, 'line', { x1: reach || 0, y1: 4, x2: reach || 0, y2: 36, class: 'reach' });
    this.#seq.bobbins.forEach((b, i) => {
      if (!b.stats) return;
      const h = Math.min(18, b.stats.outerMm);
      svgAdd(g, 'rect', { x: b.startMm, y: 20 - h, width: b.stats.travelMm, height: 2 * h, class: i === this.#selected ? 'wound sel' : 'wound' }).onclick = () => this.#select(i);
      if (b.spec) for (const x of [b.startMm - END, b.startMm + b.spec.lengthMm]) svgAdd(g, 'rect', { x, y: 20 - Math.min(18, b.spec.outer), width: END, height: 2 * Math.min(18, b.spec.outer), class: 'end' });
      svgAdd(g, 'text', { x: b.startMm + b.stats.travelMm / 2, y: 22, class: 'num' }).textContent = i + 1;
    });
  }

  #drawSection() {
    const svg = this.#$('section'), d = this.#design, built = this.#seq?.bobbins[this.#selected], circle = d.shape === 'circle', convex = CONVEX.includes(d.shape);
    for (const l of this.#root.querySelectorAll('#s-bobbin label[class]')) l.hidden = !l.classList.contains(d.shape);
    const wire = built?.stats?.wireMm || 0, outer = (built?.stats?.outerMm || (circle ? d.radiusMm : convex ? 20 : d.insetMm * 1.4)) || 20;
    if (!this.#drag) this.#view = Math.max(15, outer * 1.25);
    const view = this.#view, px = view / 130, note = this.#$('shapeNote');
    svg.setAttribute('viewBox', `${-view} ${-view} ${2 * view} ${2 * view}`); svg.replaceChildren();
    note.textContent = '';
    if (convex) {
      const dims = d.shape === 'rect' ? [d.rectLengthMm, d.rectHeightMm] : [d.trapInnerMm, d.trapOuterMm, d.trapHeightMm];
      if (!(dims.every((x) => x > 0) && d.filletMm >= 0 && roundedConvex(d).ok)) return;
      note.textContent = `Up is the groove side. The rod sits ${(clearanceMm(d) * 2).toFixed(1)} mm from every side.`;
    } else if (!(circle ? d.radiusMm > 0 : d.sides >= 3 && d.insetMm > 0 && d.filletMm >= 0 && d.filletMm <= d.insetMm)) return;
    if (built?.coil) svgAdd(svg, 'path', { d: path(outline(d, d.layers * wire)), class: 'coil' });
    svgAdd(svg, 'path', { d: path(outline(d, 0)), class: 'barrel', 'stroke-width': px });
    svgAdd(svg, 'circle', { cx: 0, cy: 0, r: this.#settings.rodMm / 2 || 4, class: 'hole' });
    if (convex) return;                                                // sized by the numbers (or by the motor), not by dragging
    const dot = (x, y, cls, name) => svgAdd(svg, 'circle', { cx: x, cy: -y, r: 5 * px, class: cls, 'data-h': name });
    const size = circle ? d.radiusMm : d.insetMm;
    svgAdd(svg, 'line', { x1: 0, y1: 0, x2: size, y2: 0, class: 'size', 'stroke-width': px }); dot(size, 0, 'size', 'size');
    if (!circle) {                                                     // the fillet handle sits on the middle of the first rounded corner
      const a = Math.PI / d.sides, rc = (d.insetMm - d.filletMm) / Math.cos(a) + d.filletMm;
      dot(rc * Math.cos(a), rc * Math.sin(a), 'fillet', 'fillet');
    }
  }
  #wireSection() {
    const svg = this.#$('section');
    const at = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [q.x, -q.y]; };
    svg.addEventListener('pointerdown', (e) => { if (e.target.dataset.h) { this.#drag = e.target.dataset.h; svg.setPointerCapture(e.pointerId); } });
    svg.addEventListener('pointermove', (e) => {
      if (!this.#drag) return;
      const [x, y] = at(e), half = (n) => Math.round(n * 2) / 2, d = this.#design;
      if (this.#drag === 'size') {
        const rod = this.#settings.rodMm / 2 || 4, n = Math.max(d.shape === 'circle' ? rod : rod + 1, Math.min(100, half(x)));
        if (d.shape === 'circle') d.radiusMm = n; else { d.insetMm = n; d.filletMm = Math.min(d.filletMm, n); }
      } else {
        const a = Math.PI / d.sides, rc = x * Math.cos(a) + y * Math.sin(a), sharp = d.insetMm / Math.cos(a);   // corner distance along its bisector
        d.filletMm = Math.max(0, Math.min(d.insetMm, half((sharp - rc) / (1 / Math.cos(a) - 1))));
      }
      for (const k of ['radiusMm', 'insetMm', 'filletMm']) this.#$(k).value = d[k];
      this.#update();
    });
    svg.addEventListener('pointerup', () => { this.#drag = null; this.#update(); });
  }

  #drawStats() {
    const built = this.#seq.bobbins[this.#selected], s = built?.stats, all = this.#seq.bobbins.filter((b) => b.stats);
    const time = all.reduce((t, b) => t + b.stats.seconds, 0);
    this.#$('stats').innerHTML = (s ? `<b>bobbin ${this.#selected + 1}</b> at ${built.startMm.toFixed(1)} mm from home<br>${s.turnsPerLayer} turns per layer, ${s.totalTurns} total<br>wire ${s.wireMm.toFixed(3)} mm (bare ${s.bareMm.toFixed(3)}), ${s.lengthM.toFixed(2)} m<br>` +
      `winding width ${s.travelMm.toFixed(2)} mm, outer radius ${s.outerMm.toFixed(1)} mm<br>spindle ${s.rpmFirst.toFixed(0)} rpm → ${s.rpmLast.toFixed(0)} rpm<br>` : '') +
      (all.length ? `${all.length} bobbin${all.length > 1 ? 's' : ''}: winding time ${time.toFixed(1)} s (simulating takes about ${Math.ceil((time + 100) * 3 / 60)} min with homing)` : '');
    this.#$('msg').innerHTML = [...this.#seq.errors.map((e) => `<div class="err">${e}</div>`), ...this.#seq.warnings.map((w) => `<div class="warn">${w}</div>`)].join('');
  }

  // ------------------------------------------------------------ STEP exports
  #info() {
    if (!this.#seq.parts.length) return 'Fix the errors above to export.';
    const specs = this.#seq.bobbins.map((b) => b.spec), n = specs.length;
    const bolts = Object.entries(specs.reduce((t, s) => ({ ...t, [s.boltMm]: (t[s.boltMm] || 0) + 4 }), {})).map(([l, c]) => `${c}× M3×${l}`);
    return `STEP files in a zip, numbered from the motor end. Bobbins: ${this.#seq.parts.length} printed parts, ${bolts.join(', ')} socket head bolts and ${4 * n} M3 nuts; mount every groove facing the wire feed. ` +
      `Coils: ${n} solid winding${n > 1 ? 's' : ''} (outer shape only).`;
  }
  #drawExports() {
    for (const id of ['exportBobbins', 'exportCoils']) this.#$(id).disabled = !this.#seq.parts.length || this.#exporting;
    if (!this.#exporting) this.#$('exportInfo').textContent = this.#info();
  }
  async #export(name, parts) {
    const info = this.#$('exportInfo');
    this.#exporting = true; this.#drawExports(); info.textContent = 'Loading the CAD library…';
    let failed = '';
    try {
      const { zip } = await cadRun('zip', parts, (p) => { info.textContent = `Making STEP files… ${Math.round(p * 100)} %`; });
      download(name, zip);
    } catch (e) { failed = 'Export failed: ' + e.message; }
    this.#exporting = false; this.#drawExports();
    if (failed) info.textContent = failed;
  }
}
customElements.define('coil-bobbins', CoilBobbins);
