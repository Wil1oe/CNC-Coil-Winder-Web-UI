// Turns the page's wiring + settings into the firmware's build-time defines. Used by the page (preview) and by the server,
// which re-derives everything itself and never trusts defines sent by a client.
import { Machine } from './model.js';

export const DEFAULT_FW = {
  homeSps: 3000, backoffMm: 3, maxHomeMm: 450,
  timerHz: 1000000, mpMax: 2048,                   // GPTimer resolution the profiles are generated for, and the struct array capacity
  cDirHighIsAway: true, sDirHighIsPlus: true,      // what the FIRMWARE assumes DIR=1 means (may differ from the physical toggles)
  timeoutS: 900,
};
// key -> [define name, min, max, integer?]
const NUM = {
  timerHz: ['TIMER_HZ', 100000, 40000000, true], mpMax: ['MP_MAX', 16, 8192, true],
};
const ROLES = [['drvC', 'STEP', 'PIN_C_STEP'], ['drvC', 'DIR', 'PIN_C_DIR'], ['drvC', 'ENN', 'PIN_C_EN'],
               ['drvS', 'STEP', 'PIN_S_STEP'], ['drvS', 'DIR', 'PIN_S_DIR'], ['drvS', 'ENN', 'PIN_S_EN']];

/** (the s-curve motion itself is not a build define: it is sent over UART, see scurve.js)
 * -> { defs: {NAME: int}, errors: [], notes: [], timeoutS } ; defs is empty-safe only when errors is empty. */
export function deriveFirmware(cfg) {
  const errors = [], notes = [], defs = {};
  const fw = { ...DEFAULT_FW, ...(cfg.fw || {}) };
  const gpiosOf = (m, term) => { const i = m.netInfo.get(m.net(term)); return i && !i.gnd && !i.vcc ? [...new Set(i.gpios)] : []; };
  const rest = new Machine(cfg);                              // both switches released
  const used = new Map();
  for (const [d, sig, def] of ROLES) {
    const g = gpiosOf(rest, `${d}.${sig}`), name = `${d === 'drvC' ? 'carriage' : 'spindle'} driver ${sig === 'ENN' ? 'EN' : sig}`;
    if (g.length !== 1) { errors.push(`${name} must be wired to exactly one ESP GPIO (found ${g.length ? 'GPIO' + g.join('+GPIO') : 'none'})`); continue; }
    if (used.has(g[0])) errors.push(`GPIO${g[0]} is used for both ${used.get(g[0])} and ${name}`); else used.set(g[0], name);
    defs[def] = g[0];
  }
  for (const [d, key] of [['drvC', 'C'], ['drvS', 'S']]) {
    for (const ms of ['MS1', 'MS2']) if (gpiosOf(rest, `${d}.${ms}`).length) errors.push(`${d === 'drvC' ? 'carriage' : 'spindle'} ${ms} is wired to a GPIO: the firmware has fixed microstepping, so strap it to GND/3V3`);
    defs[`${key}_MICROSTEPS`] = rest.microsteps(d);
  }
  // switches: which GPIO, and at which level it reads when pressed
  const sw = [['swNear', 'NEAR', 'PIN_NEAR'], ['swFar', 'FAR', 'PIN_FAR']];
  for (const [s, K, pinDef] of sw) {
    const cand = new Set();
    for (const pr of [false, true]) {
      const m = new Machine(cfg); m.pressed = { swNear: false, swFar: false, [s]: pr }; m._build();
      for (const t of ['COM', 'NO', 'NC']) for (const g of gpiosOf(m, `${s}.${t}`)) cand.add(g);
    }
    if (cand.size !== 1) { errors.push(`${s === 'swNear' ? 'near' : 'far'} limit switch must reach exactly one ESP GPIO (found ${cand.size ? 'GPIO' + [...cand].join('+GPIO') : 'none'})`); continue; }
    const g = [...cand][0];
    if (used.has(g)) errors.push(`GPIO${g} is used for both ${used.get(g)} and the ${K.toLowerCase()} limit switch`); else used.set(g, K + ' switch');
    const lv = (pr) => { const m = new Machine(cfg); m.pressed = { swNear: false, swFar: false, [s]: pr }; m._build(); return m.gpioInput(g); };
    const rel = lv(false), prs = lv(true);
    if (rel === prs) { errors.push(`${K.toLowerCase()} limit switch pressed/released both read ${prs} on GPIO${g}: check COM/NO/NC wiring and the input pull`); continue; }
    const pull = (cfg.pulls || {})[g] ?? 'none';
    defs[pinDef] = g; defs[`${K}_ACTIVE_LEVEL`] = prs; defs[`${K}_PULL`] = pull === 'up' ? 1 : pull === 'down' ? 2 : 0;
    notes.push(`${K.toLowerCase()} switch: GPIO${g}, reads ${prs} when pressed, pull ${pull}`);
  }
  const mech = cfg.mech || {};
  const spr = 360 / mech.stepAngleDeg;
  if (!(spr >= 4 && spr <= 4000) || Math.abs(spr - Math.round(spr)) > 1e-6) errors.push('step angle must give a whole number of full steps per revolution');
  else defs.FULL_STEPS_REV = Math.round(spr);
  const lead = Math.round(mech.leadMm * 1000);
  if (!(lead >= 100 && lead <= 100000)) errors.push('lead screw lead out of range'); else defs.LEAD_UM = lead;
  if (mech.spindleRatio !== 1) notes.push('spindle ratio is not 1: the firmware assumes 1:1');
  for (const [k, [name, lo, hi, int]] of Object.entries(NUM)) {
    const v = Number(fw[k]);
    if (!Number.isFinite(v) || v < lo || v > hi || (int && !Number.isInteger(v))) errors.push(`${k} must be ${int ? 'an integer ' : ''}between ${lo} and ${hi}`); else defs[name] = v;
  }
  defs.C_DIR_HIGH_IS_AWAY = fw.cDirHighIsAway ? 1 : 0; defs.S_DIR_HIGH_IS_PLUS = fw.sDirHighIsPlus ? 1 : 0;
  for (const [k, lo, hi] of [['homeSps', 10, 100000], ['backoffMm', 0, 100], ['maxHomeMm', 1, 2000]]) { const v = Number(fw[k]); if (!Number.isFinite(v) || v < lo || v > hi) errors.push(`${k} must be between ${lo} and ${hi}`); }
  const timeoutS = Math.min(7200, Math.max(10, Math.round(Number(fw.timeoutS) || 900)));
  return { defs, errors, notes, timeoutS };
}
/** "A=1;B=2" for -DCOIL_DEFS (all values are validated integers). */
export const defsString = (defs) => Object.entries(defs).map(([k, v]) => { if (!/^[A-Z0-9_]+$/.test(k) || !Number.isInteger(v)) throw new Error('bad define'); return `${k}=${v}`; }).join(';');
