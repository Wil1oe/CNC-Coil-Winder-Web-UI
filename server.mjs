// Coil winder app: the coil and motor designer, the machine setup and, with --sim, the firmware simulator. One server, one port.
//   node server.mjs [port=8750] [--sim] [--load run.json]
// Without --sim the last tab shows the coils on the spindle (the hardware link is not there yet).
// HOST (default 0.0.0.0) sets where it listens; COIL_TOKEN, if set, is required to build, run or stop.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const sim = argv.includes('--sim'), loadFile = argv.includes('--load') ? argv[argv.indexOf('--load') + 1] : null;
const port = +argv.find((a, i) => /^\d+$/.test(a) && argv[i - 1] !== '--load') || 8750, host = process.env.HOST || '0.0.0.0';

let simulator = null;
if (sim) {
  const { createSimulator } = await import('./sim/bridge/sim.mjs');
  const runs = path.join(here, 'sim', 'runs');
  simulator = createSimulator({ sock: path.join(runs, `pb-${port}.sock`), token: process.env.COIL_TOKEN || '', saveFile: path.join(runs, 'last.json'), loadFile });
  const quit = () => { simulator.stop(); setTimeout(() => process.exit(0), 300); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
}

const VENDOR = { '/vendor/replicad/': 'replicad/dist', '/vendor/opencascade/': 'replicad-opencascadejs/dist' };      // the CAD kernel
if (!fs.existsSync(path.join(here, 'node_modules', 'replicad'))) console.warn('CAD library missing: run `npm install` here, or the 3D bobbins and STEP export will not work');
const types = { '.wasm': 'application/wasm', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary', '.json': 'application/json' };

function serveFile(res, root, rel) {
  const p = path.join(root, path.normalize('/' + rel));
  if (!p.startsWith(root + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/mode') { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ sim })); return; }
  if (u.pathname.startsWith('/api/')) {
    if (!simulator) { res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'the simulator is off: start the server with --sim' })); return; }
    try { await simulator.handle(req, res, u); }
    catch (e) { if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: String(e.message || e) })); }
    return;
  }
  let rel; try { rel = decodeURIComponent(u.pathname); } catch { res.writeHead(400).end(); return; }
  const lib = Object.keys(VENDOR).find((p) => rel.startsWith(p));
  if (lib) serveFile(res, path.join(here, 'node_modules', VENDOR[lib]), rel.slice(lib.length));
  else if (rel.startsWith('/sim/')) serveFile(res, path.join(here, 'sim', 'web'), rel.slice(5));      // machine model, s-curve, three.js, GLB
  else serveFile(res, path.join(here, 'web'), rel === '/' ? 'index.html' : rel);
}).listen(port, host, () => console.log(`coil winder: http://127.0.0.1:${port}/  (listening on ${host}, simulator ${sim ? 'on' : 'off: add --sim to turn it on'})`));
