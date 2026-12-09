// Entry point: boot the app.

import { app } from "./src/app.js";
import { resetHistory } from "./src/history.js";
import { updateModuleControls } from "./src/module-editor.js";
import { createGateNode, createSwitchNode, unifyNets } from "./src/nodes.js";
import { loadStdlib } from "./src/project.js";
import { render } from "./src/render.js";
import { EMBED, enterEmbedMode, loadFromHash } from "./src/share.js";
import { rebuildWasmAndDriveSwitches } from "./src/sim.js";
import { toggleTheme } from "./src/theme.js";

// Feature modules: importing them attaches their toolbar / canvas / keyboard listeners.
import "./src/toolbar.js";
import "./src/shortcuts.js";
import "./src/input.js";
import "./src/notes.js";
import "./src/memory.js";
import "./src/module-editor.js";
import "./src/wire-tools.js";
import "./src/editing.js";
import "./src/waveform.js";
import "./src/vcd.js";
import "./src/testbench.js";
import "./src/verilog.js";
import "./src/share.js";
import "./src/history.js";
import "./src/sim.js";
import "./src/diagnostics.js";

await loadStdlib();

// Starter circuit: two switches into an AND gate
const s1 = createSwitchNode(80, 90);
const s2 = createSwitchNode(80, 160);
const g1 = createGateNode("and", 240, 100);
app.wires.push({ fromPin: s1.pins[0], toPin: g1.pins[0], netId: s1.pins[0].netId });
unifyNets(s1.pins[0].netId, g1.pins[0].netId);
app.wires.push({ fromPin: s2.pins[0], toPin: g1.pins[1], netId: s2.pins[0].netId });
unifyNets(s2.pins[0].netId, g1.pins[1].netId);
rebuildWasmAndDriveSwitches();
updateModuleControls();
if (EMBED) enterEmbedMode();
await loadFromHash();
resetHistory();

requestAnimationFrame(render);
