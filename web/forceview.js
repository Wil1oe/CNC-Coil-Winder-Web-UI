// The "Force" tab: inputs, a side cut-away with field lines and the other piece (draggable), and force vs distance.
import { DEFAULT_FORCE, FLANGE_MM, solve, forceCurve, minDistance, inductance, field } from './force.js';
import { perimeterMm } from './coil.js';

const $ = (id) => document.getElementById(id);
export function createForceView(getBobbin) {
  const p = { ...DEFAULT_FORCE, ...JSON.parse(localStorage.coilForce || '{}') };
  const NUM = ['volts', 'ampLimit', 'ambientC', 'coreRadiusMm', 'coreLengthMm', 'mur', 'bsat', 'boreMm', 'pieceRadiusMm', 'pieceLengthMm', 'plateRadiusMm', 'plateThickMm', 'br', 'polarity'];
  const view = $('section2d'), graph = $('graph');
  let active = false, curve = [], scale = null, dragging = null, timer = 0;
  for (const k of [...NUM, 'target', 'core']) {
    const e = $('f_' + k); e.value = p[k] ?? '';
    e.oninput = () => { p[k] = k === 'target' || k === 'core' ? e.value : e.value === '' ? (k === 'coreLengthMm' ? null : NaN) : +e.value; update(); };
  }
  function update() { clearTimeout(timer); timer = setTimeout(refresh, 80); }
  function valid() {
    const need = ['volts', 'ampLimit', 'ambientC', 'boreMm'], pos = ['volts', 'ampLimit', 'boreMm'];
    if (p.core === 'iron') pos.push('coreRadiusMm', 'mur', 'bsat');
    if (p.target === 'plunger') pos.push('pieceRadiusMm', 'pieceLengthMm', 'mur', 'bsat');
    if (p.target === 'magnet') pos.push('pieceRadiusMm', 'pieceLengthMm', 'br');
    if (p.target === 'plate') pos.push('plateRadiusMm', 'plateThickMm', 'bsat');
    return need.every((k) => Number.isFinite(p[k])) && pos.every((k) => p[k] > 0) && (p.coreLengthMm === null || p.coreLengthMm > 0) && (p.core !== 'iron' || p.coreRadiusMm <= p.boreMm);
  }
  function refresh() {
    if (!active) return;
    localStorage.coilForce = JSON.stringify(p);
    for (const l of document.querySelectorAll('[data-for]')) l.hidden = !l.dataset.for.split(' ').includes(l.closest('#f_coreBox') ? p.core : p.target);
    const d = getBobbin();
    if (!valid() || !d || !solve(d, p, 0)) { $('fresult').innerHTML = '<div class="err">Check the inputs (all must be above 0, and the core must fit the bore).</div>'; curve = []; clear(); return; }
    p.distanceMm = Math.max(minDistance(d, p), Math.min(25, p.distanceMm));
    curve = p.target === 'none' ? [] : forceCurve(d, p);
    draw();
  }
  function clear() { for (const c of [view, graph]) c.getContext('2d').clearRect(0, 0, c.width, c.height); }
  const fit = (c) => { const r = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; c.width = w * r; c.height = h * r; const g = c.getContext('2d'); g.setTransform(r, 0, 0, r, 0, 0); return [g, w, h]; };

  function draw() {
    const d = getBobbin(), s = solve(d, p, p.distanceMm, true), el = s.el;
    drawSection(d, s); drawGraph();
    const L = inductance(el, p), F = s.force, centreB = Math.hypot(...field(s.loops, 0, 0).slice(0, 2));
    const word = Math.abs(F) < 1e-6 ? '' : F < 0 ? 'pulls toward the coil' : 'pushes away';
    const warn = [...s.notes];
    if (el.density > 8) warn.push(`current density ${el.density.toFixed(0)} A/mm²: only for short pulses`);
    if (el.tempC > 130) warn.push('the estimated temperature is above common enamel ratings');
    if (d.shape === 'polygon') warn.push(`polygon treated as a circle of the same perimeter (radius ${(perimeterMm(d) / 2 / Math.PI).toFixed(1)} mm)`);
    $('fresult').innerHTML =
      (p.target === 'none' ? '' : `<h2>Force at ${p.distanceMm.toFixed(1)} mm</h2><div style="font-size:26px">${fmt(Math.abs(F))}N</div><div>${word}${Math.abs(F) > 0.001 ? ` · holds about ${fmt(Math.abs(F) / 9.81 * 1000)}g` : ''}</div>`) +
      `<h2>Electrical</h2>${el.turns} turns, ${el.lengthM.toFixed(2)} m<br>resistance ${fmt(el.R)}Ω<br>current ${fmt(el.I)}A at ${el.V.toFixed(2)} V${el.limited ? ' (current limit)' : ''}<br>power ${fmt(el.P)}W · ${fmt(el.turns * el.I)}ampere-turns<br>` +
      `current density ${el.density.toFixed(1)} A/mm²<br>temperature ${el.tempC > 200 ? 'over 200 °C: it would burn out' : 'about ' + el.tempC.toFixed(0) + ' °C'} if left on<br>inductance ${fmt(L)}H · time constant ${fmt(L / el.R)}s<br>field at centre ${fmt(centreB)}T` +
      warn.map((w) => `<div class="warn">${w}</div>`).join('') + '<div class="hint">Rough estimate (axisymmetric, linear iron with a saturation cap, no leakage or eddy effects). Expect tens of percent error where iron is involved.</div>';
  }
  const fmt = (v) => { const a = Math.abs(v); if (a === 0) return '0 '; for (const [m, s] of [[1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n']]) if (a >= m || m === 1e-9) return `${(v / m).toPrecision(3)} ${s}`; };

  /** Side cut through the axis: x = along the axis, y = radius (mirrored). */
  function drawSection(d, s) {
    const [g, w, h] = fit(view), el = s.el, face = el.faceZ;
    const x0 = -face - 14, x1 = face + Math.max(30, p.target === 'plunger' || p.target === 'magnet' ? p.pieceLengthMm + 14 : 18);
    const k = Math.min(w / (x1 - x0), h / (2 * Math.max(el.outer * 1.8, p.target === 'plate' ? p.plateRadiusMm * 1.15 : 0, 18)));
    const ox = (w - (x1 - x0) * k) / 2 - x0 * k, X = (z) => ox + z * k, Y = (r) => h / 2 - r * k;
    scale = { k, ox };
    g.fillStyle = '#0f141a'; g.fillRect(0, 0, w, h);
    // field lines: contours of psi = r*A_phi on a grid (marching squares)
    const step = 7, nx = Math.ceil(w / step) + 1, ny = Math.ceil(h / 2 / step) + 1, psi = [];
    for (let j = 0; j < ny; j++) { const row = []; for (let i = 0; i < nx; i++) row.push(field(s.loops, Math.max(1e-6, j * step / k / 1000), (i * step - ox) / k / 1000)[2]); psi.push(row); }
    const all = psi.flat().map(Math.abs).sort((a, b) => a - b), top = all[Math.floor(all.length * 0.985)] || 1;
    g.save(); g.beginPath();                                          // behind an iron plate the image solution is not physical: clip
    g.rect(0, 0, p.target === 'plate' ? X(el.faceZ + p.distanceMm) : w, h); g.clip();
    g.strokeStyle = '#4ea1ff99'; g.lineWidth = 1; g.beginPath();
    for (let n = 1; n <= 14; n++) for (const sign of [1, -1]) {
      const level = sign * top * (n / 14) ** 1.6;
      for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
        const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], v = c.map(([a, b]) => psi[b][a] - level), cut = [];
        for (let e = 0; e < 4; e++) { const f = (e + 1) % 4; if ((v[e] < 0) !== (v[f] < 0)) { const t = v[e] / (v[e] - v[f]); cut.push([(c[e][0] + (c[f][0] - c[e][0]) * t) * step, (c[e][1] + (c[f][1] - c[e][1]) * t) * step]); } }
        for (let q = 0; q + 1 < cut.length; q += 2) for (const m of [1, -1]) { g.moveTo(cut[q][0], h / 2 - m * cut[q][1]); g.lineTo(cut[q + 1][0], h / 2 - m * cut[q + 1][1]); }
      }
    }
    g.stroke(); g.restore();
    const rect = (z0, z1, r0, r1, fill, stroke) => { g.fillStyle = fill; g.fillRect(X(z0), Y(r1), (z1 - z0) * k, (r1 - r0) * k); if (stroke) { g.strokeStyle = stroke; g.strokeRect(X(z0), Y(r1), (z1 - z0) * k, (r1 - r0) * k); } };
    const both = (z0, z1, r0, r1, fill, stroke) => { rect(z0, z1, r0, r1, fill, stroke); rect(z0, z1, -r1, -r0, fill, stroke); };
    const half = el.width / 2;
    both(-face, face, p.boreMm, el.surface, '#6c7a89');                                                   // bobbin core
    for (const z of [-face, half]) both(z, z + FLANGE_MM, el.surface, el.outer + 1, '#aeb9c6');             // flanges
    both(-half, half, el.surface, el.outer, '#b8732f55');
    const stepT = Math.max(1, Math.ceil(el.tpl / 60)), stepL = Math.max(1, Math.ceil(el.layers / 20)), rw = Math.max(1, el.wire / 2 * k);
    for (let l = 0; l < el.layers; l += stepL) for (let i = 0; i < el.tpl; i += stepT) for (const m of [1, -1]) {
      const x = X(-half + el.wire * (i + 0.5)), y = Y(m * (el.surface + el.wire * (l + 0.5)));
      g.fillStyle = '#d9822b'; g.beginPath(); g.arc(x, y, rw, 0, 7); g.fill();
      if (rw > 3) { g.strokeStyle = '#111'; g.beginPath(); if (m > 0) { g.arc(x, y, 1, 0, 7); } else { g.moveTo(x - rw / 2, y - rw / 2); g.lineTo(x + rw / 2, y + rw / 2); g.moveTo(x + rw / 2, y - rw / 2); g.lineTo(x - rw / 2, y + rw / 2); } g.stroke(); }
    }
    if (p.core === 'iron') { const L = p.coreLengthMm || 2 * face; rect(-L / 2, L / 2, -p.coreRadiusMm, p.coreRadiusMm, '#8a8f98', '#dfe3e8'); }
    const z = face + p.distanceMm;
    if (p.target === 'plunger') rect(z, z + p.pieceLengthMm, -p.pieceRadiusMm, p.pieceRadiusMm, '#9aa3ad', '#fff');
    if (p.target === 'magnet') {
      const mid = z + p.pieceLengthMm / 2, nLeft = p.polarity < 0;                                       // +1: magnetised along +z (north on the far end)
      rect(z, mid, -p.pieceRadiusMm, p.pieceRadiusMm, nLeft ? '#c0392b' : '#2f6fbf', '#fff'); rect(mid, z + p.pieceLengthMm, -p.pieceRadiusMm, p.pieceRadiusMm, nLeft ? '#2f6fbf' : '#c0392b', '#fff');
      g.fillStyle = '#fff'; g.font = '13px system-ui'; g.textAlign = 'center'; g.fillText(nLeft ? 'N' : 'S', X((z + mid) / 2), Y(0) + 4); g.fillText(nLeft ? 'S' : 'N', X((mid + z + p.pieceLengthMm) / 2), Y(0) + 4);
    }
    if (p.target === 'plate') rect(z, z + p.plateThickMm, -p.plateRadiusMm, p.plateRadiusMm, '#9aa3ad', '#fff');
    if (p.target !== 'none' && Math.abs(s.force) > 1e-6) {                                                // force arrow on the piece
      const len = 28 + 60 * Math.min(1, Math.abs(s.force) / Math.max(...curve.map((c) => Math.abs(c.f)), 1e-9)), dir = Math.sign(s.force);
      const ax = X(z + (p.target === 'plate' ? p.plateThickMm : p.pieceLengthMm) / 2), ay = Y(p.target === 'plate' ? p.plateRadiusMm * 0.6 : p.pieceRadiusMm) - 16;
      g.strokeStyle = g.fillStyle = '#56d364'; g.lineWidth = 4; g.beginPath(); g.moveTo(ax - dir * len / 2, ay); g.lineTo(ax + dir * len / 2, ay); g.stroke();
      g.beginPath(); g.moveTo(ax + dir * (len / 2 + 10), ay); g.lineTo(ax + dir * (len / 2 - 4), ay - 8); g.lineTo(ax + dir * (len / 2 - 4), ay + 8); g.fill(); g.lineWidth = 1;
    }
    g.fillStyle = '#8d99a8'; g.font = '12px system-ui'; g.textAlign = 'left';
    g.fillText('cut through the axis · ⊙ current out of the page, ⊗ in' + (p.target === 'none' ? '' : ' · drag the piece'), 10, h - 10);
  }
  function drawGraph() {
    const [g, w, h] = fit(graph); g.fillStyle = '#0f141a'; g.fillRect(0, 0, w, h); g.font = '11px system-ui';
    const d = getBobbin();
    const field1 = p.target === 'none';
    const s = solve(d, p, 0, true), data = field1 ? Array.from({ length: 80 }, (_, i) => { const z = -40 + i * 80 / 79; return { d: z, f: field(s.loops, 0, z / 1000)[1] * 1000 }; }) : curve;
    const lo = data[0].d, hi = data.at(-1).d, max = Math.max(...data.map((c) => Math.abs(c.f)), 1e-9) * 1.1, L = 52, B = 26, T = 18;
    const X = (v) => L + (v - lo) / (hi - lo) * (w - L - 10), Y = (v) => h - B - v / max * (h - B - T);
    g.strokeStyle = '#2c343f'; g.fillStyle = '#8d99a8';
    for (let i = 0; i <= 4; i++) { const v = max * i / 4; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - 10, Y(v)); g.stroke(); g.textAlign = 'right'; g.fillText(v >= 10 ? v.toFixed(0) : v.toPrecision(2), L - 6, Y(v) + 4); }
    for (let i = 0; i <= 5; i++) { const v = lo + (hi - lo) * i / 5; g.textAlign = 'center'; g.fillText(v.toFixed(0), X(v), h - 10); }
    g.textAlign = 'left'; g.fillText(field1 ? 'field on the axis (mT) vs position from mid-coil (mm)' : 'force size (N) vs distance from the bobbin end face (mm); negative = inside', L, 12);
    g.strokeStyle = '#4ea1ff'; g.lineWidth = 2; g.beginPath(); data.forEach((c, i) => (i ? g.lineTo(X(c.d), Y(Math.abs(c.f))) : g.moveTo(X(c.d), Y(Math.abs(c.f))))); g.stroke(); g.lineWidth = 1;
    if (!field1) {
      const f = Math.abs(solve(d, p, p.distanceMm).force);
      g.strokeStyle = '#f0a030'; g.beginPath(); g.moveTo(X(p.distanceMm), T); g.lineTo(X(p.distanceMm), h - B); g.stroke(); g.fillStyle = '#f0a030'; g.beginPath(); g.arc(X(p.distanceMm), Y(f), 4, 0, 7); g.fill();
    }
    graph.dataset.lo = lo; graph.dataset.hi = hi;
  }

  // drag the piece in the cut-away, or click / drag on the graph
  function move(mm) { const d = getBobbin(); p.distanceMm = Math.round(Math.max(minDistance(d, p), Math.min(25, mm)) * 10) / 10; localStorage.coilForce = JSON.stringify(p); draw(); }
  view.onpointerdown = (e) => { if (!curve.length) return; dragging = { x: e.offsetX, d: p.distanceMm }; view.setPointerCapture(e.pointerId); };
  view.onpointermove = (e) => { if (dragging) move(dragging.d + (e.offsetX - dragging.x) / scale.k); };
  view.onpointerup = () => { dragging = null; };
  const fromGraph = (e) => { const lo = +graph.dataset.lo, hi = +graph.dataset.hi; move(lo + (e.offsetX - 52) / (graph.clientWidth - 62) * (hi - lo)); };
  graph.onpointerdown = (e) => { if (curve.length) { fromGraph(e); graph.setPointerCapture(e.pointerId); graph.onpointermove = fromGraph; } };
  graph.onpointerup = () => { graph.onpointermove = null; };
  addEventListener('resize', update);
  return { show(on) { active = on; if (on) refresh(); }, update };
}
