// Session manager: builds the reference firmware with ESP-IDF, boots it on the patched QEMU and keeps it alive, then sends it
// commands over the UART (HOME, RUN). All child processes are started with argument arrays; the only client-influenced strings are
// validated integers (see web/fwconfig.js, web/scurve.js).
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { deriveFirmware, defsString, DEFAULT_FW } from '../web/fwconfig.js';
import { crc32, buildMotion, buildFrame, buildHome, buildHomeFrame, validateCoil, buildWindFrame, validateMove, buildMoveFrame } from '../web/scurve.js';

/** Firmware projects: sim/projects/<folder>/firmware.json  { name, description, dir (relative to the manifest, default ".") }.
 *  `dir` must contain a CMakeLists.txt (an ESP-IDF project for esp32c3). Names are the only thing the web UI can select. */
export function discoverFirmwares(simDir) {
  const root = path.join(simDir, 'projects'), out = [];
  let dirs = []; try { dirs = fs.readdirSync(root); } catch {}
  for (const d of dirs) {
    try {
      const mf = path.join(root, d, 'firmware.json'); if (!fs.existsSync(mf)) continue;
      const j = JSON.parse(fs.readFileSync(mf, 'utf8')), dir = path.resolve(root, d, j.dir || '.');
      if (!/^[A-Za-z0-9_.-]{1,40}$/.test(j.name || '') || !fs.existsSync(path.join(dir, 'CMakeLists.txt'))) continue;
      out.push({ name: j.name, description: String(j.description || ''), dir });
    } catch { /* bad manifest: skipped */ }
  }
  return out;
}

export function createRunner({ simDir, sock, onStart, getProgress, onEnd, onReset }) {
  const toolsDir = path.join(simDir, '..', 'tools'), projectsDir = path.join(simDir, 'projects');
  const buildName = /^[A-Za-z0-9_]{1,30}$/.test(process.env.COIL_BUILD_DIR || '') ? process.env.COIL_BUILD_DIR : 'build_idf';   // two servers must not share one
  const qemuBin = path.join(toolsDir, 'qemu-system-riscv32-pinbridge');
  // state: idle | building | running (booting or executing `cmd`) | ready (session alive, waiting for a command) | error | stopped
  const st = { state: 'idle', cmd: null, phase: '', buildPct: 0, startedAt: 0, cmdStartedAt: 0, endedAt: 0, uart: '', cmdUart: '', buildLog: [], result: null, error: null,
               defs: null, notes: [], timeoutS: 0, motion: null, homed: null, runMark: null, faulted: false };
  // A saved home: the measured travel plus where the carriage/spindle were. "Reset to home" restores it without running the homing sequence.
  const savedFile = path.join(simDir, 'runs', 'saved_home.json');
  let savedHome = null; try { savedHome = JSON.parse(fs.readFileSync(savedFile, 'utf8')); } catch {}
  let session = null, buildChild = null, token = 0, fwDir = '', buildDir = '';
  const tail = (s, n = 400000) => (s.length > n ? s.slice(s.length - n) : s);
  const busy = () => st.state === 'building' || st.state === 'running';

  function sh(script, args, cwd, onLine) {
    return new Promise((resolve) => {
      const env = { ...process.env, IDF_TOOLS_PATH: path.join(toolsDir, 'idf-tools'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' };
      const c = spawn('bash', ['-c', script, 'coil', ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      buildChild = c; let buf = '';
      const feed = (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); } };
      c.stdout.on('data', feed); c.stderr.on('data', feed); c.on('error', (e) => { onLine(String(e)); resolve(1); }); c.on('close', (code) => resolve(code ?? 1));
    });
  }

  function endSession(state, error) {
    const s = session; session = null;
    if (s) { clearTimeout(s.timer); s.uart?.destroy(); if (!s.q.killed) s.q.kill('SIGTERM'); }
    if (state) { st.state = state; st.error = error ?? st.error; st.phase = state; st.endedAt = Date.now(); st.cmd = null; st.homed = null; onEnd?.(st); }
  }

  /** Called when the firmware has finished the current command. */
  function commandDone() {
    const s = session; if (!s) return;
    clearTimeout(s.timer);
    st.cmd = null; st.state = 'ready'; st.phase = 'session ready'; st.endedAt = Date.now();
    if (st.faulted) { endSession('stopped'); st.state = 'stopped'; st.phase = 'stopped after failure'; return; }
    pump();
  }

  function pump() {
    const s = session; if (!s || st.state !== 'ready' || !s.queue.length) return;
    const c = s.queue.shift();
    if (c.kind === 'reset') {
      if (!savedHome) { st.error = 'no saved home'; st.result = 'FAIL'; s.queue.length = 0; commandDone(); return; }
      onReset?.(savedHome);                                                   // model: carriage and spindle back to the saved home
      st.homed = { steps: savedHome.steps, backoffSteps: savedHome.backoffSteps, cap: savedHome.cap, mm: savedHome.mm, restored: true };
      s.cap = savedHome.cap; s.fresh = true; s.pos = 0; st.error = null; commandDone(); return;
    }
    if (c.kind !== 'home' && c.kind !== 'reset' && s.cap != null && c.motionSteps > s.cap) {                // cap against the homed travel
      st.error = `carriage steps ${c.motionSteps} exceed the homed travel limit of ${s.cap}`; st.result = 'FAIL'; s.queue.length = 0; commandDone(); return;
    }
    st.cmd = c.kind; st.state = 'running'; st.cmdUart = ''; st.cmdStartedAt = Date.now(); st.runMark = null; st.error = null; st.endedAt = 0;
    if (c.kind !== 'home') st.result = null;
    st.phase = c.kind === 'home' ? 'homing' : c.kind === 'wind' ? 'winding' : c.kind === 'move' ? 'moving carriage' : 'running motion';
    s.cur = c; clearTimeout(s.timer); s.timer = setTimeout(() => { st.error = `command timed out after ${st.timeoutS}s`; st.result = 'FAIL'; endSession('error'); }, st.timeoutS * 1000);
    st.runMark = c.kind !== 'home' ? { ...(getProgress?.() || {}), totals: c.totals } : { ...(getProgress?.() || {}) };
    s.uart.write(c.frame);
  }

  // ---- firmware replies: binary frames "CWMR" | u32 len | fw_reply_t | u32 crc32 (see firmware/main/sim_uart.h); anything else is console text
  const F = { READY: 1, ACK: 2, NAK: 4, HOME_DONE: 8, RUN_DONE: 16, PASS: 32, FAULT: 64, LIMIT_NEAR: 128, LIMIT_FAR: 256, BAD_CRC: 512, BAD_LEN: 1024, BAD_RANGE: 2048, BAD_TIMER: 4096 };
  const flagNames = (f) => Object.entries(F).filter(([, v]) => f & v).map(([k]) => k).join('|') || '0';
  const REPLY_LEN = 22, MAGIC = Buffer.from('CWMR');
  const text = (buf) => { if (!buf.length) return; const t = buf.toString('latin1').replace(/\r/g, ''); st.uart = tail(st.uart + t); };
  function onData(b) {
    const s = session; if (!s) return;
    s.rx = s.rx ? Buffer.concat([s.rx, b]) : b;
    for (;;) {
      const i = s.rx.indexOf(MAGIC);
      if (i < 0) {                                                       // keep a partial magic at the tail
        let keep = 0; for (let k = 3; k >= 1; k--) if (s.rx.length >= k && s.rx.subarray(s.rx.length - k).equals(MAGIC.subarray(0, k))) { keep = k; break; }
        text(s.rx.subarray(0, s.rx.length - keep)); s.rx = s.rx.subarray(s.rx.length - keep); return;
      }
      if (i > 0) { text(s.rx.subarray(0, i)); s.rx = s.rx.subarray(i); }
      if (s.rx.length < 8) return;
      const len = s.rx.readUInt32LE(4);
      if (len !== REPLY_LEN) { text(s.rx.subarray(0, 4)); s.rx = s.rx.subarray(4); continue; }
      if (s.rx.length < 12 + len) return;
      const body = s.rx.subarray(8, 8 + len);
      if (crc32(body) !== s.rx.readUInt32LE(8 + len)) { text(s.rx.subarray(0, 4)); s.rx = s.rx.subarray(4); continue; }
      const r = { flags: body.readUInt16LE(0), spanSteps: body.readUInt32LE(2), cDone: body.readUInt32LE(6), sDone: body.readUInt32LE(10), cExpected: body.readUInt32LE(14), sExpected: body.readUInt32LE(18) };
      s.rx = s.rx.subarray(12 + len);
      st.uart = tail(st.uart + `[fw reply] ${flagNames(r.flags)}${r.flags & F.HOME_DONE ? ` span=${r.spanSteps}` : ''}${r.flags & F.RUN_DONE ? ` carriage ${r.cDone}/${r.cExpected} spindle ${r.sDone}/${r.sExpected}` : ''}\n`);
      onReply(r);
    }
  }
  function onReply(r) {
    const s = session; if (!s) return;
    st.lastReply = r;
    if (!s.booted) { if (r.flags & F.READY) { s.booted = true; clearTimeout(s.timer); st.state = 'ready'; st.cmd = null; pump(); } return; }
    const c = s.cur; if (st.state !== 'running' || !c) return;
    if (r.flags & F.NAK) {
      st.error = `firmware rejected the command (${flagNames(r.flags)})`; st.result = 'FAIL'; s.cur = null; s.queue.length = 0; commandDone(); return;
    }
    if (r.flags & F.FAULT) {
      st.faulted = true; st.result = 'FAIL'; st.cmd = null;
      st.error = `firmware fault (${flagNames(r.flags & (F.LIMIT_NEAR | F.LIMIT_FAR | F.FAULT))})`; if (c.kind !== 'home') st.runReply = r;
      setTimeout(() => commandDone(), 1200); return;
    }
    if (c.kind === 'home' && (r.flags & F.HOME_DONE)) {
      st.homed = { steps: r.spanSteps, backoffSteps: c.backoffSteps, cap: Math.max(0, r.spanSteps - c.backoffSteps), mm: r.spanSteps / c.cSpMm };
      s.cap = st.homed.cap; s.fresh = true; s.pos = 0; s.cur = null; commandDone(); return;
    }
    if (c.kind !== 'home' && (r.flags & F.RUN_DONE)) {
      st.runReply = r; s.cur = null;
      if (r.cExpected !== c.totals.c || r.sExpected !== c.totals.s) { st.faulted = true; st.result = 'FAIL'; st.error = `firmware received different step totals (carriage ${r.cExpected}/${c.totals.c}, spindle ${r.sExpected}/${c.totals.s})`; setTimeout(() => commandDone(), 1200); return; }
      if (r.flags & F.PASS) { st.result = 'PASS'; s.fresh = false; s.pos = c.endPos ? c.endPos(s.pos ?? 0) : null; commandDone(); }
      else { st.faulted = true; st.result = 'FAIL'; st.error = 'firmware reported failure'; setTimeout(() => commandDone(), 1200); }
    }
  }

  async function bootSession(cfg, d, sig, fw) {
    const my = ++token; fwDir = fw.dir; buildDir = path.join(fw.dir, buildName); st.firmware = fw.name;
    Object.assign(st, { state: 'building', cmd: null, phase: 'building firmware', buildPct: 0, startedAt: Date.now(), endedAt: 0, uart: '', cmdUart: '', buildLog: [], result: null, error: null,
                        defs: d.defs, notes: d.notes, timeoutS: d.timeoutS, homed: null, runMark: null, faulted: false });
    const code = await sh(
      'set -e; . "$1/export.sh" >/dev/null 2>&1; cd "$2"; idf.py -B "$4" "-DCOIL_DEFS=$3" build; cd "$4"; ' +
      'esptool.py --chip esp32c3 merge_bin --fill-flash-size 2MB -o flash.bin @flash_args',
      [path.join(toolsDir, 'esp-idf'), fwDir, defsString(d.defs), buildName], fwDir,
      (l) => { st.buildLog.push(l); if (st.buildLog.length > 300) st.buildLog.shift(); let m = /^\[\s*(\d+)%\]/.exec(l); if (m) st.buildPct = +m[1]; else if ((m = /^\[(\d+)\/(\d+)\]/.exec(l))) st.buildPct = Math.round((100 * m[1]) / m[2]); });
    buildChild = null;
    if (my !== token) return;
    if (code !== 0) { st.state = 'error'; st.error = 'firmware build failed (see build log)'; st.endedAt = Date.now(); onEnd?.(st); return; }
    st.buildPct = 100; st.state = 'running'; st.phase = 'booting firmware'; st.cmd = 'boot'; onStart?.(cfg);
    const uartSock = sock + '.uart';                      // one per server, so two servers do not share it try { fs.unlinkSync(uartSock); } catch {}
    const q = spawn(qemuBin, ['-L', path.join(toolsDir, 'qemu', 'qemu', 'share', 'qemu'), '-M', 'esp32c3', '-nographic', '-icount', 'shift=3,sleep=off',
      '-global', 'driver=timer.esp32c3.timg,property=wdt_disable,value=true', '-drive', `file=${path.join(buildDir, 'flash.bin')},if=mtd,format=raw`,
      '-chardev', `socket,id=ser0,path=${uartSock},server=on,wait=off`, '-serial', 'chardev:ser0', '-monitor', 'none'],
      { env: { ...process.env, ESP_PINBRIDGE: sock }, stdio: ['ignore', 'pipe', 'pipe'] });
    const s = session ? session : (session = { q, queue: [], sig, booted: false, cap: null, fresh: false, cur: null, uart: null, timer: null });
    Object.assign(s, { q, sig, booted: false, queue: s.queue, uart: null });
    let errTxt = '', tries = 0;
    q.stdout.resume(); q.stderr.on('data', (b) => { errTxt = tail(errTxt + b, 4000); });
    s.timer = setTimeout(() => { st.error = 'firmware did not boot'; endSession('error'); }, 60000);
    const connect = () => {
      if (session !== s || q.exitCode !== null) return;
      const u = net.connect(uartSock); s.uart = u; u.on('data', onData);
      u.on('error', () => { u.destroy(); if (!s.booted && ++tries < 100) setTimeout(connect, 200); });
    };
    setTimeout(connect, 200);
    q.on('close', () => {
      if (session !== s) return;                                         // replaced or ended deliberately
      const wasKilled = s.killed; session = null; clearTimeout(s.timer); s.uart?.destroy();
      if (!wasKilled) { st.state = 'error'; st.error = st.error || 'QEMU exited unexpectedly' + (errTxt ? ': ' + errTxt.trim().split('\n').pop() : ''); st.phase = 'error'; st.endedAt = Date.now(); st.cmd = null; onEnd?.(st); }
    });
  }

  const homeSigOf = (cfg, d) => JSON.stringify([cfg.wires, cfg.pulls, { ...cfg.mech, startMm: 0 }, d.defs.C_MICROSTEPS, d.defs.FULL_STEPS_REV, d.defs.LEAD_UM, d.defs.PIN_NEAR, d.defs.PIN_FAR, d.defs.NEAR_ACTIVE_LEVEL, d.defs.FAR_ACTIVE_LEVEL]);
  const sigOf = (cfg, d, fw) => fw.name + fw.dir + defsString(d.defs) + JSON.stringify([cfg.wires, cfg.pulls, cfg.mech]);

  /** kind: 'home' | 'run' | 'reset' | 'wind' (coil struct in `coil`). Starts (or restarts) the session when needed, then queues the command(s). */
  /** cont: continue the current session without homing (the next bobbin of a sequence). 'move' always continues. */
  async function command(kind, cfg, coil, cont = false) {
    if (busy()) return { ok: false, status: 409, error: 'a build or command is already in progress' };
    const fw = discoverFirmwares(simDir).find((f) => f.name === (cfg.firmware || 'reference'));
    if (!fw) return { ok: false, status: 400, error: 'unknown firmware ' + JSON.stringify(cfg.firmware) };
    const d = deriveFirmware(cfg);
    if (d.errors.length) return { ok: false, status: 400, error: d.errors.join('; '), errors: d.errors };
    if (Buffer.byteLength(sock) >= 107) return { ok: false, status: 500, error: 'socket path too long for QEMU' };
    for (const f of [qemuBin, path.join(toolsDir, 'esp-idf', 'export.sh')]) if (!fs.existsSync(f)) return { ok: false, status: 500, error: 'missing ' + f };
    const home = buildHome({ ...DEFAULT_FW, ...(cfg.fw || {}) }, d.defs), cmds = [];   // a config no page has posted has no fw block
    const hsig = homeSigOf(cfg, d);
    if (kind === 'reset') {
      if (!savedHome) return { ok: false, status: 400, error: 'no saved home: press Home, then Save home' };
      if (savedHome.sig !== hsig) return { ok: false, status: 400, error: 'the saved home was measured with a different wiring/mechanics setup: home again and save it' };
    }
    let motion = null;
    if (kind === 'run') {
      const mo = buildMotion(cfg.motion, d.defs);
      if (mo.errors.length) return { ok: false, status: 400, error: mo.errors.join('; '), errors: mo.errors };
      motion = mo;
    }
    let wind = null, move = null;
    if (kind === 'wind') {
      const bad = validateCoil(coil, d.defs.MP_MAX);
      if (bad) return { ok: false, status: 400, error: bad };
      const travel = Math.round(coil.turns_per_layer * coil.wire_diameter_um * coil.carriage_steps_per_mm / 1000);
      const spindle = coil.turns_per_layer * coil.steps_per_rev * coil.layer_count;
      const seconds = coil.turns_per_layer * coil.layer_count * 2 * Math.PI * (coil.radius_um + coil.wire_diameter_um * coil.layer_count / 2) / coil.velocity_um_s;
      wind = { frame: Buffer.from(buildWindFrame(coil)), totals: { c: travel * coil.layer_count, s: spindle }, motionSteps: coil.start_offset_steps + travel, seconds,
        endPos: (p) => p + coil.start_offset_steps + (coil.layer_count % 2 ? travel : 0) };
    }
    if (kind === 'move') {
      const bad = validateMove(coil, d.defs.MP_MAX);
      if (bad) return { ok: false, status: 400, error: bad };
      const steps = coil.accel.length + coil.cruise_steps + coil.decel.length, delta = coil.dir ? steps : -steps;
      move = { frame: Buffer.from(buildMoveFrame(coil)), totals: { c: steps, s: 0 }, endPos: (p) => p + delta, delta };
      cont = true;
    }
    if (cont) {                                                        // the carriage position must be known: same live session
      if (!session || st.state !== 'ready' || st.faulted || session.sig !== sigOf(cfg, d, fw) || session.pos == null) return { ok: false, status: 409, error: 'the sequence was interrupted: start it again from the first bobbin' };
      const far = session.pos + (move ? Math.max(0, move.delta) : wind.motionSteps);
      if (far > session.cap || (move && session.pos + move.delta < 0)) return { ok: false, status: 400, error: `the carriage would leave the homed travel (${far} of ${session.cap} steps)` };
    }
    const sig = sigOf(cfg, d, fw);
    const reuse = session && session.sig === sig && st.state === 'ready' && !st.faulted;
    if (st.homed && reuse && kind === 'run') {                           // known cap: reject early
      const cap = st.homed.cap;
      if (motion.stats.carriage.steps > cap) return { ok: false, status: 400, error: `carriage steps ${motion.stats.carriage.steps} exceed the homed travel limit of ${cap}` };
    }
    const homeCmd = { kind: 'home', frame: Buffer.from(buildHomeFrame(home)), cSpMm: home.cSpMm, backoffSteps: home.backoffSteps };
    if (kind === 'reset') cmds.push({ kind: 'reset' });
    else cmds.push(homeCmd);                                             // a run always starts from a fresh home (the carriage position is then known)
    if (kind === 'run') {
      const needHome = !(reuse && session.fresh);
      if (!needHome) cmds.pop();
      cmds.push({ kind: 'run', frame: Buffer.from(buildFrame(motion.carriage, motion.spindle)), totals: { c: motion.stats.carriage.steps, s: motion.stats.spindle.steps }, motionSteps: motion.stats.carriage.steps });
      st.motion = { ...motion.stats, cSpMm: motion.cSpMm, sSpRev: motion.sSpRev };
    }
    if (kind === 'wind') {
      if (cont || (reuse && session.fresh)) cmds.pop();
      cmds.push({ kind: 'wind', ...wind, motionSteps: (cont ? session.pos : 0) + wind.motionSteps });
      st.motion = { cSpMm: coil.carriage_steps_per_mm, sSpRev: coil.steps_per_rev };
    }
    if (kind === 'move') {
      cmds.pop();
      cmds.push({ kind: 'move', ...move });
      st.motion = { cSpMm: d.defs.FULL_STEPS_REV * d.defs.C_MICROSTEPS * 1000 / d.defs.LEAD_UM, sSpRev: 0 };
    }
    st.timeoutS = kind === 'wind' ? Math.min(7200, Math.max(d.timeoutS, Math.ceil(wind.seconds * 8) + 120)) : d.timeoutS;   // simulation is slower than real time
    if (reuse) { session.homeSig = hsig; session.queue.push(...cmds); pump(); return { ok: true, reused: true, defs: d.defs, notes: d.notes }; }
    if (session) { session.killed = true; endSession(); }
    session = { q: { killed: true, kill() {} }, queue: cmds, sig, homeSig: hsig, booted: false, cap: null, fresh: false, cur: null, uart: null, timer: null, killed: false };
    bootSession(cfg, d, sig, fw);
    return { ok: true, defs: d.defs, notes: d.notes };
  }

  /** The machine model flagged a crash: fail the command and end the session shortly after (the firmware would keep driving). */
  function crashed() {
    if (st.state !== 'running' || !session || st.faulted) return;
    st.faulted = true; st.result = 'FAIL'; st.cmd = null; st.phase = 'crash detected';
    setTimeout(() => commandDone(), 1500);
  }
  /** Save the current home (only right after homing or a reset, when the carriage is known to be on the near switch). */
  function saveHome() {
    if (st.state !== 'ready' || !session || !session.fresh || !st.homed) return { ok: false, status: 409, error: 'home first: the carriage must be at home (press Home) before saving' };
    const p = getProgress?.() || {};
    savedHome = { steps: st.homed.steps, backoffSteps: st.homed.backoffSteps, cap: st.homed.cap, mm: st.homed.mm, carriageMm: p.carriageMm, spindleDeg: p.spindleDeg, sig: session.homeSig, savedAt: Date.now() };
    try { fs.writeFileSync(savedFile, JSON.stringify(savedHome)); } catch {}
    return { ok: true, saved: savedHome };
  }
  function stop() {
    if (st.state === 'building') { token++; buildChild?.kill('SIGTERM'); session = null; st.state = 'stopped'; st.phase = 'stopped'; st.endedAt = Date.now(); onEnd?.(st); return true; }
    if (!session) return false;
    session.killed = true; endSession('stopped'); st.phase = 'session ended'; return true;
  }

  function status() {
    const p = getProgress?.() || {}; let overall = 0, phase = st.phase;
    if (st.state === 'building') overall = 0.1 * st.buildPct / 100;
    else if (st.state === 'running') {
      if (st.cmd === 'boot') { overall = 0.1; phase = 'booting firmware'; }
      else if (st.cmd === 'home') {
        const mk = st.runMark || {}, pr = p.presses || { near: 0, far: 0 }, m0 = mk.presses || { near: 0, far: 0 };
        const n = pr.near - m0.near, f = pr.far - m0.far, stg = f > 0 ? 2 : n > 0 ? 1 : 0;
        overall = 0.15 + stg * 0.28; phase = ['homing: seeking near switch', 'homing: measuring travel to far switch', 'homing: returning to near switch'][stg];
      } else if (st.cmd === 'wind') {
        const mk = st.runMark || { spindleDeg: p.spindleDeg, totals: {} }, T = mk.totals || {};
        const sf = T.s ? Math.min(1, Math.abs(p.spindleDeg - mk.spindleDeg) / 360 * st.motion.sSpRev / T.s) : 0;
        overall = 0.1 + 0.88 * sf; phase = `winding: ${Math.round(sf * 100)}%`;
      } else if (st.cmd === 'move') {
        const mk = st.runMark || { carriageMm: p.carriageMm, totals: {} }, T = mk.totals || {};
        const cf = T.c ? Math.min(1, Math.abs(p.carriageMm - mk.carriageMm) * st.motion.cSpMm / T.c) : 1;
        overall = 0.1 + 0.88 * cf; phase = `moving to the next bobbin: ${Math.round(cf * 100)}%`;
      } else if (st.cmd === 'run') {
        const mk = st.runMark || { carriageMm: p.carriageMm, spindleDeg: p.spindleDeg, totals: {} }, T = mk.totals || {};
        const cf = T.c ? Math.min(1, Math.abs(p.carriageMm - mk.carriageMm) * st.motion.cSpMm / T.c) : 1;
        const sf = T.s ? Math.min(1, Math.abs(p.spindleDeg - mk.spindleDeg) / 360 * st.motion.sSpRev / T.s) : 1;
        overall = 0.1 + 0.88 * Math.max(cf, sf); phase = `running motion: carriage ${Math.round(cf * 100)}%, spindle ${Math.round(sf * 100)}%`;
      }
    } else if (st.state === 'ready') overall = 1;
    const now = Date.now(), since = st.cmdStartedAt || st.startedAt;
    return { ...st, buildLog: st.buildLog.slice(-60), phase, progress: overall, elapsedMs: (st.state === 'running' ? now - since : (st.endedAt || now) - since), queued: session ? session.queue.length : 0, atHome: !!(session && session.fresh && st.state === 'ready'),
      savedHome: savedHome ? { steps: savedHome.steps, cap: savedHome.cap, mm: savedHome.mm, carriageMm: savedHome.carriageMm, savedAt: savedHome.savedAt } : null };
  }
  return { command, stop, crashed, saveHome, status, busy };
}
