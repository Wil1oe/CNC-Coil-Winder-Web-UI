// One process for the whole live setup:
//   - unix socket for the patched QEMU pin bridge (authoritative machine model lives here)
//   - records a TIMELINE of machine states stamped with QEMU virtual time, so the run can go as fast as the host allows
//     and the viewer replays it at any speed (pause / scrub / slow motion)
//   - HTTP: static web/, POST /api/config, POST /api/reset, GET /api/timeline?from=N
//   node bridge/server.mjs [sock=pb.sock] [port=8731] [--exit-on-disconnect] [--load run.json] [--save run.json]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from './pinbridge.mjs';
import { DEFAULT_CONFIG, moveRail, EXTRUSION_MM } from '../web/model.js';
import { createRunner, discoverFirmwares } from './runner.mjs';
import { deriveFirmware } from '../web/fwconfig.js';

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--load', '--save'].includes(argv[i - 1])));
const simDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(simDir, 'runs'), { recursive: true });
const sock = pos[0] || path.join(simDir, 'runs', 'pb.sock'), port = +pos[1] || 8731, exitOnDisc = argv.includes('--exit-on-disconnect');
const loadFile = opt('--load'), saveFile = opt('--save') || path.join(simDir, 'runs', 'last.json'), host = opt('--host') || '0.0.0.0', token = process.env.COIL_TOKEN || '';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.glb': 'model/gltf-binary', '.json': 'application/json' };

const SAMPLE_NS = 2e6;                                   // one timeline sample per 2 ms of virtual time
const log = process.env.PB_LOG ? +process.env.PB_LOG : 0;
let cfg = DEFAULT_CONFIG, qemuConnected = false, events = 0, runId = 0, runWallStart = 0, done = false, failAt = null;
let TL = { t: [], x: [], a: [], p: [], o: [], d: [] };
let nextSample = 0, lastT = 0, lastFailCount = 0;
const presses = { near: 0, far: 0 }; let prevNear = false, prevFar = false;       // cumulative switch presses (homing progress)

let bridge;
function sample(t, m, force = false) {
  if (!force && t < nextSample) return;
  nextSample = t + SAMPLE_NS;
  let o = 0, d = 0;
  for (const [pin, lvl] of m.out) { d |= 1 << pin; o |= lvl << pin; }
  TL.t.push(t); TL.x.push(+m.carriageMm.toFixed(5)); TL.a.push(+m.spindleDeg.toFixed(3));
  TL.p.push((m.pressed.swNear ? 1 : 0) | (m.pressed.swFar ? 2 : 0)); TL.o.push(o >>> 0); TL.d.push(d >>> 0);
}
bridge = serve(sock, cfg, { onEvent: (t, pin, lvl, m) => {
  lastT = t; events++;
  if (m.pressed.swNear && !prevNear) presses.near++; if (m.pressed.swFar && !prevFar) presses.far++; prevNear = m.pressed.swNear; prevFar = m.pressed.swFar;
  if (m.failures.length > lastFailCount) { lastFailCount = m.failures.length; failAt = t; sample(t, m, true); runner?.crashed(); }
  sample(t, m);
  if (events <= log) console.log(`ev ${events} t=${(t / 1e6).toFixed(3)}ms pin=${pin} lvl=${lvl}`);
} });
const m = bridge.machine;

function newRun() { presses.near = presses.far = 0; prevNear = prevFar = false; m.reset(); TL = { t: [], x: [], a: [], p: [], o: [], d: [] }; nextSample = 0; lastT = 0; events = 0; done = false; failAt = null; lastFailCount = 0; runId++; runWallStart = Date.now(); }
const summary = () => ({ carriageMm: +m.carriageMm.toFixed(4), spindleTurns: +(m.spindleDeg / 360).toFixed(4), failures: m.failures, warnings: m.warnings, events, simSeconds: +(lastT / 1e9).toFixed(3), wallSeconds: +((Date.now() - runWallStart) / 1000).toFixed(1) });
function finish() {
  qemuConnected = false; done = true; sample(lastT, m, true);
  const r = summary(); console.log('QEMU disconnected. RESULT ' + JSON.stringify(r) + `  (sim ran at ${(r.simSeconds / Math.max(r.wallSeconds, 0.001)).toFixed(2)}x real time)`);
  if (saveFile) fs.writeFileSync(saveFile, JSON.stringify({ runId, TL, failAt, summary: r, failures: m.failures, warnings: m.warnings, cfg }));
  if (exitOnDisc) process.exit(m.crashed ? 2 : 0);
}
bridge.server.on('connection', (c) => { newRun(); qemuConnected = true; c.on('close', finish); });
runWallStart = Date.now();
if (loadFile) {                                         // replay a saved run without QEMU
  const j = JSON.parse(fs.readFileSync(loadFile, 'utf8')); TL = j.TL; failAt = j.failAt; done = true; runId = j.runId; cfg = j.cfg; m.setConfig(cfg);
  m.failures = j.failures; m.warnings = j.warnings; lastT = TL.t[TL.t.length - 1] || 0; events = j.summary.events; runWallStart = Date.now() - j.summary.wallSeconds * 1000;
}

const runner = createRunner({
  simDir, sock,
  onStart: (c) => { cfg = c; m.setConfig(cfg); },
  onReset: (h) => {                                      // put the machine model back at the saved home (the firmware is not involved)
    m.carriageMm = h.carriageMm; m.spindleDeg = h.spindleDeg; m._swKey = null; m._syncSwitches(); m.lastInputs = m.inputs(); sample(lastT, m, true);
  },
  getProgress: () => { const mech = cfg.mech; return { presses: { ...presses }, carriageMm: m.carriageMm, spindleDeg: m.spindleDeg, spindleTurns: Math.abs(m.spindleDeg) / 360, homeFrac: (mech.startMm - m.carriageMm) / Math.max(1, mech.startMm - mech.nearTripMm) }; },
});
const readBody = (req) => new Promise((res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => res(b)); });
const authed = (req, res) => { if (!token || req.headers['x-token'] === token) return true; res.writeHead(401).end('token required'); return false; };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/timeline') {
    const from = Math.max(0, +u.searchParams.get('from') || 0), clientRun = +u.searchParams.get('run') || 0;
    const f = clientRun === runId ? from : 0;           // a new run started: resend from the beginning
    const sl = (a) => a.slice(f);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      run: runId, from: f, n: TL.t.length, t: sl(TL.t), x: sl(TL.x), a: sl(TL.a), p: sl(TL.p), o: sl(TL.o), d: sl(TL.d),
      qemu: qemuConnected, done, failAt, failures: m.failures, warnings: m.warnings, events, simNs: lastT,
      wallMs: (done ? summary().wallSeconds * 1000 : Date.now() - runWallStart),
    })); return;
  }
  if (u.pathname === '/api/state') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ qemu: qemuConnected, run: runId })); return; }
  if (u.pathname === '/api/config' && req.method === 'POST') {
    if (runner.busy()) { res.writeHead(200).end('busy: config locked during a run'); return; }
    if (!authed(req, res)) return;
    try { cfg = JSON.parse(await readBody(req)); m.setConfig(cfg); res.writeHead(200).end('ok'); } catch (e) { res.writeHead(400).end(String(e)); } return;
  }
  const json = (code, o) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));
  if (u.pathname === '/api/firmwares') { json(200, discoverFirmwares(simDir).map(({ name, description }) => ({ name, description }))); return; }
  if (u.pathname === '/api/status') { json(200, { ...runner.status(), tokenRequired: !!token, sim: { ...summary(), failures: m.failures, warnings: m.warnings, failAt, simNs: lastT, spindleDeg: m.spindleDeg } }); return; }
  if ((u.pathname === '/api/run' || u.pathname === '/api/home' || u.pathname === '/api/reset-home') && req.method === 'POST') {
    if (!authed(req, res)) return;
    let c; try { c = JSON.parse(await readBody(req)); if (!c || !Array.isArray(c.wires) || !c.mech) throw 0; } catch { json(400, { ok: false, error: 'bad config JSON' }); return; }
    const r = await runner.command(u.pathname === '/api/home' ? 'home' : u.pathname === '/api/reset-home' ? 'reset' : 'run', c); json(r.ok ? 200 : r.status, r); return;
  }
  if (u.pathname === '/api/machine') {                    // what a coil designer needs to build structs for the current wiring
    const d = deriveFirmware(cfg);
    if (d.errors.length) { json(409, { ok: false, error: d.errors.join('; ') }); return; }
    json(200, { ok: true, timer_hz: d.defs.TIMER_HZ, mp_max: d.defs.MP_MAX, steps_per_rev: d.defs.FULL_STEPS_REV * d.defs.S_MICROSTEPS,
      carriage_steps_per_mm: d.defs.FULL_STEPS_REV * d.defs.C_MICROSTEPS * 1000 / d.defs.LEAD_UM, homed_steps: runner.status().homed?.cap ?? null }); return;
  }
  if ((u.pathname === '/api/wind' || u.pathname === '/api/move') && req.method === 'POST') {       // used by the coil designer's connector; runs on the current wiring
    if (!authed(req, res)) return;
    const mv = u.pathname === '/api/move';
    let b; try { b = JSON.parse(await readBody(req)); if (!(mv ? b?.move : b?.coil)) throw 0; } catch { json(400, { ok: false, error: mv ? 'expected {"move": {...}}' : 'expected {"coil": {...}}' }); return; }
    let use = cfg;
    const within = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
    if (b.railStartMm !== undefined || b.railLengthMm !== undefined) {   // the designer's rail: the switches move with it
      const start = b.railStartMm ?? cfg.mech.railStartMm, length = b.railLengthMm ?? cfg.mech.railLengthMm;
      if (!(within(start, 0, EXTRUSION_MM) && within(length, 100, EXTRUSION_MM) && start + length <= EXTRUSION_MM)) { json(400, { ok: false, error: `the rail must lie on the ${EXTRUSION_MM} mm extrusion` }); return; }
      use = { ...use, mech: { ...moveRail(use.mech, start), railLengthMm: length } };
    }
    if (b.reachMm !== undefined) {                        // the designer's carriage reach: put the far switch that far out
      if (!(typeof b.reachMm === 'number' && b.reachMm >= 50 && b.reachMm <= 400)) { json(400, { ok: false, error: 'reachMm must be 50 to 400' }); return; }
      use = { ...use, mech: { ...use.mech, spacingMm: Math.round((b.reachMm + (cfg.fw?.backoffMm ?? 3)) * 1000) / 1000 } };
    }
    let r; try { r = await runner.command(mv ? 'move' : 'wind', use, mv ? b.move : b.coil, !!b.continue); } catch (e) { r = { ok: false, status: 500, error: String(e.message || e) }; }
    json(r.ok ? 200 : r.status, r); return;
  }
  if (u.pathname === '/api/save-home' && req.method === 'POST') { if (!authed(req, res)) return; const r = runner.saveHome(); json(r.ok ? 200 : r.status, r); return; }
  if (u.pathname === '/api/stop' && req.method === 'POST') { if (!authed(req, res)) return; json(200, { ok: runner.stop() }); return; }
  if (u.pathname === '/api/reset' && req.method === 'POST') { if (runner.busy()) { res.writeHead(409).end('busy'); return; } newRun(); res.writeHead(200).end('ok'); return; }
  const p = path.normalize(path.join(root, decodeURIComponent(u.pathname.replace(/\/$/, '/index.html'))));
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
}).listen(port, host, () => console.log(`viewer: http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}/  (listening on ${host})   qemu pin bridge socket: ${sock}`));
