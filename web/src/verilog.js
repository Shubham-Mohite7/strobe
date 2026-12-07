// Verilog import and export.

import { VerilogError, verilogToProject } from "../verilog-import.js";
import { app, modules, rootCircuit, stdlibModuleNames } from "./app.js";
import { STATE_ONE } from "./constants.js";
import { scheduleCommit } from "./history.js";
import { storeActiveCircuitState } from "./module-editor.js";
import { computeNetAssignments } from "./netlist.js";
import { appendCircuitProject, stdlibOnly } from "./project.js";
import { readCircuitProject } from "./serialization.js";

async function importVerilogFile(file) {
  if (!file) return;

  const text = await file.text();

  try {
    const knownModules =
      typeof stdlibModuleNames !== "undefined" ? stdlibModuleNames : undefined;
    const options = knownModules ? { knownModules } : {};

    // Convert Verilog text into a Strobe project object
    const { data: projectData, warnings } = verilogToProject(text, options);

    if (Array.isArray(warnings) && warnings.length > 0) {
      console.warn("Verilog import warnings:\n" + warnings.join("\n"));
    }

    // Validate and load project structure using Strobe's core project reader
    const project = readCircuitProject(projectData, stdlibOnly());

    // Append the imported Verilog circuit and its modules to the current workspace
    appendCircuitProject(project);

    if (typeof app.statusMessage !== "undefined") {
      app.statusMessage = `Successfully imported Verilog file: ${file.name}`;
    }
    if (typeof scheduleCommit === "function") {
      scheduleCommit();
    }
  } catch (err) {
    if (typeof VerilogError !== "undefined" && err instanceof VerilogError) {
      const message = `Verilog Import Error (Line ${err.line ?? "?"}): ${err.rawMessage ?? err.message}`;
      if (typeof window.assert === "function") {
        window.assert(false, message);
      } else {
        window.alert(message);
      }
    } else {
      window.alert(`Import failed: ${err?.message ?? String(err)}`);
    }
    throw err;
  }
}

const verilogFileInput = document.createElement("input");
verilogFileInput.type = "file";
verilogFileInput.accept = ".v,.verilog";
verilogFileInput.style.display = "none";
document.body.appendChild(verilogFileInput);

// Bind to toolbar button with id "btn-import-verilog"
document.getElementById("btn-import-verilog")?.addEventListener("click", () => {
  verilogFileInput.click();
});

verilogFileInput.addEventListener("change", async () => {
  const file = verilogFileInput.files?.[0];
  if (!file) return;

  try {
    await importVerilogFile(file);
  } catch (error) {
    console.error(error);
  } finally {
    verilogFileInput.value = "";
  }
});

function circuitToVerilog(circuit, moduleName, isTop) {
  const { pinToNet, netCount } = computeNetAssignments(circuit.nodes, circuit.wires);
  const netName = Array.from({ length: netCount }, (_, i) => `n${i}`);
  const P = (node, i) => netName[pinToNet.get(node.pins[i].id)];

  // Pass 1: ports. A net touching a port takes that port's name.
  const ports = [];
  const aliases = [];
  const claimed = new Set();
  const addPort = (name, dir, node, pinIndex) => {
    const net = pinToNet.get(node.pins[pinIndex].id);
    ports.push({ name, dir });
    if (!claimed.has(net)) {
      claimed.add(net);
      netName[net] = name;
    } else {
      aliases.push(
        dir === "output"
          ? `assign ${name} = ${netName[net]};`
          : `assign ${netName[net]} = ${name};`
      );
    }
  };
  for (const node of circuit.nodes) {
    if (node.type === "port") addPort(node.name, node.direction, node, 0);
    else if (isTop && node.type === "switch") addPort(`sw${node.id}`, "input", node, 0);
    else if (isTop && node.type === "button") addPort(`btn${node.id}`, "input", node, 0);
    else if (isTop && node.type === "output") addPort(`out${node.id}`, "output", node, 0);
    else if (isTop && node.type === "sevenSegment") {
      node.pins.forEach((_, i) => addPort(`seg${node.id}_d${i}`, "output", node, i));
    }
  }

  // Pass 2: bodies
  const regs = [];
  const body = [];
  for (const node of circuit.nodes) {
    const id = node.id;
    const last = node.pins.length - 1;
    switch (node.type) {
      case "and": case "or": case "xor":
      case "nand": case "nor": case "xnor": {
        const op = { and: "&", or: "|", xor: "^", nand: "&", nor: "|", xnor: "^" }[node.type];
        const inverted = node.type === "nand" || node.type === "nor" || node.type === "xnor";
        const ins = node.pins.slice(0, -1).map((_, i) => P(node, i));
        const expr = ins.join(` ${op} `);
        body.push(`assign ${P(node, last)} = ${inverted ? `~(${expr})` : expr};`);
        break;
      }
      case "not":
        body.push(`assign ${P(node, 1)} = ~${P(node, 0)};`);
        break;
      case "halfAdder":
        body.push(`assign ${P(node, 2)} = ${P(node, 0)} ^ ${P(node, 1)};`);
        body.push(`assign ${P(node, 3)} = ${P(node, 0)} & ${P(node, 1)};`);
        break;
      case "mux2":
        body.push(`assign ${P(node, 3)} = ${P(node, 2)} ? ${P(node, 1)} : ${P(node, 0)};`);
        break;
      case "triBuf":
        body.push(`assign ${P(node, 2)} = ${P(node, 1)} ? ${P(node, 0)} : 1'bz;`);
        break;
      case "power":
        body.push(`assign ${P(node, 0)} = 1'b1;`);
        break;
      case "ground":
        body.push(`assign ${P(node, 0)} = 1'b0;`);
        break;
      case "switch":
        if (!isTop) body.push(`assign ${P(node, 0)} = 1'b${node.value === STATE_ONE ? 1 : 0};`);
        break;
      case "button":
        if (!isTop) body.push(`assign ${P(node, 0)} = 1'b${node.activeHigh ? 0 : 1};`); // idle value
        break;
      case "clock": {
        const clk = `clk${id}`;
        regs.push(`reg ${clk} = 1'b0;`);
        body.push(`always #${node.halfPeriod} ${clk} = ~${clk}; // simulation only`);
        body.push(`assign ${P(node, 0)} = ${clk};`);
        break;
      }
      case "dff": {
        regs.push(`reg r${id} = 1'b0;`);
        body.push(`always @(${node.risingEdge ? "posedge" : "negedge"} ${P(node, 1)}) r${id} <= ${P(node, 0)};`);
        body.push(`assign ${P(node, 2)} = r${id};`);
        break;
      }
      case "dlatch": {
        regs.push(`reg r${id} = 1'b0;`);
        body.push(`always @(*) if (${P(node, 1)}) r${id} = ${P(node, 0)};`);
        body.push(`assign ${P(node, 2)} = r${id};`);
        break;
      }
      case "jkff": {
        regs.push(`reg r${id} = 1'b0;`);
        body.push(
          `always @(${node.risingEdge ? "posedge" : "negedge"} ${P(node, 2)})`,
          `  case ({${P(node, 0)}, ${P(node, 1)}})`,
          `    2'b01: r${id} <= 1'b0;`,
          `    2'b10: r${id} <= 1'b1;`,
          `    2'b11: r${id} <= ~r${id};`,
          `    default: ;`,
          `  endcase`
        );
        body.push(`assign ${P(node, 3)} = r${id};`, `assign ${P(node, 4)} = ~r${id};`);
        break;
      }
      case "memory": {
        const aw = node.addressWidth, ww = node.wordWidth, depth = 2 ** aw;
        const addr = `{${node.pins.slice(0, aw).map((_, i) => P(node, i)).reverse().join(", ")}}`;
        const din = `{${node.pins.slice(aw, aw + ww).map((_, i) => P(node, aw + i)).reverse().join(", ")}}`;
        const we = P(node, aw + ww);
        const clk = P(node, aw + ww + 1);
        const dout = `{${node.pins.slice(aw + ww + 2).map((_, i) => P(node, aw + ww + 2 + i)).reverse().join(", ")}}`;
        regs.push(`reg [${ww - 1}:0] mem${id} [0:${depth - 1}];`, `integer i${id};`);
        body.push(`initial begin`);
        body.push(`  for (i${id} = 0; i${id} < ${depth}; i${id} = i${id} + 1) mem${id}[i${id}] = 0;`);
        const words = node.hexImage ? node.hexImage.split("\n") : [];
        words.forEach((w, i) => body.push(`  mem${id}[${i}] = ${ww}'h${w};`));
        body.push(`end`);
        body.push(`always @(posedge ${clk}) if (${we}) mem${id}[${addr}] <= ${din};`);
        body.push(`assign ${dout} = mem${id}[${addr}];`);
        break;
      }
      case "moduleInstance": {
        const conns = node.pins.map((pin, i) => `.${pin.portName}(${P(node, i)})`);
        body.push(`${node.moduleName} u${id} (${conns.join(", ")});`);
        break;
      }
      case "matrix":
        body.push(`// matrix display #${id} has no Verilog equivalent (skipped)`);
        break;
      default:
        break; // port, output, sevenSegment handled as ports or ignored
    }
  }

  const portDecls = ports.map((p) => `${p.dir} wire ${p.name}`);
  const wires = netName.filter((_, i) => !claimed.has(i)).map((n) => `wire ${n};`);
  return [
    `module ${moduleName}${portDecls.length ? `(\n  ${portDecls.join(",\n  ")}\n)` : "()"};`,
    ...wires.map((l) => `  ${l}`),
    ...regs.map((l) => `  ${l}`),
    ...aliases.map((l) => `  ${l}`),
    ...body.map((l) => `  ${l}`),
    `endmodule`,
    "",
  ].join("\n");
}

function exportVerilogText(includeStdlib = false) {
  storeActiveCircuitState();
  const order = [];
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const n of modules.get(name).nodes) {
      if (n.type === "moduleInstance") visit(n.moduleName);
    }
    order.push(name);
  };
  for (const name of modules.keys()) visit(name);

  const parts = ["// Generated by Strobe\n"];
  for (const name of order) {
    if (!includeStdlib && stdlibModuleNames.has(name)) continue;
    parts.push(circuitToVerilog(modules.get(name), name, false));
  }
  parts.push(circuitToVerilog(rootCircuit, "top", true));
  return parts.join("\n");
}

function exportVerilogFile(includeStdlib = false) {
  const blob = new Blob([exportVerilogText(includeStdlib)], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "strobe-circuit.v";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

document.getElementById("btn-export-verilog")?.addEventListener("click", (e) => {
  try {
    exportVerilogFile(e.shiftKey); // Shift includes stdlib modules
  } catch (error) {
    window.alert(`Verilog export failed: ${error.message}`);
  }
});
