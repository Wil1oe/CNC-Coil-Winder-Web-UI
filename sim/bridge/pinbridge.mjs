// Host side of the patched QEMU pin bridge (see tools/patches/esp_pinbridge.patch).
//   node bridge/pinbridge.mjs <socket-path> [config.json]
// QEMU sends batches: "E <ns> <pin> <level>" lines (no reply) then "S"; the reply to S is "I <hex>" = input level of GPIO 0..21.
// Prints a JSON summary when QEMU disconnects.  Exported helper `serve()` is used by the tests.
import net from 'node:net';
import fs from 'node:fs';
import { Machine, DEFAULT_CONFIG } from '../web/model.js';

export function serve(sockPath, cfg = DEFAULT_CONFIG, { onEvent } = {}) {
  const machine = new Machine(cfg);
  try { fs.unlinkSync(sockPath); } catch {}
  const mask = () => { let m = 0; for (let g = 0; g < 22; g++) m |= machine.gpioInput(g) << g; return (m >>> 0).toString(16); };
  const server = net.createServer((c) => {
    let buf = '';
    c.on('error', () => {});                                   // QEMU killed mid-write: 'close' still fires
    c.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const [tag, t, pin, lvl] = line.split(' ');
        if (tag === 'E') { machine.gpioOut(+t, +pin, +lvl); onEvent?.(+t, +pin, +lvl, machine); }
        else if (tag === 'S') c.write(`I ${mask()}\n`);          // end of a batch: reply with the current input levels
      }
    });
  });
  server.listen(sockPath);
  return { machine, server, close: () => { server.close(); try { fs.unlinkSync(sockPath); } catch {} } };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [sock, cfgFile] = process.argv.slice(2);
  const cfg = cfgFile ? JSON.parse(fs.readFileSync(cfgFile, 'utf8')) : DEFAULT_CONFIG;
  const { machine, server } = serve(sock, cfg);
  server.on('connection', (c) => c.on('close', () => {
    console.log(JSON.stringify({ carriageMm: machine.carriageMm, spindleTurns: machine.spindleDeg / 360, failures: machine.failures, warnings: machine.warnings }));
    process.exit(machine.crashed ? 2 : 0);
  }));
  console.error('pinbridge listening on', sock);
}
