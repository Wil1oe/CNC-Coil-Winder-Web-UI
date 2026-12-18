# CNC Coil Winder Web UI

**Work in progress.** A web UI for a CNC coil winder: design bobbins and motor coils, estimate their force, and test the winding
firmware before it goes near a machine.

It includes a simulator for firmware testing: real ESP32-C3 firmware runs in a patched QEMU and drives a model of the winder
(carriage on an 8 mm / 1 mm-lead screw, spindle, two limit switches, two TMC2208 drivers on STEP/DIR/EN).

## Status
* **Works now:** coil and motor coil design, force estimates, STEP export of the printed bobbins and coils, the structs the firmware
  receives, and firmware runs in the simulator.
* **Not yet:** the actual hardware. Support for it will be added once the firmware has passed simulation testing and the wire
  guides are designed. Until then the **Start** button does nothing, and the wire feed in the 3D view is a placeholder.
* The force and motor figures are rough estimates that have not been compared with real hardware.

    npm install                        # once: the CAD library (replicad / OpenCascade, about 60 MB)
    node server.mjs [port=8750]        # design and view; no simulator
    node server.mjs [port=8750] --sim  # also runs firmware in the simulator
    npm test                           # coil, motor, CAD and export tests; firmware run on the PC (needs gcc)
    sim/run_tests.sh                   # model tests, GLB checks, firmware host run, trace replay, reply-frame decode

The server listens on all interfaces (set `HOST` to change that), so use it only on a network you trust. Set `COIL_TOKEN=...` to
require an `x-token` header on anything that runs or stops the machine. `--load run.json` with `--sim` replays a saved run.

## Tabs

**Coil:** the Winding page, for the bobbins on the shaft.

![Coil tab, Winding page](docs/tab-coil.png)

The Force page estimates the force between the coil and an iron or magnet piece.

![Coil tab, Force page](docs/tab-force.png)

**Motor design:** coils for a brushless motor.

![Motor design tab](docs/tab-motor.png)

**Setup:** the machine's measurements, wiring, mechanics, firmware settings, motion limits, manual moves and homing.

![Setup tab](docs/tab-setup.png)

**View** (without `--sim`): side and top drawings of the bobbins and coils on the spindle with their sizes, the structs, and a
**Verify movements** button (with a progress bar) and a **Start** button for the real machine, which is not connected yet.
Verify steps through every coil and carriage move and says whether they will work: the carriage stays within the homed travel, each
move lands where the next coil starts, the step periods are valid, and every coil ends with its groove at the wire feed. When the
hardware is connected it will home it first and use that home; until then it checks against the reach set on the Setup tab.

![View tab](docs/tab-view.png)

**Firmware testing** (with `--sim`): the 3D winder, the run options, the replay and the structs. This replaces View. Exported bobbins
appear on the spindle at once (blurred "loading" panels show while their parts are built), including a spacer from the spindle coupler
to the first bobbin. **Wind it** boots the firmware and homes, then waits for **Wire attached**. A green marker on the time bar shows
where homing ended. The run fails if a coil ends short of, or past, its groove.

![Firmware testing tab, part way through a two-bobbin wind](docs/ui.png)

The export button is disabled, with a note, until the Setup tab is complete (every pin wired once, every number in range) and, on the Motor design tab, until neighbouring coils clear each other.
Without `--sim` the export button is struck through and marked WIP: exporting to the machine does not work yet.
The export button on the Coil and Motor design tabs loads the designed coils into the last tab. Motor coils are wound in batches, as
many at a time as fit on the shaft. Before anything is exported, the last tab follows the bobbins on the Coil tab.

## What you set
* Bobbin: circle (radius), polygon (sides, inset radius, corner fillet), trapezoid (inner and outer width, height, corner radius) or
  rounded rectangle (length along the shaft, height across, corner radius), by number or by dragging the cross-section.
  The barrel wall is at least 1 mm, or nothing: a round coil with a radius of half the rod diameter is wound on the rod.
* Wire: AWG (insulated diameter is estimated; override it from your datasheet), coil length, layers.
* Start offset from home, wire speed, spindle direction, S-curve limits.
* The machine: spindle rod diameter (4 to 12 mm), clear rod length (coupler to far collar, 192.5 mm in the model), carriage reach
  from home (132.8 mm in the model; the simulated far limit switch moves to match) and the largest radius that can turn (33 mm).
* The linear rail: its distance from the motor end of the 2020 extrusion (73.1 mm in the model) and its length (250 mm). The limit
  switches and home move with the rail while the spindle stays, so windings shift along the spindle. Reach is limited to the rail
  length minus 97.4 mm, which keeps the carriage block on the rail.
* **+ new** and **copy** are off when another bobbin would not fit. **+ new** shortens its coil to the space left.

Turns per layer = coil length / insulated diameter, rounded down.

## Several bobbins
Add or copy bobbins; each has its own shape, wire and layers. They sit along the shaft with printed spacers between them (6 mm by default, 2 mm minimum),
and one more spacer fills the gap between the spindle coupler and the first bobbin (flat against the coupler),
so neighbouring windings are 19 mm plus the spacer apart. Every bobbin except the last needs an odd number of layers, so that
its wire ends on the side facing the next one.
Exported bobbins appear on the spindle at once. **Wind it** boots the firmware and homes, then waits: attach the wire, press
**Wire attached**, and winding starts. The real machine will follow the same steps.

The app sends coil 1, a carriage move (s-curve, spindle stopped), coil 2, and so on. **Wind it** (on the Firmware testing tab) does them all, or one at a
time with a **Next bobbin** button. The page sends each step, so keep it open while it runs.

## Printing the bobbins
**Export bobbins** downloads a zip of STEP files, numbered in the order they sit on the rod from the motor end. Each bobbin is
four pieces (left and right, top and bottom) that clamp the rod with two M3 bolts and nuts per end; the spacers are one piece
and key into the clamps with pegs. The page says which bolt length to buy (M3x18 for an 8 mm rod).

* A groove in the clamps and spacers carries the wire from one bobbin to the next. Fit every part with its groove toward the
  wire feed before starting. Each winding is a whole number of turns, so the grooves face the feed again when it ends.
* Flanges and clamps grow with the coil (2 mm past the outer layer). Bolt heads need at least 15 mm radius on an 8 mm rod.
* Export is refused when the stack does not fit: carriage reach, the far bearing block, or the largest radius.
* Bores are 0.2 mm over the rod. Print one half first and check the fit on your printer.

## Exporting the coils
**Export coils** downloads one STEP file per bobbin (`01_coil-1.step`, ...): the wound wire as a solid sleeve with the outer shape of
the last layer, hollow where the barrel goes. Individual turns are not modelled. Each uses the same origin and axes as its bobbin's
parts, so it drops onto the bobbin in CAD.

## Using the parts in another page
The bobbin design and the force estimate are web components with their own styles (shadow DOM). The page here is built from them.

```html
<coil-bobbins></coil-bobbins>
<coil-force></coil-force>      <!-- give it a height -->
<script type="module">
  import './coil-bobbins.js';
  import './coil-force.js';
  const bobbins = document.querySelector('coil-bobbins'), force = document.querySelector('coil-force');
  bobbins.addEventListener('coil-change', (e) => { force.design = e.detail.design; });   // e.detail: settings, sequence, selected, design
  // bobbins.machine = await (await fetch('/api/machine')).json();   // the firmware's timer and step constants
</script>
```

`<coil-bobbins>` also has `settings` (read or assign all inputs) and `sequence` (the structs and part lists). Both take a
`storage-key` attribute for where they keep their inputs. The host must serve `web/`, the simulator's `/sim/scurve.js`, and for the
exports `/vendor/replicad/` and `/vendor/opencascade/` (see `server.mjs`).

Their sections are exposed as CSS parts (`coil-bobbins::part(shaft | coil | bobbin | winding | machine)`,
`coil-force::part(drawings | panel | piece | drive | iron | result)`), so a host page can arrange them.

Colours, corner radius and font are CSS variables (`--coil-panel`, `--coil-accent`, ...; the list is in `web/theme.js`, warm paper
by default). Set them on
any ancestor to restyle the components.

## Force tab
A rough estimate for the selected bobbin, with a cut-away showing field lines and force graphs. The other piece can be:

* an iron plunger, an iron plate or a permanent magnet (or nothing: just the field);
* **a magnet on an iron plate:** a disc magnet with a round back plate on the far side. The plate is treated as a mirror, which
  assumes it is wide and thick enough; the page warns when the magnet's flux would saturate it;
* **a Halbach array unit:** five block magnets forming one turn of the pattern, strong side toward the coil. It shows both the
  force along the coil axis (against gap) and the sideways force on the coil (against its position across the array). Drag the
  coil in the drawing, or click a graph.

The part you can move is outlined in the drawing with a **drag** label; the other part is marked fixed.

Every piece has two forces: along the coil axis, and sideways. Set **Off the axis** (or drag the piece) to move it off-centre;
inside the bore the offset is limited to the clearance. For the iron plate and plunger the sideways figure is the roughest: the
plate uses the coil's field over its face, the plunger a simple magnetisation in each direction.

Inputs: supply voltage and current limit, air or iron core, piece or block sizes, magnet remanence, iron permeability and
saturation. Every turn is a circular loop (other shapes use the circle with the same perimeter). Block magnets use the exact field of
a uniformly magnetised cuboid. Air-core and magnet results are the most reliable; with iron, expect errors of tens of percent.

## Motor design tab

A rough three-phase brushless motor where every stator coil is the selected bobbin.

* **Flux:** axial (one or two magnet discs beside the coils) or normal (radial), as an outrunner or inrunner.
* **Magnets:** a continuous Halbach ring or alternating N-S. You give the radius and magnet width; a whole number of periods is
  fitted round the circle.
* **Coils sit on:** air (coreless) or iron teeth.
* **Coil shape:** made from the motor design. Axial flux gives a trapezoid that fills one sector of the stator (as in a wedge-coil
  stator): it spans the magnet's radial length and one coil pitch less a gap you set, so changing the coil count, circle radius or
  magnet length redraws it. Normal (radial) flux gives a rounded rectangle with the length along the shaft and the height across,
  both set here with a corner radius. The wire, layers and winding length stay editable in the bobbin panel. Choose "as the bobbin
  is" to keep whatever shape you set there.
* **Drive:** three-phase AC locked to the back-EMF, with phase advance, or constant current in one coil.
* **Results:** torque and ripple, back-EMF, KV, the winding order of the coils, current the supply can drive at that speed, copper
  loss, and the force across the gap.

The magnets are exact cuboids round the real circle; the flux through one coil gives torque, force and back-EMF. It leaves out
eddy and iron losses, coupling between coils and cogging, and iron teeth are handled by a mirror-image approximation, so treat
those figures as the roughest.

## Setup tab
The wiring diagram sets pins, switch polarity and pull, and microstepping; they reach ESP-IDF as `-DCOIL_DEFS="NAME=value;..."`.
Only validated numbers reach the build command (no shell interpolation). Moving the rail or changing the carriage reach (under
**Machine**) moves the limit switches and home with it. The setup is kept in the browser; **Save to file** and **Load file** move it
elsewhere, including wiring files exported by the earlier stand-alone simulator page. With `--sim` you also choose the firmware
project. Without it the firmware is whatever is on the hardware, and the move and home buttons are off.

* **Home** finds the near switch, backs off, measures the span to the far switch, returns to the near switch. The carriage step
  count is then capped at `span - backoff`.
* **Run move** homes first unless you just homed or reset, then runs both axes together.
* **Save home** remembers the current home (and cap). **Reset to home** puts the carriage back at the saved home and restores the
  cap. This moves the model only: the firmware is not told, so a firmware that tracks its own position must not rely on it. The
  saved home is dropped if wiring or mechanics change.

## The simulator
* The firmware stays alive in one QEMU session and takes commands over UART. Changing wiring, mechanics, firmware or build
  settings starts a new session (rebuild and reboot). **End session** stops it.
* The run is simulated as fast as the host allows (about 0.4x real time at high step rates); the player replays the recording at any speed.
* A crash (carriage overruns a switch by more than 5 mm, or leaves the rail) or a firmware FAULT fails the run.
* The 3D view shows the whole machine with the bobbins and a see-through placeholder for the wire feed. Drag to turn it; **Reset
  view** returns to the starting angle and ⤢ enlarges it.
* The manual test driver pulses the model's pins without firmware, to check the wiring.

## What the firmware gets
Per winding, one `coil_profile_t`; between bobbins, one `carriage_profile_t` (shown on the last tab; downloadable as JSON, C header or
UART frame). The wire speed is held constant by setting the spindle speed once per layer. On a polygon the speed still varies within
each turn. See `sim/FIRMWARE_INTERFACE.md`.

## Motion structs
Per axis the page takes a move, a direction and the S-curve settings (jerk, max accel, start accel; deceleration has its own set,
blank means mirror the acceleration), and builds one struct each (`sim/firmware/main/motion_profile.h`):
* carriage: `timer_hz, dir, accel[], cruise_period, cruise_steps, decel[]`
* spindle: `timer_hz, dir, accel[], cruise_steps, decel[]`, plus `velocity_um_s`, `radius_um`, `wire_diameter_um`, `layer_count`, `steps_per_rev`.
  The firmware derives the cruise period from the linear velocity at the base radius.

Array elements are GPTimer ticks between steps (uint32). Arrays longer than `MP_MAX` (default 2048) are rejected in the UI.
The firmware answers every command with one binary `fw_reply_t` (uint16 flags and uint32 step counts), not text.
Text printed by the firmware is shown in the console log only; the host ignores it.

## Simulation-only UART transport
`sim/firmware/main/sim_uart.h` does the framing, CRC and array encoding over the console UART. It exists only for the simulator;
the structs in `motion_profile.h` do not depend on it. Details are in `sim/FIRMWARE_INTERFACE.md`.

## Layout
* `server.mjs`            static files, and with `--sim` the simulator's `/api/`
* `web/app.js`, `index.html`   the tabs and what connects them
* `web/coil-bobbins.js`, `coil-force.js`, `coil-motor.js`, `machine-setup.js`, `spindle-view.js`   the pages, as web components
* `web/simtab.js`         the Firmware testing tab: 3D view, runs, replay
* `web/coil.js`, `force.js`, `motor.js`   the maths; `web/bobbin.js`, `cad.worker.js`   the STEP parts
* `sim/web/model.js`      firmware-independent machine model: GPIO events in -> positions, switches, crash flag out
* `sim/web/fwconfig.js`   derives the firmware build defines from the wiring diagram and mechanics
* `sim/web/scurve.js`     S-curve generator and the binary frame builders
* `sim/web/modelmods.js`  viewer-only edits to the GLB (the spindle end mount is moved 22 mm toward the motors; the GLB file is untouched)
* `sim/bridge/sim.mjs`    the simulator's HTTP API
* `sim/bridge/pinbridge.mjs`   unix-socket server that runs `model.js` for QEMU's GPIO traffic
* `sim/bridge/runner.mjs`      builds firmware, starts QEMU, keeps one session alive, sends commands, decodes replies
* `sim/firmware/`         reference ESP-IDF firmware (GPTimer ISR + dedicated-GPIO bundles); `run_host_test.sh` runs its real logic on the PC
* `sim/projects/`         firmware manifests; `sim/projects/template/` is a starter for your own (see `sim/FIRMWARE_INTERFACE.md`)
* `tools/patches/`        the QEMU patch (see its README)

## Real binary in patched QEMU
Dedicated-GPIO CSR writes trap in stock QEMU, so QEMU is patched (`tools/patches/README.md`) to forward pin events to
`sim/bridge/pinbridge.mjs`. Probe: `sim/qemu_probe/run_pinbridge_probe.sh`.

## Without QEMU
`sim/firmware/run_host_test.sh [motion.json]` builds the reference firmware against PC stubs, feeds it a HOME and a RUN frame,
and writes `build_host/trace.txt` and `build_host/reply.bin`. `sim/run_tests.sh` replays the trace through the model and decodes the replies.

## Setup
The repository does not contain the toolchain. You need Node.js 20+, ESP-IDF v5.5.x for the ESP32-C3 (installed under `tools/`
or on your `PATH`), and Espressif's QEMU (esp-develop-9.2.2) rebuilt with the patch in `tools/patches/`. The runner expects the
patched binary at `tools/qemu-system-riscv32-pinbridge`. Without them the app (without `--sim`), the tests and `sim/firmware/run_host_test.sh` still work.

## License
MIT, see `LICENSE`. Third-party parts are listed in `NOTICE.md`.
