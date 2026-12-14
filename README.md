# Strobe

[![Verilog Tests](https://github.com/SickleFire/strobe/actions/workflows/verilog-tests.yml/badge.svg)](https://github.com/SickleFire/strobe/actions/workflows/verilog-tests.yml)
[![Deploy to GitHub Pages](https://github.com/SickleFire/strobe/actions/workflows/deploy.yml/badge.svg)](https://github.com/SickleFire/strobe/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE.md)

Strobe is a browser-based digital logic simulator. You draw circuits on a grid-snapped canvas, and a Rust simulation core compiled to WebAssembly runs them. It supports reusable hierarchical modules, a startup-loaded standard library, a waveform viewer, scripted testbenches, JSON save and load, and Verilog import and export.

## Features

- 4-state logic (0, 1, X, Z) with multi-driver net resolution, so bus contention shows up as X and tri-state buses work.
- Discrete-event simulation with per-primitive propagation delays and inertial-delay glitch filtering.
- Live wire coloring by signal state, with connection diagnostics that flag undriven inputs and let you click to locate them.
- A dockable waveform viewer with breakpoints, glitch markers and jump-to-tick.
- Critical path delay readout, with an optional highlight on the schematic.
- Reusable modules with named input, output and inout ports, nestable up to 64 levels deep. The hierarchy is flattened before simulation.
- A standard library loaded from a JSON file at startup.
- Save, load and merge circuits as JSON.
- Scripted testbenches with timed input stimulus and expected-signal checks; testbenches are saved with circuit projects.
- Verilog import and export.
- Canvas notes for annotating a design.

## Components

| Category | Components |
| --- | --- |
| Sources | Switch (latching), push button (momentary, active-high or active-low), power (constant 1), ground (constant 0), clock |
| Gates | AND, OR, XOR, NAND, NOR, XNOR (each with a variable number of inputs), NOT, tri-state buffer |
| Combinational blocks | Half adder, 2:1 mux |
| Sequential | D flip-flop, JK flip-flop (with Q and Q'), D latch, RAM (1 to 12 address bits, 1 to 16 data bits, optional hex initializer) |
| Output | Single-bit output indicator, hex-capable seven-segment display (4 inputs), 8x8 or 16x16 pixel matrix |
| Hierarchy | Module ports (input, output, inout) and module instances |

The seven-segment display decodes all 16 values, so a 4-bit input shows hexadecimal digits.

## Project layout

The exact file names depend on your setup. The parts the code expects are:

```
index.html          Toolbar, dialogs and canvas element
Editor modules      app.js, sim.js, draw.js, waveform.js, netlist.js,
                    project.js, serialization.js, history.js and others
verilog-import.js   Verilog parser, one level above the editor modules
src/lib.rs          Simulation core (logic, nets, primitives, event queue)
src/wasm.rs         wasm-bindgen wrapper (WasmCircuitSim)
pkg/                Generated WebAssembly package (strobe.js and the .wasm file)
stdlib/std.json     Standard library, loaded at startup
```

## Building and running

Build the Rust core to WebAssembly so that `pkg/strobe.js` exists. With `wasm-pack` this is typically:

```
wasm-pack build --target web --out-dir web/pkg
```

Adjust the command to match your crate configuration. Then serve the project directory over HTTP, because both the WebAssembly module and the standard library are fetched at runtime and will not load from a `file://` page:

```
python3 -m http.server 8000
```

Open `http://localhost:8000` in a browser.

### Running the Rust tests

```
cargo test
```

The tests cover bus contention, inertial delay, multi-input gates, flip-flops, latches, a JK-based counter, RAM, the pixel matrix, bus operations and module elaboration.

### Running the Verilog tests

Install [Icarus Verilog](https://steveicarus.github.io/iverilog/) (`iverilog` and `vvp`), then run:

```
bash tests/run.sh
```

The runner compiles and executes each testbench under `tests/`. The same suite runs on pushes and pull requests in GitHub Actions.

## Using the editor

### Basics

- Click a toolbar button to add a component, drag it to move it, and click a switch to toggle it.
- Hold a push button's mouse press to drive it, and release to let it return to idle. Shift-click selects a button without pressing it.
- Select a multi-input gate to add more inputs.
- Drag from a pin to start a wire. Drop on another pin to connect, or on the grid to leave a free endpoint that you can drag later.
- Double-click a wire segment to add a bend, then drag the handles that appear on selected wires to reroute.
- Scroll to zoom and drag empty canvas to pan.
- Pause, play, step one tick or step to the next event from the toolbar, and change the speed with the speed selector.

### Wire tools

- **Wire tool**: draw wires by dragging on the grid.
- **Parallel tool**: drag from an existing wire to start a branch, which adds a junction dot.
- **45-degree routing**: click to add bends at 45-degree angles, click a pin to connect, and press Enter or double-click to finish.
- **Bundles**: select two or more wires and bundle them to draw them as a labeled bus. Bundling is visual only.

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| Ctrl/Cmd + C | Copy selected components |
| Ctrl/Cmd + V | Paste |
| Ctrl/Cmd + D | Duplicate |
| R / Shift + R | Rotate selected component clockwise / counterclockwise |
| W | Toggle wire tool |
| P | Toggle parallel tool |
| N | New note |
| Esc | Cancel the current tool or wire |
| Enter | Finish a 45-degree wire |
| Delete / Backspace | Delete selection |
| ? | Toggle the help panel |

Shift-click adds or removes components from the selection, and Ctrl/Cmd-click does the same for wires.

## Waveform viewer

Open the waveform window from the toolbar. Right-click a pin or a connected wire and choose **Add to Waveform** to watch it.

- Click in the plot to jump to that tick.
- Scroll to zoom the time axis, and Shift-scroll to pan. **Follow** returns to the current time.
- Pick a watched signal and a condition (rises, falls, becomes X, becomes Z), then click **Break** to add a breakpoint. **Run to** plays until a breakpoint is hit.
- Pulses shorter than 2 ticks are marked in pink.
- Drag the header to float the window, drop it near the bottom edge to dock it, and resize it from the bottom-right corner. Its position and size are remembered.
- **Clear** removes all watched signals and breakpoints.

### Critical path

The window header shows the critical path delay in ticks. Click **Show critical** to highlight that path in gold on the schematic. The highlight is off by default and hidden while the window is closed.

## Modules

1. Click New module and enter a name. Names must be valid Verilog identifiers and cannot be `top`.
2. Add input, output and inout ports, and build the circuit inside.
3. Click Finish module to save it.
4. Select the module in the dropdown and click Add to place an instance in the top circuit or inside another module.

Existing instances update when you change a module's ports. Renaming or removing a port breaks wires attached to it in other circuits, so treat published port names as stable. A module cannot instantiate itself, directly or indirectly, and a module that is in use cannot be removed.

While editing a module the simulation is paused, since there is nothing to drive it.

## Saving and loading

- **Export** writes a `strobe-circuit.json` file with the top circuit, all modules, notes, the viewport and its testbench. The current file format version is 14, and older versions still load.
- **Import** merges a file into the current workspace. Imported circuits are placed to the right of existing content, and modules that collide by name get an `_imported` suffix, unless the module is identical to one already loaded, in which case it is reused.
- Projects are limited to 1 MiB.

## Testbenches

Open **Testbench** in the simulation toolbar. Search the signal picker by component type, ID or pin; click a result to insert its reference at the script cursor. It shows up to 100 matches at a time, so refine the search for large circuits. Declare short aliases, schedule switch or button values, and assert signal values at exact simulator ticks:

```
input A = switch#1
input B = switch#2
output Y = output#4

set A=1 at t=10
set B=1 at t=10
assert Y=0 at t=10
assert Y must be 1 at t=12
```

Values may be `0`, `1`, `X` or `Z`; `expect` may be used instead of `assert`. Assertions are evaluated after events at that tick, so gate and component propagation delays still apply. The testbench runs from tick 0 and is saved in the circuit JSON. Importing a project with a testbench loads its script and updates component references if IDs need remapping. Running it pauses playback and restores the interactive simulation and input history when checks finish. Test scripts are limited to 2,000 lines, 65,536 characters and 100,000 ticks.

## Standard library

The standard library is a single JSON file at `stdlib/std.json`. It is fetched at startup and merged in as modules only, and the top circuit in the file is ignored. The file must be self-contained: every module it instantiates must be defined in the same file, and dependencies must be defined before the modules that use them.

Library modules use the `std_` prefix. The current modules are:

| Module | Description |
| --- | --- |
| `std_Mux4to1` | 4-to-1 multiplexer. Inputs D0-D3 and select lines S0-S1; output Y. |
| `std_DeMux1to2` | 1-to-2 demultiplexer. Inputs D and S; outputs I0-I1. |
| `std_Decoder2to4` | Enabled 2-to-4 decoder. Inputs I0-I1 and EN; outputs Y0-Y3. |
| `std_Decoder3to8` | 3-to-8 decoder. Inputs A-C; outputs Y0-Y7. |
| `std_Comparator4` | 4-bit comparator. Inputs A0-A3 and B0-B3; outputs A_Eq_B, A_Gt_B and A_Lt_B. |
| `std_TFF` | T flip-flop. Inputs CLK and T; outputs Q and Q_. |
| `std_DeMux1to4` | 1-to-4 demultiplexer. Inputs D and select lines S0-S1; outputs I0-I3. |
| `std_Mux8to1` | 8-to-1 multiplexer. Inputs D0-D7 and select lines S0-S2; output Y. |
| `std_SyncCounter4` | 4-bit synchronous counter. Input CLK; outputs Q0-Q3. |
| `std_FullAdder` | Full adder. Inputs A, B, Cin. Outputs S, Cout. |
| `std_Adder4` | 4-bit ripple-carry adder. Inputs A0-A3, B0-B3, Cin. Outputs S0-S3, Cout. |
| `std_Register4` | 4-bit latch-based register. Inputs D0-D3, W (write enable), R (read gate). Outputs O0-O3. |

### Updating the library

1. Edit or add modules in the app. Everything already loaded stays in the workspace.
2. Clear the top circuit.
3. Shift-click Export. A plain export omits modules loaded from the library, which would drop them from the file if you saved over `std.json`.
4. Open the file and confirm that every module name is present before saving it as `stdlib/std.json`.
5. Commit the file. The diff is the best check that nothing disappeared.

Do not rename or remove ports on library modules once other modules or saved projects use them.

## Verilog import

Use the Verilog import button to load a `.v` or `.verilog` file. The result is added to the current workspace, and it can instantiate standard library modules. Errors report a line number, and warnings are written to the browser console.

Only a subset of Verilog is supported. Procedural code is limited to `begin`/`end`, `if`/`else` and assignments, so `case` is rejected. An exported file is not guaranteed to import again, particularly if it uses clocks or RAM.

## Verilog export

Use the Verilog export button to write `strobe-circuit.v`. Library modules are left out by default. Shift-click to include them, which gives a self-contained file for a simulator.

How the circuit maps to Verilog:

- Each module becomes a `module`, emitted in dependency order, and the top circuit becomes `module top`.
- In `top`, switches and buttons become input ports (`sw<id>`, `btn<id>`), and outputs and seven-segment pins become output ports (`out<id>`, `seg<id>_d<n>`).
- Inside other modules, switches become constants at their current value and buttons become constants at their idle value.
- Gates, tri-state buffers, muxes and adders become `assign` statements.
- Flip-flops and latches become `always` blocks writing a private `reg`, initialized to 0 to match the simulator.
- RAM becomes a `reg` array with a combinational read and a rising-edge write.
- Clocks become simulation-only `always #half` generators.
- Pixel matrix displays have no Verilog equivalent and are emitted as a comment.

### Known differences from the simulator

- Propagation delays are not exported, so timing and glitch behavior differ. Settled values match.
- The simulator turns Z into X at gate and flip-flop inputs, and only treats a clean 0 to 1 transition as a clock edge. Verilog is more permissive, so differences appear only when inputs are floating or unknown.
- Clock generators are not synthesizable.
- Port and module names are not checked against Verilog reserved words.

### Testing an export

Install Icarus Verilog, write a testbench for the module, and run:

```
iverilog -s tb -o sim tb.v strobe-circuit.v
vvp sim
```

Use `-s tb` to make the testbench the root module. Compare results against a testbench with exhaustive input checks where the input space is small, as with the adder.

## Limits

| Limit | Value |
| --- | --- |
| Nets | 4096 |
| Components per circuit | 4096 |
| Module definitions | 256 |
| Module hierarchy depth | 64 |
| Expanded module instances | 4096 |
| Flattened primitives | 16384 |
| Total RAM words | 131072 |
| Wires per circuit | 8192 |
| Notes per circuit | 512 |
| Project file size | 1 MiB |

## Simulation model

- Logic values are 0, 1, X (unknown or contention) and Z (high impedance).
- A net's value is resolved from all of its drivers. Conflicting 0 and 1 drivers give X, and Z drivers are ignored unless every driver is Z.
- Gates treat Z inputs as X. A 0 input to an AND, or a 1 input to an OR, still resolves to a definite output.
- Primitives schedule their outputs after a propagation delay. A newer scheduled value from the same driver cancels an older pending one, which filters glitches shorter than the delay.
- Flip-flops and latches start at 0. Flip-flops trigger on a clean transition of the clock on the selected edge.
- RAM reads are combinational, writes happen on the rising clock edge when write-enable is 1, and unwritten words are 0.
- The matrix display writes on a rising clock edge. FILL takes priority over PLOT.