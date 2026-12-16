// node tools_make_frame.mjs [motion.json]  -> binary UART frame on stdout (default motion settings, default wiring)
import fs from 'node:fs';
import { DEFAULT_CONFIG } from './web/model.js';
import { deriveFirmware } from './web/fwconfig.js';
import { buildMotion, buildFrame, buildHome, buildHomeFrame, DEFAULT_MOTION } from './web/scurve.js';
const motion = process.argv[2] ? JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) : DEFAULT_MOTION;
const cfgFw = {};
const d = deriveFirmware({ ...DEFAULT_CONFIG, motion });
const r = buildMotion(motion, d.defs); if (r.errors.length) { console.error(r.errors.join('\n')); process.exit(1); }
fs.writeSync(1, buildHomeFrame(buildHome({ homeSps: 3000, backoffMm: 3, maxHomeMm: 450, ...cfgFw }, d.defs)));   // HOME command, then RUN
fs.writeSync(1, buildFrame(r.carriage, r.spindle));
