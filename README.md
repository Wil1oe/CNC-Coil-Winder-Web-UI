# Coil winder simulator

Runs real ESP32-C3 firmware in a patched QEMU, drives a model of the coil winder (carriage on an 8 mm / 1 mm-lead screw, spindle,
two limit switches, two TMC2208 drivers on STEP/DIR/EN) and shows the result in a 3D viewer in the browser.

![The simulator UI: 3D viewer, run panel and player](docs/ui.png)

    cd sim
    ./start.sh [port]      # web UI on all interfaces, default 8731; prints localhost / LAN / tailnet URLs
    ./run_tests.sh         # model tests, GLB checks, firmware host run, trace replay, reply-frame decode

## Layout
* `sim/web/model.js`      firmware-independent machine model: GPIO events in -> positions, switches, crash flag out
* `sim/web/fwconfig.js`   derives the firmware build defines from the wiring diagram and mechanics
* `sim/web/scurve.js`     S-curve generator and the binary frame builders (what the page sends to the firmware)
* `sim/web/app.js`, `index.html`   viewer, drag-to-wire editor, run panel, player
* `sim/web/modelmods.js`  viewer-only edits to the GLB (the spindle end mount is moved 22 mm toward the motors; the GLB file is untouched)
* `sim/bridge/pinbridge.mjs`   unix-socket server that runs `model.js` for QEMU's GPIO traffic
* `sim/bridge/runner.mjs`      builds firmware, starts QEMU, keeps one session alive, sends commands, decodes replies
* `sim/bridge/server.mjs`      HTTP API + static files
* `sim/firmware/`         reference ESP-IDF firmware (GPTimer ISR + dedicated-GPIO bundles); `run_host_test.sh` runs its real logic on the PC
* `sim/projects/`         firmware manifests; `sim/projects/template/` is a starter for your own (see `sim/FIRMWARE_INTERFACE.md`)
* `tools/patches/` the QEMU patch (see its README)

## Web UI
The wiring diagram sets pins, switch polarity/pull and microstepping; they reach ESP-IDF as `-DCOIL_DEFS="NAME=value;..."`.
Only validated numbers reach the build command (no shell interpolation). Set `COIL_TOKEN=...` to require an `x-token` header on
run/stop/config. The server listens on all interfaces, so use it only on a network you trust.

Buttons: **Home**, **Save home**, **Reset to home**, **Build & run**, **End session**.
* The firmware stays alive in one QEMU session and takes commands over UART. Changing wiring, mechanics, firmware or build
  settings starts a new session (rebuild and reboot).
* **Home** finds the near switch, backs off, measures the span to the far switch, returns to the near switch. The carriage step
  count is then capped at `span - backoff`.
* **Build & run** homes first unless you just homed or reset, then runs both axes together.
* **Save home** remembers the current home (and cap). **Reset to home** removes the movements, puts the carriage back at the
  saved home and restores the cap. This moves the model only: the firmware is not told, so a firmware that tracks its own position
  must not rely on it. The saved home is dropped if wiring or mechanics change (the start position is not part of that check).
* The run is simulated as fast as the host allows (about 0.4x real time at high step rates); the player replays the recording at any speed.
* **Rail start** and **rail length** (settings panel) describe the linear rail: its distance from the motor end of the 2020 extrusion
  (73.1 mm in the model) and its length (250 mm). Moving the rail moves both limit switches and the start position with it, and a
  carriage block that leaves either end of the rail counts as a crash.
* A crash (carriage overruns a switch by more than 5 mm) or a firmware FAULT fails the run.

## Winding whole coils
The simulator also accepts one `coil_profile_t` per coil (`POST /api/wind`); see `sim/FIRMWARE_INTERFACE.md`.
The coil designer page that builds it is a separate project (`coil-designer/`, its own repository).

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

## Real binary in patched QEMU
Dedicated-GPIO CSR writes trap in stock QEMU, so QEMU is patched (`tools/patches/README.md`) to forward pin events to
`sim/bridge/pinbridge.mjs`. Probe: `sim/qemu_probe/run_pinbridge_probe.sh`.

## Without QEMU
`sim/firmware/run_host_test.sh [motion.json]` builds the reference firmware against PC stubs, feeds it a HOME and a RUN frame,
and writes `build_host/trace.txt` and `build_host/reply.bin`. `run_tests.sh` replays the trace through the model and decodes the replies.

## Setup
The repository does not contain the toolchain. You need Node.js 20+, ESP-IDF v5.5.x for the ESP32-C3 (installed under `tools/`
or on your `PATH`), and Espressif's QEMU (esp-develop-9.2.2) rebuilt with the patch in `tools/patches/`. The runner expects the
patched binary at `tools/qemu-system-riscv32-pinbridge`. Without them the model, viewer, tests and `sim/firmware/run_host_test.sh` still work.

## License
MIT, see `LICENSE`. Third-party parts are listed in `NOTICE.md`.
