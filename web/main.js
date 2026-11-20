import init, { WasmCircuitSim } from "./pkg/strobe.js";

const wasm = await init();
const canvas = document.getElementById("sim-canvas");
const ctx = canvas.getContext("2d");
const hud = document.getElementById("hud");

const GRID = 20;
const MAX_NETS = 4096;
const MAX_NODES = 4096;
const MAX_MODULES = 256;
const MAX_PROJECT_BYTES = 1_048_576;
const MAX_MEMORY_WORDS = 131_072;
const MAX_MEMORY_IMAGE_CHARS = 1_048_576;
const MAX_U32 = 0xffff_ffff;
const MAX_U64 = 0xffff_ffff_ffff_ffffn;
const SWITCH_DRIVER_BASE = 10_000; // High IDs avoid colliding with primitive IDs

const STATE_ZERO = 0;
const STATE_ONE = 1;
const STATE_X = 2;
const STATE_Z = 3;

const STATE_COLORS = {
  [STATE_ZERO]: "#475569",
  [STATE_ONE]: "#22c55e",
  [STATE_X]: "#ef4444",
  [STATE_Z]: "#eab308",
};

function snap(v) {
  return Math.round(v / GRID) * GRID;
}

function resizeCanvas() {
  canvas.width = Math.floor(window.innerWidth * devicePixelRatio);
  canvas.height = Math.floor(window.innerHeight * devicePixelRatio);
}
window.addEventListener("resize", resizeCanvas);
resizeCanvas();

// ---------------------------------------------------------------------------
// Camera & Coordinate Transform
// ---------------------------------------------------------------------------
const camera = { x: 80, y: 80, zoom: 1 };

function screenToWorld(sx, sy) {
  return {
    x: (sx - camera.x) / camera.zoom,
    y: (sy - camera.y) / camera.zoom,
  };
}

function getCanvasPointer(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    sx: (e.clientX - rect.left) * devicePixelRatio,
    sy: (e.clientY - rect.top) * devicePixelRatio,
  };
}

// ---------------------------------------------------------------------------
// Schematic State & Wasm Sync
// ---------------------------------------------------------------------------
let nextNetId = 0;
let nextNodeId = 1;
let running = true;
let statusMessage = "";

const rootCircuit = { name: "top", nodes: [], wires: [], nextNodeId: 1, viewport: { ...camera } };
const modules = new Map();
let activeCircuit = rootCircuit;
let editingModuleName = null;
let nodes = rootCircuit.nodes;
let wires = rootCircuit.wires;

function allocNet() {
  if (nextNetId >= MAX_NETS) {
    throw new Error("Reached prototype MAX_NETS limit");
  }
  return nextNetId++;
}

function getModulePortSpecs(module) {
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

  if (type === "switch") {
    return {
      id,
      type,
      x,
      y,
      w: 60,
      h: 40,
      value: properties.value,
      driverId: SWITCH_DRIVER_BASE + id,
      pins: [pin("out", "out", 60, 20)],
    };
  }
  if (type === "and" || type === "or" || type === "xor") {
    const inputCount = properties.inputCount ?? 2;
    const height = Math.max(48, inputCount * 20 + 8);
    return {
      id,
      type,
      x,
      y,
      w: 80,
      h: height,
      pins: [
        ...Array.from({ length: inputCount }, (_, index) =>
          pin(
            `in${index}`,
            "in",
            0,
            8 + ((index + 0.5) * (height - 16)) / inputCount
          )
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
      h: 48,
      pins: [pin("in0", "in", 0, 20), pin("out0", "out", 80, 20)],
    };
  }
  if (type === "halfAdder") {
    return {
      id,
      type,
      x,
      y,
      w: 100,
      h: 64,
      pins: [
        pin("a", "in", 0, 16, "A"),
        pin("b", "in", 0, 48, "B"),
        pin("sum", "out", 100, 16, "SUM"),
        pin("carry", "out", 100, 48, "CARRY"),
      ],
    };
  }
  if (type === "mux2") {
    return {
      id,
      type,
      x,
      y,
      w: 100,
      h: 72,
      pins: [
        pin("a", "in", 0, 14, "A"),
        pin("b", "in", 0, 36, "B"),
        pin("select", "in", 0, 58, "S"),
        pin("out", "out", 100, 36, "Y"),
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
      w: 132,
      h: 44,
      pins: [
        pin("port", internalDirection, properties.direction === "input" ? 132 : 0, 22, properties.name),
      ],
    };
  }
  if (type === "moduleInstance") {
    const specs = properties.ports;
    const leftPorts = specs.filter((port) => port.direction !== "output");
    const rightPorts = specs.filter((port) => port.direction === "output");
    const pinCount = Math.max(leftPorts.length, rightPorts.length);
    const h = Math.max(56, pinCount * 26 + 20);
    const pins = [];
    for (const [sidePorts, direction, ox] of [
      [leftPorts, "in", 0],
      [rightPorts, "out", 140],
    ]) {
      sidePorts.forEach((port, index) => {
        pins.push(
          pin(
            port.name,
            port.direction === "inout" ? "inout" : direction,
            ox,
            18 + index * 26,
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
      w: 140,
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
      w: 84,
      h: 48,
      halfPeriod: properties.halfPeriod,
      pins: [pin("clk_out", "out", 84, 24)],
    };
  }
  if (type === "dff") {
    return {
      id,
      type,
      x,
      y,
      w: 84,
      h: 64,
      risingEdge: properties.risingEdge,
      delay: properties.delay,
      pins: [
        pin("d_in", "in", 0, 18, "D"),
        pin("clk_in", "in", 0, 46, "CLK"),
        pin("q_out", "out", 84, 32, "Q"),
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
      pin(`dataOut${bit}`, "out", 132, 0, `DO${bit}`)
    );
    const height = Math.max(120, (Math.max(leftPins.length, dataOutPins.length) + 1) * 20);
    leftPins.forEach((memoryPin, index) => {
      memoryPin.oy = ((index + 1) * height) / (leftPins.length + 1);
    });
    dataOutPins.forEach((memoryPin, index) => {
      memoryPin.oy = ((index + 1) * height) / (dataOutPins.length + 1);
    });
    return {
      id,
      type,
      x,
      y,
      w: 132,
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
      w: 72,
      h: 48,
      pins: [pin("in", "in", 0, 24, "OUT")],
    };
  }
  throw new Error(`Unsupported node type '${type}'`);
}

function makeNode(type, id, x, y, properties, allocateNet) {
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

function setNodeRotation(node, rotation) {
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

function rotateSelectedNode(degrees) {
  const node = nodes.find((candidate) => candidate.id === selectedNodeId);
  if (!node) return;
  setNodeRotation(node, node.rotation + degrees);
  statusMessage = `Rotated ${node.type} ${node.rotation}°`;
}

function createSwitchNode(x, y) {
  const id = nextNodeId++;
  const node = makeNode(
    "switch",
    id,
    snap(x),
    snap(y),
    { value: STATE_ZERO },
    allocNet
  );
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function createGateNode(type, x, y) {
  const id = nextNodeId++;
  const node = makeNode(type, id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function addGateInput() {
  const node = nodes.find((candidate) => candidate.id === selectedNodeId);
  if (!node || !["and", "or", "xor"].includes(node.type)) return;

  const output = node.pins.pop();
  const inputCount = node.pins.length + 1;
  node.h = Math.max(48, inputCount * 20 + 8);
  node.pins.forEach((pin, index) => {
    pin.oy = 8 + ((index + 0.5) * (node.h - 16)) / inputCount;
  });
  node.pins.push({
    id: `${node.id}:in${inputCount - 1}`,
    dir: "in",
    netId: allocNet(),
    ox: 0,
    oy: 8 + ((inputCount - 0.5) * (node.h - 16)) / inputCount,
  });
  output.oy = node.h / 2;
  node.pins.push(output);
  rebuildWasmAndDriveSwitches();
  statusMessage = `${node.type.toUpperCase()} gate now has ${inputCount} inputs`;
}

function createModuleNode(type, x, y) {
  const requiredNets = 4 + (type === "mux2" ? 3 : 0);
  if (nextNetId + requiredNets > MAX_NETS) {
    throw new Error("Circuit exceeds the prototype MAX_NETS limit");
  }
  const id = nextNodeId++;
  const node = makeNode(type, id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function parseMemoryImage(image, wordWidth, depth) {
  if (typeof image !== "string" || image.length > MAX_MEMORY_IMAGE_CHARS) {
    throw new Error("RAM hex image must be text no larger than 1 MiB");
  }
  const tokens = image.trim() ? image.trim().split(/[\s,]+/) : [];
  if (tokens.length > depth) throw new Error(`RAM image exceeds its ${depth}-word capacity`);

  const maxValue = (1n << BigInt(wordWidth)) - 1n;
  const hexDigits = Math.ceil(wordWidth / 4);
  const words = new BigUint64Array(depth);
  const normalized = tokens.map((token, index) => {
    const digits = token.replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]+$/.test(digits)) {
      throw new Error(`RAM word ${index} is not a hexadecimal value`);
    }
    const value = BigInt(`0x${digits}`);
    if (value > maxValue) {
      throw new Error(`RAM word ${index} does not fit in ${wordWidth} bits`);
    }
    words[index] = value;
    return value.toString(16).toUpperCase().padStart(hexDigits, "0");
  });
  return { words, hexImage: normalized.join("\n") };
}

let memoryDialogMode = null;
let memoryDialogNodeId = null;

function openMemoryDialog(mode) {
  const node = mode === "edit"
    ? nodes.find((candidate) => candidate.id === selectedNodeId && candidate.type === "memory")
    : null;
  if (mode === "edit" && !node) return;
  memoryDialogMode = mode;
  memoryDialogNodeId = node?.id ?? null;
  document.getElementById("memory-dialog-title").textContent =
    mode === "edit" ? "Edit RAM initializer" : "Configure RAM";
  document.getElementById("memory-save").textContent =
    mode === "edit" ? "Save image" : "Create RAM";
  const addressWidthInput = document.getElementById("memory-address-width");
  const wordWidthInput = document.getElementById("memory-word-width");
  addressWidthInput.value = String(node?.addressWidth ?? 4);
  wordWidthInput.value = String(node?.wordWidth ?? 8);
  addressWidthInput.disabled = Boolean(node);
  wordWidthInput.disabled = Boolean(node);
  document.getElementById("memory-image").value = node?.hexImage ?? "";
  document.getElementById("memory-dialog").showModal();
}

function saveMemoryDialog() {
  const addressWidth = document.getElementById("memory-address-width").valueAsNumber;
  const wordWidth = document.getElementById("memory-word-width").valueAsNumber;
  if (!Number.isInteger(addressWidth) || addressWidth < 1 || addressWidth > 12) {
    window.alert("RAM address width must be an integer from 1 to 12");
    return;
  }
  if (!Number.isInteger(wordWidth) || wordWidth < 1 || wordWidth > 16) {
    window.alert("RAM word width must be an integer from 1 to 16");
    return;
  }
  try {
    const parsedImage = parseMemoryImage(
      document.getElementById("memory-image").value,
      wordWidth,
      2 ** addressWidth
    );
    if (memoryDialogMode === "edit") {
      const node = nodes.find(
        (candidate) => candidate.id === memoryDialogNodeId && candidate.type === "memory"
      );
      if (!node) throw new Error("The selected RAM no longer exists");
      node.hexImage = parsedImage.hexImage;
      statusMessage = `RAM ${node.id} initializer saved (${parsedImage.hexImage ? parsedImage.hexImage.split("\n").length : 0} words)`;
    } else {
      const netCount = addressWidth + wordWidth * 2 + 2;
      if (nextNetId + netCount > MAX_NETS) {
        throw new Error("Circuit exceeds the prototype MAX_NETS limit");
      }
      const node = makeNode(
        "memory",
        nextNodeId++,
        snap(420),
        snap(200),
        { addressWidth, wordWidth, hexImage: parsedImage.hexImage },
        allocNet
      );
      nodes.push(node);
      selectedNodeId = node.id;
      selectedWireIndices.clear();
      statusMessage = `Created ${2 ** addressWidth} x ${wordWidth} RAM`;
    }
    rebuildWasmAndDriveSwitches();
    document.getElementById("memory-dialog").close();
    memoryDialogMode = null;
    memoryDialogNodeId = null;
  } catch (error) {
    window.alert(`Could not save RAM image: ${error.message}`);
  }
}

function editSelectedMemoryImage() {
  openMemoryDialog("edit");
}

function createMemoryNode() {
  openMemoryDialog("create");
}

function validIdentifier(name) {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_$]*$/.test(name);
}

function storeActiveCircuitState() {
  activeCircuit.nextNodeId = nextNodeId;
  activeCircuit.viewport = { ...camera };
}

function updateModuleControls() {
  const select = document.getElementById("sel-module");
  const selectedName = select.value;
  select.replaceChildren(new Option("Module library", ""));
  for (const name of modules.keys()) {
    select.add(new Option(name, name));
  }
  if (modules.has(selectedName)) select.value = selectedName;

  const editing = editingModuleName !== null;
  document.getElementById("btn-edit-module").disabled =
    editing || !modules.has(select.value);
  document.getElementById("btn-add-module").disabled = !modules.has(select.value);
  document.getElementById("btn-new-module").hidden = editing;
  document.getElementById("btn-edit-module").hidden = editing;
  document.getElementById("btn-finish-module").hidden = !editing;
  document.getElementById("btn-port-input").hidden = !editing;
  document.getElementById("btn-port-output").hidden = !editing;
  document.getElementById("btn-port-inout").hidden = !editing;
}

function activateCircuit(circuit, moduleName = null) {
  storeActiveCircuitState();
  activeCircuit = circuit;
  nodes = circuit.nodes;
  wires = circuit.wires;
  nextNodeId = circuit.nextNodeId || 1;
  editingModuleName = moduleName;
  Object.assign(camera, circuit.viewport ?? { x: 80, y: 80, zoom: 1 });
  selectedWireIndices.clear();
  selectedNodeId = null;
  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.wireStart = null;
  recomputeNets();
  if (!editingModuleName) rebuildWasmAndDriveSwitches();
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
  if (editingModuleName && moduleDependsOn(moduleName, editingModuleName)) {
    throw new Error("Module instantiation would create a recursive hierarchy");
  }
  const id = nextNodeId++;
  const node = makeNode(
    "moduleInstance",
    id,
    snap(x),
    snap(y),
    { moduleName, ports: getModulePortSpecs(module) },
    allocNet
  );
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function flattenCircuitGraph(circuit, moduleLibrary) {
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
  const switchDrives = [];
  let moduleExpansionCount = 0;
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
      if (node.type === "switch") {
        switchDrives.push({ node, net: net(0), value: node.value, isRoot: graph === rootCircuit });
      } else if (node.type === "and" || node.type === "or" || node.type === "xor") {
        addPrimitive({
          kind: node.type === "and" ? 1 : node.type === "or" ? 2 : 3,
          inputs: node.pins.slice(0, -1).map((_, index) => net(index)),
          outputs: [net(node.pins.length - 1)],
          delay: 1n,
        });
      } else if (node.type === "not") {
        addPrimitive({ kind: 0, inputs: [net(0)], outputs: [net(1)], delay: 1n });
      } else if (node.type === "halfAdder") {
        addPrimitive({ kind: 3, inputs: [net(0), net(1)], outputs: [net(2)], delay: 1n });
        addPrimitive({ kind: 1, inputs: [net(0), net(1)], outputs: [net(3)], delay: 1n });
      } else if (node.type === "mux2") {
        const notSelect = `${path}:internal:${node.id}:not-select`;
        const aTerm = `${path}:internal:${node.id}:a-term`;
        const bTerm = `${path}:internal:${node.id}:b-term`;
        addNet(notSelect);
        addNet(aTerm);
        addNet(bTerm);
        addPrimitive({ kind: 0, inputs: [net(2)], outputs: [notSelect], delay: 1n });
        addPrimitive({ kind: 1, inputs: [net(0), notSelect], outputs: [aTerm], delay: 1n });
        addPrimitive({ kind: 1, inputs: [net(1), net(2)], outputs: [bTerm], delay: 1n });
        addPrimitive({ kind: 2, inputs: [aTerm, bTerm], outputs: [net(3)], delay: 1n });
      } else if (node.type === "clock") {
        addPrimitive({
          type: "clock",
          net: net(0),
          halfPeriod: node.halfPeriod,
          initialValue: STATE_ZERO,
        });
      } else if (node.type === "dff") {
        addPrimitive({
          type: "dff",
          inputs: [net(0), net(1)],
          output: net(2),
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
          type: "memory",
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
  let switchDriverId = SWITCH_DRIVER_BASE;
  for (const drive of switchDrives) {
    drive.netId = netId(drive.net);
    drive.driverId = switchDriverId++;
    if (drive.isRoot) drive.node.driverId = drive.driverId;
  }
  for (const primitive of primitives) {
    if (primitive.inputs) primitive.inputs = primitive.inputs.map(netId);
    if (primitive.outputs) primitive.outputs = primitive.outputs.map(netId);
    if (primitive.net !== undefined) primitive.net = netId(primitive.net);
    if (primitive.output !== undefined) primitive.output = netId(primitive.output);
  }

  return { netCount: denseNets.size, primitives, switchDrives };
}

function addModulePort(direction) {
  if (!editingModuleName) return;
  const name = window.prompt(`Name for ${direction} port`);
  if (name === null) return;
  if (!validIdentifier(name)) {
    window.alert("Port names must be valid Verilog identifiers");
    return;
  }
  if (nodes.some((node) => node.type === "port" && node.name === name)) {
    window.alert(`Port '${name}' already exists`);
    return;
  }

  const sameDirection = nodes.filter(
    (node) => node.type === "port" && node.direction === direction
  ).length;
  const x = direction === "output" ? 640 : 100;
  const y = 160 + sameDirection * 56;
  const id = nextNodeId++;
  nodes.push(
    makeNode("port", id, x, y, { name, direction }, allocNet)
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
        const fromMapped = pinReplacement.has(wire.fromPin);
        const toMapped = pinReplacement.has(wire.toPin);
        const from = pinReplacement.get(wire.fromPin);
        const to = pinReplacement.get(wire.toPin);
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
  if (activeCircuit !== rootCircuit) wires = activeCircuit.wires;
}

function finishModuleEdit() {
  if (!editingModuleName) return;
  const name = editingModuleName;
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
  statusMessage = `Module '${name}' saved`;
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
  const module = { name, nodes: [], wires: [], nextNodeId: 1 };
  modules.set(name, module);
  activateCircuit(module, name);
  document.getElementById("sel-module").value = name;
  updateModuleControls();
}

let sim = new WasmCircuitSim(MAX_NETS);

function rebuildWasmAndDriveSwitches() {
  if (editingModuleName) return;
  const currentTime = sim.now();
  const flattened = flattenCircuitGraph(rootCircuit, modules);
  if (flattened.switchDrives.length > MAX_U32 - SWITCH_DRIVER_BASE) {
    throw new Error("Flattened circuit exceeds the switch driver ID limit");
  }
  sim = new WasmCircuitSim(MAX_NETS);
  let primitiveId = 0;

  for (const primitive of flattened.primitives) {
    if (primitive.type === "clock") {
      sim.add_clock(primitiveId++, primitive.halfPeriod, primitive.initialValue, primitive.net);
    } else if (primitive.type === "dff") {
      sim.add_dff(
        primitiveId++,
        primitive.risingEdge,
        primitive.delay,
        primitive.inputs[0],
        primitive.inputs[1],
        primitive.output
      );
    } else if (primitive.type === "memory") {
      sim.add_memory(
        primitiveId++,
        primitive.addressWidth,
        primitive.wordWidth,
        0n,
        new Uint32Array(primitive.addressInputs),
        new Uint32Array(primitive.dataInputs),
        primitive.writeEnable,
        primitive.clock,
        new Uint32Array(primitive.dataOutputs),
        primitive.initialWords
      );
    } else {
      sim.add_gate(
        primitiveId++,
        primitive.kind,
        primitive.delay,
        new Uint32Array(primitive.inputs),
        new Uint32Array(primitive.outputs)
      );
    }
  }

  for (const drive of flattened.switchDrives) {
    sim.drive_input(0n, drive.driverId, drive.netId, drive.value);
  }

  sim.start_clocks();
  sim.run_until(0n, 1_000);

  if (currentTime > 0n) {
    sim.run_until(currentTime, 10_000);
  }
}

// ---------------------------------------------------------------------------
// Hit-Testing
// ---------------------------------------------------------------------------
function getPinWorldPos(node, pin) {
  let ox = pin.baseOx;
  let oy = pin.baseOy;
  if (node.rotation === 90) {
    [ox, oy] = [node.baseH - pin.baseOy, pin.baseOx];
  } else if (node.rotation === 180) {
    [ox, oy] = [node.baseW - pin.baseOx, node.baseH - pin.baseOy];
  } else if (node.rotation === 270) {
    [ox, oy] = [pin.baseOy, node.baseW - pin.baseOx];
  }
  return { x: node.x + ox, y: node.y + oy };
}

function getOrientedPinOffset(node, pin) {
  const pos = getPinWorldPos(node, pin);
  return { ox: pos.x - node.x, oy: pos.y - node.y };
}

function hitTestPin(wx, wy, radius = 8) {
  const r2 = radius * radius;
  for (const node of nodes) {
    for (const pin of node.pins) {
      const pos = getPinWorldPos(node, pin);
      const dx = wx - pos.x;
      const dy = wy - pos.y;
      if (dx * dx + dy * dy <= r2) {
        return { node, pin, pos };
      }
    }
  }
  return null;
}

function hitTestNode(wx, wy) {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) {
      return n;
    }
  }
  return null;
}

// Unify two nets so connected pins share one netId
function unifyNets(keepNet, dropNet) {
  if (keepNet === dropNet) return;
  for (const node of nodes) {
    for (const pin of node.pins) {
      if (pin.netId === dropNet) pin.netId = keepNet;
    }
  }
  for (const w of wires) {
    if (w.netId === dropNet) w.netId = keepNet;
  }
}

function createClockNode(x, y, halfPeriod = 5n) {
  const id = nextNodeId++;
  const node = makeNode("clock", id, snap(x), snap(y), { halfPeriod }, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function createDffNode(x, y, risingEdge = true, delay = 1n) {
  const id = nextNodeId++;
  const node = makeNode(
    "dff",
    id,
    snap(x),
    snap(y),
    { risingEdge, delay },
    allocNet
  );
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function createOutputNode(x, y) {
  const id = nextNodeId++;
  const node = makeNode("output", id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

const selectedWireIndices = new Set();
let selectedNodeId = null;
let copiedNode = null;

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2)) : 0;
  const cx = ax + t * vx;
  const cy = ay + t * vy;
  return Math.hypot(px - cx, py - cy);
}

function getWireSegments(w) {
  const a = findPinOwner(w.fromPin);
  const b = findPinOwner(w.toPin);
  if (!a || !b) return null;
  const p1 = getPinWorldPos(a.node, a.pin);
  const p2 = getPinWorldPos(b.node, b.pin);
  const midX = (p1.x + p2.x) * 0.5;
  return [
    [p1.x, p1.y, midX, p1.y],
    [midX, p1.y, midX, p2.y],
    [midX, p2.y, p2.x, p2.y],
  ];
}

function hitTestWire(wx, wy, threshold = 7) {
  for (let i = wires.length - 1; i >= 0; i--) {
    const segs = getWireSegments(wires[i]);
    if (!segs) continue;
    for (const [ax, ay, bx, by] of segs) {
      if (distToSegment(wx, wy, ax, ay, bx, by) <= threshold) {
        return i;
      }
    }
  }
  return null;
}

function deleteSelected() {
  if (selectedWireIndices.size > 0) {
    wires = wires.filter((_, index) => !selectedWireIndices.has(index));
    activeCircuit.wires = wires;
    pruneWireBundles(wires);
    selectedWireIndices.clear();
    syncCircuit();
    return;
  }

  if (selectedNodeId !== null) {
    const nodeIdx = nodes.findIndex((n) => n.id === selectedNodeId);
    if (nodeIdx !== -1) {
      const removed = nodes[nodeIdx];
      const pinIds = new Set(removed.pins.map((p) => p.id));
      for (let i = wires.length - 1; i >= 0; i--) {
        if (pinIds.has(wires[i].fromPin.id) || pinIds.has(wires[i].toPin.id)) {
          wires.splice(i, 1);
        }
      }
      nodes.splice(nodeIdx, 1);
      selectedNodeId = null;
      selectedWireIndices.clear();
      pruneWireBundles(wires);
      syncCircuit();
    }
  }
}

function nodeCloneProperties(node) {
  if (node.type === "switch") return { value: node.value };
  if (["and", "or", "xor"].includes(node.type)) {
    return { inputCount: node.pins.length - 1 };
  }
  if (node.type === "clock") return { halfPeriod: node.halfPeriod };
  if (node.type === "dff") {
    return { risingEdge: node.risingEdge, delay: node.delay };
  }
  if (node.type === "memory") {
    return {
      addressWidth: node.addressWidth,
      wordWidth: node.wordWidth,
      hexImage: node.hexImage,
    };
  }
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

function duplicateNode(source) {
  if (!source) return false;
  const id = nextNodeId++;
  const x = snap(source.x + GRID * 2);
  const y = snap(source.y + GRID * 2);
  const clone = makeNode(
    source.type,
    id,
    x,
    y,
    nodeCloneProperties(source),
    allocNet
  );
  setNodeRotation(clone, source.rotation);
  clone.x = x;
  clone.y = y;
  nodes.push(clone);
  selectedNodeId = clone.id;
  selectedWireIndices.clear();
  rebuildWasmAndDriveSwitches();
  statusMessage = `Duplicated ${source.type}`;
  return true;
}

function copySelectedNode() {
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  if (!selectedNode) return false;
  copiedNode = structuredClone(selectedNode);
  statusMessage = `Copied ${selectedNode.type}`;
  return true;
}

function pasteCopiedNode() {
  return duplicateNode(copiedNode);
}

function pruneWireBundles(candidateWires) {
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
    Math.max(0, ...wires.map((wire) => wire.bundleId ?? 0)) + 1;
  if (!Number.isSafeInteger(bundleId)) {
    throw new Error("No more bus bundle IDs are available");
  }
  for (const index of selectedWireIndices) wires[index].bundleId = bundleId;
  pruneWireBundles(wires);
  statusMessage = `Bundled ${selectedWireIndices.size} wires`;
}

function unbundleSelectedWires() {
  for (const index of selectedWireIndices) {
    delete wires[index].bundleId;
  }
  pruneWireBundles(wires);
}

window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLElement && e.target.matches("input, select, textarea")) return;
  const commandKey = e.ctrlKey || e.metaKey;
  if (commandKey && e.key.toLowerCase() === "c") {
    if (copySelectedNode()) e.preventDefault();
    return;
  }
  if (commandKey && e.key.toLowerCase() === "d") {
    const selectedNode = nodes.find((node) => node.id === selectedNodeId);
    if (duplicateNode(selectedNode)) e.preventDefault();
    return;
  }
  if (commandKey && e.key.toLowerCase() === "v") {
    if (pasteCopiedNode()) e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "r") {
    rotateSelectedNode(e.shiftKey ? -90 : 90);
    e.preventDefault();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    deleteSelected();
  }
});
document.getElementById("btn-delete").onclick = deleteSelected;
document.getElementById("btn-edit-memory").onclick = editSelectedMemoryImage;
document.getElementById("btn-memory").onclick = () => {
  createMemoryNode();
};
document.getElementById("memory-save").onclick = saveMemoryDialog;
document.getElementById("memory-cancel").onclick = () => {
  document.getElementById("memory-dialog").close();
  memoryDialogMode = null;
  memoryDialogNodeId = null;
};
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

let ticksPerSecond = 10;
let tickAccumulatorMs = 0;
let lastFrameMs = performance.now();

document.getElementById("sel-speed").onchange = (e) => {
  ticksPerSecond = Number(e.target.value) || 10;
};

document.getElementById("btn-step").onclick = () => {
  running = false;
  document.getElementById("btn-play").textContent = "Play";
  sim.run_until(sim.now() + 1n, 1_000);
};

document.getElementById("btn-next-ev").onclick = () => {
  running = false;
  document.getElementById("btn-play").textContent = "Play";
  sim.step_to_next_event(1_000);
};

// ---------------------------------------------------------------------------
// Pointer & Wheel Interactions
// ---------------------------------------------------------------------------
const interaction = {
  mode: "idle", // "idle" | "panning" | "dragging" | "wiring"
  dragNode: null,
  dragOffset: { x: 0, y: 0 },
  dragMoved: false,
  wireStart: null,
  hoveredPin: null,
  pointerWorld: { x: 0, y: 0 },
  lastScreen: { x: 0, y: 0 },
};

canvas.addEventListener("pointerdown", (e) => {
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);
  interaction.pointerWorld = world;
  interaction.lastScreen = { x: sx, y: sy };
  interaction.dragMoved = false;

  const pinHit = hitTestPin(world.x, world.y);
  if (pinHit) {
    interaction.mode = "wiring";
    interaction.wireStart = pinHit;
    return;
  }

  const nodeHit = hitTestNode(world.x, world.y);
  if (nodeHit) {
    selectedNodeId = nodeHit.id;
    selectedWireIndices.clear();
    interaction.mode = "dragging";
    interaction.dragNode = nodeHit;
    interaction.dragOffset = { x: world.x - nodeHit.x, y: world.y - nodeHit.y };
    return;
  }

  const wireHit = hitTestWire(world.x, world.y);
  if (wireHit !== null) {
    if (e.ctrlKey || e.metaKey) {
      if (selectedWireIndices.has(wireHit)) selectedWireIndices.delete(wireHit);
      else selectedWireIndices.add(wireHit);
    } else {
      selectedWireIndices.clear();
      selectedWireIndices.add(wireHit);
    }
    selectedNodeId = null;
    interaction.mode = "idle";
    return;
  }

  selectedWireIndices.clear();
  selectedNodeId = null;
  interaction.mode = "panning";
});

canvas.addEventListener("pointermove", (e) => {
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);
  interaction.pointerWorld = world;
  interaction.hoveredPin = hitTestPin(world.x, world.y);

  if (interaction.mode === "panning") {
    camera.x += sx - interaction.lastScreen.x;
    camera.y += sy - interaction.lastScreen.y;
  } else if (interaction.mode === "dragging" && interaction.dragNode) {
    interaction.dragMoved = true;
    interaction.dragNode.x = snap(world.x - interaction.dragOffset.x);
    interaction.dragNode.y = snap(world.y - interaction.dragOffset.y);
  }

  interaction.lastScreen = { x: sx, y: sy };
});

canvas.addEventListener("pointerup", (e) => {
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);

  if (interaction.mode === "wiring" && interaction.wireStart) {
    const endPin = hitTestPin(world.x, world.y, 10);
    if (endPin && endPin.pin.id !== interaction.wireStart.pin.id) {
      const targetNet = interaction.wireStart.pin.netId;
      unifyNets(targetNet, endPin.pin.netId);
      wires.push({
        fromPin: interaction.wireStart.pin,
        toPin: endPin.pin,
        netId: targetNet,
      });
      syncCircuit();
    }
  } else if (
    interaction.mode === "dragging" &&
    interaction.dragNode &&
    !interaction.dragMoved &&
    interaction.dragNode.type === "switch"
  ) {
    // Quick click on a switch toggles 0 <-> 1
    const sw = interaction.dragNode;
    sw.value = sw.value === STATE_ONE ? STATE_ZERO : STATE_ONE;
    sim.drive_input(0n, sw.driverId, sw.pins[0].netId, sw.value);
  }

  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.wireStart = null;
});

canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const { sx, sy } = getCanvasPointer(e);
    const before = screenToWorld(sx, sy);
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    camera.zoom = Math.min(3.5, Math.max(0.25, camera.zoom * factor));
    camera.x = sx - before.x * camera.zoom;
    camera.y = sy - before.y * camera.zoom;
  },
  { passive: false }
);

// ---------------------------------------------------------------------------
// Toolbar Actions
// ---------------------------------------------------------------------------
document.getElementById("btn-switch").onclick = () => createSwitchNode(120, 120);
document.getElementById("btn-and").onclick = () => createGateNode("and", 260, 110);
document.getElementById("btn-or").onclick = () => createGateNode("or", 260, 220);
document.getElementById("btn-not").onclick = () => createGateNode("not", 260, 290);
document.getElementById("btn-xor").onclick = () => createGateNode("xor", 260, 360);
document.getElementById("btn-add-input").onclick = addGateInput;
document.getElementById("btn-output").onclick = () => createOutputNode(560, 200);
function addLibraryCircuit(type, x, y) {
  try {
    createModuleNode(type, x, y);
  } catch (error) {
    window.alert(`Could not add circuit: ${error.message}`);
  }
}
document.getElementById("btn-half-adder").onclick = () =>
  addLibraryCircuit("halfAdder", 420, 240);
document.getElementById("btn-mux").onclick = () => addLibraryCircuit("mux2", 420, 360);
const moduleSelect = document.getElementById("sel-module");
moduleSelect.onchange = updateModuleControls;
document.getElementById("btn-new-module").onclick = createReusableModule;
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
document.getElementById("btn-clock").onclick = () => createClockNode(260, 290);
document.getElementById("btn-dff").onclick = () => createDffNode(400, 200);
document.getElementById("btn-export").onclick = () => {
  try {
    exportCircuitFile();
  } catch (error) {
    window.alert(`Export failed: ${error.message}`);
  }
};
const importFileInput = document.getElementById("file-import");
document.getElementById("btn-import").onclick = () => importFileInput.click();
importFileInput.addEventListener("change", async () => {
  const file = importFileInput.files?.[0];
  if (!file) return;
  try {
    await importCircuitFile(file);
  } catch (error) {
    window.alert(`Import failed: ${error.message}`);
  } finally {
    importFileInput.value = "";
  }
});
document.getElementById("btn-play").onclick = (e) => {
  running = !running;
  e.target.textContent = running ? "Pause" : "Play";
};

// Starter circuit: two switches into an AND gate
const s1 = createSwitchNode(80, 90);
const s2 = createSwitchNode(80, 160);
const g1 = createGateNode("and", 240, 100);
wires.push({ fromPin: s1.pins[0], toPin: g1.pins[0], netId: s1.pins[0].netId });
unifyNets(s1.pins[0].netId, g1.pins[0].netId);
wires.push({ fromPin: s2.pins[0], toPin: g1.pins[1], netId: s2.pins[0].netId });
unifyNets(s2.pins[0].netId, g1.pins[1].netId);
rebuildWasmAndDriveSwitches();
updateModuleControls();

// ---------------------------------------------------------------------------
// Rendering Loop
// ---------------------------------------------------------------------------
function findPinOwner(targetPin) {
  for (const node of nodes) {
    for (const pin of node.pins) {
      if (pin.id === targetPin.id) return { node, pin };
    }
  }
  return null;
}

function drawOrthogonal(x1, y1, x2, y2, color, width = 3) {
  const midX = (x1 + x2) * 0.5;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(midX, y1);
  ctx.lineTo(midX, y2);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function getBundleColor(bundleId) {
  return `hsl(${(bundleId * 137.5) % 360} 75% 65%)`;
}

function computeNetAssignments(candidateNodes, candidateWires) {
  // 1. Collect all pins and initialize adjacency map
  const allPins = [];
  const adj = new Map();

  for (const node of candidateNodes) {
    for (const pin of node.pins) {
      allPins.push(pin);
      adj.set(pin.id, new Set());
    }
  }

  // 2. Add edges from remaining wires only
  for (const w of candidateWires) {
    if (adj.has(w.fromPin.id) && adj.has(w.toPin.id)) {
      adj.get(w.fromPin.id).add(w.toPin.id);
      adj.get(w.toPin.id).add(w.fromPin.id);
    }
  }

  // 3. Find connected components and assign clean sequential netIds
  const visited = new Set();
  const pinToNet = new Map();
  let netCounter = 0;

  for (const pin of allPins) {
    if (visited.has(pin.id)) continue;

    const netId = netCounter++;
    const queue = [pin.id];
    visited.add(pin.id);

    while (queue.length > 0) {
      const currId = queue.shift();
      pinToNet.set(currId, netId);

      for (const neighborId of adj.get(currId) ?? []) {
        if (!visited.has(neighborId)) {
          visited.add(neighborId);
          queue.push(neighborId);
        }
      }
    }
  }

  return { allPins, pinToNet, netCount: netCounter };
}

function applyNetAssignments(candidateWires, assignments) {
  for (const pin of assignments.allPins) {
    pin.netId = assignments.pinToNet.get(pin.id);
  }

  for (const wire of candidateWires) {
    const mapped = assignments.pinToNet.get(wire.fromPin.id);
    if (mapped !== undefined) wire.netId = mapped;
  }
}

function recomputeNets() {
  const assignments = computeNetAssignments(nodes, wires);
  applyNetAssignments(wires, assignments);
  nextNetId = assignments.netCount;
}

function syncCircuit() {
  recomputeNets();
  rebuildWasmAndDriveSwitches();
}

function serializeCircuitGraph(circuit) {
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
      if (node.type === "clock") saved.halfPeriod = node.halfPeriod.toString();
      if (node.type === "dff") {
        saved.risingEdge = node.risingEdge;
        saved.delay = node.delay.toString();
      }
      if (node.type === "memory") {
        saved.addressWidth = node.addressWidth;
        saved.wordWidth = node.wordWidth;
        saved.hexImage = node.hexImage;
      }
      if (["and", "or", "xor"].includes(node.type)) {
        saved.inputCount = node.pins.length - 1;
      }
      if (node.type === "port") {
        saved.name = node.name;
        saved.direction = node.direction;
      }
      if (node.type === "moduleInstance") saved.moduleName = node.moduleName;
      return saved;
    }),
    wires: circuit.wires.map((wire) => ({
      fromPin: wire.fromPin.id,
      toPin: wire.toPin.id,
      ...(wire.bundleId === undefined ? {} : { bundleId: wire.bundleId }),
    })),
  };
}

function exportProjectData() {
  storeActiveCircuitState();
  return {
    format: "strobe-circuit",
    version: 5,
    top: serializeCircuitGraph(rootCircuit),
    modules: [...modules.values()].map((module) => ({
      name: module.name,
      ...serializeCircuitGraph(module),
    })),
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
        "and",
        "or",
        "not",
        "xor",
        "halfAdder",
        "mux2",
        "port",
        "moduleInstance",
        "clock",
        "dff",
        "memory",
        "output",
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
    } else if (["and", "or", "xor"].includes(saved.type)) {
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
    }

    const node = makeNode(
      saved.type,
      saved.id,
      saved.x,
      saved.y,
      properties,
      () => temporaryNetId++
    );
    setNodeRotation(node, rotation);
    node.x = saved.x;
    node.y = saved.y;
    stagedNodes.push(node);
    for (const pin of node.pins) {
      if (pinById.has(pin.id)) throw new Error(`Duplicate pin ID '${pin.id}'`);
      pinById.set(pin.id, pin);
    }
  }

  const bundleSizes = new Map();
  const stagedWires = graph.wires.map((saved, index) => {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
      throw new Error(`Wire ${index + 1} must be an object`);
    }
    if (typeof saved.fromPin !== "string" || typeof saved.toPin !== "string") {
      throw new Error(`Wire ${index + 1} has invalid endpoints`);
    }
    const fromPin = pinById.get(saved.fromPin);
    const toPin = pinById.get(saved.toPin);
    if (!fromPin || !toPin || fromPin === toPin) {
      throw new Error(`Wire ${index + 1} references an invalid pin`);
    }
    if (
      saved.bundleId !== undefined &&
      (!Number.isSafeInteger(saved.bundleId) || saved.bundleId <= 0)
    ) {
      throw new Error(`Wire ${index + 1} has an invalid bus bundle ID`);
    }
    if (saved.bundleId !== undefined) {
      bundleSizes.set(saved.bundleId, (bundleSizes.get(saved.bundleId) ?? 0) + 1);
    }
    return {
      fromPin,
      toPin,
      netId: fromPin.netId,
      ...(saved.bundleId === undefined ? {} : { bundleId: saved.bundleId }),
    };
  });
  for (const [bundleId, size] of bundleSizes) {
    if (size < 2) throw new Error(`Bus bundle ${bundleId} must contain at least two wires`);
  }

  return {
    nodes: stagedNodes,
    wires: stagedWires,
    nextNodeId: Math.max(0, ...nodeIds) + 1,
  };
}

function readCircuitProject(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("The file must contain a circuit project object");
  }
  if (data.format !== "strobe-circuit" || ![1, 2, 3, 4, 5].includes(data.version)) {
    throw new Error("Unsupported circuit file format or version");
  }

  const rawModules = data.version === 1 ? [] : data.modules;
  if (!Array.isArray(rawModules) || rawModules.length > MAX_MODULES) {
    throw new Error(`Circuit must contain no more than ${MAX_MODULES} module definitions`);
  }
  const rawModulesByName = new Map();
  const modulePortSpecs = new Map();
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
        throw new Error(`Module '${name}' references unknown module '${node.moduleName}'`);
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
  flattenCircuitGraph(top, parsedModules);
  return { top, modules: parsedModules, viewport };
}

function cloneCircuitGraph(source, idForNode, moduleNames, portSpecs, offsetX = 0) {
  const clonedNodes = [];
  const pinMap = new Map();
  let temporaryNetId = 0;
  for (const sourceNode of source.nodes) {
    const properties = {};
    if (sourceNode.type === "switch") properties.value = sourceNode.value;
    if (sourceNode.type === "clock") properties.halfPeriod = sourceNode.halfPeriod;
    if (sourceNode.type === "dff") {
      properties.risingEdge = sourceNode.risingEdge;
      properties.delay = sourceNode.delay;
    }
    if (sourceNode.type === "memory") {
      properties.addressWidth = sourceNode.addressWidth;
      properties.wordWidth = sourceNode.wordWidth;
      properties.hexImage = sourceNode.hexImage;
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
    const fromPin = pinMap.get(wire.fromPin.id);
    const toPin = pinMap.get(wire.toPin.id);
    if (!fromPin || !toPin) throw new Error("Imported wire references a missing pin");
    return {
      fromPin,
      toPin,
      netId: fromPin.netId,
      ...(wire.bundleId === undefined ? {} : { bundleId: wire.bundleId }),
    };
  });
  return {
    nodes: clonedNodes,
    wires: clonedWires,
    nextNodeId: Math.max(0, ...clonedNodes.map((node) => node.id)) + 1,
  };
}

function appendCircuitProject(project) {
  if (editingModuleName) {
    throw new Error("Finish editing the current module before importing a project");
  }
  if (rootCircuit.nodes.length + project.top.nodes.length > MAX_NODES) {
    throw new Error(`The workspace cannot contain more than ${MAX_NODES} components`);
  }
  if (nextNodeId + project.top.nodes.length - 1 > MAX_U32 - SWITCH_DRIVER_BASE) {
    throw new Error("No more component IDs are available");
  }
  if (modules.size + project.modules.size > MAX_MODULES) {
    throw new Error(`The workspace cannot contain more than ${MAX_MODULES} modules`);
  }

  const moduleNames = new Map();
  const reservedNames = new Set(modules.keys());
  for (const name of project.modules.keys()) {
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
    const name = moduleNames.get(sourceName);
    const graph = cloneCircuitGraph(
      source,
      (node) => node.id,
      moduleNames,
      portSpecs
    );
    stagedModules.set(name, {
      name,
      ...graph,
      viewport: source.viewport,
    });
  }

  let offsetX = 0;
  if (rootCircuit.nodes.length > 0 && project.top.nodes.length > 0) {
    const workspaceRight = Math.max(...rootCircuit.nodes.map((node) => node.x + node.w));
    const importedLeft = Math.min(...project.top.nodes.map((node) => node.x));
    offsetX = snap(workspaceRight + 120 - importedLeft);
    if (!Number.isFinite(offsetX)) throw new Error("Cannot position imported circuit");
  }
  let importedNodeId = nextNodeId;
  const stagedTop = cloneCircuitGraph(
    project.top,
    () => importedNodeId++,
    moduleNames,
    portSpecs,
    offsetX
  );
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
  rootCircuit.wires.push(...stagedTop.wires);
  rootCircuit.nextNodeId = importedNodeId;
  applyNetAssignments(rootCircuit.wires, assignments);
  nextNetId = assignments.netCount;
  nextNodeId = importedNodeId;
  updateModuleControls();
  selectedWireIndices.clear();
  selectedNodeId = null;
  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.wireStart = null;
  rebuildWasmAndDriveSwitches();
  statusMessage = `Imported ${stagedTop.nodes.length} components and ${stagedModules.size} modules`;
}

function exportCircuitFile() {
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

async function importCircuitFile(file) {
  if (file.size > MAX_PROJECT_BYTES) {
    throw new Error("Circuit file is larger than 1 MiB");
  }
  const data = JSON.parse(await file.text());
  const project = readCircuitProject(data);
  appendCircuitProject(project);
}

function drawGateSymbol(node) {
  const { x, y } = node;
  ctx.beginPath();

  if (node.type === "and") {
  const midY = y + node.h / 2;
  ctx.moveTo(x, y + 5);
  ctx.lineTo(x + 38, y + 5);
  ctx.quadraticCurveTo(x + 78, y + 5, x + 78, midY);
  ctx.quadraticCurveTo(x + 78, y + node.h - 5, x + 38, y + node.h - 5);
  ctx.lineTo(x, y + node.h - 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    return;
  }

  if (node.type === "not") {
    ctx.moveTo(x, y + 4);
    ctx.lineTo(x + 54, y + 20);
    ctx.lineTo(x, y + 36);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 62, y + 20, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 68, y + 20);
    ctx.lineTo(x + 80, y + 20);
    ctx.stroke();
    return;
  }

  if (node.type === "xor") {
    ctx.moveTo(x - 8, y + 5);
    ctx.quadraticCurveTo(x + 10, y + node.h / 2, x - 8, y + node.h - 5);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.moveTo(x, y + 5);
  ctx.quadraticCurveTo(x + 18, y + node.h / 2, x, y + node.h - 5);
  ctx.quadraticCurveTo(x + 38, y + node.h - 5, x + 78, y + node.h / 2);
  ctx.quadraticCurveTo(x + 38, y + 5, x, y + 5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
}

function render(nowMs = performance.now()) {
  const dtMs = Math.min(100, nowMs - lastFrameMs);
  lastFrameMs = nowMs;

  if (running && !editingModuleName) {
    tickAccumulatorMs += dtMs;
    const msPerTick = 1000 / ticksPerSecond;
    const ticksToRun = Math.min(50, Math.floor(tickAccumulatorMs / msPerTick));
    if (ticksToRun > 0) {
      tickAccumulatorMs -= ticksToRun * msPerTick;
      sim.run_until(sim.now() + BigInt(ticksToRun), 5_000);
    }
  }

  const states = editingModuleName
    ? new Uint8Array(MAX_NETS).fill(STATE_Z)
    : new Uint8Array(wasm.memory.buffer, sim.net_states_ptr(), sim.net_count());

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.setTransform(camera.zoom, 0, 0, camera.zoom, camera.x, camera.y);

  // Subtle grid dots
  ctx.fillStyle = "#1e293b";
  for (let gx = -400; gx <= 1600; gx += GRID) {
    for (let gy = -400; gy <= 1200; gy += GRID) {
      ctx.fillRect(gx - 1, gy - 1, 2, 2);
    }
  }

  // Wires colored by live Wasm net state
  const bundleLabels = new Map();
  for (let i = 0; i < wires.length; i++) {
    const w = wires[i];
    const a = findPinOwner(w.fromPin);
    const b = findPinOwner(w.toPin);
    if (!a || !b) continue;
    const p1 = getPinWorldPos(a.node, a.pin);
    const p2 = getPinWorldPos(b.node, b.pin);
    const stateVal = states[w.netId] ?? STATE_Z;
    const selected = selectedWireIndices.has(i);
    const stateColor = STATE_COLORS[stateVal] ?? STATE_COLORS[STATE_Z];
    if (w.bundleId !== undefined) {
      drawOrthogonal(
        p1.x,
        p1.y,
        p2.x,
        p2.y,
        selected ? "#38bdf8" : getBundleColor(w.bundleId),
        5
      );
      if (!selected) drawOrthogonal(p1.x, p1.y, p2.x, p2.y, stateColor, 2);
      let label = bundleLabels.get(w.bundleId);
      if (!label) {
        label = { count: 0, x: 0, y: 0 };
        bundleLabels.set(w.bundleId, label);
      }
      label.count++;
      label.x += (p1.x + p2.x) / 2;
      label.y += (p1.y + p2.y) / 2;
    } else {
      drawOrthogonal(p1.x, p1.y, p2.x, p2.y, selected ? "#38bdf8" : stateColor, selected ? 5 : 3);
    }
  }
  for (const [bundleId, label] of bundleLabels) {
    const x = label.x / label.count;
    const y = label.y / label.count;
    const text = `BUS x${label.count}`;
    ctx.font = "bold 10px monospace";
    const width = ctx.measureText(text).width + 8;
    ctx.fillStyle = "rgba(10, 10, 10, 0.9)";
    ctx.fillRect(x - width / 2, y - 8, width, 16);
    ctx.fillStyle = getBundleColor(bundleId);
    ctx.textAlign = "center";
    ctx.fillText(text, x, y + 3);
    ctx.textAlign = "start";
  }

  // Draft wire while dragging from a pin
  if (interaction.mode === "wiring" && interaction.wireStart) {
    const start = interaction.wireStart.pos;
    const end = interaction.hoveredPin ? interaction.hoveredPin.pos : interaction.pointerWorld;
    drawOrthogonal(start.x, start.y, end.x, end.y, "#38bdf8");
  }

  // Nodes & pins
  for (const node of nodes) {
    ctx.strokeStyle = node.id === selectedNodeId ? "#38bdf8" : "#64748b";
    ctx.lineWidth = 2;
    ctx.fillStyle = "#1e293b";
    ctx.save();
    ctx.translate(node.x + node.w / 2, node.y + node.h / 2);
    ctx.rotate((node.rotation * Math.PI) / 180);
    ctx.translate(-node.baseW / 2, -node.baseH / 2);
    const localNode = { ...node, x: 0, y: 0, w: node.baseW, h: node.baseH };
    if (["and", "or", "not", "xor"].includes(node.type)) {
      drawGateSymbol(localNode);
    } else {
      ctx.beginPath();
      ctx.roundRect(0, 0, node.baseW, node.baseH, 6);
      ctx.fill();
      ctx.stroke();
    }

    if (node.type === "output") {
      const outputState = states[node.pins[0].netId] ?? STATE_Z;
      ctx.fillStyle = STATE_COLORS[outputState] ?? STATE_COLORS[STATE_Z];
      ctx.beginPath();
      ctx.arc(44, node.baseH / 2, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#cbd5e1";
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 12px monospace";
    if (node.type === "switch") {
      ctx.fillText(`SW: ${node.value === STATE_ONE ? "1" : "0"}`, node.x + 12, node.y + node.h / 2 + 4);
    } else if (
      node.type === "halfAdder" ||
      node.type === "mux2" ||
      node.type === "moduleInstance" ||
      node.type === "memory"
    ) {
      ctx.font = "bold 10px monospace";
      ctx.textAlign = "center";
      ctx.fillText(
        node.type === "halfAdder"
          ? "HALF ADDER"
          : node.type === "mux2"
            ? "MUX 2:1"
            : node.type === "memory"
              ? `RAM ${2 ** node.addressWidth} x ${node.wordWidth}`
              : node.moduleName,
        node.x + node.w / 2,
        node.y + node.h / 2 + 4
      );
      ctx.textAlign = "start";
    } else if (node.type === "port") {
      ctx.font = "bold 10px monospace";
      ctx.textAlign = "center";
      ctx.fillText(
        `${node.direction.toUpperCase()} ${node.name}`,
        node.x + node.w / 2,
        node.y + node.h / 2 + 4
      );
      ctx.textAlign = "start";
    }

    for (const pin of node.pins) {
      const pos = getPinWorldPos(node, pin);
      if (pin.label) {
        ctx.fillStyle = "#cbd5e1";
        ctx.font = "9px monospace";
        const { ox, oy } = getOrientedPinOffset(node, pin);
        const labelOnLeft = ox === 0;
        const labelOnRight = ox === node.w;
        ctx.textAlign = labelOnLeft ? "left" : labelOnRight ? "right" : "center";
        ctx.fillText(
          pin.label,
          labelOnLeft ? node.x + 8 : labelOnRight ? node.x + node.w - 8 : pos.x,
          pos.y - 5
        );
        ctx.textAlign = "start";
      }
      const isHovered = interaction.hoveredPin?.pin.id === pin.id;
      const pState = states[pin.netId] ?? STATE_Z;

      ctx.fillStyle = STATE_COLORS[pState] ?? STATE_COLORS[STATE_Z];
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, isHovered ? 7 : 5, 0, Math.PI * 2);
      ctx.fill();

      if (isHovered) {
        ctx.strokeStyle = "#f8fafc";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  document.getElementById("btn-delete").disabled =
    selectedWireIndices.size === 0 && selectedNodeId === null;
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  document.getElementById("btn-edit-memory").disabled =
    !selectedNode || selectedNode.type !== "memory";
  document.getElementById("btn-rotate-ccw").disabled = !selectedNode;
  document.getElementById("btn-rotate-cw").disabled = !selectedNode;
  document.getElementById("btn-add-input").disabled =
    !selectedNode || !["and", "or", "xor"].includes(selectedNode.type);
  document.getElementById("btn-bundle").disabled = selectedWireIndices.size < 2;
  document.getElementById("btn-unbundle").disabled =
    ![...selectedWireIndices].some((index) => wires[index]?.bundleId !== undefined);
  const context = editingModuleName
    ? `Editing module ${editingModuleName}`
    : `${running ? "Running" : "Paused"}`;
  hud.textContent = `t=${sim.now()} · ${context} · Click switch to toggle · Drag pin to wire · Ctrl/Cmd-click wires to bundle · Select wire/node, then Delete · Ctrl/Cmd+C copy, D duplicate · R/Shift+R rotate${statusMessage ? ` · ${statusMessage}` : ""}`;
  requestAnimationFrame(render);
}

requestAnimationFrame(render);