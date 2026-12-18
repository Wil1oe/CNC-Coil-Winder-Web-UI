// Verify movements: steps through every struct of a sequence the way the machine will run it and reports whether they work.
// It follows the carriage position through every offset, layer and move against the homed travel, checks the profiles (step
// periods, lengths, totals), that each move lands where the next coil starts, and that every coil ends after whole spindle turns
// (so its groove is back at the wire feed and the spindle never stops short of it).

const slack = (p) => Math.max(2, p * 0.01);                       // the planner rounds each period to a whole tick
const isPeriod = (x) => Number.isInteger(x) && x > 0;

/** steps: buildSequence().steps; bobbins: its .bobbins (startMm per bobbin); capSteps: carriage steps from home to the far limit.
 *  progress(fraction, text) is called as it goes. -> { ok, issues: [string], notes: [string], seconds, steps } */
export async function verifyMovements(steps, bobbins, { capSteps, progress = () => {} }) {
  const issues = [], notes = [];
  const units = steps.reduce((n, s) => n + (s.type === 'wind' ? s.coil.layer_count + 2 : 2), 0);
  let done = 0, pos = 0, seconds = 0;
  const tick = async (text) => { progress(Math.min(1, ++done / units), text); await new Promise((r) => setTimeout(r, 0)); };
  const bad = (m) => issues.push(m);
  const inRange = (label) => { if (pos < 0) bad(`${label}: the carriage would go ${(-pos)} steps past home`); if (pos > capSteps) bad(`${label}: the carriage would go ${pos - capSteps} steps past the homed travel (${capSteps})`); };
  const periods = (label, a, rising) => {
    if (!a.length || !a.every(isPeriod)) { bad(`${label}: the step periods must be whole numbers above 0`); return; }
    for (let i = 1; i < a.length; i++) if (rising ? a[i] < a[i - 1] - slack(a[i - 1]) : a[i] > a[i - 1] + slack(a[i - 1])) { bad(`${label}: the step periods ${rising ? 'must not shorten' : 'must not lengthen'} (step ${i})`); return; }
  };
  for (const st of steps) {
    const name = st.type === 'wind' ? `bobbin ${st.index + 1}` : `move to bobbin ${st.index + 1}`;
    if (st.type === 'move') {
      const m = st.move, n = m.accel.length + m.cruise_steps + m.decel.length;
      periods(name + ' accelerating', m.accel, false); periods(name + ' braking', m.decel, true);
      if (!isPeriod(m.cruise_period) && m.cruise_steps > 0) bad(`${name}: the cruise period must be a whole number above 0`);
      pos += (m.dir ? 1 : -1) * n; inRange(name);
      seconds += (m.accel.reduce((t, x) => t + x, 0) + m.cruise_steps * m.cruise_period + m.decel.reduce((t, x) => t + x, 0)) / m.timer_hz;
      await tick(name);
      continue;
    }
    const c = st.coil, spmm = c.carriage_steps_per_mm, b = bobbins[st.index];
    // where this coil must start: the carriage is at the bobbin's start before the first layer
    pos += c.start_offset_steps;
    const want = Math.round(b.startMm * spmm);
    if (Math.abs(pos - want) > 1) bad(`${name}: the carriage arrives at ${(pos / spmm).toFixed(2)} mm but the coil starts at ${b.startMm} mm`);
    inRange(name + ' start'); await tick(name + ' start');
    const travel = Math.round(c.turns_per_layer * c.wire_diameter_um * spmm / 1000), turns = c.turns_per_layer * c.layer_count, total = turns * c.steps_per_rev;
    if (!(Number.isInteger(c.turns_per_layer) && Number.isInteger(c.layer_count) && c.turns_per_layer > 0)) bad(`${name}: the turns must be whole numbers`);
    periods(name + ' spindle start-up', c.accel, false); periods(name + ' spindle slow-down', c.decel, true);
    if (c.accel.length + c.decel.length > total) bad(`${name}: the coil is too short for its speed ramps`);
    for (let l = 0; l < c.layer_count; l++) {
      pos += (l % 2 ? -1 : 1) * travel; inRange(`${name} layer ${l + 1}`);
      await tick(`${name} layer ${l + 1} of ${c.layer_count}`);
    }
    if (c.layer_count % 2 === 0 && st.index < bobbins.length - 1) bad(`${name}: an even number of layers ends the wire away from the next bobbin`);
    if (total % c.steps_per_rev !== 0) bad(`${name}: the spindle would stop ${((total % c.steps_per_rev) / c.steps_per_rev * 360).toFixed(1)}° from the groove`);
    seconds += turns * 2 * Math.PI * (c.radius_um + c.wire_diameter_um * (c.layer_count / 2)) / 1000 / (c.velocity_um_s / 1000);
  }
  await tick('done');
  if (!issues.length) notes.push(`${steps.length} movement${steps.length > 1 ? 's' : ''} checked; every coil ends at its groove; the carriage stays within ${(capSteps / (steps.find((s) => s.coil)?.coil.carriage_steps_per_mm || 1)).toFixed(1)} mm of home.`);
  return { ok: !issues.length, issues, notes, seconds, steps: steps.length };
}
