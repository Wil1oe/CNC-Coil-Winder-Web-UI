// The page: the tabs, and the wiring between the designers, the machine setup and the last tab. That last tab is the simulator when
// the server was started with --sim, and otherwise drawings of the spindle with the Start button for the real machine.
import './coil-bobbins.js';
import './coil-force.js';
import './coil-motor.js';
import './machine-setup.js';
import { api } from './api.js';
import { sCurveSteps } from '/sim/scurve.js';
import { buildSequence, MAX_BOBBINS } from './coil.js';

const $ = (id) => document.getElementById(id);
const bobbinsUi = document.querySelector('coil-bobbins'), forceUi = document.querySelector('coil-force'), motorUi = document.querySelector('coil-motor'), setupUi = document.querySelector('machine-setup');
const sim = !!(await api('/api/mode').catch(() => null))?.body?.sim;

// what the last tab shows follows the designer until something is exported to it
let live = null, loaded = null;                                 // loaded: {from: 'coil', settings} or {from: 'motor', design, total, done, size}
const shown = { settings: null, seq: null, get loaded() { return loaded; } };
let last;                                                       // {show(), busy(), clear(), active(on)}

let tab = 'coil', page = 'wind';
function showTab(next, nextPage = page) {
  tab = next; page = nextPage;
  const mode = tab === 'coil' ? (page === 'force' ? 'force' : '') : tab === 'last' ? (sim ? 'sim' : 'view') : tab;
  for (const m of ['force', 'motor', 'setup', 'sim', 'view']) document.body.classList.toggle(m, m === mode);
  forceUi.hidden = mode !== 'force'; motorUi.hidden = mode !== 'motor'; setupUi.hidden = mode !== 'setup'; if (viewUi) viewUi.hidden = mode !== 'view';
  for (const [id, on] of [['tabCoil', tab === 'coil'], ['tabMotor', tab === 'motor'], ['tabSetup', tab === 'setup'], ['tabLast', tab === 'last'], ['subWind', page === 'wind'], ['subForce', page === 'force']]) $(id).classList.toggle('sel', on);
  last?.active(tab === 'last');
}

let viewUi = null;
function use(settings, seq) { shown.settings = settings; shown.seq = seq; last.show(); }
/** The next shaft-load of a motor's coils. */
function loadBatch() {
  const m = loaded, build = (count) => {
    const s = { ...structuredClone(live.settings), bobbins: Array.from({ length: count }, () => ({ ...m.design })) };
    return [s, buildSequence(s.bobbins, s, bobbinsUi.machine, sCurveSteps)];
  };
  let count = Math.min(m.size || MAX_BOBBINS, m.total - m.done), built = build(count);
  while (count > 1 && built[1].errors.length) built = build(--count);      // as many as the shaft, the reach and the layer count allow
  m.size ||= count;
  use(...built);
}
/** The firmware's step constants changed: whatever was exported is rebuilt for them. */
function rebuild() {
  if (!loaded || last.busy()) return;
  if (loaded.from === 'motor') { if (loaded.done < loaded.total) loadBatch(); }
  else use(loaded.settings, buildSequence(loaded.settings.bobbins, loaded.settings, bobbinsUi.machine, sCurveSteps));
}
function exportTo(what) {
  showTab('last');
  if (!last.clear()) return false;                               // a run is still going
  loaded = what;
  return true;
}

if (sim) {
  const { createSimTab } = await import('./simtab.js');
  last = createSimTab({ shown, loadBatch, setupUi });
} else {
  await import('./spindle-view.js');
  viewUi = document.createElement('spindle-view'); viewUi.hidden = true; document.body.append(viewUi);
  last = { show() { viewUi.show(shown.settings, shown.seq, loaded?.from === 'motor' ? loaded : null); }, busy: () => false, clear: () => true, active() {} };
  viewUi.addEventListener('view-batch', (e) => { const m = loaded; m.done = Math.max(0, Math.min(m.total - 1, m.done + e.detail.step * m.size)); loadBatch(); });
  $('tabLast').textContent = 'View';
  bobbinsUi.exportLabel = motorUi.exportLabel = 'Export to machine ▶';
  bobbinsUi.exportWip = motorUi.exportWip = true;   // hardware is not connected yet
}

$('tabCoil').onclick = () => showTab('coil'); $('tabMotor').onclick = () => showTab('motor'); $('tabSetup').onclick = () => showTab('setup'); $('tabLast').onclick = () => showTab('last');
$('subWind').onclick = () => showTab('coil', 'wind'); $('subForce').onclick = () => showTab('coil', 'force');

let constants = '';
/** Exporting needs a complete setup: every pin wired once and every number in range. */
function gateExports() {
  const errors = setupUi.errors, why = errors.length
    ? `The setup is not complete. Go to the Setup tab and fix: ${errors.slice(0, 3).join('; ')}${errors.length > 3 ? `; and ${errors.length - 3} more` : ''}.` : '';
  bobbinsUi.exportBlock = motorUi.exportBlock = why;
}
function machineChanged() {
  gateExports();
  const m = setupUi.machine;
  if (sim) last.configure(setupUi.config);
  if (!m || JSON.stringify(m) === constants) return;
  constants = JSON.stringify(m); bobbinsUi.machine = m; rebuild();
}
function changed(e) {
  live = e;
  forceUi.design = motorUi.design = e.design;
  setupUi.settings = e.settings;
  if (!loaded) use(e.settings, e.sequence);
}
bobbinsUi.addEventListener('coil-change', (e) => changed(e.detail));
bobbinsUi.addEventListener('coil-simulate', (e) => { const what = { from: 'coil', settings: e.detail.settings }; if (exportTo(what)) use(e.detail.settings, e.detail.sequence); });
motorUi.addEventListener('motor-simulate', (e) => { if (exportTo({ from: 'motor', design: e.detail.design, total: e.detail.coils, done: 0, size: 0 })) loadBatch(); });
motorUi.addEventListener('motor-shape', (e) => bobbinsUi.patchDesign(e.detail));
setupUi.addEventListener('machine-change', machineChanged);
setupUi.addEventListener('machine-command', (e) => { if (sim) last.command(e.detail.kind); });

// the elements built themselves before these listeners were added
setupUi.sim = sim;
machineChanged();
changed({ settings: bobbinsUi.settings, sequence: bobbinsUi.sequence, design: bobbinsUi.design });
showTab('coil');
