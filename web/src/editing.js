// Selection editing: delete, copy/paste, bundles.

import { app, modules, selectedNodeIds, selectedWireIndices } from "./app.js";
import { GRID, MAX_NETS, MAX_NODES } from "./constants.js";
import { snap } from "./geometry.js";
import { syncCircuit } from "./netlist.js";
import {
  allocNet,
  getModulePortSpecs,
  makeNode,
  rotateSelectedNode,
  setNodeRotation,
  unifyNets,
} from "./nodes.js";
import { rebuildWasmAndDriveSwitches } from "./sim.js";
import { pruneWireJunctions } from "./wire-geometry.js";

export function deleteSelected() {
  if (app.selectedNoteId !== null) {
    app.notes = app.notes.filter((note) => note.id !== app.selectedNoteId);
    app.activeCircuit.notes = app.notes;
    app.selectedNoteId = null;
    return;
  }

  if (selectedWireIndices.size > 0) {
    app.wires = app.wires.filter((_, index) => !selectedWireIndices.has(index));
    app.activeCircuit.wires = app.wires;
    pruneWireBundles(app.wires);
    pruneWireJunctions(app.wires);
    selectedWireIndices.clear();
    syncCircuit();
    return;
  }

  if (selectedNodeIds.size > 0) {
    const selectedPins = new Set(
      app.nodes
        .filter((node) => selectedNodeIds.has(node.id))
        .flatMap((node) => node.pins.map((pin) => pin.id))
    );
    app.wires = app.wires.filter(
      (wire) =>
        !selectedPins.has(wire.fromPin?.id) &&
        !selectedPins.has(wire.toPin?.id)
    );
    app.activeCircuit.wires = app.wires;
    app.nodes = app.nodes.filter((node) => !selectedNodeIds.has(node.id));
    app.activeCircuit.nodes = app.nodes;
    clearNodeSelection();
    selectedWireIndices.clear();
    pruneWireJunctions(app.wires);
    pruneWireBundles(app.wires);
    syncCircuit();
  }
}

function nodeCloneProperties(node) {
  if (node.type === "switch") return { value: node.value };
  if (node.type === "button") return { activeHigh: node.activeHigh };
  if (["and", "or", "xor"].includes(node.type)) {
    return { inputCount: node.pins.length - 1 };
  }
  if (node.type === "clock") return { halfPeriod: node.halfPeriod };
  if (node.type === "dff") {
    return { risingEdge: node.risingEdge, delay: node.delay };
  }
  if (node.type === "jkff") {
    return { risingEdge: node.risingEdge, delay: node.delay };
  }
  if (node.type === "memory") {
    return {
      addressWidth: node.addressWidth,
      wordWidth: node.wordWidth,
      hexImage: node.hexImage,
    };
  }
  if (node.type === "matrix") return { size: node.size };
  if (node.type === "port") {
    return { name: node.name, direction: node.direction };
  }
  if (node.type === "moduleInstance") {
    const module = modules.get(node.moduleName);
    if (!module) throw new Error(`Unknown module '${node.moduleName}'`);
    return { moduleName: node.moduleName, ports: getModulePortSpecs(module) };
  }
  return {};
}

export function copySelectedNode() {
  const selectedNodes = app.nodes.filter((node) => selectedNodeIds.has(node.id));
  if (selectedNodes.length === 0) return false;
  const selectedPinIds = new Set(
    selectedNodes.flatMap((node) => node.pins.map((pin) => pin.id))
  );
  app.copiedSelection = {
    nodes: structuredClone(selectedNodes),
    wires: app.wires
      .filter(
        (wire) =>
          wire.fromPin &&
          wire.toPin &&
          selectedPinIds.has(wire.fromPin.id) &&
          selectedPinIds.has(wire.toPin.id)
      )
      .map((wire) => ({
        fromPinId: wire.fromPin.id,
        toPinId: wire.toPin.id,
        netId: wire.netId,
        ...(wire.routePoints === undefined
          ? {}
          : { routePoints: structuredClone(wire.routePoints) }),
      })),
  };
  app.statusMessage = `Copied ${selectedNodes.length} component${selectedNodes.length === 1 ? "" : "s"}`;
  return true;
}

export function pasteCopiedSelection() {
  if (!app.copiedSelection || app.copiedSelection.nodes.length === 0) return false;
  const sourceNodes = app.copiedSelection.nodes;
  const requiredNets = sourceNodes.reduce(
    (count, node) => count + node.pins.length,
    0
  );
  if (app.nodes.length + sourceNodes.length > MAX_NODES) {
    throw new Error(`Circuit cannot contain more than ${MAX_NODES} components`);
  }
  if (app.nextNetId + requiredNets > MAX_NETS) {
    throw new Error(`Circuit exceeds the prototype ${MAX_NETS}-net limit`);
  }
  const minX = Math.min(...sourceNodes.map((node) => node.x));
  const minY = Math.min(...sourceNodes.map((node) => node.y));
  const offsetX = snap(minX + GRID * 2) - minX;
  const offsetY = snap(minY + GRID * 2) - minY;
  const clones = [];
  const pinMap = new Map();

  for (const source of sourceNodes) {
    if (source.type === "moduleInstance" && !modules.has(source.moduleName)) {
      throw new Error(`Unknown module '${source.moduleName}'`);
    }
    const clone = makeNode(
      source.type,
      app.nextNodeId++,
      source.x + offsetX,
      source.y + offsetY,
      nodeCloneProperties(source),
      allocNet
    );
    setNodeRotation(clone, source.rotation);
    clone.x = source.x + offsetX;
    clone.y = source.y + offsetY;
    for (const sourcePin of source.pins) {
      const clonePin = clone.pins.find(
        (pin) => pin.id.slice(pin.id.indexOf(":") + 1) ===
          sourcePin.id.slice(sourcePin.id.indexOf(":") + 1)
      );
      if (!clonePin) throw new Error(`Could not map pin '${sourcePin.id}'`);
      pinMap.set(sourcePin.id, clonePin);
    }
    clones.push(clone);
  }

  app.nodes.push(...clones);
  for (const sourceWire of app.copiedSelection.wires) {
    const fromPin = pinMap.get(sourceWire.fromPinId);
    const toPin = pinMap.get(sourceWire.toPinId);
    if (!fromPin || !toPin) continue;
    unifyNets(fromPin.netId, toPin.netId);
    app.wires.push({
      fromPin,
      toPin,
      netId: fromPin.netId,
      ...(sourceWire.routePoints === undefined
        ? {}
        : {
            routePoints: sourceWire.routePoints.map((point) => ({
              x: point.x + offsetX,
              y: point.y + offsetY,
            })),
          }),
    });
  }
  selectedWireIndices.clear();
  selectedNodeIds.clear();
  for (const node of clones) selectedNodeIds.add(node.id);
  app.selectedNodeId = clones[clones.length - 1].id;
  rebuildWasmAndDriveSwitches();
  app.statusMessage = `Pasted ${clones.length} component${clones.length === 1 ? "" : "s"}`;
  return true;
}

export function selectNode(id) {
  app.selectedNoteId = null;
  selectedNodeIds.clear();
  selectedNodeIds.add(id);
  app.selectedNodeId = id;
}

export function clearNodeSelection() {
  selectedNodeIds.clear();
  app.selectedNodeId = null;
}

export function pruneWireBundles(candidateWires) {
  const counts = new Map();
  for (const wire of candidateWires) {
    if (wire.bundleId !== undefined) {
      counts.set(wire.bundleId, (counts.get(wire.bundleId) ?? 0) + 1);
    }
  }
  for (const wire of candidateWires) {
    if (wire.bundleId !== undefined && counts.get(wire.bundleId) < 2) {
      delete wire.bundleId;
    }
  }
}

function bundleSelectedWires() {
  if (selectedWireIndices.size < 2) return;
  const bundleId =
    Math.max(0, ...app.wires.map((wire) => wire.bundleId ?? 0)) + 1;
  if (!Number.isSafeInteger(bundleId)) {
    throw new Error("No more bus bundle IDs are available");
  }
  for (const index of selectedWireIndices) app.wires[index].bundleId = bundleId;
  pruneWireBundles(app.wires);
  app.statusMessage = `Bundled ${selectedWireIndices.size} wires`;
}

function unbundleSelectedWires() {
  for (const index of selectedWireIndices) {
    delete app.wires[index].bundleId;
  }
  pruneWireBundles(app.wires);
}

document.getElementById("btn-delete").onclick = deleteSelected;

document.getElementById("btn-rotate-ccw").onclick = () => rotateSelectedNode(-90);
document.getElementById("btn-rotate-cw").onclick = () => rotateSelectedNode(90);
document.getElementById("btn-bundle").onclick = () => {
  try {
    bundleSelectedWires();
  } catch (error) {
    window.alert(`Could not bundle wires: ${error.message}`);
  }
};
document.getElementById("btn-unbundle").onclick = unbundleSelectedWires;
