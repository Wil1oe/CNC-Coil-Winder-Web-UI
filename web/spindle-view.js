// <spindle-view>: the bobbins and coils on the spindle, drawn from the side and from above with their sizes. Shown when the app runs
// without the simulator. The Start button will drive the real machine once it is connected.
//
// Methods: show(settings, sequence, batch)  batch: null, or {done, size, total} for a motor's coils wound a shaft-load at a time.
// Events:  'view-batch' {step: 1|-1}.
import { outline, END, MIN_SPACER_MM, homeFromCouplerMm } from './coil.js';
import { buildWindFrame, buildMoveFrame } from '/sim/scurve.js';
import { sequenceHeader } from './coil.js';
import { download } from './cad.js';
import { BASE_CSS, v } from './theme.js';
import { verifyMovements } from './verify.js';

/** How the bobbins sit on the rod: groove toward the wire feed, as in the simulator's model (eyelet 44 mm up, 27 mm in front). */
const MOUNT = Math.atan2(27, 44);

const CSS = `
  :host{display:grid;grid-template-columns:minmax(0,1fr) 380px;gap:14px;align-items:start}
  .col{display:flex;flex-direction:column;gap:14px;min-width:0}
  svg.draw{display:block;height:auto}
  .rod{fill:${v('metal')}} .block{fill:${v('line')};stroke:${v('muted')};stroke-width:.4}
  .coil{fill:${v('copper')};stroke:${v('text')};stroke-width:.3} .end{fill:${v('core')};stroke:${v('text')};stroke-width:.3} .spacer{fill:${v('btn')};stroke:${v('text')};stroke-width:.3}
  .axis{stroke:${v('text')};stroke-width:.25;stroke-dasharray:6 1.5 1 1.5;fill:none} .mark{stroke:${v('err')};stroke-width:.35;stroke-dasharray:1.5 1.5}
  .dim{stroke:${v('accent')};stroke-width:.3;fill:none} .ext{stroke:${v('accent')};stroke-width:.15;fill:none} .arrow{fill:${v('accent')}}
  text{fill:${v('text')};font-size:4px} text.d{fill:${v('accent')};text-anchor:middle} text.n{fill:${v('on-copper')};text-anchor:middle;font-weight:700;font-size:5px}
  table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums} th,td{text-align:right;padding:4px 8px;border-bottom:1px solid ${v('line')}} th{color:${v('muted')};font-weight:500}
  #start{width:100%;padding:14px;font-weight:700;font-size:16px;background:${v('go')};color:${v('go-text')};border:0;margin:0}
  .batch{display:flex;gap:6px;align-items:center;justify-content:space-between;margin:8px 0}
  pre{background:${v('inset')};border:1px solid ${v('line')};padding:8px;border-radius:${v('radius')};max-height:260px;overflow:auto;font-size:11px;white-space:pre-wrap;margin:6px 0 0}
  @media(max-width:1100px){:host{grid-template-columns:minmax(0,1fr)}}
`;

const HTML = `
  <div class="col">
    <section><h2>Side view</h2><div id="side"></div></section>
    <section><h2>Top view</h2><div id="top"></div></section>
    <section><h2>Sizes (mm)</h2><table id="table"></table></section>
  </div>
  <div class="col">
    <section><h2>Machine</h2>
      <div id="loaded"></div><div class="batch" id="batch"><button id="prev">◀ Previous batch</button><span id="which"></span><button id="nextb">Next batch ▶</button></div>
      <p><button id="verify">Verify movements</button> <progress id="vprog" max="1" value="0" hidden></progress></p><div id="vres"></div>
      <p><button id="start">▶ Start</button></p><div id="note" class="hint">The hardware is not connected yet.</div>
    </section>
    <section><h2>Structs the firmware receives, in order</h2>
      <button id="dljson">JSON</button><button id="dlh">C header</button><button id="dlbin">UART frame</button>
      <pre id="struct"></pre>
    </section>
  </div>
`;

const NS = 'http://www.w3.org/2000/svg';
const add = (parent, tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, x] of Object.entries(attrs)) e.setAttribute(k, x); if (text !== undefined) e.textContent = text; parent.appendChild(e); return e; };
const mm = (x) => (Math.round(x * 10) / 10).toString();
const short = (a) => `[${a.length}] ${a.slice(0, 6).join(', ')}${a.length > 6 ? ', …, ' + a.slice(-2).join(', ') : ''}`;
export const describeStructs = (steps) => steps.map((st) => `// ${st.type === 'wind' ? `coil ${st.index + 1}: coil_profile_t` : `move to bobbin ${st.index + 1}: carriage_profile_t`}\n` +
  Object.entries(st.coil || st.move).map(([k, x]) => `${k.padEnd(22)} ${Array.isArray(x) ? short(x) : x}`).join('\n')).join('\n\n');

/** A dimension between x1 and x2 at height y, with extension lines from `from`. */
function dimension(g, x1, x2, y, from, label) {
  for (const x of [x1, x2]) add(g, 'path', { class: 'ext', d: `M${x},${from}V${y + Math.sign(y - from) * 1.5}` });
  add(g, 'path', { class: 'dim', d: `M${x1},${y}H${x2}` });
  for (const [x, d] of [[x1, 1], [x2, -1]]) add(g, 'path', { class: 'arrow', d: `M${x},${y}l${d * 2},-.8v1.6z` });
  add(g, 'text', { class: 'd', x: (x1 + x2) / 2, y: y - 1.2 }, label);
}

class SpindleView extends HTMLElement {
  #root; #settings = null; #seq = null;
  /** The connected machine, when there is one: { homed: boolean, capSteps, home(): Promise<{capSteps}> }. None is connected yet. */
  hardware = null;
  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    this.#root.innerHTML = `<style>${BASE_CSS}${CSS}</style>${HTML}`;
    const $ = (id) => this.#root.getElementById(id);
    $('start').onclick = () => { $('note').textContent = 'Nothing was started: the hardware is not connected yet.'; $('note').className = 'warn'; };
    $('verify').onclick = () => this.#verify();
    for (const [id, step] of [['prev', -1], ['nextb', 1]]) $(id).onclick = () => this.dispatchEvent(new CustomEvent('view-batch', { bubbles: true, composed: true, detail: { step } }));
    $('dljson').onclick = () => download('coils.json', JSON.stringify({ settings: this.#settings, steps: this.#seq.steps }, null, 1));
    $('dlh').onclick = () => download('coil_design.h', sequenceHeader(this.#seq.steps));
    $('dlbin').onclick = () => download('coil_frames.bin', new Blob(this.#seq.steps.map((s) => s.type === 'wind' ? buildWindFrame(s.coil) : buildMoveFrame(s.move))));
  }

  show(settings, seq, batch = null) {
    this.#settings = settings; this.#seq = seq;
    const $ = (id) => this.#root.getElementById(id), n = seq.bobbins.length, ok = !!seq.steps.length;
    $('loaded').innerHTML = (batch ? `Motor coils: ${batch.total} needed. This batch: ${n > 1 ? `coils ${batch.done + 1} to ${batch.done + n}` : `coil ${batch.done + 1}`}.` : `${n} bobbin${n > 1 ? 's' : ''} on the spindle.`) +
      seq.errors.map((e) => `<div class="err">${e}</div>`).join('');
    $('batch').hidden = !(batch && batch.total > batch.size);
    if (batch) { $('which').textContent = `batch ${Math.floor(batch.done / batch.size) + 1} of ${Math.ceil(batch.total / batch.size)}`; $('prev').disabled = batch.done <= 0; $('nextb').disabled = batch.done + batch.size >= batch.total; }
    $('note').textContent = 'The hardware is not connected yet.'; $('note').className = 'hint';
    for (const id of ['start', 'verify', 'dljson', 'dlh', 'dlbin']) $(id).disabled = !ok;
    $('vres').textContent = ''; $('vprog').hidden = true;
    $('struct').textContent = describeStructs(seq.steps);
    this.#draw($('side'), false); this.#draw($('top'), true); this.#table($('table'));
  }

  /** Runs the planned movements against the machine's home and says whether they will work. Homes the hardware first if it has not homed. */
  async #verify() {
    const $ = (id) => this.#root.getElementById(id), res = $('vres'), bar = $('vprog'), btn = $('verify');
    btn.disabled = true; bar.hidden = false; bar.value = 0; res.className = 'hint'; res.textContent = '';
    try {
      const spmm = this.#seq.steps.find((s) => s.coil).coil.carriage_steps_per_mm, hw = this.hardware;
      let cap, from;
      if (hw) {
        if (!hw.homed) { res.textContent = 'Homing the hardware…'; await hw.home(); }
        cap = hw.capSteps; from = 'the hardware’s home';
      } else { cap = Math.round(this.#settings.reachMm * spmm); from = `the configured travel (${mm(this.#settings.reachMm)} mm): no hardware is connected to home`; }
      const r = await verifyMovements(this.#seq.steps, this.#seq.bobbins, { capSteps: cap, progress: (f, text) => { bar.value = f; res.textContent = text; } });
      res.className = r.ok ? 'ok' : 'err';
      res.innerHTML = (r.ok ? `<b>✓ These movements will work</b> (about ${Math.round(r.seconds)} s of winding)<div class="hint">${r.notes.join(' ')} Checked against ${from}.</div>`
        : `<b>✗ These movements will not work</b>${r.issues.map((i) => `<div>${i}</div>`).join('')}<div class="hint">Checked against ${from}.</div>`);
    } catch (e) { res.className = 'err'; res.textContent = 'Could not verify: ' + e.message; }
    finally { btn.disabled = false; }
  }

  /** Extents of bobbin i's finished coil as mounted: [lowest, highest] along the view's up direction. */
  #extent(i, top) {
    const b = this.#seq.bobbins[i], d = this.#settings.bobbins[i], cos = Math.cos(MOUNT), sin = Math.sin(MOUNT);
    // model axes: y is up, z points at the viewer; seen from above, z runs down the page
    const all = outline(d, b.coil.layer_count * b.coil.wire_diameter_um / 1000, 360).map(([u, w]) => (top ? -(u * sin + w * cos) : u * cos - w * sin));
    return [Math.min(...all), Math.max(...all)];
  }

  #draw(host, top) {
    host.replaceChildren();
    const s = this.#settings, bobbins = this.#seq.bobbins.filter((b) => b.spec);
    if (!bobbins.length || bobbins.length !== this.#seq.bobbins.length) { host.textContent = 'Fix the errors shown to draw the spindle.'; return; }
    const coupler = -homeFromCouplerMm(s.railStartMm), collar = coupler + s.rodLengthMm, R = Math.max(...bobbins.map((b) => b.spec.outer), 14);
    const x0 = coupler - 22, x1 = collar + 42, y0 = -R - 17, y1 = R + (top ? 8 : 32);
    const g = add(host, 'svg', { class: 'draw', viewBox: `${x0} ${y0} ${x1 - x0} ${y1 - y0}` });
    const r = s.rodMm / 2;
    add(g, 'rect', { class: 'rod', x: coupler - 6, y: -r, width: s.rodLengthMm + 14, height: 2 * r });
    { const b0 = bobbins[0], w = b0.startMm - END - coupler, sr = b0.spec.outer;
      if (w >= MIN_SPACER_MM) add(g, 'rect', { class: 'spacer', x: coupler, y: -sr, width: w, height: 2 * sr }); }   // from the coupler to the first bobbin
    add(g, 'rect', { class: 'block', x: coupler - 18, y: -10, width: 18, height: 20, rx: 2 });
    add(g, 'rect', { class: 'block', x: collar, y: -7, width: 6, height: 14, rx: 1 });
    add(g, 'rect', { class: 'block', x: collar + 8, y: -13, width: 16, height: 26, rx: 2 });
    add(g, 'text', { x: coupler - 18, y: -11.5 }, 'motor coupler'); add(g, 'text', { x: collar + 8, y: -14.5 }, 'end bearing');
    bobbins.forEach((b, i) => {
      const x = b.startMm, L = b.spec.lengthMm, o = b.spec.outer, [lo, hi] = this.#extent(i, top);
      for (const ex of [x - END, x + L]) add(g, 'rect', { class: 'end', x: ex, y: -o, width: END, height: 2 * o });
      add(g, 'rect', { class: 'coil', x, y: -hi, width: b.stats.travelMm, height: hi - lo });
      add(g, 'text', { class: 'n', x: x + b.stats.travelMm / 2, y: 1.8 }, String(i + 1));
      add(g, 'text', { class: 'd', x: x + L / 2, y: -o - 2 }, top ? `${mm(hi - lo)} across` : `${mm(hi - lo)} high`);
      const next = bobbins[i + 1];
      if (next) {
        const sr = Math.min(o, next.spec.outer), sx = x + L + END, w = next.startMm - END - sx;
        add(g, 'rect', { class: 'spacer', x: sx, y: -sr, width: w, height: 2 * sr });
      }
    });
    add(g, 'path', { class: 'axis', d: `M${coupler - 20},0H${collar + 26}` });
    for (const [x, label] of [[0, 'home'], [s.reachMm, 'carriage reach']]) {
      add(g, 'line', { class: 'mark', x1: x, x2: x, y1: y0 + 6, y2: R + 4 }); add(g, 'text', { class: 'd', x, y: y0 + 4.5 }, label);
    }
    if (top) return;
    bobbins.forEach((b, i) => {
      dimension(g, b.startMm, b.startMm + b.stats.travelMm, R + 9, b.spec.outer, mm(b.stats.travelMm));
      const next = bobbins[i + 1];
      if (next) dimension(g, b.startMm + b.spec.lengthMm + END, next.startMm - END, R + 9, b.spec.outer, mm(s.spacerMm));
    });
    if (bobbins[0].startMm - END - coupler >= MIN_SPACER_MM) dimension(g, coupler, bobbins[0].startMm - END, R + 9, bobbins[0].spec.outer, `${mm(bobbins[0].startMm - END - coupler)} spacer`);
    dimension(g, 0, bobbins[0].startMm, R + 17, 6, `${mm(bobbins[0].startMm)} start`);
    dimension(g, coupler, collar, R + 27, 8, `${mm(s.rodLengthMm)} clear rod, Ø${mm(s.rodMm)}`);
  }

  #table(t) {
    const rows = this.#seq.bobbins.map((b, i) => {
      if (!b.spec) return '';
      const d = this.#settings.bobbins[i], [lo, hi] = this.#extent(i, false), [a, c] = this.#extent(i, true);
      return `<tr><td>${i + 1}</td><td>${mm(b.startMm)}</td><td>${mm(b.stats.travelMm)}</td><td>${mm(hi - lo)}</td><td>${mm(c - a)}</td><td>${mm(2 * b.spec.outer)}</td><td>${d.awg}</td><td>${b.stats.totalTurns}</td></tr>`;
    }).join('');
    t.innerHTML = `<tr><th>bobbin</th><th>start from home</th><th>winding width</th><th>coil height</th><th>coil across</th><th>clamp Ø</th><th>AWG</th><th>turns</th></tr>${rows}`;
  }
}
customElements.define('spindle-view', SpindleView);
