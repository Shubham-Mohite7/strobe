// Project JSON: serialize, validate and read circuits.

import { app, modules, rootCircuit, stdlibModuleNames } from "./app.js";
import {
  MAX_MODULES,
  MAX_NODES,
  MAX_NOTES,
  MAX_U32,
  MAX_U64,
  NOTE_MAX_CHARS,
  STATE_ONE,
  STATE_ZERO,
  SWITCH_DRIVER_BASE,
} from "./constants.js";
import { getPinWorldPos, snap } from "./geometry.js";
import { parseMemoryImage } from "./memory.js";
import { storeActiveCircuitState, validIdentifier } from "./module-editor.js";
import { flattenCircuitGraph } from "./netlist.js";
import { MULTI_INPUT_GATES, getModulePortSpecs, makeNode, setNodeRotation } from "./nodes.js";
import { MAX_TESTBENCH_CHARS } from "./testbench.js";
import {
  getWireSegmentsBetween,
  normalizeWireRoutePoints,
  wireHasPoint,
  wireSegmentOrientation,
} from "./wire-geometry.js";

export function serializeCircuitGraph(circuit) {
  return {
    nodes: circuit.nodes.map((node) => {
      const saved = {
        id: node.id,
        type: node.type,
        x: node.x,
        y: node.y,
        rotation: node.rotation,
      };
      if (node.type === "switch") saved.value = node.value;
      if (node.type === "button") saved.activeHigh = node.activeHigh;
      if (node.type === "clock") saved.halfPeriod = node.halfPeriod.toString();
      if (node.type === "dff") {
        saved.risingEdge = node.risingEdge;
        saved.delay = node.delay.toString();
      }
      if (node.type === "jkff") {
        saved.risingEdge = node.risingEdge;
        saved.delay = node.delay.toString();
      }
      if (node.type === "memory") {
        saved.addressWidth = node.addressWidth;
        saved.wordWidth = node.wordWidth;
        saved.hexImage = node.hexImage;
      }
      if (node.type === "matrix") saved.size = node.size;
      if (MULTI_INPUT_GATES.includes(node.type)) {
        saved.inputCount = node.pins.length - 1;
      }
      if (node.type === "port") {
        saved.name = node.name;
        saved.direction = node.direction;
      }
      if (node.type === "moduleInstance") saved.moduleName = node.moduleName;
      return saved;
    }),
    notes: (circuit.notes ?? []).map(({ id, x, y, w, text }) => ({ id, x, y, w, text })),
    wires: circuit.wires.map((wire) => ({
      ...(wire.fromPin
        ? { fromPin: wire.fromPin.id }
        : { fromPoint: { ...wire.fromPoint } }),
      ...(wire.toPin
        ? { toPin: wire.toPin.id }
        : { toPoint: { ...wire.toPoint } }),
      ...(wire.routeX === undefined ? {} : { routeX: wire.routeX }),
      ...(wire.routeY === undefined ? {} : { routeY: wire.routeY }),
      ...(wire.routePoints === undefined
        ? {}
        : { routePoints: wire.routePoints.map(({ x, y }) => ({ x, y })) }),
      ...(wire.junctionPoints === undefined
        ? {}
        : { junctionPoints: wire.junctionPoints.map(({ x, y }) => ({ x, y })) }),
      ...(wire.bundleId === undefined ? {} : { bundleId: wire.bundleId }),
    })),
  };
}

export function exportProjectData(includeStdlib = false) {
  storeActiveCircuitState();
  return {
    format: "strobe-circuit",
    version: 14,
    top: serializeCircuitGraph(rootCircuit),
    testbench: app.testbenchText,
    modules: [...modules.values()]
      .filter((module) => includeStdlib || !stdlibModuleNames.has(module.name))
      .map((module) => ({ name: module.name, ...serializeCircuitGraph(module) })),
    viewport: { ...rootCircuit.viewport },
  };
}

function parseU64(value, field, allowZero = true) {
  if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) {
    throw new Error(`${field} must be an unsigned integer string`);
  }
  const parsed = BigInt(value);
  if (parsed > MAX_U64 || (!allowZero && parsed === 0n)) {
    throw new Error(`${field} is outside the supported range`);
  }
  return parsed;
}

function readCircuitGraph(graph, modulePortSpecs) {
  if (!graph || typeof graph !== "object" || Array.isArray(graph)) {
    throw new Error("Circuit graph must be an object");
  }
  if (!Array.isArray(graph.nodes) || graph.nodes.length > MAX_NODES) {
    throw new Error(`Circuit must contain between 0 and ${MAX_NODES} nodes`);
  }
  if (!Array.isArray(graph.wires) || graph.wires.length > 8192) {
    throw new Error("Circuit must contain no more than 8192 wires");
  }
  const stagedNodes = [];
  const pinById = new Map();
  const pinPositionById = new Map();
  const nodeIds = new Set();
  const portNames = new Set();
  let temporaryNetId = 0;
  for (const saved of graph.nodes) {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
      throw new Error("Each node must be an object");
    }
    if (
      !Number.isSafeInteger(saved.id) ||
      saved.id <= 0 ||
      saved.id > MAX_U32 - SWITCH_DRIVER_BASE
    ) {
      throw new Error("Node IDs must be unique positive 32-bit integers");
    }
    if (nodeIds.has(saved.id)) throw new Error(`Duplicate node ID ${saved.id}`);
    nodeIds.add(saved.id);
    if (
      ![
        "switch",
        "power",
        "button",
        "ground",
        "and",
        "or",
        "not",
        "xor",
        "nand",
        "nor",
        "xnor",
        "halfAdder",
        "mux2",
        "triBuf",
        "port",
        "moduleInstance",
        "clock",
        "dff",
        "dlatch",
        "jkff",
        "memory",
        "output",
        "sevenSegment",
        "matrix",
      ].includes(saved.type)
    ) {
      throw new Error(`Unsupported node type '${saved.type}'`);
    }
    if (!Number.isFinite(saved.x) || !Number.isFinite(saved.y)) {
      throw new Error(`Node ${saved.id} has invalid coordinates`);
    }
    const rotation = saved.rotation ?? 0;
    if (![0, 90, 180, 270].includes(rotation)) {
      throw new Error(`Node ${saved.id} has an invalid rotation`);
    }

    const properties = {};
    if (saved.type === "switch") {
      if (saved.value !== STATE_ZERO && saved.value !== STATE_ONE) {
        throw new Error(`Switch ${saved.id} has an invalid value`);
      }
      properties.value = saved.value;
    } else if (saved.type === "clock") {
      properties.halfPeriod = parseU64(saved.halfPeriod, "Clock half-period", false);
    } else if (saved.type === "dff") {
      if (typeof saved.risingEdge !== "boolean") {
        throw new Error(`DFF ${saved.id} has an invalid clock edge`);
      }
      properties.risingEdge = saved.risingEdge;
      properties.delay = parseU64(saved.delay, "DFF delay");
    } else if (saved.type === "jkff") {
      if (typeof saved.risingEdge !== "boolean") {
        throw new Error(`JK flip-flop ${saved.id} has an invalid clock edge`);
      }
      properties.risingEdge = saved.risingEdge;
      properties.delay = parseU64(saved.delay, "JK flip-flop delay");
    } else if (saved.type === "memory") {
      if (
        !Number.isInteger(saved.addressWidth) ||
        saved.addressWidth < 1 ||
        saved.addressWidth > 12 ||
        !Number.isInteger(saved.wordWidth) ||
        saved.wordWidth < 1 ||
        saved.wordWidth > 16
      ) {
        throw new Error(`RAM ${saved.id} has invalid dimensions`);
      }
      const parsedImage = parseMemoryImage(
        saved.hexImage,
        saved.wordWidth,
        2 ** saved.addressWidth
      );
      properties.addressWidth = saved.addressWidth;
      properties.wordWidth = saved.wordWidth;
      properties.hexImage = parsedImage.hexImage;
    } else if (saved.type === "matrix") {
      if (saved.size !== 8 && saved.size !== 16) {
        throw new Error(`Matrix ${saved.id} has an invalid size`);
      }
      properties.size = saved.size;
    } else if (MULTI_INPUT_GATES.includes(saved.type)) {
      if (saved.inputCount === undefined) {
        properties.inputCount = 2;
      } else if (!Number.isInteger(saved.inputCount) || saved.inputCount < 2) {
        throw new Error(`Gate ${saved.id} has an invalid input count`);
      } else {
        properties.inputCount = saved.inputCount;
      }
    } else if (saved.type === "port") {
      if (!validIdentifier(saved.name)) {
        throw new Error(`Port '${saved.name}' has an invalid Verilog identifier`);
      }
      if (!["input", "output", "inout"].includes(saved.direction)) {
        throw new Error(`Port '${saved.name}' has an invalid direction`);
      }
      if (portNames.has(saved.name)) throw new Error(`Duplicate port '${saved.name}'`);
      portNames.add(saved.name);
      properties.name = saved.name;
      properties.direction = saved.direction;
    } else if (saved.type === "moduleInstance") {
      if (typeof saved.moduleName !== "string" || !modulePortSpecs.has(saved.moduleName)) {
        throw new Error(`Unknown module '${saved.moduleName}'`);
      }
      properties.moduleName = saved.moduleName;
      properties.ports = modulePortSpecs.get(saved.moduleName);
    } else if (saved.type === "button") {
      if (typeof saved.activeHigh !== "boolean") {
        throw new Error(`Button ${saved.id} has an invalid polarity`);
      }
      properties.activeHigh = saved.activeHigh;
    }

    const nodeX = snap(saved.x);
    const nodeY = snap(saved.y);
    const node = makeNode(
      saved.type,
      saved.id,
      nodeX,
      nodeY,
      properties,
      () => temporaryNetId++
    );
    setNodeRotation(node, rotation);
    node.x = nodeX;
    node.y = nodeY;
    stagedNodes.push(node);
    for (const pin of node.pins) {
      if (pinById.has(pin.id)) throw new Error(`Duplicate pin ID '${pin.id}'`);
      pinById.set(pin.id, pin);
      pinPositionById.set(pin.id, getPinWorldPos(node, pin));
    }
  }

  const bundleSizes = new Map();
  const stagedWires = graph.wires.map((saved, index) => {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
      throw new Error(`Wire ${index + 1} must be an object`);
    }
    const readEndpoint = (side) => {
      const pinId = saved[`${side}Pin`];
      const point = saved[`${side}Point`];
      if ((pinId === undefined) === (point === undefined)) {
        throw new Error(`Wire ${index + 1} has an invalid ${side} endpoint`);
      }
      if (pinId !== undefined) {
        if (typeof pinId !== "string") {
          throw new Error(`Wire ${index + 1} has an invalid ${side} pin`);
        }
        const pin = pinById.get(pinId);
        if (!pin) throw new Error(`Wire ${index + 1} references an invalid pin`);
        return { pin, point: null };
      }
      if (
        !point ||
        typeof point !== "object" ||
        Array.isArray(point) ||
        !Number.isFinite(point.x) ||
        !Number.isFinite(point.y) ||
        Math.abs(point.x) > 10_000_000 ||
        Math.abs(point.y) > 10_000_000
      ) {
        throw new Error(`Wire ${index + 1} has an invalid free ${side} endpoint`);
      }
      return { pin: null, point: { x: point.x, y: point.y } };
    };
    const fromEndpoint = readEndpoint("from");
    const toEndpoint = readEndpoint("to");
    const fromPin = fromEndpoint.pin;
    const toPin = toEndpoint.pin;
    if (fromPin && toPin && fromPin === toPin) {
      throw new Error(`Wire ${index + 1} cannot connect a pin to itself`);
    }
    if (
      saved.bundleId !== undefined &&
      (!Number.isSafeInteger(saved.bundleId) || saved.bundleId <= 0)
    ) {
      throw new Error(`Wire ${index + 1} has an invalid bus bundle ID`);
    }
    if (
      saved.routeX !== undefined &&
      (!Number.isFinite(saved.routeX) || Math.abs(saved.routeX) > 10_000_000)
    ) {
      throw new Error(`Wire ${index + 1} has an invalid route position`);
    }
    if (
      saved.routeY !== undefined &&
      (!Number.isFinite(saved.routeY) || Math.abs(saved.routeY) > 10_000_000)
    ) {
      throw new Error(`Wire ${index + 1} has an invalid route position`);
    }
    if (saved.routeX !== undefined && saved.routeY !== undefined) {
      throw new Error(`Wire ${index + 1} cannot have both horizontal and vertical routes`);
    }
    if (
      saved.routePoints !== undefined &&
      (!Array.isArray(saved.routePoints) || saved.routePoints.length > 1024)
    ) {
      throw new Error(`Wire ${index + 1} has too many or invalid bend points`);
    }
    if (
      saved.routePoints !== undefined &&
      (saved.routeX !== undefined || saved.routeY !== undefined)
    ) {
      throw new Error(`Wire ${index + 1} cannot mix bend points with a legacy route`);
    }
    let routePoints;
    if (saved.routePoints !== undefined) {
      routePoints = saved.routePoints.map((point) => {
        if (
          !point ||
          typeof point !== "object" ||
          Array.isArray(point) ||
          !Number.isFinite(point.x) ||
          !Number.isFinite(point.y) ||
          Math.abs(point.x) > 10_000_000 ||
          Math.abs(point.y) > 10_000_000
        ) {
          throw new Error(`Wire ${index + 1} has an invalid bend point`);
        }
        return { x: point.x, y: point.y };
      });
      const start = fromPin
        ? pinPositionById.get(fromPin.id)
        : fromEndpoint.point;
      const end = toPin ? pinPositionById.get(toPin.id) : toEndpoint.point;
      const normalizedRoute = { routePoints };
      normalizeWireRoutePoints(normalizedRoute, start, end);
      routePoints = normalizedRoute.routePoints;
      const points = [
        start,
        ...routePoints,
        end,
      ];
      for (let pointIndex = 1; pointIndex < points.length; pointIndex++) {
        const previous = points[pointIndex - 1];
        const point = points[pointIndex];
        if (!wireSegmentOrientation(previous, point)) {
          throw new Error(
            `Wire ${index + 1} bend points must form orthogonal or 45-degree segments`
          );
        }
      }
    }
    if (
      saved.junctionPoints !== undefined &&
      (!Array.isArray(saved.junctionPoints) || saved.junctionPoints.length > 1024)
    ) {
      throw new Error(`Wire ${index + 1} has too many or invalid junctions`);
    }
    let junctionPoints;
    if (saved.junctionPoints !== undefined) {
      junctionPoints = saved.junctionPoints.map((point) => {
        if (
          !point ||
          typeof point !== "object" ||
          Array.isArray(point) ||
          !Number.isFinite(point.x) ||
          !Number.isFinite(point.y) ||
          Math.abs(point.x) > 10_000_000 ||
          Math.abs(point.y) > 10_000_000
        ) {
          throw new Error(`Wire ${index + 1} has an invalid junction`);
        }
        return { x: point.x, y: point.y };
      });
      const start = fromPin
        ? pinPositionById.get(fromPin.id)
        : fromEndpoint.point;
      const end = toPin ? pinPositionById.get(toPin.id) : toEndpoint.point;
      const segments = getWireSegmentsBetween(
        { routeX: saved.routeX, routeY: saved.routeY, routePoints },
        start,
        end
      );
      if (junctionPoints.some((point) => !wireHasPoint({ junctionPoints: [] }, point, segments))) {
        throw new Error(`Wire ${index + 1} has a junction outside its path`);
      }
    }
    if (saved.bundleId !== undefined) {
      bundleSizes.set(saved.bundleId, (bundleSizes.get(saved.bundleId) ?? 0) + 1);
    }
    return {
      fromPin,
      toPin,
      ...(fromEndpoint.point ? { fromPoint: fromEndpoint.point } : {}),
      ...(toEndpoint.point ? { toPoint: toEndpoint.point } : {}),
      ...(fromPin || toPin ? { netId: fromPin?.netId ?? toPin?.netId } : {}),
      ...(saved.routeX === undefined ? {} : { routeX: saved.routeX }),
      ...(saved.routeY === undefined ? {} : { routeY: saved.routeY }),
      ...(routePoints === undefined ? {} : { routePoints }),
      ...(junctionPoints === undefined ? {} : { junctionPoints }),
      ...(saved.bundleId === undefined ? {} : { bundleId: saved.bundleId }),
    };
  });
  for (const [bundleId, size] of bundleSizes) {
    if (size < 2) throw new Error(`Bus bundle ${bundleId} must contain at least two wires`);
  }

  const stagedNotes = [];
  let maxNoteId = 0;
  if (graph.notes !== undefined) {
    if (!Array.isArray(graph.notes) || graph.notes.length > MAX_NOTES) {
      throw new Error(`Circuit must contain no more than ${MAX_NOTES} notes`);
    }
    const noteIds = new Set();
    for (const saved of graph.notes) {
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
        throw new Error("Each note must be an object");
      }
      if (!Number.isSafeInteger(saved.id) || saved.id <= 0 || noteIds.has(saved.id)) {
        throw new Error("Note IDs must be unique positive integers");
      }
      noteIds.add(saved.id);
      if (
        !Number.isFinite(saved.x) || !Number.isFinite(saved.y) ||
        Math.abs(saved.x) > 10_000_000 || Math.abs(saved.y) > 10_000_000
      ) {
        throw new Error(`Note ${saved.id} has invalid coordinates`);
      }
      const w = saved.w ?? 200;
      if (!Number.isFinite(w) || w < 80 || w > 800) {
        throw new Error(`Note ${saved.id} has an invalid width`);
      }
      if (typeof saved.text !== "string" || saved.text.length > NOTE_MAX_CHARS) {
        throw new Error(`Note ${saved.id} has invalid text`);
      }
      stagedNotes.push({ id: saved.id, x: snap(saved.x), y: snap(saved.y), w, h: 40, text: saved.text });
      maxNoteId = Math.max(maxNoteId, saved.id);
    }
  }

  return {
    nodes: stagedNodes,
    wires: stagedWires,
    notes: stagedNotes,
    nextNodeId: Math.max(0, ...nodeIds) + 1,
    nextNoteId: maxNoteId + 1,
  };
}

export function readCircuitProject(data, externalModules = modules) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("The file must contain a circuit project object");
  }
  if (data.format !== "strobe-circuit" || ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].includes(data.version)) {
    throw new Error("Unsupported circuit file format or version");
  }
  if (
    data.testbench !== undefined &&
    (typeof data.testbench !== "string" || data.testbench.length > MAX_TESTBENCH_CHARS)
  ) {
    throw new Error(`Testbench must be a string no longer than ${MAX_TESTBENCH_CHARS} characters`);
  }

  const rawModules = data.version === 1 ? [] : data.modules;
  if (!Array.isArray(rawModules) || rawModules.length > MAX_MODULES) {
    throw new Error(`Circuit must contain no more than ${MAX_MODULES} module definitions`);
  }
  const rawModulesByName = new Map();
  const modulePortSpecs = new Map();

  for (const [name, module] of externalModules) {
    modulePortSpecs.set(name, getModulePortSpecs(module));
  }

  for (const rawModule of rawModules) {
    if (
      !rawModule ||
      typeof rawModule !== "object" ||
      !validIdentifier(rawModule.name) ||
      rawModule.name === "top"
    ) {
      throw new Error("Module definitions need valid, unique Verilog-style names");
    }
    if (rawModulesByName.has(rawModule.name)) {
      throw new Error(`Duplicate module definition '${rawModule.name}'`);
    }
    rawModulesByName.set(rawModule.name, rawModule);
    if (!Array.isArray(rawModule.nodes)) {
      throw new Error(`Module '${rawModule.name}' has invalid nodes`);
    }
    const specs = [];
    const names = new Set();
    for (const node of rawModule.nodes) {
      if (node?.type !== "port") continue;
      if (!validIdentifier(node.name) || !["input", "output", "inout"].includes(node.direction)) {
        throw new Error(`Module '${rawModule.name}' has an invalid port declaration`);
      }
      if (names.has(node.name)) {
        throw new Error(`Module '${rawModule.name}' declares port '${node.name}' more than once`);
      }
      names.add(node.name);
      specs.push({ name: node.name, direction: node.direction });
    }
    modulePortSpecs.set(rawModule.name, specs);
  }

  const visiting = new Set();
  const visited = new Set();
  function checkModuleHierarchy(name) {
    if (visiting.has(name)) throw new Error(`Recursive module hierarchy at '${name}'`);
    if (visited.has(name)) return;
    visiting.add(name);
    const rawModule = rawModulesByName.get(name);
    for (const node of rawModule.nodes) {
      if (node?.type !== "moduleInstance") continue;
      if (!rawModulesByName.has(node.moduleName)) {
        if (!externalModules.has(node.moduleName)) {
          throw new Error(`Module '${name}' references unknown module '${node.moduleName}'`);
        }
        continue;
      }
      checkModuleHierarchy(node.moduleName);
    }
    visiting.delete(name);
    visited.add(name);
  }
  for (const name of rawModulesByName.keys()) checkModuleHierarchy(name);

  const parsedModules = new Map();
  for (const [name, rawModule] of rawModulesByName) {
    parsedModules.set(name, {
      name,
      ...readCircuitGraph(rawModule, modulePortSpecs),
    });
  }
  const rawTop = data.version === 1 ? data : data.top;
  const top = readCircuitGraph(rawTop, modulePortSpecs);
  const viewport = data.viewport ?? { x: 80, y: 80, zoom: 1 };
  if (
    !viewport ||
    typeof viewport !== "object" ||
    !Number.isFinite(viewport.x) ||
    !Number.isFinite(viewport.y) ||
    !Number.isFinite(viewport.zoom) ||
    viewport.zoom < 0.25 ||
    viewport.zoom > 3.5
  ) {
    throw new Error("Circuit file has an invalid viewport");
  }
  flattenCircuitGraph(top, new Map([...externalModules, ...parsedModules]));
  return { top, modules: parsedModules, viewport, testbench: data.testbench ?? "" };
}
