// Decodes the binary reply frames the firmware sent in the host harness (build_host/reply.bin) and checks them.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { crc32 } from './web/scurve.js';
export const F = { READY: 1, ACK: 2, NAK: 4, HOME_DONE: 8, RUN_DONE: 16, PASS: 32, FAULT: 64, LIMIT_NEAR: 128, LIMIT_FAR: 256, BAD_CRC: 512, BAD_LEN: 1024, BAD_RANGE: 2048, BAD_TIMER: 4096 };
export function parseReplies(buf) {
  const out = []; let i = 0;
  while (i + 12 <= buf.length) {
    if (buf.toString('latin1', i, i + 4) !== 'CWMR') { i++; continue; }
    const len = buf.readUInt32LE(i + 4); if (len !== 22 || i + 12 + len > buf.length) { i++; continue; }
    const body = buf.subarray(i + 8, i + 8 + len);
    if (crc32(body) !== buf.readUInt32LE(i + 8 + len)) { i++; continue; }
    out.push({ flags: body.readUInt16LE(0), spanSteps: body.readUInt32LE(2), cDone: body.readUInt32LE(6), sDone: body.readUInt32LE(10), cExpected: body.readUInt32LE(14), sExpected: body.readUInt32LE(18) });
    i += 12 + len;
  }
  return out;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const r = parseReplies(fs.readFileSync(new URL('./firmware/build_host/reply.bin', import.meta.url)));
  console.log(r.map((x) => x.flags.toString(2).padStart(13, '0') + ` span=${x.spanSteps} c=${x.cDone}/${x.cExpected} s=${x.sDone}/${x.sExpected}`).join('\n'));
  const home = r.find((x) => x.flags & F.HOME_DONE), run = r.find((x) => x.flags & F.RUN_DONE);
  assert.ok(r[0].flags & F.READY, 'boot READY');
  assert.ok(home && home.flags & F.READY && Math.abs(home.spanSteps - 108640) < 20, 'HOME_DONE with span near 135.8 mm');
  assert.ok(run && (run.flags & F.PASS) && !(run.flags & F.FAULT), 'RUN_DONE|PASS');
  assert.equal(run.cDone, 40000); assert.equal(run.cExpected, 40000); assert.equal(run.sDone, 16000); assert.equal(run.sExpected, 16000);
  console.log('reply frames OK');
}
