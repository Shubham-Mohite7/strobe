// Reusable modules: edit mode, ports, instances, library controls.

import { app, camera, interaction, modules, rootCircuit, selectedWireIndices } from "./app.js";
import { clearNodeSelection, pruneWireBundles } from "./editing.js";
import { snap } from "./geometry.js";
import {
  applyNetAssignments,
  computeNetAssignments,
  recomputeNets,
  syncCircuit,
} from "./netlist.js";
import { allocNet, getModulePortSpecs, makeNode, setNodeRotation } from "./nodes.js";
import { rebuildWasmAndDriveSwitches } from "./sim.js";

export function validIdentifier(name) {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_$]*$/.test(name);
}

export function storeActiveCircuitState() {
  app.activeCircuit.nextNodeId = app.nextNodeId;
  app.activeCircuit.nextNoteId = app.nextNoteId;
  app.activeCircuit.viewport = { ...camera };
}

export function updateModuleControls() {
  const select = document.getElementById("sel-module");
  const selectedName = select.value;
  select.replaceChildren(new Option("Module library", ""));
  for (const name of modules.keys()) {
    select.add(new Option(name, name));
  }
  if (modules.has(selectedName)) select.value = selectedName;

  const editing = app.editingModuleName !== null;
  document.getElementById("btn-edit-module").disabled =
    editing || !modules.has(select.value);
  document.getElementById("btn-add-module").disabled = !modules.has(select.value);
  document.getElementById("btn-remove-module").disabled =
    editing || !modules.has(select.value);
  document.getElementById("btn-new-module").hidden = editing;
  document.getElementById("module-library-controls").hidden = editing;
  document.getElementById("module-edit-controls").hidden = !editing;
}

function activateCircuit(circuit, moduleName = null) {
  storeActiveCircuitState();
  app.activeCircuit = circuit;
  app.nodes = circuit.nodes;
  app.wires = circuit.wires;
  circuit.notes ??= [];
  app.notes = circuit.notes;
  app.nextNoteId = circuit.nextNoteId || 1;
  app.selectedNoteId = null;
  interaction.dragNote = null;
  app.nextNodeId = circuit.nextNodeId || 1;
  app.editingModuleName = moduleName;
  Object.assign(camera, circuit.viewport ?? { x: 300, y: 80, zoom: 1 });
  selectedWireIndices.clear();
  clearNodeSelection();
  interaction.mode = "idle";
  interaction.dragNode = null;
  if (interaction.heldButton) { interaction.heldButton.pressed = false; interaction.heldButton = null; }
  interaction.wireStart = null;
  interaction.branchSource = null;
  recomputeNets();
  if (!app.editingModuleName) rebuildWasmAndDriveSwitches();
  updateModuleControls();
}

function moduleDependsOn(moduleName, targetName, seen = new Set()) {
  if (moduleName === targetName) return true;
  if (seen.has(moduleName)) return false;
  seen.add(moduleName);
  const module = modules.get(moduleName);
  return Boolean(
    module &&
      module.nodes.some(
        (node) =>
          node.type === "moduleInstance" &&
          moduleDependsOn(node.moduleName, targetName, seen)
      )
  );
}

function createModuleInstanceNode(moduleName, x, y) {
  const module = modules.get(moduleName);
  if (!module) throw new Error(`Unknown module '${moduleName}'`);
  if (app.editingModuleName && moduleDependsOn(moduleName, app.editingModuleName)) {
    throw new Error("Module instantiation would create a recursive hierarchy");
  }
  const id = app.nextNodeId++;
  const node = makeNode(
    "moduleInstance",
    id,
    snap(x),
    snap(y),
    { moduleName, ports: getModulePortSpecs(module) },
    allocNet
  );
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function addModulePort(direction) {
  if (!app.editingModuleName) return;
  const name = window.prompt(`Name for ${direction} port`);
  if (name === null) return;
  if (!validIdentifier(name)) {
    window.alert("Port names must be valid Verilog identifiers");
    return;
  }
  if (app.nodes.some((node) => node.type === "port" && node.name === name)) {
    window.alert(`Port '${name}' already exists`);
    return;
  }

  const sameDirection = app.nodes.filter(
    (node) => node.type === "port" && node.direction === direction
  ).length;
  const x = direction === "output" ? 640 : 120;
  const y = 160 + sameDirection * 120;
  const id = app.nextNodeId++;
  app.nodes.push(
    makeNode("port", id, snap(x), snap(y), { name, direction }, allocNet)
  );
  syncCircuit();
}

function replaceModuleInstanceInterfaces(moduleName) {
  const module = modules.get(moduleName);
  const portSpecs = getModulePortSpecs(module);
  const circuits = [rootCircuit, ...modules.values()];
  for (const circuit of circuits) {
    for (const instance of circuit.nodes) {
      if (instance.type !== "moduleInstance" || instance.moduleName !== moduleName) {
        continue;
      }

      const oldPins = new Map(instance.pins.map((pin) => [pin.portName, pin]));
      const replacement = makeNode(
        "moduleInstance",
        instance.id,
        instance.x,
        instance.y,
        { moduleName, ports: portSpecs },
        () => 0
      );
      setNodeRotation(replacement, instance.rotation);
      replacement.x = instance.x;
      replacement.y = instance.y;
      const newPins = new Map(replacement.pins.map((pin) => [pin.portName, pin]));
      for (const [name, pin] of newPins) {
        if (oldPins.has(name)) pin.netId = oldPins.get(name).netId;
      }

      const pinReplacement = new Map(
        [...oldPins].map(([name, pin]) => [pin, newPins.get(name)])
      );
      circuit.wires = circuit.wires.filter((wire) => {
        const fromMapped = wire.fromPin && pinReplacement.has(wire.fromPin);
        const toMapped = wire.toPin && pinReplacement.has(wire.toPin);
        const from = wire.fromPin && pinReplacement.get(wire.fromPin);
        const to = wire.toPin && pinReplacement.get(wire.toPin);
        if ((fromMapped && !from) || (toMapped && !to)) return false;
        if (fromMapped) wire.fromPin = from;
        if (toMapped) wire.toPin = to;
        return true;
      });
      pruneWireBundles(circuit.wires);

      instance.baseW = replacement.baseW;
      instance.baseH = replacement.baseH;
      instance.w = replacement.w;
      instance.h = replacement.h;
      instance.pins = replacement.pins;
    }
  }
  if (app.activeCircuit !== rootCircuit) app.wires = app.activeCircuit.wires;
}

function finishModuleEdit() {
  if (!app.editingModuleName) return;
  const name = app.editingModuleName;
  storeActiveCircuitState();
  replaceModuleInstanceInterfaces(name);
  for (const circuit of [rootCircuit, ...modules.values()]) {
    const graph = computeNetAssignments(circuit.nodes, circuit.wires);
    applyNetAssignments(circuit.wires, graph);
    circuit.nextNodeId = circuit.nextNodeId || 1;
  }
  const selectedModule = name;
  activateCircuit(rootCircuit);
  document.getElementById("sel-module").value = selectedModule;
  app.statusMessage = `Module '${name}' saved`;
}

function createReusableModule() {
  const name = window.prompt("Verilog-style module name");
  if (name === null) return;
  if (!validIdentifier(name) || name === "top") {
    window.alert("Module names must be valid identifiers other than 'top'");
    return;
  }
  if (modules.has(name)) {
    window.alert(`Module '${name}' already exists`);
    return;
  }
  const module = { name, nodes: [], wires: [], notes: [], nextNodeId: 1, nextNoteId: 1 };
  modules.set(name, module);
  activateCircuit(module, name);
  document.getElementById("sel-module").value = name;
  updateModuleControls();
}

function removeSelectedModule() {
  const select = document.getElementById("sel-module");
  const name = select.value;
  if (!modules.has(name) || app.editingModuleName) return;

  const referencedBy = [];
  if (rootCircuit.nodes.some(
    (node) => node.type === "moduleInstance" && node.moduleName === name
  )) {
    referencedBy.push("top");
  }
  for (const [moduleName, module] of modules) {
    if (
      module.nodes.some(
        (node) => node.type === "moduleInstance" && node.moduleName === name
      )
    ) {
      referencedBy.push(moduleName);
    }
  }
  if (referencedBy.length > 0) {
    window.alert(
      `Cannot remove module '${name}'; it is used by: ${referencedBy.join(", ")}. Remove those instances first.`
    );
    return;
  }

  if (!window.confirm(`Remove module '${name}'?`)) return;
  modules.delete(name);
  updateModuleControls();
  app.statusMessage = `Module '${name}' removed`;
}

const moduleSelect = document.getElementById("sel-module");
moduleSelect.onchange = updateModuleControls;
document.getElementById("btn-new-module").onclick = createReusableModule;
document.getElementById("btn-remove-module").onclick = removeSelectedModule;
document.getElementById("btn-edit-module").onclick = () => {
  const module = modules.get(moduleSelect.value);
  if (module) activateCircuit(module, module.name);
};
document.getElementById("btn-finish-module").onclick = finishModuleEdit;
document.getElementById("btn-port-input").onclick = () => addModulePort("input");
document.getElementById("btn-port-output").onclick = () => addModulePort("output");
document.getElementById("btn-port-inout").onclick = () => addModulePort("inout");
document.getElementById("btn-add-module").onclick = () => {
  const name = moduleSelect.value;
  if (!modules.has(name)) return;
  try {
    createModuleInstanceNode(name, 420, 240);
  } catch (error) {
    window.alert(`Could not add module: ${error.message}`);
  }
};
