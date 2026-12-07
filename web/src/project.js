// Project load/replace/append, stdlib loading, and JSON file import/export.

import {
  app,
  camera,
  inputLog,
  interaction,
  modules,
  rootCircuit,
  selectedWireIndices,
  stdlibModuleNames,
} from "./app.js";
import {
  MAX_MODULES,
  MAX_NODES,
  MAX_NOTES,
  MAX_PROJECT_BYTES,
  MAX_U32,
  STDLIB_URL,
  SWITCH_DRIVER_BASE,
} from "./constants.js";
import { clearNodeSelection } from "./editing.js";
import { snap } from "./geometry.js";
import { scheduleCommit } from "./history.js";
import { updateModuleControls } from "./module-editor.js";
import {
  applyNetAssignments,
  computeNetAssignments,
  flattenCircuitGraph,
  recomputeNets,
} from "./netlist.js";
import { getModulePortSpecs, makeNode, setNodeRotation } from "./nodes.js";
import { exportProjectData, readCircuitProject, serializeCircuitGraph } from "./serialization.js";
import { rebuildWasmAndDriveSwitches } from "./sim.js";

export const stdlibOnly = () =>
  new Map([...modules].filter(([name]) => stdlibModuleNames.has(name)));

export function installProject(project, { viewport = false, keepSwitches = null } = {}) {
  app.restoring = true;
  try {
    app.editingModuleName = null;
    app.activeCircuit = rootCircuit;
    Object.assign(rootCircuit, {
      nodes: project.top.nodes,
      wires: project.top.wires,
      notes: project.top.notes,
      nextNodeId: project.top.nextNodeId,
      nextNoteId: project.top.nextNoteId,
    });
    app.nodes = rootCircuit.nodes;
    app.wires = rootCircuit.wires;
    app.notes = rootCircuit.notes;
    app.nextNodeId = rootCircuit.nextNodeId;
    app.nextNoteId = rootCircuit.nextNoteId;

    for (const name of [...modules.keys()]) {
      if (!stdlibModuleNames.has(name)) modules.delete(name);
    }
    for (const [name, module] of project.modules) modules.set(name, module);

    if (viewport) {
      rootCircuit.viewport = { ...project.viewport };
      Object.assign(camera, project.viewport);
    }
    app.testbenchText = project.testbench ?? "";
    const testbenchEditor = document.getElementById("testbench-script");
    if (testbenchEditor) testbenchEditor.value = app.testbenchText;
    document.getElementById("testbench-results")?.replaceChildren();
    const testbenchSummary = document.getElementById("testbench-summary");
    if (testbenchSummary) testbenchSummary.textContent = "";
    if (keepSwitches) {
      for (const node of app.nodes) {
        if (node.type === "switch" && keepSwitches.has(node.id)) {
          node.value = keepSwitches.get(node.id);
        }
      }
    }

    selectedWireIndices.clear();
    clearNodeSelection();
    app.selectedNoteId = null;
    app.wireDrawingDraft = null;
    interaction.mode = "idle";
    interaction.dragNode = null;
    interaction.dragNote = null;
    interaction.wireStart = null;
    interaction.branchSource = null;
    if (interaction.heldButton) {
      interaction.heldButton.pressed = false;
      interaction.heldButton = null;
    }
    inputLog.clear();
    app.rewound = false;

    recomputeNets();
    rebuildWasmAndDriveSwitches();
    updateModuleControls();
  } finally {
    app.restoring = false;
  }
}

function cloneCircuitGraph(source, idForNode, moduleNames, portSpecs, offsetX = 0) {
  const clonedNodes = [];
  const pinMap = new Map();
  let temporaryNetId = 0;
  for (const sourceNode of source.nodes) {
    const properties = {};
    if (sourceNode.type === "switch") properties.value = sourceNode.value;
    if (sourceNode.type === "button") properties.activeHigh = sourceNode.activeHigh;
    if (sourceNode.type === "clock") properties.halfPeriod = sourceNode.halfPeriod;
    if (sourceNode.type === "dff") {
      properties.risingEdge = sourceNode.risingEdge;
      properties.delay = sourceNode.delay;
    }
    if (sourceNode.type === "jkff") {
      properties.risingEdge = sourceNode.risingEdge;
      properties.delay = sourceNode.delay;
    }
    if (sourceNode.type === "memory") {
      properties.addressWidth = sourceNode.addressWidth;
      properties.wordWidth = sourceNode.wordWidth;
      properties.hexImage = sourceNode.hexImage;
    }
    if (sourceNode.type === "matrix") {
      properties.size = sourceNode.size;
    }
    if (["and", "or", "xor"].includes(sourceNode.type)) {
      properties.inputCount = sourceNode.pins.length - 1;
    }
    if (sourceNode.type === "port") {
      properties.name = sourceNode.name;
      properties.direction = sourceNode.direction;
    }
    if (sourceNode.type === "moduleInstance") {
      properties.moduleName = moduleNames.get(sourceNode.moduleName) ?? sourceNode.moduleName;
      properties.ports = portSpecs.get(properties.moduleName);
      if (!properties.ports) throw new Error(`Unknown module '${properties.moduleName}'`);
    }

    const x = sourceNode.x + offsetX;
    if (!Number.isFinite(x)) throw new Error("Imported component position is out of range");
    const cloned = makeNode(
      sourceNode.type,
      idForNode(sourceNode),
      x,
      sourceNode.y,
      properties,
      () => temporaryNetId++
    );
    setNodeRotation(cloned, sourceNode.rotation);
    cloned.x = x;
    cloned.y = sourceNode.y;
    clonedNodes.push(cloned);
    for (let i = 0; i < sourceNode.pins.length; i++) {
      pinMap.set(sourceNode.pins[i].id, cloned.pins[i]);
    }
  }
  const clonedWires = source.wires.map((wire) => {
    const fromPin = wire.fromPin ? pinMap.get(wire.fromPin.id) : null;
    const toPin = wire.toPin ? pinMap.get(wire.toPin.id) : null;
    if ((wire.fromPin && !fromPin) || (wire.toPin && !toPin)) {
      throw new Error("Imported wire references a missing pin");
    }
    return {
      fromPin,
      toPin,
      ...(wire.fromPoint
        ? { fromPoint: { x: wire.fromPoint.x + offsetX, y: wire.fromPoint.y } }
        : {}),
      ...(wire.toPoint
        ? { toPoint: { x: wire.toPoint.x + offsetX, y: wire.toPoint.y } }
        : {}),
      ...(fromPin || toPin ? { netId: fromPin?.netId ?? toPin?.netId } : {}),
      ...(wire.routeX === undefined ? {} : { routeX: wire.routeX + offsetX }),
      ...(wire.routeY === undefined ? {} : { routeY: wire.routeY }),
      ...(wire.routePoints === undefined
        ? {}
        : {
            routePoints: wire.routePoints.map((point) => ({
              x: point.x + offsetX,
              y: point.y,
            })),
          }),
      ...(wire.junctionPoints === undefined
        ? {}
        : {
            junctionPoints: wire.junctionPoints.map((point) => ({
              x: point.x + offsetX,
              y: point.y,
            })),
          }),
      ...(wire.bundleId === undefined ? {} : { bundleId: wire.bundleId }),
    };
  });
  return {
    nodes: clonedNodes,
    wires: clonedWires,
    notes: (source.notes ?? []).map((note) => ({ ...note, x: note.x + offsetX })),
    nextNodeId: Math.max(0, ...clonedNodes.map((node) => node.id)) + 1,
    nextNoteId: source.nextNoteId ?? 1,
  };
}

function moduleSignature(graph) {
  return JSON.stringify(serializeCircuitGraph(graph));
}

export function appendCircuitProject(project) {
  if (app.editingModuleName) {
    throw new Error("Finish editing the current module before importing a project");
  }
  if (rootCircuit.nodes.length + project.top.nodes.length > MAX_NODES) {
    throw new Error(`The workspace cannot contain more than ${MAX_NODES} components`);
  }
  if (app.nextNodeId + project.top.nodes.length - 1 > MAX_U32 - SWITCH_DRIVER_BASE) {
    throw new Error("No more component IDs are available");
  }
  if (rootCircuit.notes.length + project.top.notes.length > MAX_NOTES) {
    throw new Error(`The workspace cannot contain more than ${MAX_NOTES} notes`);
  }

  // Modules identical to ones already loaded are reused, not re-imported.
  const identical = new Set();
  for (const [name, source] of project.modules) {
    const existing = modules.get(name);
    if (existing && moduleSignature(existing) === moduleSignature(source)) {
      identical.add(name);
    }
  }
  // A module is only reusable if everything it instantiates from this file is too.
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of [...identical]) {
      const dependsOnNew = project.modules
        .get(name)
        .nodes.some(
          (node) =>
            node.type === "moduleInstance" &&
            project.modules.has(node.moduleName) &&
            !identical.has(node.moduleName)
        );
      if (dependsOnNew) {
        identical.delete(name);
        changed = true;
      }
    }
  }

  const moduleNames = new Map();
  const reservedNames = new Set(modules.keys());
  for (const name of project.modules.keys()) {
    if (identical.has(name)) {
      moduleNames.set(name, name);
      continue;
    }
    let importedName = name;
    let suffix = 2;
    while (reservedNames.has(importedName)) importedName = `${name}_imported${suffix++}`;
    reservedNames.add(importedName);
    moduleNames.set(name, importedName);
  }
  if (reservedNames.size > MAX_MODULES) {
    throw new Error(`The workspace cannot contain more than ${MAX_MODULES} modules`);
  }

  const portSpecs = new Map();
  for (const [sourceName, module] of project.modules) {
    portSpecs.set(moduleNames.get(sourceName), getModulePortSpecs(module));
  }
  for (const [name, module] of modules) {
    if (!portSpecs.has(name)) portSpecs.set(name, getModulePortSpecs(module));
  }

  const stagedModules = new Map();
  for (const [sourceName, source] of project.modules) {
    if (identical.has(sourceName)) continue;
    const name = moduleNames.get(sourceName);
    const graph = cloneCircuitGraph(source, (node) => node.id, moduleNames, portSpecs);
    stagedModules.set(name, { name, ...graph, viewport: source.viewport });
  }

  let offsetX = 0;
  if (rootCircuit.nodes.length > 0 && project.top.nodes.length > 0) {
    const workspaceRight = Math.max(...rootCircuit.nodes.map((node) => node.x + node.w));
    const importedLeft = Math.min(...project.top.nodes.map((node) => node.x));
    offsetX = snap(workspaceRight + 120 - importedLeft);
    if (!Number.isFinite(offsetX)) throw new Error("Cannot position imported circuit");
  }
  let importedNodeId = app.nextNodeId;
  const stagedTop = cloneCircuitGraph(
    project.top,
    () => importedNodeId++,
    moduleNames,
    portSpecs,
    offsetX
  );
  let importedTestbench = "";
  if (project.testbench) {
    const importedIds = new Map(
      project.top.nodes.map((node, index) => [node.id, stagedTop.nodes[index].id])
    );
    importedTestbench = project.testbench.replace(
      /\b([A-Za-z]\w*)#(\d+)\b/g,
      (reference, type, rawId) => {
        const mappedId = importedIds.get(Number(rawId));
        return mappedId === undefined ? reference : `${type}#${mappedId}`;
      }
    );
  }
  const importedBundleIds = new Map();
  let nextBundleId = Math.max(0, ...rootCircuit.wires.map((wire) => wire.bundleId ?? 0));
  for (const wire of stagedTop.wires) {
    if (wire.bundleId === undefined) continue;
    if (!importedBundleIds.has(wire.bundleId)) {
      nextBundleId++;
      if (!Number.isSafeInteger(nextBundleId)) {
        throw new Error("No more bus bundle IDs are available");
      }
      importedBundleIds.set(wire.bundleId, nextBundleId);
    }
    wire.bundleId = importedBundleIds.get(wire.bundleId);
  }
  const allNodes = rootCircuit.nodes.concat(stagedTop.nodes);
  const allWires = rootCircuit.wires.concat(stagedTop.wires);
  const graph = { nodes: allNodes, wires: allWires };
  const assignments = computeNetAssignments(allNodes, allWires);
  const candidateModules = new Map(modules);
  for (const [name, module] of stagedModules) candidateModules.set(name, module);
  flattenCircuitGraph(graph, candidateModules);

  for (const [name, module] of stagedModules) modules.set(name, module);
  rootCircuit.nodes.push(...stagedTop.nodes);
  let importedNoteId = rootCircuit.nextNoteId || 1;
  for (const note of stagedTop.notes) note.id = importedNoteId++;
  rootCircuit.notes.push(...stagedTop.notes);
  rootCircuit.nextNoteId = importedNoteId;
  app.nextNoteId = importedNoteId;
  rootCircuit.wires.push(...stagedTop.wires);
  if (project.testbench) {
    app.testbenchText = importedTestbench;
    const testbenchEditor = document.getElementById("testbench-script");
    if (testbenchEditor) testbenchEditor.value = app.testbenchText;
    document.getElementById("testbench-results")?.replaceChildren();
    const testbenchSummary = document.getElementById("testbench-summary");
    if (testbenchSummary) testbenchSummary.textContent = "";
  }
  rootCircuit.nextNodeId = importedNodeId;
  applyNetAssignments(rootCircuit.wires, assignments);
  app.nextNetId = assignments.netCount;
  app.nextNodeId = importedNodeId;
  updateModuleControls();
  selectedWireIndices.clear();
  clearNodeSelection();
  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.wireStart = null;
  rebuildWasmAndDriveSwitches();
  app.statusMessage = `Imported ${stagedTop.nodes.length} components and ${stagedModules.size} modules`;
  scheduleCommit();
}

export function exportCircuitFile() {
  const contents = JSON.stringify(exportProjectData(), null, 2);
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "strobe-circuit.json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export async function importCircuitFile(file) {
  if (file.size > MAX_PROJECT_BYTES) {
    throw new Error("Circuit file is larger than 1 MiB");
  }
  const data = JSON.parse(await file.text());
  const project = readCircuitProject(data);
  appendCircuitProject(project);
}

export async function loadStdlib(url = STDLIB_URL) {
  if (stdlibModuleNames.size > 0) return; // already loaded; avoids _imported2 renames
  try {
    const response = await fetch(url, { cache: "no-cache" });
    if (response.status === 404) return; // no stdlib is fine
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const text = await response.text();
    if (text.length > MAX_PROJECT_BYTES) {
      throw new Error("stdlib file is larger than 1 MiB");
    }

    const project = readCircuitProject(JSON.parse(text));

    // The stdlib contributes modules only. Drop any top-level circuit it carries.
    project.top = { nodes: [], wires: [], notes: [], nextNodeId: 1, nextNoteId: 1 };

    const before = new Set(modules.keys());
    appendCircuitProject(project);
    for (const name of modules.keys()) {
      if (!before.has(name)) stdlibModuleNames.add(name);
    }
    app.statusMessage = `Loaded stdlib: ${stdlibModuleNames.size} modules`;
  } catch (error) {
    console.warn("Could not load stdlib:", error);
    app.statusMessage = `Stdlib not loaded: ${error.message}`;
  }
}
