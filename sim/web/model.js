// Firmware-independent machine model (no DOM): used by the browser viewer and Node tests.
// Input : gpioOut(t_ns, gpio, level) events = what the ESP32-C3 firmware drives on its pins.
// Output: positions, switch states, and gpio input levels to feed back into the firmware.

// ESP32-C3-DevKitM-1 header order (J1 left, J3 right), duplicate GND/3V3/5V pins collapsed. Verify against your board.
export const ESP_LEFT  = ['3V3', 'GPIO2', 'GPIO3', 'EN', 'GPIO0', 'GPIO1', 'GPIO10', '5V', 'GND'];
export const ESP_RIGHT = ['GPIO21', 'GPIO20', 'GPIO9', 'GPIO8', 'GPIO7', 'GPIO6', 'GPIO5', 'GPIO4', 'GPIO18', 'GPIO19', 'GND2'];
export const ESP_NOTE = { GPIO21: 'IO21 TX', GPIO20: 'IO20 RX', GPIO9: 'IO9 boot', GPIO8: 'IO8 strap', GPIO18: 'IO18 USB', GPIO19: 'IO19 USB', GND2: 'GND', EN: 'EN/RST' };
export const DRIVER_PINS = ['MS1', 'MS2', 'ENN', 'STEP', 'DIR'];
export const SWITCH_PINS = ['COM', 'NO', 'NC'];
export const gpioNum = (t) => { const m = /^esp\.GPIO(\d+)$/.exec(t); return m ? +m[1] : null; };

/** The linear rail in the GLB: 250 mm long, its motor end 73.1 mm from the motor end of the 2020 extrusion. The carriage block covers
 *  carriage_group X + 73.1 .. X + 113 (model units, mm). */
export const RAIL_START_MM = 73.1, RAIL_LENGTH_MM = 250, BLOCK_MM = [73.1, 113.0], EXTRUSION_MM = 400;
/** Moving the rail takes the limit switches (and the carriage's power-on position) with it; the spindle stays where it is. */
export function moveRail(mech, railStartMm) {
  const d = railStartMm - (mech.railStartMm ?? RAIL_START_MM), at = (v) => Math.round((v + d) * 1000) / 1000;
  return { ...mech, railStartMm, nearTripMm: at(mech.nearTripMm), startMm: at(mech.startMm) };
}

export const DEFAULT_CONFIG = {
  // Wiring (terminal <-> terminal). Matches the reference firmware's pin choices.
  wires: [
    ['esp.GPIO4', 'drvC.STEP'], ['esp.GPIO5', 'drvC.DIR'], ['esp.GPIO6', 'drvC.ENN'],
    ['esp.GPIO7', 'drvS.STEP'], ['esp.GPIO10', 'drvS.DIR'], ['esp.GPIO1', 'drvS.ENN'],
    // 4 microsteps: MS1=0 (GND), MS2=1 (3V3)
    ['rail.GND', 'drvC.MS1'], ['rail.3V3', 'drvC.MS2'],
    ['rail.GND', 'drvS.MS1'], ['rail.3V3', 'drvS.MS2'],
    // switches: COM -> GND, NO -> GPIO (closed = low when pressed)
    ['rail.GND', 'swNear.COM'], ['esp.GPIO0', 'swNear.NO'],
    ['rail.GND', 'swFar.COM'],  ['esp.GPIO3', 'swFar.NO'],
  ],
  // ESP input pull (the firmware sets this; the sim can't see it in every setup)
  pulls: { 0: 'up', 3: 'up' },
  mech: {
    stepAngleDeg: 1.8, leadMm: 1.0, spindleRatio: 1.0,
    nearTripMm: 54.5,     // carriage_group X when the motor-side switch trips (model units, mm)
    spacingMm: 135.8,     // distance between the two trip points
    startMm: 100.0,       // carriage position at power-on
    hardStopMarginMm: 5.0,// travel allowed past a switch before a crash is flagged
    railStartMm: RAIL_START_MM,    // motor end of the linear rail, from the motor end of the 2020 extrusion
    railLengthMm: RAIL_LENGTH_MM,  // the carriage block must stay on it
    carriageDirHighAway: true,   // DIR=1 moves carriage away from the motors
    spindleDirHighPositive: true,
  },
};

// TMC2208 standalone (STEP/DIR) microstep table: key = MS2*2+MS1.  MS pins have internal pull-downs.
export const MICROSTEP = { 0: 8, 1: 2, 2: 4, 3: 16 };

export class Machine {
  constructor(cfg = DEFAULT_CONFIG) {
    this.cfg = JSON.parse(JSON.stringify(cfg));
    this.reset();
  }
  reset() {
    const m = this.cfg.mech;
    this.carriageMm = m.startMm;
    this.spindleDeg = 0;
    this.carriageSteps = 0; this.spindleSteps = 0;       // signed, in microsteps
    this.out = new Map();                                 // gpio -> level (driven by firmware)
    this.lastStep = { drvC: 0, drvS: 0 };
    this.failures = []; this.warnings = []; this.stepLog = [];
    this.pressed = { swNear: false, swFar: false };
    this._swKey = null;
    this._syncSwitches();
    this.lastInputs = this.inputs();
  }
  setConfig(cfg) {
    const keep = { x: this.carriageMm, s: this.spindleDeg };
    this.cfg = JSON.parse(JSON.stringify(cfg)); this._swKey = null; this._syncSwitches();
    this.carriageMm = keep.x; this.spindleDeg = keep.s; this.lastInputs = this.inputs();
  }
  _syncSwitches() {
    const m = this.cfg.mech, x = this.carriageMm;
    this.pressed.swNear = x <= m.nearTripMm;
    this.pressed.swFar = x >= m.nearTripMm + m.spacingMm;
    const k = `${this.pressed.swNear}${this.pressed.swFar}`;
    if (this._swKey !== k) { this._swKey = k; this._build(); }
  }

  // ---- nets --------------------------------------------------------------
  _build() {
    const wires = [...this.cfg.wires];
    // internal switch contacts: COM-NO closes when pressed, COM-NC when released
    for (const sw of ['swNear', 'swFar'])
      wires.push(this.pressed?.[sw] ? [`${sw}.COM`, `${sw}.NO`] : [`${sw}.COM`, `${sw}.NC`]);
    // the ESP board's two GND/3V3 header pins are tied together
    wires.push(['esp.GND', 'rail.GND'], ['esp.GND2', 'rail.GND'], ['esp.3V3', 'rail.3V3']);
    const parent = new Map();
    const find = (a) => { if (!parent.has(a)) parent.set(a, a); while (parent.get(a) !== a) { parent.set(a, parent.get(parent.get(a))); a = parent.get(a); } return a; };
    for (const [a, b] of wires) parent.set(find(a), find(b));
    this.net = (t) => find(t);
    // classify nets
    this.netInfo = new Map();
    const info = (n) => { if (!this.netInfo.has(n)) this.netInfo.set(n, { gnd: false, vcc: false, gpios: [] }); return this.netInfo.get(n); };
    for (const t of [...parent.keys()]) {
      const i = info(find(t));
      if (t === 'rail.GND') i.gnd = true;
      if (t === 'rail.3V3') i.vcc = true;
      const g = gpioNum(t); if (g !== null) i.gpios.push(g);
    }
    for (const i of this.netInfo.values()) if (i.gnd && i.vcc) { const w = 'SHORT: 3V3 connected to GND'; if (!this.warnings.includes(w)) this.warnings.push(w); }
  }
  _level(term, floatDefault) {
    const i = this.netInfo.get(this.net(term));
    if (!i) return floatDefault;
    if (i.gnd) return 0;
    if (i.vcc) return 1;
    for (const g of i.gpios) if (this.out.has(g)) return this.out.get(g);
    return floatDefault;
  }
  /** Level seen by an ESP GPIO configured as input. */
  gpioInput(g) {
    const t = `esp.GPIO${g}`;
    const i = this.netInfo.get(this.net(t));
    const pull = this.cfg.pulls[g] ?? 'none';
    if (i) {
      if (i.gnd) return 0; if (i.vcc) return 1;
      for (const o of i.gpios) if (o !== g && this.out.has(o)) return this.out.get(o);
    }
    return pull === 'up' ? 1 : pull === 'down' ? 0 : 0;
  }
  /** Level on the net containing `term` for display: 0, 1, or null if floating. */
  probe(term) {
    const i = this.netInfo.get(this.net(term)); if (!i) return null;
    if (i.gnd) return 0; if (i.vcc) return 1;
    for (const g of i.gpios) if (this.out.has(g)) return this.out.get(g);
    for (const g of i.gpios) { const p = this.cfg.pulls[g]; if (p === 'up') return 1; if (p === 'down') return 0; }
    return null;
  }
  inputs() { const r = {}; for (let g = 0; g <= 21; g++) r[g] = this.gpioInput(g); return r; }

  // ---- driver decode -----------------------------------------------------
  microsteps(d) { return MICROSTEP[this._level(`${d}.MS2`, 0) * 2 + this._level(`${d}.MS1`, 0)]; }
  enabled(d) { return this._level(`${d}.ENN`, 0) === 0; }
  _stepsPerRev(d) { return 360 / this.cfg.mech.stepAngleDeg * this.microsteps(d); }

  /** Firmware wrote `level` to GPIO `g` at time tNs. Returns list of GPIO input changes (for feeding back). */
  gpioOut(tNs, g, level) {
    this.out.set(g, level);
    for (const d of ['drvC', 'drvS']) {
      const s = this._level(`${d}.STEP`, 0);
      const prev = this.lastStep[d]; this.lastStep[d] = s;
      if (prev === 0 && s === 1) this._step(tNs, d);
    }
    return this._inputChanges();
  }
  _step(tNs, d) {
    const m = this.cfg.mech;
    if (!this.enabled(d)) { this._warn(`${d} STEP while ENN high (driver off) at ${(tNs / 1e9).toFixed(4)}s`); return; }
    const dir = this._level(`${d}.DIR`, 0);
    const micro = this.microsteps(d);
    this.stepLog.push([tNs, d]);
    if (d === 'drvC') {
      const sign = (dir === 1) === m.carriageDirHighAway ? 1 : -1;
      this.carriageSteps += sign;
      this.carriageMm += sign * m.leadMm / (360 / m.stepAngleDeg * micro);
      this._limits(tNs);
    } else {
      const sign = (dir === 1) === m.spindleDirHighPositive ? 1 : -1;
      this.spindleSteps += sign;
      this.spindleDeg += sign * 360 / (360 / m.stepAngleDeg * micro) * m.spindleRatio;
    }
  }
  _warn(w) { if (!this.warnings.includes(w) && this.warnings.length < 50) this.warnings.push(w); }
  _limits(tNs) {
    const m = this.cfg.mech, x = this.carriageMm;
    const lo = m.nearTripMm - m.hardStopMarginMm, hi = m.nearTripMm + m.spacingMm + m.hardStopMarginMm;
    if ((x < lo || x > hi) && !this.failures.length)
      this.failures.push(`CRASH: carriage ${x < lo ? 'hit motor end' : 'hit far end'} (${x.toFixed(2)} mm) at t=${(tNs / 1e9).toFixed(4)}s`);
    const rail = m.railStartMm ?? RAIL_START_MM, end = rail + (m.railLengthMm ?? RAIL_LENGTH_MM), off = x + BLOCK_MM[0] < rail - 1e-6 ? 'motor' : x + BLOCK_MM[1] > end + 1e-6 ? 'far' : null;
    if (off && !this.failures.length) this.failures.push(`CRASH: carriage ran off the ${off} end of the rail (${x.toFixed(2)} mm) at t=${(tNs / 1e9).toFixed(4)}s`);
    this._syncSwitches();
  }
  _inputChanges() {
    const now = this.inputs(), ch = [];
    for (const g in now) if (now[g] !== this.lastInputs[g]) ch.push([+g, now[g]]);
    this.lastInputs = now; return ch;
  }
  get crashed() { return this.failures.length > 0; }
}
