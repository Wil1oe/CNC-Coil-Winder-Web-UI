# Coil designer

A web page to specify a coil and see the coil-winder simulator wind it with real firmware.

    node server.mjs [port=8750]     # also starts a private simulator on port+1 (localhost only)
    node test.mjs                   # geometry and struct tests, firmware run on the PC (needs gcc)

It needs the simulator project next to it (`../sim`, or set `SIM_DIR`), with its QEMU and ESP-IDF tools for the web page.
`SIM_URL=http://host:port` uses a simulator that is already running instead. The page listens on all interfaces, so use it only
on a network you trust; `COIL_TOKEN` protects run and stop.

## What you set
* Bobbin: circle (radius) or polygon (sides, inset radius, corner fillet), by number or by dragging the cross-section.
  The minimum radius is 4 mm, the size of the 8 mm shaft.
* Wire: AWG (insulated diameter is estimated; override it from your datasheet), coil length, layers.
* Start offset from home, wire speed, spindle direction, S-curve limits.

Turns per layer = coil length / insulated diameter, rounded down.

## What the firmware gets
One `coil_profile_t` (shown on the page; downloadable as JSON, C header or UART frame). The wire speed is held constant by
setting the spindle speed once per layer. On a polygon the speed still varies within each turn.

## 3D view
The simulator's winder model, plus a bobbin (added when the simulation starts) and a stand-in wire feed on the carriage.
The playback follows the pin signals the firmware produced. The simulation is slower than real time: homing alone takes
several minutes.
