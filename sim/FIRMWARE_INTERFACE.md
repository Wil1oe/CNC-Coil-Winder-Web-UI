# Adding your own firmware

1. Copy `projects/template/` to `projects/<yourname>/` (an ESP-IDF project for esp32c3).
2. Edit `projects/<yourname>/firmware.json`: `"name"` (letters, digits, `_.-`), `"description"`, and `"dir"` (project folder relative to the manifest, `"."` by default).
3. Reload the page and pick it in the **Firmware** drop-down. The first Home / Build & run builds it with
   `idf.py -B build_idf -DCOIL_DEFS="..." build`, merges a 2 MB flash image and boots it in QEMU.

`main/CMakeLists.txt` must forward the defines (the template already does):
```cmake
if(DEFINED COIL_DEFS)
  target_compile_definitions(${COMPONENT_LIB} PRIVATE ${COIL_DEFS})
endif()
```
`projects/reference/firmware.json` registers the reference firmware (`../../firmware`) the same way.

## Files to copy
* `main/motion_profile.h`: the structs, flags and error codes. This is the interface; it does not depend on how the structs travel.
* `main/sim_uart.h`: the simulation-only transport (UART framing, CRC32, array decoding). A real controller-to-controller link
  would not need it. Your motion code should only use the structs.

`run_tests.sh` checks that the template copies of both files match the reference ones.

## Compile defines set by the page (all integers)
`PIN_C_STEP PIN_C_DIR PIN_C_EN PIN_S_STEP PIN_S_DIR PIN_S_EN PIN_NEAR PIN_FAR`,
`NEAR_ACTIVE_LEVEL FAR_ACTIVE_LEVEL` (pin level when pressed), `NEAR_PULL FAR_PULL` (0 none, 1 up, 2 down),
`C_MICROSTEPS S_MICROSTEPS FULL_STEPS_REV LEAD_UM`, `C_DIR_HIGH_IS_AWAY S_DIR_HIGH_IS_PLUS`, `TIMER_HZ`, `MP_MAX`.
Use only the ones you need. A change to any of them, or to wiring or mechanics, rebuilds and reboots the firmware.

## Structs (`motion_profile.h`)
Each axis move is: S-curve acceleration, constant velocity, S-curve deceleration. `accel[k]` / `decel[k]` are GPTimer ticks
(`timer_hz`) between steps. Total steps = `accel_len + cruise_steps + decel_len`. `dir` 1 = plus (carriage away from the motors).

| struct | fields |
|---|---|
| `carriage_profile_t` | `timer_hz, dir, accel_len, accel[MP_MAX], cruise_period, cruise_steps, decel_len, decel[MP_MAX]` |
| `spindle_profile_t` | `timer_hz, dir, accel_len, accel[MP_MAX], cruise_steps, decel_len, decel[MP_MAX], velocity_um_s, radius_um, wire_diameter_um, layer_count, steps_per_rev` |
| `home_cmd_t` | `seek_sps, backoff_steps, max_travel_steps` |
| `fw_reply_t` (packed, 22 bytes) | `u16 flags, u32 span_steps, carriage_steps_done, spindle_steps_done, carriage_steps_expected, spindle_steps_expected` |

### Whole coils: `coil_profile_t` (command `'W'`)
Sent by the coil designer (a separate project) through `POST /api/wind`.
Fields: `timer_hz, spindle_dir, accel[], decel[], velocity_um_s, radius_um, wire_diameter_um, layer_count, turns_per_layer,
steps_per_rev, carriage_steps_per_mm, start_offset_steps, offset_sps`.
After HOME the carriage moves `start_offset_steps` away from the motors, then winds: the carriage is geared to the spindle
(one wire diameter per turn) and reverses after each layer, while the spindle keeps turning. Layer `n` cruises at
`velocity_um_s / (radius_um + wire_diameter_um * (n + 0.5))` rad/s, changing in one step between layers. For a polygon
`radius_um` is perimeter / 2 pi. Read it with `sim_receive_wind()`, then reply as for RUN.

### Several bobbins: moves between them (command `'M'`)
For more than one bobbin on the shaft the designer sends: coil 1, a move, coil 2, a move, ... The move is a
`carriage_profile_t` on its own (`POST /api/move`, spindle stopped), read with `sim_receive_move()`; reply as for RUN.
Coils after the first have `start_offset_steps = 0`. The host does not home between them.

Spindle cruise period: `omega = velocity_um_s / radius_um` (rad/s), `period = timer_hz / (omega * steps_per_rev / (2*pi))`.
The ramp arrays were built by the host for the base radius. `wire_diameter_um` and `layer_count` are for your winding logic.
Both axes start together.

## Reply flags (`fw_reply_t.flags`)
| bit | name | meaning |
|---|---|---|
| 0 | READY | idle, waiting for a command |
| 1 | ACK | command frame accepted |
| 2 | NAK | command frame rejected (see BAD_*) |
| 3 | HOME_DONE | homing finished; `span_steps` valid; carriage is on the near switch |
| 4 | RUN_DONE | run finished; `*_steps_done` and `*_steps_expected` valid |
| 5 | PASS | firmware checks passed |
| 6 | FAULT | failure; the session ends |
| 7 | LIMIT_NEAR | near switch hit unexpectedly |
| 8 | LIMIT_FAR | far switch hit unexpectedly |
| 9 | BAD_CRC | |
| 10 | BAD_LEN | |
| 11 | BAD_RANGE | an array is longer than `MP_MAX` |
| 12 | BAD_TIMER | `timer_hz` in a struct differs from the firmware's |

## Command flow
1. Boot, then loop on `sim_wait_command()`. It sends `READY` replies about every 0.5 s until the first command arrives
   (the host connects to the UART a moment after boot).
2. On `'H'` call `sim_receive_home()`, on `'P'` call `sim_receive_run()`. Reply at once with `ACK`, or `NAK | BAD_*` on error
   (a NAK fails the command but keeps the session).
3. Do the work. Reply once at the end: `HOME_DONE | READY` (with `span_steps`), or `RUN_DONE | PASS | READY` with the step counts.
   After a failure send `FAULT`; the host then ends the session.
4. HOME must leave the carriage on the near (motor-side) switch. The host caps carriage moves at `span_steps - backoff_steps`.
5. For RUN the host checks that `*_steps_expected` match what it sent and that done equals expected.

printf lines are only logged. The host does not parse them.

## Simulation-only UART transport (`sim_uart.h`)
Console UART0, no flow control, little endian, every frame `magic | u32 len | payload | u32 crc32` (CRC32 over the payload):

| direction | magic | payload |
|---|---|---|
| host to firmware | `CWMH` | `home_cmd_t` words (len 12) |
| host to firmware | `CWMM` | `carriage_profile_t` fields in order (move between bobbins) |
| host to firmware | `CWMW` | `coil_profile_t` fields in order, used array elements only |
| host to firmware | `CWMP` | carriage fields then spindle fields, in struct order. Only the used array elements are sent, each array after its length |
| firmware to host | `CWMR` | `fw_reply_t` (len 22) |

API: `char sim_wait_command(void)`, `int sim_receive_home(home_cmd_t*)`, `int sim_receive_run(carriage_profile_t*, spindle_profile_t*)`,
`void sim_send_reply(const fw_reply_t*)`. The receive functions return `MP_OK` or `MP_ERR_LEN/CRC/RANGE`.

## What the simulator models
* STEP/DIR/EN edges and the limit inputs go through the patched QEMU pin bridge, so dedicated-GPIO CSR writes (`dedic_gpio_cpu_ll_*`)
  and plain GPIO registers work. Not modelled: RMT, LEDC, MCPWM, PCNT. GPTimer, TIMG, systimer, UART and the interrupt matrix are.
* QEMU runs with `-icount`, so timing is deterministic virtual time (slower than real time at high step rates).
* The machine model flags a crash if the carriage overruns a switch by more than 5 mm; the run then fails.
* **Reset to home** teleports the model; your firmware is not told.

## Quick check without QEMU
`firmware/run_host_test.sh` builds the *reference* firmware against PC stubs. For your own project, build and run through the page.
