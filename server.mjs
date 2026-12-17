// Coil designer web server and connector to the coil-winder simulator.
//   node server.mjs [port=8750]
// By default it starts its own private simulator (localhost only) from SIM_DIR (default ../sim); set SIM_URL to use a running one.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = +process.argv[2] || 8750, host = process.env.HOST || '0.0.0.0';
const simDir = path.resolve(process.env.SIM_DIR || path.join(here, '..', 'sim'));
const simPort = +process.env.SIM_PORT || port + 1;
const simUrl = process.env.SIM_URL || `http://127.0.0.1:${simPort}`;
if (!fs.existsSync(path.join(simDir, 'web', 'scurve.js'))) { console.error('simulator not found: set SIM_DIR (looked in ' + simDir + ')'); process.exit(1); }

let child = null;
if (!process.env.SIM_URL) {
  child = spawn(process.execPath, [path.join(simDir, 'bridge', 'server.mjs'), path.join(simDir, 'runs', `designer-${simPort}.sock`), String(simPort), '--host', '127.0.0.1'], { stdio: 'inherit', env: { ...process.env, COIL_BUILD_DIR: 'build_designer' } });
  child.on('exit', (code) => { console.error(`simulator exited (${code}); is port ${simPort} in use?`); process.exit(1); });
  const quit = () => { child.removeAllListeners('exit'); fetch(simUrl + '/api/stop', { method: 'POST' }).catch(() => {}).finally(() => { child.kill(); process.exit(0); }); };
  process.on('SIGINT', quit); process.on('SIGTERM', quit);
}

// only these simulator endpoints are reachable through the designer
const PROXY = { '/api/status': 'GET', '/api/timeline': 'GET', '/api/machine': 'GET', '/api/wind': 'POST', '/api/move': 'POST', '/api/stop': 'POST' };
const VENDOR = { '/vendor/replicad/': 'replicad/dist', '/vendor/opencascade/': 'replicad-opencascadejs/dist' };      // the CAD kernel
if (!fs.existsSync(path.join(here, 'node_modules', 'replicad'))) console.warn('CAD library missing: run `npm install` here, or the 3D bobbins and STEP export will not work');
const types = { '.wasm': 'application/wasm', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.glb': 'model/gltf-binary' };
const MAX_BODY = 2e6;

function serveFile(res, root, rel) {
  const p = path.join(root, path.normalize('/' + rel));
  if (!p.startsWith(root + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (PROXY[u.pathname]) {
    if (req.method !== PROXY[u.pathname]) { res.writeHead(405).end(); return; }
    const chunks = []; let size = 0;
    req.on('data', (d) => { size += d.length; if (size > MAX_BODY) req.destroy(); else chunks.push(d); });
    req.on('end', async () => {
      try {
        const headers = req.headers['x-token'] ? { 'x-token': req.headers['x-token'] } : {};
        const r = await fetch(simUrl + u.pathname + u.search, { method: req.method, headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'text/plain' }).end(Buffer.from(await r.arrayBuffer()));
      } catch { res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'simulator not reachable at ' + simUrl })); }
    });
    return;
  }
  let rel; try { rel = decodeURIComponent(u.pathname); } catch { res.writeHead(400).end(); return; }
  const lib = Object.keys(VENDOR).find((p) => rel.startsWith(p));
  if (lib) serveFile(res, path.join(here, 'node_modules', VENDOR[lib]), rel.slice(lib.length));
  else if (rel.startsWith('/sim/')) serveFile(res, path.join(simDir, 'web'), rel.slice(5));      // the simulator's model, three.js, scurve.js
  else serveFile(res, path.join(here, 'web'), rel === '/' ? 'index.html' : rel);
}).listen(port, host, () => console.log(`coil designer: http://127.0.0.1:${port}/  (listening on ${host}); simulator ${simUrl}`));
