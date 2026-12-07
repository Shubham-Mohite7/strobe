// Net extraction, module flattening, and critical-path analysis.

import { app, rootCircuit } from "./app.js";
import { MAX_MEMORY_WORDS, MAX_NETS, STATE_ZERO, SWITCH_DRIVER_BASE } from "./constants.js";
import { getPinWorldPos } from "./geometry.js";
import { parseMemoryImage } from "./memory.js";
import { getModulePortSpecs, sourceValue } from "./nodes.js";
import { rebuildWasmAndDriveSwitches } from "./sim.js";
import { getWireSegmentsBetween, wireHasPoint } from "./wire-geometry.js";

const GATE_KIND = { and: 1, or: 2, xor: 3, nand: 1, nor: 2, xnor: 3 };
const INVERTED = new Set(["nand", "nor", "xnor"]);

export function flattenCircuitGraph(circuit, moduleLibrary) {
  const parents = new Map();
  const addNet = (key) => {
    if (!parents.has(key)) parents.set(key, key);
  };
  const findNet = (key) => {
    const parent = parents.get(key);
    if (parent === undefined) throw new Error("Invalid hierarchical net reference");
    if (parent === key) return key;
    const root = findNet(parent);
    parents.set(key, root);
    return root;
  };
  const joinNets = (left, right) => {
    const leftRoot = findNet(left);
    const rightRoot = findNet(right);
    if (leftRoot !== rightRoot) parents.set(leftRoot, rightRoot);
  };

  const primitives = [];
  const sourceDrives = [];
  let moduleExpansionCount = 0;
  let rootAssignments = null;
  let totalMemoryWords = 0;
  function addPrimitive(primitive) {
    if (primitives.length >= 16_384) {
      throw new Error("Flattened module hierarchy exceeds the primitive limit");
    }
    primitives.push(primitive);
  }

  function expand(graph, path, externalPorts, depth) {
    if (depth > 64) throw new Error("Module hierarchy exceeds 64 levels");
    const assignments = computeNetAssignments(graph.nodes, graph.wires);
    if (depth === 0) rootAssignments = assignments;
    const localNets = Array.from(
      { length: assignments.netCount },
      (_, id) => `${path}:net:${id}`
    );
    for (const key of localNets) addNet(key);
    const localNet = (pin) => {
      const id = assignments.pinToNet.get(pin.id);
      if (id === undefined) throw new Error(`Unconnected internal pin '${pin.id}'`);
      return localNets[id];
    };

    for (const node of graph.nodes) {
      if (node.type !== "port" || !externalPorts) continue;
      const parentNet = externalPorts.get(node.name);
      if (parentNet === undefined) {
        throw new Error(`Missing parent connection for module port '${node.name}'`);
      }
      joinNets(localNet(node.pins[0]), parentNet);
    }

    for (const node of graph.nodes) {
      if (node.type === "port") continue;
      if (node.type === "moduleInstance") {
        const definition = moduleLibrary.get(node.moduleName);
        if (!definition) throw new Error(`Unknown module '${node.moduleName}'`);
        if (++moduleExpansionCount > 4_096) {
          throw new Error("Expanded module hierarchy exceeds the instance limit");
        }
        const bindings = new Map();
        for (const spec of getModulePortSpecs(definition)) {
          const pin = node.pins.find((candidate) => candidate.portName === spec.name);
          if (!pin) throw new Error(`Module instance is missing port '${spec.name}'`);
          bindings.set(spec.name, localNet(pin));
        }
        expand(definition, `${path}/${node.id}:${node.moduleName}`, bindings, depth + 1);
        continue;
      }

      const net = (index) => localNet(node.pins[index]);
      if (
        node.type === "switch" || node.type === "power" || node.type === "ground" || node.type === "button") {
        sourceDrives.push({
          node,
          net: net(0),
          value: sourceValue(node),
          isRoot: graph === rootCircuit,
        });
      } else if (node.type in GATE_KIND) {
        const nodeId = depth === 0 ? node.id : null;
        const inputs = node.pins.slice(0, -1).map((_, i) => net(i));
        const out = net(node.pins.length - 1);
        if (INVERTED.has(node.type)) {
          const mid = `${path}:internal:${node.id}:pre-invert`;
          addNet(mid);
          addPrimitive({ nodeId, kind: GATE_KIND[node.type], inputs, outputs: [mid], delay: 1n });
          addPrimitive({ nodeId, kind: 0, inputs: [mid], outputs: [out], delay: 1n });
        } else {
          addPrimitive({ nodeId, kind: GATE_KIND[node.type], inputs, outputs: [out], delay: 1n });
        }
      } else if (node.type === "not") {
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 0, inputs: [net(0)], outputs: [net(1)], delay: 1n });
      } else if (node.type === "triBuf") {
          addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 7, inputs: [net(0), net(1)], outputs: [net(2)], delay: 1n });
      } else if (node.type === "halfAdder") {
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 3, inputs: [net(0), net(1)], outputs: [net(2)], delay: 1n });
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 1, inputs: [net(0), net(1)], outputs: [net(3)], delay: 1n });
      } else if (node.type === "mux2") {
        const notSelect = `${path}:internal:${node.id}:not-select`;
        const aTerm = `${path}:internal:${node.id}:a-term`;
        const bTerm = `${path}:internal:${node.id}:b-term`;
        addNet(notSelect);
        addNet(aTerm);
        addNet(bTerm);
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 0, inputs: [net(2)], outputs: [notSelect], delay: 1n });
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 1, inputs: [net(0), notSelect], outputs: [aTerm], delay: 1n });
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 1, inputs: [net(1), net(2)], outputs: [bTerm], delay: 1n });
        addPrimitive({ nodeId: depth === 0 ? node.id : null, kind: 2, inputs: [aTerm, bTerm], outputs: [net(3)], delay: 1n });
      } else if (node.type === "clock") {
        addPrimitive({
          nodeId: depth === 0 ? node.id : null,
          type: "clock",
          net: net(0),
          halfPeriod: node.halfPeriod,
          initialValue: STATE_ZERO,
        });
      } else if (node.type === "dff") {
        addPrimitive({
          nodeId: depth === 0 ? node.id : null,
          type: "dff",
          inputs: [net(0), net(1)],
          output: net(2),
          risingEdge: node.risingEdge,
          delay: node.delay,
        });
      } else if (node.type === "dlatch") {
        addPrimitive({
          nodeId: depth === 0 ? node.id : null,
          type: "dlatch",
          inputs: [net(0), net(1)],
          output: net(2),
          delay: 1n,
        });
      } else if (node.type === "jkff") {
        addPrimitive({
          nodeId: depth === 0 ? node.id : null,
          type: "jkff",
          inputs: [net(0), net(1), net(2)],
          outputs: [net(3), net(4)],
          risingEdge: node.risingEdge,
          delay: node.delay,
        });
      } else if (node.type === "memory") {
        const depth = 2 ** node.addressWidth;
        totalMemoryWords += depth;
        if (totalMemoryWords > MAX_MEMORY_WORDS) {
          throw new Error(`Flattened RAM exceeds the ${MAX_MEMORY_WORDS}-word simulator limit`);
        }
        const addressEnd = node.addressWidth;
        const dataInEnd = addressEnd + node.wordWidth;
        const writeEnableIndex = dataInEnd;
        const clockIndex = dataInEnd + 1;
        addPrimitive({
          nodeId: depth === 0 ? node.id : null,
          type: "memory",
          delay: 0n,
          addressWidth: node.addressWidth,
          wordWidth: node.wordWidth,
          addressInputs: node.pins.slice(0, addressEnd).map((pin) => localNet(pin)),
          dataInputs: node.pins.slice(addressEnd, dataInEnd).map((pin) => localNet(pin)),
          writeEnable: localNet(node.pins[writeEnableIndex]),
          clock: localNet(node.pins[clockIndex]),
          dataOutputs: node.pins.slice(clockIndex + 1).map((pin) => localNet(pin)),
          initialWords: parseMemoryImage(
            node.hexImage,
            node.wordWidth,
            depth
          ).words,
        });
      } else if (node.type === "output") {
        net(0);
      } else if (node.type === "sevenSegment") {
        node.pins.forEach((_, index) => net(index));
      } else if (node.type === "matrix") {
        const bits = node.size === 16 ? 4 : 3;
        addPrimitive({
          type: "matrix",
          addressBits: bits,
          rowInputs: node.pins.slice(0, bits).map((p) => localNet(p)),
          colInputs: node.pins.slice(bits, 2 * bits).map((p) => localNet(p)),
          data: localNet(node.pins[2 * bits]),
          plot: localNet(node.pins[2 * bits + 1]),
          fill: localNet(node.pins[2 * bits + 2]),
          clock: localNet(node.pins[2 * bits + 3]),
          nodeId: node.id,
          isRoot: graph === rootCircuit,
        });
      } else {
        throw new Error(`Cannot elaborate node type '${node.type}'`);
      }
    }
  }

  expand(circuit, "top", null, 0);

  const denseNets = new Map();
  for (const key of parents.keys()) {
    const root = findNet(key);
    if (!denseNets.has(root)) denseNets.set(root, denseNets.size);
  }
  if (denseNets.size > MAX_NETS) {
    throw new Error(`Flattened circuit needs ${denseNets.size} nets; the limit is ${MAX_NETS}`);
  }
  const netId = (key) => denseNets.get(findNet(key));
  const rootPinNet = new Map();
  for (const node of circuit.nodes) {
    for (const pin of node.pins) {
      const local = rootAssignments?.pinToNet.get(pin.id);
      if (local !== undefined) rootPinNet.set(pin.id, netId(`top:net:${local}`));
    }
  }

  let sourceDriverId = SWITCH_DRIVER_BASE;
  for (const drive of sourceDrives) {
    drive.netId = netId(drive.net);
    drive.driverId = sourceDriverId++;
    if (drive.isRoot) drive.node.driverId = drive.driverId;
  }
  for (const primitive of primitives) {
    if (primitive.inputs) primitive.inputs = primitive.inputs.map(netId);
    if (primitive.outputs) primitive.outputs = primitive.outputs.map(netId);
    if (primitive.net !== undefined) primitive.net = netId(primitive.net);
    if (primitive.output !== undefined) primitive.output = netId(primitive.output);
    if (primitive.type === "memory") {
      primitive.addressInputs = primitive.addressInputs.map(netId);
      primitive.dataInputs = primitive.dataInputs.map(netId);
      primitive.writeEnable = netId(primitive.writeEnable);
      primitive.clock = netId(primitive.clock);
      primitive.dataOutputs = primitive.dataOutputs.map(netId);
    }
    if (primitive.type === "matrix") {
      primitive.rowInputs = primitive.rowInputs.map(netId);
      primitive.colInputs = primitive.colInputs.map(netId);
      primitive.data = netId(primitive.data);
      primitive.plot = netId(primitive.plot);
      primitive.fill = netId(primitive.fill);
      primitive.clock = netId(primitive.clock);
    }
  }

  return { netCount: denseNets.size, primitives, sourceDrives, rootPinNet };
}

export function analyzeCriticalPath(flattened) {
  const arrival = new Map();
  const producer = new Map();
  for (const source of flattened.sourceDrives) arrival.set(source.netId, 0n);

  for (let pass = 0; pass < flattened.primitives.length + 1; pass++) {
    let changed = false;
    for (const primitive of flattened.primitives) {
      const inputs = primitive.inputs ?? primitive.addressInputs ?? [];
      let inputValues = [];
      if (primitive.type === "dff" || primitive.type === "dlatch" || primitive.type === "jkff") {
        inputValues = primitive.inputs.map((net) => arrival.get(net));
      } else if (primitive.type === "memory") {
        inputValues = [...(primitive.addressInputs ?? []), ...(primitive.dataInputs ?? [])]
          .map((net) => arrival.get(net));
      } else if (primitive.type === "clock" || primitive.type === "matrix") {
        inputValues = [];
      } else {
        inputValues = (primitive.inputs ?? []).map((net) => arrival.get(net));
      }
      const known = inputValues.filter((v) => v !== undefined);
      if (known.length === 0) continue;
      const base = known.length === inputValues.length
        ? known.reduce((max, v) => v > max ? v : max, 0n)
        : 0n;
      const delay = primitive.delay ?? (primitive.type === "dff" || primitive.type === "dlatch" || primitive.type === "jkff" ? primitive.delay : 0n) ?? 0n;
      const candidate = base + delay;
      const outputs = primitive.outputs ?? primitive.dataOutputs ?? (primitive.output !== undefined ? [primitive.output] : primitive.net !== undefined ? [primitive.net] : []);
      for (const net of outputs) {
        if (candidate > (arrival.get(net) ?? -1n)) {
          arrival.set(net, candidate);
          producer.set(net, { primitive, inputNet: known.length ? inputs.find((input) => arrival.get(input) !== undefined) : undefined });
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  let endNet = undefined;
  let endDelay = -1n;
  for (const node of rootCircuit.nodes) {
    if (!["output", "port"].includes(node.type)) continue;
    if (node.type === "port" && node.direction !== "output") continue;
    const pin = node.pins[0];
    const net = flattened.rootPinNet?.get(pin.id);
    const delay = net === undefined ? undefined : arrival.get(net);
    if (delay !== undefined && delay > endDelay) {
      endDelay = delay;
      endNet = net;
    }
  }
  const nets = new Set();
  const nodes = new Set();
  let guard = 0;
  while (endNet !== undefined && guard++ < flattened.primitives.length + 1) {
    nets.add(endNet);
    const p = producer.get(endNet);
    if (!p) break;
    if (p.primitive.nodeId !== undefined && p.primitive.nodeId !== null) nodes.add(p.primitive.nodeId);
    const output = endNet;
    const possibleInputs = p.primitive.inputs ?? p.primitive.addressInputs ?? p.primitive.dataInputs ?? [];
    let nextNet = possibleInputs
      .map((net) => ({ net, delay: arrival.get(net) ?? -1n }))
      .sort((a, b) => a.delay > b.delay ? -1 : a.delay < b.delay ? 1 : 0)[0]?.net;
    if (nextNet === undefined || nextNet === output) break;
    endNet = nextNet;
  }
  return { nets, nodes, delay: endDelay < 0n ? 0n : endDelay };
}

export function computeNetAssignments(candidateNodes, candidateWires) {
  const allPins = [];
  const pinPositions = new Map();

  for (const node of candidateNodes) {
    for (const pin of node.pins) {
      allPins.push(pin);
      pinPositions.set(pin.id, getPinWorldPos(node, pin));
    }
  }

  const adjacency = new Map();
  const addToken = (token) => {
    if (!adjacency.has(token)) adjacency.set(token, new Set());
  };
  const connect = (left, right) => {
    addToken(left);
    addToken(right);
    adjacency.get(left).add(right);
    adjacency.get(right).add(left);
  };
  const pinToken = (pin) => `pin:${pin.id}`;
  const wireToken = (index) => `wire:${index}`;
  const junctionToken = (point) => `junction:${point.x},${point.y}`;

  for (const pin of allPins) addToken(pinToken(pin));
  for (let index = 0; index < candidateWires.length; index++) {
    const wire = candidateWires[index];
    const token = wireToken(index);
    addToken(token);
    if (wire.fromPin && pinPositions.has(wire.fromPin.id)) {
      connect(token, pinToken(wire.fromPin));
    }
    if (wire.toPin && pinPositions.has(wire.toPin.id)) {
      connect(token, pinToken(wire.toPin));
    }
  }

  const junctions = new Map();
  for (const wire of candidateWires) {
    for (const point of wire.junctionPoints ?? []) {
      junctions.set(`${point.x},${point.y}`, point);
    }
  }
  for (const point of junctions.values()) {
    const token = junctionToken(point);
    addToken(token);
    for (let index = 0; index < candidateWires.length; index++) {
      const wire = candidateWires[index];
      const fromPosition = wire.fromPin
        ? pinPositions.get(wire.fromPin.id)
        : wire.fromPoint;
      const toPosition = wire.toPin
        ? pinPositions.get(wire.toPin.id)
        : wire.toPoint;
      const segments =
        fromPosition && toPosition
          ? getWireSegmentsBetween(wire, fromPosition, toPosition)
          : null;
      if (wireHasPoint(wire, point, segments)) connect(wireToken(index), token);
    }
  }

  const visited = new Set();
  const pinToNet = new Map();
  const tokenToNet = new Map();
  let netCounter = 0;

  for (const pin of allPins) {
    const startToken = pinToken(pin);
    if (visited.has(startToken)) continue;

    const netId = netCounter++;
    const queue = [startToken];
    visited.add(startToken);

    while (queue.length > 0) {
      const currentToken = queue.shift();
      tokenToNet.set(currentToken, netId);
      if (currentToken.startsWith("pin:")) {
        pinToNet.set(currentToken.slice(4), netId);
      }

      for (const neighbor of adjacency.get(currentToken) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
  }

  const wireToNet = new Map();
  for (let index = 0; index < candidateWires.length; index++) {
    const netId = tokenToNet.get(wireToken(index));
    if (netId !== undefined) wireToNet.set(index, netId);
  }

  return { allPins, pinToNet, wireToNet, netCount: netCounter };
}

export function applyNetAssignments(candidateWires, assignments) {
  for (const pin of assignments.allPins) {
    pin.netId = assignments.pinToNet.get(pin.id);
  }

  for (let index = 0; index < candidateWires.length; index++) {
    const mapped = assignments.wireToNet.get(index);
    if (mapped !== undefined) candidateWires[index].netId = mapped;
    else delete candidateWires[index].netId;
  }
}

export function recomputeNets() {
  const assignments = computeNetAssignments(app.nodes, app.wires);
  applyNetAssignments(app.wires, assignments);
  app.nextNetId = assignments.netCount;
}

export function syncCircuit() {
  recomputeNets();
  rebuildWasmAndDriveSwitches();
}
