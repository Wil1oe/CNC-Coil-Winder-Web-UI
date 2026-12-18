# Coil designer

A web page to specify a coil and see the coil-winder simulator wind it with real firmware.

    npm install                     # once: the CAD library (replicad / OpenCascade, about 60 MB)
    node server.mjs [port=8750]     # also starts a private simulator on port+1 (localhost only)
    npm test                        # geometry, struct and CAD tests; firmware run on the PC (needs gcc)

It needs the simulator project next to it (`../sim`, or set `SIM_DIR`), with its QEMU and ESP-IDF tools for the web page.
`SIM_URL=http://host:port` uses a simulator that is already running instead. The page listens on all interfaces, so use it only
on a network you trust; `COIL_TOKEN` protects run and stop.

## What you set
* Bobbin: circle (radius) or polygon (sides, inset radius, corner fillet), by number or by dragging the cross-section.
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
so neighbouring windings are 19 mm plus the spacer apart. Every bobbin except the last needs an odd number of layers, so that
its wire ends on the side facing the next one.
The designer sends coil 1, a carriage move (s-curve, spindle stopped), coil 2, and so on. **Run** does them all, or one at a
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
saturation. Every turn is a circular loop (polygons use the radius with the same perimeter). Block magnets use the exact field of
a uniformly magnetised cuboid. Air-core and magnet results are the most reliable; with iron, expect errors of tens of percent.

## Motor design tab

A rough three-phase brushless motor where every stator coil is the selected bobbin.

* **Flux:** axial (one or two magnet discs beside the coils) or normal (radial), as an outrunner or inrunner.
* **Magnets:** a continuous Halbach ring or alternating N-S. You give the radius and magnet width; a whole number of periods is
  fitted round the circle.
* **Coils sit on:** air (coreless) or iron teeth.
* **Drive:** three-phase AC locked to the back-EMF, with phase advance, or constant current in one coil.
* **Results:** torque and ripple, back-EMF, KV, the winding order of the coils, current the supply can drive at that speed, copper
  loss, and the force across the gap.

The magnets are exact cuboids round the real circle; the flux through one coil gives torque, force and back-EMF. It leaves out
eddy and iron losses, coupling between coils and cogging, and iron teeth are handled by a mirror-image approximation, so treat
those figures as the roughest.

## What the firmware gets
One `coil_profile_t` (shown on the page; downloadable as JSON, C header or UART frame). The wire speed is held constant by
setting the spindle speed once per layer. On a polygon the speed still varies within each turn.

## Tabs

* **Coil:** the Winding and Force pages for the bobbins on the shaft.
* **Motor design:** see above.
* **Firmware testing:** runs the firmware in the simulator, with the run options and the structs it receives.

**Export to simulator** (on the Coil and Motor design tabs) loads the designed coils and switches to Firmware testing. From the
Motor design tab, the motor's coils are wound in batches, as many at a time as fit on the shaft; press **Next batch** after each.
Before anything is exported, the testing tab follows the bobbins on the Coil tab.

## 3D view

The whole machine, with the bobbins and a see-through placeholder for the wire feed on its carriage. Drag to turn it; it cannot be
dragged out of place or zoomed. **Reset view** returns to the starting angle and ⤢ enlarges it.
