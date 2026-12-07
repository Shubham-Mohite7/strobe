// Component creation: node factories, rotation, gate inputs, and source (switch/button) helpers.

import { app } from "./app.js";
import { GRID, MAX_NETS, STATE_ONE, STATE_ZERO, SWITCH_DRIVER_BASE } from "./constants.js";
import { getNodePinPositions, gridHeightForPinCount, gridPinOffsets, snap } from "./geometry.js";
import { rebuildWasmAndDriveSwitches, recordInput } from "./sim.js";
import { updateWireRoutesForNodeChange } from "./wire-geometry.js";

export const MULTI_INPUT_GATES = ["and", "or", "xor", "nand", "nor", "xnor"];

export function allocNet() {
  if (app.nextNetId >= MAX_NETS) {
    throw new Error("Reached prototype MAX_NETS limit");
  }
  return app.nextNetId++;
}

export function getModulePortSpecs(module) {
  return module.nodes
    .filter((node) => node.type === "port")
    .map((node) => ({ name: node.name, direction: node.direction }));
}

function makeNodeBase(type, id, x, y, properties, allocateNet) {
  const pin = (name, dir, ox, oy, label, portName) => ({
    id: `${id}:${name}`,
    dir,
    netId: allocateNet(),
    ox,
    oy,
    ...(label ? { label } : {}),
    ...(portName ? { portName } : {}),
  });

  if (type === "switch" || type === "power" || type === "ground" || type === "button") {
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: 40,
      ...(type === "switch" ? { value: properties.value } : {}),
      ...(type === "button"
        ? { activeHigh: properties.activeHigh ?? true, pressed: false }
        : {}),
      driverId: SWITCH_DRIVER_BASE + id,
      pins: [pin("out", "out", 80, 20)],
    };
  }
  if (MULTI_INPUT_GATES.includes(type)) {
    const inputCount = properties.inputCount ?? 2;
    const height = gridHeightForPinCount(inputCount);
    const inputOffsets = gridPinOffsets(inputCount, height);
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: height,
      pins: [
        ...inputOffsets.map((offset, index) =>
          pin(`in${index}`, "in", 0, offset)
        ),
        pin("out0", "out", 80, height / 2),
      ],
    };
  }
  if (type === "not") {
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: 80,
      pins: [pin("in0", "in", 0, 40), pin("out0", "out", 80, 40)],
    };
  }
  if (type === "halfAdder") {
    return {
      id,
      type,
      x,
      y,
      w: 120,
      h: 80,
      pins: [
        pin("a", "in", 0, 20, "A"),
        pin("b", "in", 0, 60, "B"),
        pin("sum", "out", 120, 20, "SUM"),
        pin("carry", "out", 120, 60, "CARRY"),
      ],
    };
  }
  if (type === "mux2") {
    return {
      id,
      type,
      x,
      y,
      w: 120,
      h: 80,
      pins: [
        pin("a", "in", 0, 20, "A"),
        pin("b", "in", 0, 40, "B"),
        pin("select", "in", 0, 60, "S"),
        pin("out", "out", 120, 40, "Y"),
      ],
    };
  }
  if (type === "port") {
    const internalDirection = {
      input: "out",
      output: "in",
      inout: "inout",
    }[properties.direction];
    if (!internalDirection) throw new Error("Invalid module port direction");
    return {
      id,
      type,
      name: properties.name,
      direction: properties.direction,
      x,
      y,
      w: 160,
      h: 80,
      pins: [
        pin("port", internalDirection, properties.direction === "input" ? 160 : 0, 40, properties.name),
      ],
    };
  }
  if (type === "moduleInstance") {
    const specs = properties.ports;
    const leftPorts = specs.filter((port) => port.direction !== "output");
    const rightPorts = specs.filter((port) => port.direction === "output");
    const pinCount = Math.max(leftPorts.length, rightPorts.length);
    const h = gridHeightForPinCount(pinCount);
    const pins = [];
    for (const [sidePorts, direction, ox] of [
      [leftPorts, "in", 0],
      [rightPorts, "out", 160],
    ]) {
      const offsets = gridPinOffsets(sidePorts.length, h);
      sidePorts.forEach((port, index) => {
        pins.push(
          pin(
            port.name,
            port.direction === "inout" ? "inout" : direction,
            ox,
            offsets[index],
            port.name,
            port.name
          )
        );
      });
    }
    return {
      id,
      type,
      moduleName: properties.moduleName,
      x,
      y,
      w: 160,
      h,
      pins,
    };
  }
  if (type === "clock") {
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: 40,
      halfPeriod: properties.halfPeriod,
      pins: [pin("clk_out", "out", 80, 20)],
    };
  }
  if (type === "dff") {
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: 80,
      risingEdge: properties.risingEdge,
      delay: properties.delay,
      pins: [
        pin("d_in", "in", 0, 20, "D"),
        pin("clk_in", "in", 0, 60, "CLK"),
        pin("q_out", "out", 80, 40, "Q"),
      ],
    };
  }

  if (type === "dlatch") {
    return {
      id, type, x, y, w: 80, h: 80,
      pins: [
        pin("d_in", "in", 0, 20, "D"),
        pin("en_in", "in", 0, 60, "EN"),
        pin("q_out", "out", 80, 40, "Q"),
      ],
    };
  }

  if (type === "jkff") {
    return {
      id,
      type,
      x,
      y,
      w: 100,
      h: 100,
      risingEdge: properties.risingEdge,
      delay: properties.delay,
      pins: [
        pin("j_in", "in", 0, 20, "J"),
        pin("k_in", "in", 0, 40, "K"),
        pin("clk_in", "in", 0, 80, "CLK"),
        pin("q_out", "out", 100, 40, "Q"),
        pin("q_bar_out", "out", 100, 70, "Q'"),
      ],
    };
  }
  if (type === "memory") {
    const addressWidth = properties.addressWidth;
    const wordWidth = properties.wordWidth;
    const addressPins = Array.from({ length: addressWidth }, (_, bit) =>
      pin(`address${bit}`, "in", 0, 0, `A${bit}`)
    );
    const dataInPins = Array.from({ length: wordWidth }, (_, bit) =>
      pin(`dataIn${bit}`, "in", 0, 0, `DI${bit}`)
    );
    const leftPins = [
      ...addressPins,
      ...dataInPins,
      pin("writeEnable", "in", 0, 0, "WE"),
      pin("clock", "in", 0, 0, "CLK"),
    ];
    const dataOutPins = Array.from({ length: wordWidth }, (_, bit) =>
      pin(`dataOut${bit}`, "out", 160, 0, `DO${bit}`)
    );
    const height = gridHeightForPinCount(
      Math.max(leftPins.length, dataOutPins.length),
      160
    );
    const leftOffsets = gridPinOffsets(leftPins.length, height);
    const rightOffsets = gridPinOffsets(dataOutPins.length, height);
    leftPins.forEach((memoryPin, index) => {
      memoryPin.oy = leftOffsets[index];
    });
    dataOutPins.forEach((memoryPin, index) => {
      memoryPin.oy = rightOffsets[index];
    });
    return {
      id,
      type,
      x,
      y,
      w: 160,
      h: height,
      addressWidth,
      wordWidth,
      hexImage: properties.hexImage,
      pins: [...leftPins, ...dataOutPins],
    };
  }
  if (type === "output") {
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: 40,
      pins: [pin("in", "in", 0, 20, "OUT")],
    };
  }
  if (type === "sevenSegment") {
    return {
      id,
      type,
      x,
      y,
      w: 140,
      h: 140,
      pins: Array.from({ length: 4 }, (_, bit) =>
        pin(`bit${bit}`, "in", 0, 40 + bit * GRID, `D${bit}`)
      ),
    };
  }
  if (type === "matrix") {
    const size = properties.size === 16 ? 16 : 8;
    const bits = size === 16 ? 4 : 3;
    const displaySize = size * GRID;
    const pinNames = [
      ...Array.from({ length: bits }, (_, i) => [`rowAddr${i}`, `R${i}`]),
      ...Array.from({ length: bits }, (_, i) => [`colAddr${i}`, `C${i}`]),
      ["d", "D"], ["plot", "PLOT"], ["fill", "FILL"], ["clk", "CLK"],
    ];
    const h = gridHeightForPinCount(pinNames.length, displaySize + 40);
    const offsets = gridPinOffsets(pinNames.length, h);
    return {
      id, type, size, x, y,
      w: displaySize + 60,
      h,
      pins: pinNames.map(([name, label], i) => pin(name, "in", 0, offsets[i], label)),
    };
  }
  if (type === "triBuf") {
    return {
      id, type, x, y,
      w: 80,
      h: 80,
      pins: [
        pin("data", "in", 0, 20, "D"),
        pin("en", "in", 0, 60, "EN"),
        pin("out", "out", 80, 40, "Y"),
      ],
    };
  }
  throw new Error(`Unsupported node type '${type}'`);
}

export function makeNode(type, id, x, y, properties, allocateNet) {
  const node = makeNodeBase(type, id, x, y, properties, allocateNet);
  node.baseW = node.w;
  node.baseH = node.h;
  node.rotation = 0;
  for (const pin of node.pins) {
    pin.baseOx = pin.ox;
    pin.baseOy = pin.oy;
  }
  return node;
}

function getNodeSize(node, rotation = node.rotation) {
  return rotation % 180 === 0
    ? { w: node.baseW, h: node.baseH }
    : { w: node.baseH, h: node.baseW };
}

export function setNodeRotation(node, rotation) {
  const normalized = ((rotation % 360) + 360) % 360;
  if (![0, 90, 180, 270].includes(normalized)) {
    throw new Error("Component rotation must be a quarter turn");
  }

  const centerX = node.x + node.w / 2;
  const centerY = node.y + node.h / 2;
  const { w, h } = getNodeSize(node, normalized);
  node.rotation = normalized;
  node.w = w;
  node.h = h;
  node.x = centerX - w / 2;
  node.y = centerY - h / 2;
}

export function rotateSelectedNode(degrees) {
  const node = app.nodes.find((candidate) => candidate.id === app.selectedNodeId);
  if (!node) return;
  const previousPinPositions = getNodePinPositions(node);
  setNodeRotation(node, node.rotation + degrees);
  updateWireRoutesForNodeChange(node, previousPinPositions);
  app.statusMessage = `Rotated ${node.type} ${node.rotation}°`;
}

export function createDlatchNode(x, y) {
  const id = app.nextNodeId++;
  const node = makeNode("dlatch", id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createSwitchNode(x, y) {
  const id = app.nextNodeId++;
  const node = makeNode(
    "switch",
    id,
    snap(x),
    snap(y),
    { value: STATE_ZERO },
    allocNet
  );
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createPowerNode(x, y) {
  const id = app.nextNodeId++;
  const node = makeNode("power", id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function sourceValue(node) {
  switch (node.type) {
    case "power":  return STATE_ONE;
    case "ground": return STATE_ZERO;
    case "button": return node.pressed === node.activeHigh ? STATE_ONE : STATE_ZERO;
    default:       return node.value; // switch
  }
}

export function createGroundNode(x, y) {
  const id = app.nextNodeId++;
  const node = makeNode("ground", id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createButtonNode(x, y, activeHigh = true) {
  const id = app.nextNodeId++;
  const node = makeNode("button", id, snap(x), snap(y), { activeHigh }, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function setButtonPressed(node, pressed) {
  if (node.pressed === pressed) return;
  const previous = sourceValue(node);
  node.pressed = pressed;
  const value = sourceValue(node);
  if (!app.editingModuleName) {
    recordInput(node, previous, value);
    app.sim.drive_input(0n, node.driverId, node.pins[0].netId, value);
  }
}

export function createGateNode(type, x, y) {
  const id = app.nextNodeId++;
  const node = makeNode(type, id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function addGateInput() {
  const node = app.nodes.find((candidate) => candidate.id === app.selectedNodeId);
  if (!node || !MULTI_INPUT_GATES.includes(node.type)) return;

  const previousPinPositions = getNodePinPositions(node);
  const centerX = node.x + node.w / 2;
  const centerY = node.y + node.h / 2;
  const output = node.pins.pop();
  const inputCount = node.pins.length + 1;
  node.baseH = gridHeightForPinCount(inputCount);
  const inputOffsets = gridPinOffsets(inputCount, node.baseH);
  node.pins.forEach((pin, index) => {
    pin.ox = 0;
    pin.baseOx = 0;
    pin.oy = inputOffsets[index];
    pin.baseOy = inputOffsets[index];
  });
  const newInputOffset = inputOffsets[inputCount - 1];
  node.pins.push({
    id: `${node.id}:in${inputCount - 1}`,
    dir: "in",
    netId: allocNet(),
    ox: 0,
    oy: newInputOffset,
    baseOx: 0,
    baseOy: newInputOffset,
  });
  output.oy = node.baseH / 2;
  output.baseOy = node.baseH / 2;
  node.pins.push(output);
  const { w, h } = getNodeSize(node);
  node.w = w;
  node.h = h;
  node.x = snap(centerX - w / 2);
  node.y = snap(centerY - h / 2);
  updateWireRoutesForNodeChange(node, previousPinPositions);
  rebuildWasmAndDriveSwitches();
  app.statusMessage = `${node.type.toUpperCase()} gate now has ${inputCount} inputs`;
}

export function createModuleNode(type, x, y) {
  const requiredNets = 4 + (type === "mux2" ? 3 : 0);
  if (app.nextNetId + requiredNets > MAX_NETS) {
    throw new Error("Circuit exceeds the prototype MAX_NETS limit");
  }
  const id = app.nextNodeId++;
  const node = makeNode(type, id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

// Unify two nets so connected pins share one netId
export function unifyNets(keepNet, dropNet) {
  if (keepNet === dropNet) return;
  for (const node of app.nodes) {
    for (const pin of node.pins) {
      if (pin.netId === dropNet) pin.netId = keepNet;
    }
  }
  for (const w of app.wires) {
    if (w.netId === dropNet) w.netId = keepNet;
  }
}

export function createClockNode(x, y, halfPeriod = 5n) {
  const id = app.nextNodeId++;
  const node = makeNode("clock", id, snap(x), snap(y), { halfPeriod }, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createDffNode(x, y, risingEdge = true, delay = 1n) {
  const id = app.nextNodeId++;
  const node = makeNode(
    "dff",
    id,
    snap(x),
    snap(y),
    { risingEdge, delay },
    allocNet
  );
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createJkffNode(x, y, risingEdge = true, delay = 1n) {
  const id = app.nextNodeId++;
  const node = makeNode(
    "jkff",
    id,
    snap(x),
    snap(y),
    { risingEdge, delay },
    allocNet
  );
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createOutputNode(x, y) {
  const id = app.nextNodeId++;
  const node = makeNode("output", id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createSevenSegmentNode(x, y) {
  const id = app.nextNodeId++;
  const node = makeNode("sevenSegment", id, snap(x), snap(y), {}, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

export function createMatrixNode(x, y) {
  const answer = window.prompt("Matrix size (8 or 16)", "8");
  if (answer === null) return null;
  const size = answer.trim() === "16" ? 16 : 8;
  if (!["8", "16"].includes(answer.trim())) {
    window.alert("Matrix size must be 8 or 16");
    return null;
  }
  const netCount = (size === 16 ? 4 : 3) * 2 + 4;
  if (app.nextNetId + netCount > MAX_NETS) {
    window.alert("Circuit exceeds the prototype MAX_NETS limit");
    return null;
  }
  const id = app.nextNodeId++;
  const node = makeNode("matrix", id, snap(x), snap(y), { size }, allocNet);
  app.nodes.push(node);
  rebuildWasmAndDriveSwitches();
  app.statusMessage = `Created ${size} x ${size} matrix display`;
  return node;
}
