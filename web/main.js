import init, { WasmCircuitSim } from "./pkg/strobe.js";
import { verilogToProject, VerilogError } from "./verilog-import.js";

const STDLIB_URL = "./stdlib/std.json";
const stdlibModuleNames = new Set();

const wasm = await init();
const canvas = document.getElementById("sim-canvas");
const ctx = canvas.getContext("2d");
const hud = document.getElementById("hud");
const diagnosticsPanel = document.getElementById("diagnostics");
const diagnosticsSummary = document.getElementById("diagnostics-summary");
const diagnosticsList = document.getElementById("diagnostics-list");
const matrixPrimitiveIds = new Map(); // root matrix node id -> sim primitive id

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

const MAX_NOTES = 512;
const NOTE_MAX_CHARS = 2000;
const NOTE_PAD = 8;
const NOTE_LINE = 15;

const STATE_COLORS = {
  [STATE_ZERO]: "#475569",
  [STATE_ONE]: "#22c55e",
  [STATE_X]: "#ef4444",
  [STATE_Z]: "#eab308",
};

const SEVEN_SEGMENT_DIGITS = [
  "abcdef",
  "bc",
  "abdeg",
  "abcdg",
  "bcfg",
  "acdfg",
  "acdefg",
  "abc",
  "abcdefg",
  "abcdfg",
  "abcefg",
  "cdefg",
  "adef",
  "bcdeg",
  "adefg",
  "aefg",
];
const SEVEN_SEGMENT_LINES = {
  a: [75, 28, 105, 28],
  b: [108, 32, 108, 62],
  c: [108, 72, 108, 102],
  d: [105, 106, 75, 106],
  e: [72, 102, 72, 72],
  f: [72, 62, 72, 32],
  g: [75, 67, 105, 67],
};

function snap(v) {
  return Math.round(v / GRID) * GRID;
}

function wrapNoteText(text, maxWidth) {
  ctx.font = "12px Inter, system-ui, sans-serif";
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

function layoutNote(note) {
  const lines = wrapNoteText(note.text, note.w - NOTE_PAD * 2);
  note.h = Math.max(40, lines.length * NOTE_LINE + NOTE_PAD * 2);
  return lines;
}

function drawNotes() {
  for (const note of notes) {
    const lines = layoutNote(note);
    const selected = note.id === selectedNoteId;

    ctx.beginPath();
    ctx.roundRect(note.x, note.y, note.w, note.h, 4);
    ctx.fillStyle = "#0a0a0a";
    ctx.fill();
    ctx.strokeStyle = selected ? "#f0cf65" : "#8a7326";
    ctx.lineWidth = selected ? 2 : 1;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(note.x, note.y, note.w, note.h, 4);
    ctx.clip();

    // gold accent bar on the left edge
    ctx.fillStyle = selected ? "#f0cf65" : "#d4af37";
    ctx.fillRect(note.x, note.y, 3, note.h);

    ctx.fillStyle = "#e8e2d0";
    ctx.font = "12px Inter, system-ui, sans-serif";
    ctx.textBaseline = "top";
    lines.forEach((line, i) => {
      ctx.fillText(line, note.x + NOTE_PAD + 2, note.y + NOTE_PAD + i * NOTE_LINE);
    });
    ctx.restore();
  }
}

function hitTestNote(wx, wy) {
  for (let i = notes.length - 1; i >= 0; i--) {
    const n = notes[i];
    if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) return n;
  }
  return null;
}

// --- Edit dialog (built in JS so you don't need more HTML) ---
let editingNoteId = null;
const noteDialog = document.createElement("dialog");
noteDialog.id = "note-dialog";
noteDialog.setAttribute("aria-labelledby", "note-dialog-title");
noteDialog.innerHTML = `
  <div class="note-form">
    <strong id="note-dialog-title">Edit note</strong>
    <textarea id="note-text" rows="8" maxlength="${NOTE_MAX_CHARS}" spellcheck="false"></textarea>
    <div class="note-actions">
      <button type="button" id="note-cancel">Cancel</button>
      <button type="button" id="note-save">Save</button>
    </div>
  </div>`;
document.body.append(noteDialog);
const noteTextArea = noteDialog.querySelector("#note-text");

function openNoteDialog(note) {
  editingNoteId = note.id;
  noteTextArea.value = note.text;
  noteDialog.showModal();
  noteTextArea.focus();
  noteTextArea.select();
}

function closeNoteDialog() {
  noteDialog.close();
  editingNoteId = null;
}

noteDialog.querySelector("#note-cancel").onclick = closeNoteDialog;
noteDialog.querySelector("#note-save").onclick = () => {
  const note = notes.find((n) => n.id === editingNoteId);
  if (note) note.text = noteTextArea.value.slice(0, NOTE_MAX_CHARS);
  closeNoteDialog();
};

function createNote() {
  if (notes.length >= MAX_NOTES) {
    window.alert(`A circuit cannot contain more than ${MAX_NOTES} notes`);
    return;
  }
  const center = screenToWorld(canvas.width / 2, canvas.height / 2);
  const note = {
    id: nextNoteId++,
    x: snap(center.x),
    y: snap(center.y),
    w: 200,
    h: 40,
    text: "New note",
  };
  notes.push(note);
  selectedWireIndices.clear();
  clearNodeSelection();
  selectedNoteId = note.id;
  openNoteDialog(note);
}

document.getElementById("btn-note")?.addEventListener("click", createNote);

function gridHeightForPinCount(pinCount, minimumHeight = 80) {
  const requiredHeight = Math.max(minimumHeight, (pinCount + 1) * GRID);
  return Math.ceil(requiredHeight / (2 * GRID)) * 2 * GRID;
}

function gridPinOffsets(pinCount, height) {
  if (pinCount <= 0) return [];
  if (pinCount === 1) return [height / 2];
  const availableSlots = height / GRID - 1;
  return Array.from(
    { length: pinCount },
    (_, index) =>
      GRID *
      (1 +
        Math.round((index * (availableSlots - 1)) / (pinCount - 1)))
  );
}

function getWireEndpointPosition(wire, side) {
  if (!wire) return null;
  const pin = wire[`${side}Pin`];
  if (pin) {
    const owner = findPinOwner(pin);
    return owner ? getPinWorldPos(owner.node, owner.pin) : null;
  }
  return wire[`${side}Point`] ?? null;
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
const camera = { x: 300, y: 80, zoom: 1 };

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

const rootCircuit = { name: "top", nodes: [], wires: [], notes: [], nextNodeId: 1, nextNoteId: 1, viewport: { ...camera } };
const modules = new Map();
let activeCircuit = rootCircuit;
let editingModuleName = null;
let nodes = rootCircuit.nodes;
let wires = rootCircuit.wires;
let notes = rootCircuit.notes;
let nextNoteId = 1;
let selectedNoteId = null;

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
  if (type === "and" || type === "or" || type === "xor") {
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
  const previousPinPositions = getNodePinPositions(node);
  setNodeRotation(node, node.rotation + degrees);
  updateWireRoutesForNodeChange(node, previousPinPositions);
  statusMessage = `Rotated ${node.type} ${node.rotation}°`;
}

function createDlatchNode(x, y) {
  const id = nextNodeId++;
  const node = makeNode("dlatch", id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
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

function createPowerNode(x, y) {
  const id = nextNodeId++;
  const node = makeNode("power", id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function sourceValue(node) {
  switch (node.type) {
    case "power":  return STATE_ONE;
    case "ground": return STATE_ZERO;
    case "button": return node.pressed === node.activeHigh ? STATE_ONE : STATE_ZERO;
    default:       return node.value; // switch
  }
}

function createGroundNode(x, y) {
  const id = nextNodeId++;
  const node = makeNode("ground", id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function createButtonNode(x, y, activeHigh = true) {
  const id = nextNodeId++;
  const node = makeNode("button", id, snap(x), snap(y), { activeHigh }, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function setButtonPressed(node, pressed) {
  if (node.pressed === pressed) return;
  const previous = sourceValue(node);
  node.pressed = pressed;
  const value = sourceValue(node);
  if (!editingModuleName) {
    recordInput(node, previous, value);
    sim.drive_input(0n, node.driverId, node.pins[0].netId, value);
  }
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
      selectNode(node.id);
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
  activeCircuit.nextNoteId = nextNoteId;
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
  document.getElementById("btn-remove-module").disabled =
    editing || !modules.has(select.value);
  document.getElementById("btn-new-module").hidden = editing;
  document.getElementById("module-library-controls").hidden = editing;
  document.getElementById("module-edit-controls").hidden = !editing;
}

function activateCircuit(circuit, moduleName = null) {
  storeActiveCircuitState();
  activeCircuit = circuit;
  nodes = circuit.nodes;
  wires = circuit.wires;
  circuit.notes ??= [];
  notes = circuit.notes;
  nextNoteId = circuit.nextNoteId || 1;
  selectedNoteId = null;
  interaction.dragNote = null;
  nextNodeId = circuit.nextNodeId || 1;
  editingModuleName = moduleName;
  Object.assign(camera, circuit.viewport ?? { x: 300, y: 80, zoom: 1 });
  selectedWireIndices.clear();
  clearNodeSelection();
  interaction.mode = "idle";
  interaction.dragNode = null;
  if (interaction.heldButton) { interaction.heldButton.pressed = false; interaction.heldButton = null; }
  interaction.wireStart = null;
  interaction.branchSource = null;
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
      } else if (node.type === "and" || node.type === "or" || node.type === "xor") {
        addPrimitive({
          nodeId: depth === 0 ? node.id : null,
          kind: node.type === "and" ? 1 : node.type === "or" ? 2 : 3,
          inputs: node.pins.slice(0, -1).map((_, index) => net(index)),
          outputs: [net(node.pins.length - 1)],
          delay: 1n,
        });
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
  const x = direction === "output" ? 640 : 120;
  const y = 160 + sameDirection * 120;
  const id = nextNodeId++;
  nodes.push(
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
  const module = { name, nodes: [], wires: [], notes: [], nextNodeId: 1, nextNoteId: 1 };
  modules.set(name, module);
  activateCircuit(module, name);
  document.getElementById("sel-module").value = name;
  updateModuleControls();
}

function removeSelectedModule() {
  const select = document.getElementById("sel-module");
  const name = select.value;
  if (!modules.has(name) || editingModuleName) return;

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
  statusMessage = `Module '${name}' removed`;
}

let sim = new WasmCircuitSim(MAX_NETS);
let preserveTrace = false;
let CRITICAL = { nets: new Set(), nodes: new Set(), delay: 0n };

function analyzeCriticalPath(flattened) {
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

function rebuildWasmAndDriveSwitches(targetTime = null) {
  if (editingModuleName) return;
  const currentTime = targetTime ?? sim.now();
  const flattened = flattenCircuitGraph(rootCircuit, modules);
  lastRootPinNet = flattened.rootPinNet;
  CRITICAL = analyzeCriticalPath(flattened);
  if (flattened.sourceDrives.length > MAX_U32 - SWITCH_DRIVER_BASE) {
    throw new Error("Flattened circuit exceeds the source driver ID limit");
  }
  sim = new WasmCircuitSim(MAX_NETS);
  let primitiveId = 0;

  if (!preserveTrace) { for (const s of watched) { s.events = []; s.lastT = -1n; } }
  applyWatches(); // must run before start_clocks()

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
    } else if (primitive.type === "dlatch") {
      sim.add_dlatch(primitiveId++, 
        primitive.delay, 
        primitive.inputs[0], 
        primitive.inputs[1], 
        primitive.output);
    } else if (primitive.type === "jkff") {
      sim.add_jkff(
        primitiveId++,
        primitive.risingEdge,
        primitive.delay,
        primitive.inputs[0],
        primitive.inputs[1],
        primitive.inputs[2],
        primitive.outputs[0],
        primitive.outputs[1]
      );
    } else if (primitive.type === "memory") {
      sim.add_memory(
        primitiveId++,
        primitive.addressWidth,
        primitive.wordWidth,
        primitive.delay,
        new Uint32Array(primitive.addressInputs),
        new Uint32Array(primitive.dataInputs),
        primitive.writeEnable,
        primitive.clock,
        new Uint32Array(primitive.dataOutputs),
        primitive.initialWords
      );
    } else if (primitive.type === "matrix") {
      if (primitive.isRoot) matrixPrimitiveIds.set(primitive.nodeId, primitiveId);
      sim.add_matrix(
        primitiveId++,
        primitive.addressBits,
        new Uint32Array(primitive.rowInputs),
        new Uint32Array(primitive.colInputs),
        primitive.data,
        primitive.plot,
        primitive.fill,
        primitive.clock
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

  const logged = [];
  for (const drive of flattened.sourceDrives) {
    const entry = drive.isRoot ? inputLog.get(drive.node.id) : undefined;
    // A toggled source starts from its logged initial value, not its current one.
    sim.drive_input(0n, drive.driverId, drive.netId, entry ? entry.initial : drive.value);
    if (entry) for (const ev of entry.events) logged.push({ t: ev.t, drive, v: ev.v });
  }
  logged.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)); // stable, BigInt-safe

  sim.start_clocks();
  sim.run_until(0n, 1_000);

  let i = 0;
  while (i < logged.length && logged[i].t <= currentTime) {
    const t = logged[i].t;
    advanceSim(t);
    for (; i < logged.length && logged[i].t === t; i++) {
      const { drive, v } = logged[i];
      sim.drive_input(0n, drive.driverId, drive.netId, v);
    }
  }
  advanceSim(currentTime);

  // Show each source as it is at the replay time, not as you last left it.
  for (const drive of flattened.sourceDrives) {
    const entry = drive.isRoot ? inputLog.get(drive.node.id) : undefined;
    if (!entry) continue;
    let v = entry.initial;
    for (const ev of entry.events) if (ev.t <= currentTime) v = ev.v;
    if (drive.node.type === "switch") drive.node.value = v;
    else if (drive.node.type === "button") {
      drive.node.pressed = (v === STATE_ONE) === drive.node.activeHigh;
    }
  }
  drainTrace();
}

// ---------------------------------------------------------------------------
// Logic analyzer
// ---------------------------------------------------------------------------
const inputLog = new Map(); // root node id -> { initial, events: [{ t: BigInt, v }] }
let testbenchText = "";
const MAX_TESTBENCH_CHARS = 65_536;
const MAX_TESTBENCH_LINES = 2_000;
const MAX_TESTBENCH_TICK = 100_000n;
let rewound = false;        // set by jumpToTick; the next input or run branches the timeline

function testbenchError(line, message) {
  return new Error(`Line ${line}: ${message}`);
}

function resolveTestbenchTarget(reference, aliases, flattened, line) {
  const alias = aliases.get(reference);
  let node;
  let pin;
  if (alias) {
    ({ node, pin } = alias);
  } else {
    const match = /^([A-Za-z]\w*)#(\d+)(?:\.([A-Za-z0-9_]+))?$/.exec(reference);
    if (!match) throw testbenchError(line, `Unknown signal '${reference}'`);
    const [, type, rawId, pinName] = match;
    node = rootCircuit.nodes.find(
      (candidate) => candidate.type === type && String(candidate.id) === rawId
    );
    if (!node) throw testbenchError(line, `No ${type} component with ID ${rawId}`);
    pin = pinName
      ? node.pins.find(
          (candidate) =>
            candidate.label === pinName ||
            candidate.id.slice(candidate.id.indexOf(":") + 1) === pinName
        )
      : node.pins[0];
    if (!pin) {
      throw testbenchError(line, `Component ${type}#${rawId} has no pin '${pinName ?? ""}'`);
    }
  }
  const netId = flattened.rootPinNet.get(pin.id);
  if (netId === undefined) {
    throw testbenchError(line, `Signal '${reference}' is not part of the top-level circuit`);
  }
  return { node, pin, netId };
}

function parseTestbench(source, flattened) {
  if (source.length > MAX_TESTBENCH_CHARS) {
    throw new Error(`Testbench exceeds ${MAX_TESTBENCH_CHARS} characters`);
  }
  const lines = source.split(/\r?\n/);
  if (lines.length > MAX_TESTBENCH_LINES) {
    throw new Error(`Testbench exceeds ${MAX_TESTBENCH_LINES} lines`);
  }

  const aliases = new Map();
  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const text = lines[index].split("//", 1)[0].trim();
    if (!text) continue;
    if (!/^(input|output)\b/i.test(text)) continue;
    const match = /^(input|output)\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z]\w*#\d+(?:\.[A-Za-z0-9_]+)?)$/i.exec(text);
    if (!match) throw testbenchError(lineNumber, "Expected 'input NAME = component#ID' or 'output NAME = component#ID'");
    const [, kind, name, reference] = match;
    if (aliases.has(name)) throw testbenchError(lineNumber, `Duplicate alias '${name}'`);
    const target = resolveTestbenchTarget(reference, aliases, flattened, lineNumber);
    if (kind.toLowerCase() === "input" && !["switch", "button"].includes(target.node.type)) {
      throw testbenchError(lineNumber, `'${reference}' is not a switch or button input`);
    }
    aliases.set(name, { kind: kind.toLowerCase(), ...target });
  }

  const actions = [];
  for (let index = 0; index < lines.length; index++) {
    const lineNumber = index + 1;
    const text = lines[index].split("//", 1)[0].trim();
    if (!text || /^(input|output)\s+/i.test(text)) continue;
    const match = /^(set|assert|expect)\s+([A-Za-z_]\w*|[A-Za-z]\w*#\d+(?:\.[A-Za-z0-9_]+)?)\s*(?:==|=|must\s+be)\s*([01xXzZ])\s+at\s+t\s*=\s*(\d+)$/i.exec(text);
    if (!match) throw testbenchError(lineNumber, "Expected an input/output declaration, set, or assert");
    const [, command, reference, rawValue, rawTime] = match;
    const alias = aliases.get(reference);
    if (alias && alias.kind !== (command.toLowerCase() === "set" ? "input" : "output")) {
      throw testbenchError(
        lineNumber,
        `Alias '${reference}' is declared as ${alias.kind}, but cannot be used for ${command.toLowerCase() === "set" ? "set" : "assertion"}`
      );
    }
    const time = BigInt(rawTime);
    if (time > MAX_TESTBENCH_TICK) {
      throw testbenchError(lineNumber, `Time exceeds ${MAX_TESTBENCH_TICK} ticks`);
    }
    const target = resolveTestbenchTarget(reference, aliases, flattened, lineNumber);
    const value = ({ 0: STATE_ZERO, 1: STATE_ONE, x: STATE_X, z: STATE_Z })[rawValue.toLowerCase()];
    if (command.toLowerCase() === "set") {
      const drive = flattened.sourceDrives.find(
        (candidate) => candidate.isRoot && candidate.node.id === target.node.id
      );
      if (!drive || !["switch", "button"].includes(target.node.type)) {
        throw testbenchError(lineNumber, `'${reference}' is not a switch or button input`);
      }
      actions.push({ kind: "set", line: lineNumber, time, value, drive });
    } else {
      actions.push({ kind: "assert", line: lineNumber, time, value, target });
    }
  }
  if (!actions.some((action) => action.kind === "assert")) {
    throw new Error("Add at least one assertion before running the testbench");
  }
  actions.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : a.line - b.line);
  return actions;
}

function runTestbenchSimulationTo(targetTime) {
  for (let attempt = 0; attempt < 200; attempt++) {
    sim.run_until(targetTime, 10_000);
    const nextTime = sim.next_event_time();
    if (nextTime === undefined || nextTime > targetTime) {
      if (sim.now() < targetTime) sim.run_until(targetTime, 1);
      if (sim.now() === targetTime) return;
    }
  }
  throw new Error(`Simulation exceeded its event budget at t=${targetTime}`);
}

function runTestbench() {
  const results = document.getElementById("testbench-results");
  const summary = document.getElementById("testbench-summary");
  results.replaceChildren();
  summary.textContent = "";
  const previousTime = sim.now();
  const savedInputLog = new Map(inputLog);
  const savedWatched = watched.slice();
  let checks = [];
  let failure;

  running = false;
  document.getElementById("btn-play").textContent = "Play";
  try {
    const flattened = flattenCircuitGraph(rootCircuit, modules);
    const actions = parseTestbench(testbenchText, flattened);
    watched.length = 0;
    inputLog.clear();
    rebuildWasmAndDriveSwitches(0n);
    for (let index = 0; index < actions.length;) {
      const time = actions[index].time;
      runTestbenchSimulationTo(time);
      const end = actions.findIndex((action, actionIndex) => actionIndex >= index && action.time > time);
      const groupEnd = end === -1 ? actions.length : end;
      for (let actionIndex = index; actionIndex < groupEnd; actionIndex++) {
        const action = actions[actionIndex];
        if (action.kind === "set") {
          sim.drive_input(0n, action.drive.driverId, action.drive.netId, action.value);
        }
      }
      runTestbenchSimulationTo(time);
      const states = new Uint8Array(wasm.memory.buffer, sim.net_states_ptr(), sim.net_count());
      for (let actionIndex = index; actionIndex < groupEnd; actionIndex++) {
        const action = actions[actionIndex];
        if (action.kind !== "assert") continue;
        const actual = states[action.target.netId] ?? STATE_Z;
        checks.push({
          line: action.line,
          time,
          pass: actual === action.value,
          expected: action.value,
          actual,
        });
      }
      index = groupEnd;
    }
  } catch (error) {
    failure = error;
  } finally {
    inputLog.clear();
    for (const [id, entry] of savedInputLog) inputLog.set(id, entry);
    watched.splice(0, watched.length, ...savedWatched);
    try {
      rebuildWasmAndDriveSwitches(previousTime);
    } catch (error) {
      failure = failure
        ? new Error(`${failure.message}; could not restore simulation: ${error.message}`)
        : error;
    }
  }

  for (const check of checks) {
    const item = document.createElement("li");
    item.className = check.pass ? "pass" : "fail";
    const format = (value) => ["0", "1", "X", "Z"][value];
    item.textContent =
      `${check.pass ? "PASS" : "FAIL"} t=${check.time}: expected ${format(check.expected)}, got ${format(check.actual)} (line ${check.line})`;
    results.append(item);
  }
  if (failure) {
    summary.textContent = `Testbench error: ${failure.message}`;
    summary.classList.add("fail");
  } else {
    const passed = checks.filter((check) => check.pass).length;
    summary.classList.remove("fail");
    summary.textContent = `${passed}/${checks.length} assertions passed`;
  }
}

function advanceSim(t) {
  for (let guard = 0; sim.now() < t && guard < 200; guard++) {
    sim.run_until(t, 10_000);
    if (sim.next_event_time() === undefined) break;
  }
}

function truncateFuture(now) {
  for (const entry of inputLog.values()) {
    entry.events = entry.events.filter((ev) => ev.t <= now);
  }
  for (const s of watched) {
    s.events = s.events.filter((ev) => ev.t <= now);
    s.lastT = s.events.at(-1)?.t ?? -1n;
  }
}

function branchIfRewound() {
  if (!rewound) return;
  rewound = false;
  truncateFuture(sim.now());
}

function recordInput(node, previous, value) {
  if (editingModuleName) return; // module-local IDs would collide with root IDs
  branchIfRewound();
  let entry = inputLog.get(node.id);
  if (!entry) inputLog.set(node.id, (entry = { initial: previous, events: [] }));
  entry.events.push({ t: sim.now(), v: value });
}

let lastRootPinNet = new Map();
const watched = []; // { pinId, label, netId, events: [{t: BigInt, v}], lastT: BigInt }
const WAVE = { open: false, height: 220, ticksPerPx: 0.25, scrollT: 0, follow: true,
               cursorT: null, rowH: 26, nameW: 150, breakpoints: [] };

// --- Floating, movable, dockable waveform window ---
const WAVE_KEY = "strobe-wave-rect";
const WAVE_MIN = { w: 320, h: 120 };
Object.assign(WAVE, { docked: true, rect: { x: 0, y: 0, w: 760, h: 220 } });
try {
  const saved = JSON.parse(localStorage.getItem(WAVE_KEY));
  if (saved && [saved.x, saved.y, saved.w, saved.h].every(Number.isFinite)) {
    WAVE.rect = { x: saved.x, y: saved.y, w: saved.w, h: saved.h };
    WAVE.docked = saved.docked !== false;
  }
} catch {}

const waveDrawer = document.createElement("div");
waveDrawer.id = "wave-drawer";
Object.assign(waveDrawer.style, {
  position: "fixed", display: "none", flexDirection: "column", zIndex: 5,
  background: "#0a0a0a", border: "1px solid #8a7326", borderRadius: "6px",
  boxShadow: "0 8px 24px rgba(0,0,0,.5)", overflow: "hidden",
});
waveDrawer.innerHTML = `
  <div id="wave-head" style="display:flex;align-items:center;gap:8px;padding:3px 8px;font:11px monospace;color:#e8e2d0;cursor:grab;user-select:none;flex:none;border-bottom:1px solid #3a3314">
    <span>WAVEFORM</span>
    <button id="wave-follow" type="button">Follow</button>
    <button id="wave-clear" type="button">Clear</button>
    <select id="wave-break-signal" title="Watched signal"></select>
    <select id="wave-break-state" title="Stop condition">
      <option value="1">rises</option>
      <option value="0">falls</option>
      <option value="2">becomes X</option>
      <option value="3">becomes Z</option>
    </select>
    <button id="wave-break" type="button">Break</button>
    <button id="wave-run-break" type="button">Run to</button>
    <button id="wave-dock" type="button">Float</button>
    <span id="wave-info" style="flex:1"></span>
    <button id="wave-close" type="button" title="Close">✕</button>
  </div>
  <div style="flex:1;position:relative;min-height:0">
    <canvas id="wave-canvas" style="position:absolute;inset:0;width:100%;height:100%"></canvas>
  </div>
  <div id="wave-resize" style="position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 50%,#8a7326 50%)"></div>`;
document.body.append(waveDrawer);
const waveCanvas = waveDrawer.querySelector("#wave-canvas");
const wctx = waveCanvas.getContext("2d");
const waveHead = waveDrawer.querySelector("#wave-head");

function layoutWave() {
  const r = WAVE.rect;
  r.w = Math.min(Math.max(WAVE_MIN.w, r.w), window.innerWidth);
  r.h = Math.min(Math.max(WAVE_MIN.h, r.h), window.innerHeight);
  if (WAVE.docked) {                       // bottom edge, horizontally centered
    r.x = (window.innerWidth - r.w) / 2;
    r.y = window.innerHeight - r.h;
  } else {                                 // free, kept on screen
    r.x = Math.min(Math.max(0, r.x), window.innerWidth - r.w);
    r.y = Math.min(Math.max(0, r.y), window.innerHeight - r.h);
  }
  Object.assign(waveDrawer.style, {
    left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`,
    borderBottomLeftRadius: WAVE.docked ? "0" : "6px",
    borderBottomRightRadius: WAVE.docked ? "0" : "6px",
  });
  waveDrawer.querySelector("#wave-dock").textContent = WAVE.docked ? "Float" : "Dock";
}
function saveWave() {
  try { localStorage.setItem(WAVE_KEY, JSON.stringify({ ...WAVE.rect, docked: WAVE.docked })); } catch {}
}
window.addEventListener("resize", layoutWave);

function setWaveOpen(open) {
  WAVE.open = open;
  waveDrawer.style.display = open ? "flex" : "none";
  if (open) layoutWave();
  document.getElementById("btn-wave")?.setAttribute("aria-pressed", String(open));
}

// Drag by the header; dropping within 24px of the bottom re-docks.
waveHead.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return;
  const sx = e.clientX, sy = e.clientY, r0 = { ...WAVE.rect };
  waveHead.setPointerCapture(e.pointerId);
  waveHead.style.cursor = "grabbing";
  const move = (ev) => {
    WAVE.docked = false;
    WAVE.rect.x = r0.x + ev.clientX - sx;
    WAVE.rect.y = r0.y + ev.clientY - sy;
    layoutWave();
  };
  const up = () => {
    waveHead.removeEventListener("pointermove", move);
    waveHead.removeEventListener("pointerup", up);
    waveHead.style.cursor = "grab";
    if (WAVE.rect.y + WAVE.rect.h >= window.innerHeight - 24) WAVE.docked = true;
    layoutWave();
    saveWave();
  };
  waveHead.addEventListener("pointermove", move);
  waveHead.addEventListener("pointerup", up);
});

// Resize from the bottom-right grip.
waveDrawer.querySelector("#wave-resize").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  const grip = e.currentTarget;
  const sx = e.clientX, sy = e.clientY, r0 = { ...WAVE.rect };
  grip.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    WAVE.rect.w = r0.w + (WAVE.docked ? dx * 2 : dx);  // docked stays centered
    WAVE.rect.h = r0.h + (WAVE.docked ? -dy : dy);     // docked grows upward
    layoutWave();
  };
  const up = () => {
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", up);
    saveWave();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
});

waveDrawer.querySelector("#wave-dock").onclick = () => {
  WAVE.docked = !WAVE.docked;
  if (!WAVE.docked) WAVE.rect.y -= 40;     // lift it so the change is visible
  layoutWave();
  saveWave();
};
waveDrawer.querySelector("#wave-close").onclick = () => setWaveOpen(false);

function pinLabel(node, pin) {
  return `${node.type}#${node.id}.${pin.label ?? pin.id.slice(pin.id.indexOf(":") + 1)}`;
}

function addToWaveform(pinId) {
  if (watched.some((s) => s.pinId === pinId)) return;
  const owner = findPinOwner({ id: pinId });
  if (!owner) return;
  watched.push({ pinId, label: pinLabel(owner.node, owner.pin),
                 netId: owner.pin.netId, events: [], lastT: -1n });
  syncBreakSignalOptions();
  setWaveOpen(true);
  preserveTrace = true;           // keep other signals' history
  rebuildWasmAndDriveSwitches();  // replay so the new signal gets history
  preserveTrace = false;
}

function applyWatches() {
  for (const s of watched) {
    const net = lastRootPinNet.get(s.pinId);
    if (net === undefined) continue;
    s.netId = net;
    sim.watch_net(net);
  }
  for (const bp of WAVE.breakpoints) {
    const signal = watched.find((item) => String(item.pinId) === String(bp.pinId));
    if (signal) bp.netId = signal.netId;
  }
}

function drainTrace() {
  const byNet = new Map(watched.map((s) => [s.netId, s]));
  for (const packed of sim.drain_trace()) {
    const s = byNet.get(Number((packed >> 2n) & 0x3fffn));
    if (!s) continue;
    const t = packed >> 16n;
    if (t < s.lastT) continue;               // replayed history we already have
    if (t === s.lastT && s.events.at(-1)?.v === Number(packed & 3n)) continue;
    s.events.push({ t, v: Number(packed & 3n) });
    s.lastT = t;
  }
  syncBreakSignalOptions();
  checkWaveBreakpoints();
}

function jumpToTick(t) {
  running = false;
  document.getElementById("btn-play").textContent = "Play";
  preserveTrace = true;
  rebuildWasmAndDriveSwitches(BigInt(t));
  rewound = true;
  preserveTrace = false;
  WAVE.follow = false;
}

function drawWaveforms() {
  if (!WAVE.open) return;
  const r = waveCanvas.getBoundingClientRect();
  const pw = Math.round(r.width * devicePixelRatio);
  const ph = Math.round(r.height * devicePixelRatio);
  if (waveCanvas.width !== pw || waveCanvas.height !== ph) {
    waveCanvas.width = pw;
    waveCanvas.height = ph;
  }
  const c = wctx;
  c.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  c.clearRect(0, 0, r.width, r.height);

  const now = Number(sim.now());
  const plotW = r.width - WAVE.nameW;
  if (WAVE.follow) WAVE.scrollT = Math.max(0, now - plotW * WAVE.ticksPerPx);
  const tx = (t) => WAVE.nameW + (Number(t) - WAVE.scrollT) / WAVE.ticksPerPx;

  c.font = "10px monospace";
  c.textBaseline = "middle";
  watched.forEach((s, i) => {
    const y0 = 8 + i * WAVE.rowH, hi = y0 + 4, lo = y0 + WAVE.rowH - 8, mid = (hi + lo) / 2;
    c.fillStyle = "#cbd5e1";
    c.fillText(s.label, 6, mid);

    const evs = s.events;
    for (let k = 0; k < evs.length; k++) {
      const x1 = Math.max(WAVE.nameW, tx(evs[k].t));
      const x2 = Math.min(r.width, k + 1 < evs.length ? tx(evs[k + 1].t) : tx(now));
      if (x2 < WAVE.nameW || x1 > r.width || x2 <= x1) continue;
      const v = evs[k].v;
      c.strokeStyle = STATE_COLORS[v]; c.fillStyle = STATE_COLORS[v]; c.lineWidth = 2;
      if (v === STATE_X) { c.globalAlpha = 0.35; c.fillRect(x1, hi, x2 - x1, lo - hi); c.globalAlpha = 1; }
      const y = v === STATE_ONE ? hi : v === STATE_ZERO ? lo : mid;
      c.beginPath(); c.moveTo(x1, y); c.lineTo(x2, y); c.stroke();
      if (k > 0) {                       // vertical edge from previous level
        const pv = evs[k - 1].v;
        const py = pv === STATE_ONE ? hi : pv === STATE_ZERO ? lo : mid;
        c.beginPath(); c.moveTo(x1, py); c.lineTo(x1, y); c.stroke();
      }
    }

    for (let k = 1; k + 1 < evs.length; k++) {
      const prev = evs[k - 1].v;
      const pulse = evs[k].v;
      const next = evs[k + 1].v;
      const width = evs[k + 1].t - evs[k].t;
      if (pulse !== prev && next === prev && width >= 0n && width < 2n) {
        const x = tx(evs[k].t);
        c.strokeStyle = "#fb7185";
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(x - 4, y0 + WAVE.rowH - 4);
        c.lineTo(x, y0 + 2);
        c.lineTo(x + 4, y0 + WAVE.rowH - 4);
        c.stroke();
      }
    }
  });

  const nowX = tx(now);                  // "now" marker
  c.strokeStyle = "#38bdf8"; c.lineWidth = 1;
  c.beginPath(); c.moveTo(nowX, 0); c.lineTo(nowX, r.height); c.stroke();
  if (WAVE.cursorT !== null) {           // clicked cursor
    c.strokeStyle = "#f0cf65";
    const cx = tx(WAVE.cursorT);
    c.beginPath(); c.moveTo(cx, 0); c.lineTo(cx, r.height); c.stroke();
  }
  for (const bp of WAVE.breakpoints) {
    const signal = watched.find((item) => String(item.pinId) === String(bp.pinId));
    if (!signal) continue;
    for (const ev of signal.events) {
      if (ev.v !== bp.state) continue;
      const bx = tx(ev.t);
      if (bx < WAVE.nameW || bx > r.width) continue;
      c.fillStyle = "#fb7185";
      c.beginPath();
      c.moveTo(bx, 0);
      c.lineTo(bx - 5, 8);
      c.lineTo(bx + 5, 8);
      c.closePath();
      c.fill();
      break;
    }
  }
  syncBreakSignalOptions();
  waveDrawer.querySelector("#wave-info").textContent =
    `t=${now}${WAVE.cursorT !== null ? ` · cursor=${WAVE.cursorT}` : ""} · critical=${CRITICAL.delay} ticks${WAVE.breakpoints.length ? ` · breakpoints=${WAVE.breakpoints.length}` : ""}`;
}

waveCanvas.addEventListener("pointerdown", (e) => {
  const r = waveCanvas.getBoundingClientRect();
  if (e.clientX - r.left < WAVE.nameW) return;
  const t = Math.max(0, Math.round(WAVE.scrollT + (e.clientX - r.left - WAVE.nameW) * WAVE.ticksPerPx));
  WAVE.cursorT = t;
  jumpToTick(t);
});
waveCanvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  WAVE.ticksPerPx = Math.min(64, Math.max(0.02, WAVE.ticksPerPx * (e.deltaY < 0 ? 0.8 : 1.25)));
  if (!e.shiftKey) return;
  WAVE.follow = false; WAVE.scrollT = Math.max(0, WAVE.scrollT + e.deltaY * WAVE.ticksPerPx);
}, { passive: false });
waveDrawer.querySelector("#wave-follow").onclick = () => (WAVE.follow = true);
waveDrawer.querySelector("#wave-clear").onclick = () => {
  watched.length = 0;
  WAVE.breakpoints.length = 0;
  syncBreakSignalOptions();
};
const waveBreakSignal = waveDrawer.querySelector("#wave-break-signal");
const waveBreakState = waveDrawer.querySelector("#wave-break-state");

function syncBreakSignalOptions() {
  const selected = waveBreakSignal.value;
  waveBreakSignal.replaceChildren();
  for (const signal of watched) {
    const option = document.createElement("option");
    option.value = signal.pinId;
    option.textContent = signal.label;
    waveBreakSignal.append(option);
  }
  if ([...waveBreakSignal.options].some((option) => option.value === selected)) {
    waveBreakSignal.value = selected;
  }
  waveBreakSignal.disabled = watched.length === 0;
  waveBreakState.disabled = watched.length === 0;
  waveDrawer.querySelector("#wave-break").disabled = watched.length === 0;
  waveDrawer.querySelector("#wave-run-break").disabled = WAVE.breakpoints.length === 0;
}

function getWatchedState(signal) {
  const states = new Uint8Array(wasm.memory.buffer, sim.net_states_ptr(), sim.net_count());
  return states[signal.netId] ?? STATE_Z;
}

function addWaveBreakpoint() {
  const pinId = waveBreakSignal.value;
  const signal = watched.find((item) => String(item.pinId) === String(pinId));
  if (!signal) return;
  const state = Number(waveBreakState.value);
  const current = getWatchedState(signal);
  if (WAVE.breakpoints.some((bp) => String(bp.pinId) === String(pinId) && bp.state === state)) return;
  WAVE.breakpoints.push({
    pinId,
    netId: signal.netId,
    state,
    label: `${signal.label} ${state === 1 ? "rises" : state === 0 ? "falls" : `= ${state === 2 ? "X" : "Z"}`}`,
    armed: current !== state,
  });
  syncBreakSignalOptions();
  statusMessage = `Breakpoint: ${WAVE.breakpoints.at(-1).label}`;
}

function checkWaveBreakpoints() {
  const states = new Uint8Array(wasm.memory.buffer, sim.net_states_ptr(), sim.net_count());
  let hit = false;
  for (const bp of WAVE.breakpoints) {
    const state = states[bp.netId] ?? STATE_Z;
    if (state !== bp.state) {
      bp.armed = true;
    } else if (bp.armed) {
      bp.armed = false;
      hit = true;
      statusMessage = `Breakpoint hit: ${bp.label} at t=${sim.now()}`;
      if (bp.state === 1 || bp.state === 0) bp.armed = true;
    }
  }
  if (hit) {
    running = false;
    document.getElementById("btn-play").textContent = "Play";
  }
  return hit;
}

waveDrawer.querySelector("#wave-break").onclick = () => {
  addWaveBreakpoint();
};
waveDrawer.querySelector("#wave-run-break").onclick = () => {
  if (WAVE.breakpoints.length === 0) return;
  running = true;
  WAVE.follow = true;
  document.getElementById("btn-play").textContent = "Pause";
};

// Right-click -> "Add to Waveform" (pin first, then wire)
canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const { sx, sy } = getCanvasPointer(e);
  const w = screenToWorld(sx, sy);
  const pinHit = hitTestPin(w.x, w.y);
  const wireHit = pinHit ? null : hitTestWire(w.x, w.y);
  const pinId = pinHit?.pin.id
    ?? (wireHit && (wires[wireHit.wireIndex].fromPin ?? wires[wireHit.wireIndex].toPin)?.id);
  if (!pinId) return;
  showMiniMenu(e.clientX, e.clientY, [["Add to Waveform", () => addToWaveform(pinId)]]);
});

function showMiniMenu(x, y, items) {
  document.getElementById("mini-menu")?.remove();
  const m = document.createElement("div");
  m.id = "mini-menu";
  Object.assign(m.style, { position: "fixed", left: `${x}px`, top: `${y}px`, zIndex: 10,
    background: "#0a0a0a", border: "1px solid #8a7326", font: "12px monospace" });
  for (const [label, fn] of items) {
    const b = document.createElement("button");
    b.textContent = label; b.style.cssText = "display:block;width:100%;text-align:left";
    b.onclick = () => { m.remove(); fn(); };
    m.append(b);
  }
  document.body.append(m);
  setTimeout(() => window.addEventListener("pointerdown", (ev) => {
    if (!m.contains(ev.target)) m.remove();
  }, { once: true }), 0);
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------
const stdlibOnly = () =>
  new Map([...modules].filter(([name]) => stdlibModuleNames.has(name)));

function downloadText(filename, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function toggleSwitch(node) {
  const previous = node.value;
  node.value = node.value === STATE_ONE ? STATE_ZERO : STATE_ONE;
  recordInput(node, previous, node.value);
  sim.drive_input(0n, node.driverId, node.pins[0].netId, node.value);
}

// Replaces the whole workspace (everything except the stdlib modules).
let restoring = false;
function installProject(project, { viewport = false, keepSwitches = null } = {}) {
  restoring = true;
  try {
    editingModuleName = null;
    activeCircuit = rootCircuit;
    Object.assign(rootCircuit, {
      nodes: project.top.nodes,
      wires: project.top.wires,
      notes: project.top.notes,
      nextNodeId: project.top.nextNodeId,
      nextNoteId: project.top.nextNoteId,
    });
    nodes = rootCircuit.nodes;
    wires = rootCircuit.wires;
    notes = rootCircuit.notes;
    nextNodeId = rootCircuit.nextNodeId;
    nextNoteId = rootCircuit.nextNoteId;

    for (const name of [...modules.keys()]) {
      if (!stdlibModuleNames.has(name)) modules.delete(name);
    }
    for (const [name, module] of project.modules) modules.set(name, module);

    if (viewport) {
      rootCircuit.viewport = { ...project.viewport };
      Object.assign(camera, project.viewport);
    }
    testbenchText = project.testbench ?? "";
    const testbenchEditor = document.getElementById("testbench-script");
    if (testbenchEditor) testbenchEditor.value = testbenchText;
    document.getElementById("testbench-results")?.replaceChildren();
    const testbenchSummary = document.getElementById("testbench-summary");
    if (testbenchSummary) testbenchSummary.textContent = "";
    if (keepSwitches) {
      for (const node of nodes) {
        if (node.type === "switch" && keepSwitches.has(node.id)) {
          node.value = keepSwitches.get(node.id);
        }
      }
    }

    selectedWireIndices.clear();
    clearNodeSelection();
    selectedNoteId = null;
    wireDrawingDraft = null;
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
    rewound = false;

    recomputeNets();
    rebuildWasmAndDriveSwitches();
    updateModuleControls();
  } finally {
    restoring = false;
  }
}

// ---------------------------------------------------------------------------
// Undo / redo (snapshot history)
// ---------------------------------------------------------------------------
const HIST = { undo: [], redo: [], current: null };
const HIST_MAX_STEPS = 100;
const HIST_MAX_CHARS = 50_000_000;

// The key ignores viewport and switch values, so panning and toggling
// switches don't create undo steps.
function snapshotProject() {
  const data = exportProjectData();
  delete data.viewport;
  for (const graph of [data.top, ...data.modules]) {
    for (const node of graph.nodes) if (node.type === "switch") node.value = 0;
  }
  return JSON.stringify(data);
}

function updateHistoryButtons() {
  const undoButton = document.getElementById("btn-undo");
  const redoButton = document.getElementById("btn-redo");
  if (undoButton) undoButton.disabled = HIST.undo.length === 0;
  if (redoButton) redoButton.disabled = HIST.redo.length === 0;
}

function resetHistory() {
  HIST.undo.length = 0;
  HIST.redo.length = 0;
  HIST.current = editingModuleName ? null : snapshotProject();
  updateHistoryButtons();
}

function commitHistory() {
  if (editingModuleName || restoring) return;
  let key;
  try {
    key = snapshotProject();
  } catch {
    return;
  }
  if (HIST.current === null) {
    HIST.current = key;
    return;
  }
  if (key === HIST.current) return;
  HIST.undo.push(HIST.current);
  HIST.current = key;
  HIST.redo.length = 0;
  let total = HIST.undo.reduce((sum, s) => sum + s.length, 0);
  while (HIST.undo.length > HIST_MAX_STEPS || (total > HIST_MAX_CHARS && HIST.undo.length > 1)) {
    total -= HIST.undo.shift().length;
  }
  updateHistoryButtons();
}

let commitTimer = 0;
function scheduleCommit() {          // runs after every other handler for this event
  clearTimeout(commitTimer);
  commitTimer = setTimeout(commitHistory, 0);
}

function stepHistory(from, to, label) {
  if (editingModuleName) {
    statusMessage = "Finish editing the module before using undo/redo";
    return;
  }
  commitHistory();                   // flush any pending edit first
  if (from.length === 0) return;
  const target = from.pop();
  to.push(HIST.current);
  HIST.current = target;
  const keepSwitches = new Map(
    rootCircuit.nodes.filter((n) => n.type === "switch").map((n) => [n.id, n.value])
  );
  try {
    installProject(readCircuitProject(JSON.parse(target), stdlibOnly()), { keepSwitches });
    statusMessage = `${label} (${from.length} more)`;
  } catch (error) {
    statusMessage = `${label} failed: ${error.message}`;
  }
  updateHistoryButtons();
}
const undo = () => stepHistory(HIST.undo, HIST.redo, "Undo");
const redo = () => stepHistory(HIST.redo, HIST.undo, "Redo");

canvas.addEventListener("pointerup", scheduleCommit);
canvas.addEventListener("pointercancel", scheduleCommit);
canvas.addEventListener("dblclick", scheduleCommit);
document.addEventListener("click", scheduleCommit);   // toolbar buttons and dialogs
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLElement && e.target.matches("input, select, textarea")) return;
  const cmd = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (cmd && key === "z") {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if (cmd && key === "y") {
    e.preventDefault();
    redo();
    return;
  }
  if (!["shift", "control", "alt", "meta"].includes(key)) scheduleCommit();
});
document.getElementById("btn-undo")?.addEventListener("click", undo);
document.getElementById("btn-redo")?.addEventListener("click", redo);
document.getElementById("btn-share-embed")
  ?.addEventListener("click", () => shareCircuit({ shiftKey: true }));

const fileMenu = document.getElementById("file-menu");
document.addEventListener("pointerdown", (e) => {
  if (!fileMenu.contains(e.target)) fileMenu.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") fileMenu.open = false;
});
fileMenu.addEventListener("click", (e) => {
  if (e.target.closest(".menu-panel button")) fileMenu.open = false;
});

// ---------------------------------------------------------------------------
// Share by link (compressed project in the URL hash) + embed mode
// ---------------------------------------------------------------------------
async function encodeShare(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function decodeShare(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_PROJECT_BYTES) {          // guards against decompression bombs
      await reader.cancel();
      throw new Error("Shared circuit is larger than 1 MiB");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt("Copy this:", text);
    return false;
  }
}

async function shareCircuit(e) {
  try {
    const hash = await encodeShare(JSON.stringify(exportProjectData()));
    const base = location.href.split(/[?#]/)[0];
    const url = `${base}${e.shiftKey ? "?embed" : ""}#c=${hash}`;
    const text = e.shiftKey
      ? `<iframe src="${url}" width="900" height="560" style="border:0" loading="lazy"></iframe>`
      : url;
    const copied = await copyText(text);
    statusMessage =
      `${e.shiftKey ? "Embed code" : "Link"} ${copied ? "copied" : "ready"} ` +
      `(${url.length.toLocaleString()} chars)` +
      (url.length > 8000 ? " — long links may be cut off by chat apps" : "");
  } catch (error) {
    window.alert(`Share failed: ${error.message}`);
  }
}
document.getElementById("btn-share")?.addEventListener("click", shareCircuit);

async function loadFromHash(confirmReplace = false) {
  const match = /^#c=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!match) return;
  try {
    const data = JSON.parse(await decodeShare(match[1]));
    const project = readCircuitProject(data, stdlibOnly());   // same validation as file import
    if (
      confirmReplace &&
      HIST.undo.length > 0 &&
      !window.confirm("Replace your current circuit with the shared one?")
    ) {
      return;
    }
    installProject(project, { viewport: true });
    resetHistory();
    statusMessage = "Loaded shared circuit";
  } catch (error) {
    console.warn("Could not load shared circuit:", error);
    statusMessage = `Could not load shared circuit: ${error.message}`;
  }
}
window.addEventListener("hashchange", () => loadFromHash(true));

// ?embed => read-only viewer: pan, zoom, toggle switches and buttons, play/pause/step.
const EMBED = new URLSearchParams(location.search).has("embed");
const EMBED_KEEP = new Set(["btn-play", "btn-step", "btn-next-ev", "sel-speed", "btn-wave"]);
function enterEmbedMode() {
  for (const el of document.querySelectorAll("button, select, input, summary, #diagnostics, #help-panel")) {
    if (EMBED_KEEP.has(el.id) || waveDrawer.contains(el)) continue;
    el.style.display = "none";
  }
  let drag = null;
  let heldButton = null;
  // Capture-phase listeners run first and stop the editing handlers from seeing the event.
  canvas.addEventListener("pointerdown", (e) => {
    e.stopImmediatePropagation();
    const { sx, sy } = getCanvasPointer(e);
    const world = screenToWorld(sx, sy);
    const node = hitTestNode(world.x, world.y);
    canvas.setPointerCapture(e.pointerId);
    if (node?.type === "switch") toggleSwitch(node);
    else if (node?.type === "button") { setButtonPressed(node, true); heldButton = node; }
    else drag = { sx, sy };
  }, true);
  canvas.addEventListener("pointermove", (e) => {
    e.stopImmediatePropagation();
    if (!drag) return;
    const { sx, sy } = getCanvasPointer(e);
    camera.x += sx - drag.sx;
    camera.y += sy - drag.sy;
    drag = { sx, sy };
  }, true);
  const end = (e) => {
    e.stopImmediatePropagation();
    drag = null;
    if (heldButton) { setButtonPressed(heldButton, false); heldButton = null; }
  };
  canvas.addEventListener("pointerup", end, true);
  canvas.addEventListener("pointercancel", end, true);
  canvas.addEventListener("dblclick", (e) => e.stopImmediatePropagation(), true);
  window.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "l") e.stopImmediatePropagation();  // L still toggles the waveform
  }, true);
}

// ---------------------------------------------------------------------------
// VCD export (opens in GTKWave, Surfer, etc.)
// ---------------------------------------------------------------------------
const VCD_CHAR = ["0", "1", "x", "z"];

function vcdId(index) {                       // bijective base-94 over printable ASCII
  let id = "";
  do {
    id = String.fromCharCode(33 + (index % 94)) + id;
    index = Math.floor(index / 94) - 1;
  } while (index >= 0);
  return id;
}

function exportVcdText() {
  if (watched.length === 0) throw new Error("Add signals to the waveform first");
  const used = new Set();
  const signals = watched.map((s, i) => {
    let name = s.label.replace(/[^A-Za-z0-9_]/g, "_");
    while (used.has(name)) name += "_";
    used.add(name);
    return { name, id: vcdId(i), events: s.events };
  });

  const out = [
    "$date", `  ${new Date().toISOString()}`, "$end",
    "$version Strobe $end",
    "$timescale 1 ns $end",                   // 1 simulator tick = 1 ns in the file
    "$scope module top $end",
    ...signals.map((s) => `$var wire 1 ${s.id} ${s.name} $end`),
    "$upscope $end",
    "$enddefinitions $end",
    "#0",
    "$dumpvars",
    ...signals.map((s) => `z${s.id}`),        // nets start floating
    "$end",
  ];

  const changes = [];
  for (const s of signals) for (const ev of s.events) changes.push({ t: ev.t, id: s.id, v: ev.v });
  changes.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));

  let current = 0n;
  for (const c of changes) {
    if (c.t !== current) { out.push(`#${c.t}`); current = c.t; }
    out.push(`${VCD_CHAR[c.v]}${c.id}`);
  }
  const end = sim.now();
  if (end > current) out.push(`#${end}`);     // so viewers show the full run length
  return out.join("\n") + "\n";
}

const vcdButton = document.createElement("button");
vcdButton.id = "wave-vcd";
vcdButton.type = "button";
vcdButton.textContent = "VCD";
vcdButton.title = "Export watched signals as a .vcd file";
waveDrawer.querySelector("#wave-info").before(vcdButton);
vcdButton.onclick = () => {
  try {
    downloadText("strobe-trace.vcd", exportVcdText());
  } catch (error) {
    statusMessage = error.message;
  }
};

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

function getNodePinPositions(node) {
  return new Map(node.pins.map((pin) => [pin.id, getPinWorldPos(node, pin)]));
}

function updateWireRoutesForNodeChange(node, previousPinPositions) {
  const currentPinPositions = getNodePinPositions(node);
  const updateEndpoint = (wire, pin, pointIndex) => {
    const previous = previousPinPositions.get(pin.id);
    const current = currentPinPositions.get(pin.id);
    const point = wire.routePoints?.[pointIndex];
    if (!previous || !current || !point) return;
    if (point.x === previous.x) point.x = current.x;
    else if (point.y === previous.y) point.y = current.y;
  };
  for (const wire of wires) {
    if (!wire.routePoints?.length) continue;
    if (wire.fromPin && previousPinPositions.has(wire.fromPin.id)) {
      updateEndpoint(wire, wire.fromPin, 0);
    }
    if (wire.toPin && previousPinPositions.has(wire.toPin.id)) {
      updateEndpoint(wire, wire.toPin, wire.routePoints.length - 1);
    }
  }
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

function createJkffNode(x, y, risingEdge = true, delay = 1n) {
  const id = nextNodeId++;
  const node = makeNode(
    "jkff",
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

function createSevenSegmentNode(x, y) {
  const id = nextNodeId++;
  const node = makeNode("sevenSegment", id, snap(x), snap(y), {}, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  return node;
}

function createMatrixNode(x, y) {
  const answer = window.prompt("Matrix size (8 or 16)", "8");
  if (answer === null) return null;
  const size = answer.trim() === "16" ? 16 : 8;
  if (!["8", "16"].includes(answer.trim())) {
    window.alert("Matrix size must be 8 or 16");
    return null;
  }
  const netCount = (size === 16 ? 4 : 3) * 2 + 4;
  if (nextNetId + netCount > MAX_NETS) {
    window.alert("Circuit exceeds the prototype MAX_NETS limit");
    return null;
  }
  const id = nextNodeId++;
  const node = makeNode("matrix", id, snap(x), snap(y), { size }, allocNet);
  nodes.push(node);
  rebuildWasmAndDriveSwitches();
  statusMessage = `Created ${size} x ${size} matrix display`;
  return node;
}

const selectedWireIndices = new Set();
const selectedNodeIds = new Set();
let selectedNodeId = null;
let copiedSelection = null;
let wireToolEnabled = false;
let parallelToolEnabled = false;
let wire45DegreeBendsEnabled = false;
let wireDrawingDraft = null;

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
  if (!w) return null;
  const p1 = getWireEndpointPosition(w, "from");
  const p2 = getWireEndpointPosition(w, "to");
  if (!p1 || !p2) return null;
  return getWireSegmentsBetween(w, p1, p2);
}

function getWireSegmentsBetween(w, p1, p2) {
  if (w.routePoints) {
    const points = normalizeWireRoutePoints(w, p1, p2);
    return points.slice(1).map((point, index) => [
      points[index].x,
      points[index].y,
      point.x,
      point.y,
    ]);
  }
  if (w.routeY !== undefined) {
    return [
      [p1.x, p1.y, p1.x, w.routeY],
      [p1.x, w.routeY, p2.x, w.routeY],
      [p2.x, w.routeY, p2.x, p2.y],
    ];
  }
  const midX = w.routeX ?? snap((p1.x + p2.x) * 0.5);
  return [
    [p1.x, p1.y, midX, p1.y],
    [midX, p1.y, midX, p2.y],
    [midX, p2.y, p2.x, p2.y],
  ];
}

function wireSegmentOrientation(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy !== 0) return "vertical";
  if (dy === 0 && dx !== 0) return "horizontal";
  if (Math.abs(dx) === Math.abs(dy) && dx !== 0) {
    return dx * dy > 0 ? "diagonal-down" : "diagonal-up";
  }
  return null;
}

function getSegmentOrientation(segment) {
  if (!segment) return null;
  const [x1, y1, x2, y2] = segment;
  return wireSegmentOrientation({ x: x1, y: y1 }, { x: x2, y: y2 });
}

function snap45Point(start, target) {
  const dx = target.x - start.x;
  const dy = target.y - start.y;
  if (dx === 0 && dy === 0) return { x: start.x, y: start.y };

  const directions = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  const angle = Math.atan2(dy, dx);
  const directionIndex =
    ((Math.round(angle / (Math.PI / 4)) % directions.length) + directions.length) %
    directions.length;
  const [stepX, stepY] = directions[directionIndex];
  const diagonal = stepX !== 0 && stepY !== 0;
  const unitX = diagonal ? stepX / Math.SQRT2 : stepX;
  const unitY = diagonal ? stepY / Math.SQRT2 : stepY;
  const stepLength = GRID * (diagonal ? Math.SQRT2 : 1);
  const stepCount = Math.max(
    0,
    Math.round((dx * unitX + dy * unitY) / stepLength)
  );
  return {
    x: start.x + stepX * stepCount * GRID,
    y: start.y + stepY * stepCount * GRID,
  };
}

function route45ToEndpoint(start, end) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const diagonalSteps = Math.floor(
    Math.min(Math.abs(dx), Math.abs(dy)) / GRID
  );
  const points = [];
  if (diagonalSteps > 0) {
    points.push({
      x: start.x + Math.sign(dx) * diagonalSteps * GRID,
      y: start.y + Math.sign(dy) * diagonalSteps * GRID,
    });
  }
  if (
    points.length === 0 ||
    points[points.length - 1].x !== end.x ||
    points[points.length - 1].y !== end.y
  ) {
    points.push({ x: end.x, y: end.y });
  }
  return points;
}

function normalizeWireRoutePoints(wire, start, end) {
  const points = [start, ...wire.routePoints.map(({ x, y }) => ({ x, y })), end];
  const normalized = [points[0]];
  const append = (point) => {
    const previous = normalized[normalized.length - 1];
    if (previous.x === point.x && previous.y === point.y) return;
    const beforePrevious = normalized[normalized.length - 2];
    if (beforePrevious) {
      const previousOrientation = wireSegmentOrientation(beforePrevious, previous);
      const nextOrientation = wireSegmentOrientation(previous, point);
      if (previousOrientation && previousOrientation === nextOrientation) {
        normalized[normalized.length - 1] = point;
        return;
      }
    }
    normalized.push(point);
  };

  for (let index = 1; index < points.length; index++) {
    const previous = normalized[normalized.length - 1];
    const point = points[index];
    if (!wireSegmentOrientation(previous, point)) {
      const beforePrevious = normalized[normalized.length - 2];
      const previousIsVertical =
        beforePrevious &&
        wireSegmentOrientation(beforePrevious, previous) === "vertical";
      append(
        previousIsVertical
          ? { x: previous.x, y: point.y }
          : { x: point.x, y: previous.y }
      );
    }
    append(point);
  }

  const routePoints = normalized.slice(1, -1);
  if (
    routePoints.length !== wire.routePoints.length ||
    routePoints.some(
      (point, index) =>
        point.x !== wire.routePoints[index].x || point.y !== wire.routePoints[index].y
    )
  ) {
    wire.routePoints = routePoints;
  }
  return normalized;
}

function pointOnSegment(point, segment) {
  const [x1, y1, x2, y2] = segment;
  if (y1 === y2) {
    return point.y === y1 && point.x >= Math.min(x1, x2) && point.x <= Math.max(x1, x2);
  }
  if (x1 === x2) {
    return point.x === x1 && point.y >= Math.min(y1, y2) && point.y <= Math.max(y1, y2);
  }
  if (
    Math.abs(x2 - x1) === Math.abs(y2 - y1) &&
    point.x >= Math.min(x1, x2) &&
    point.x <= Math.max(x1, x2) &&
    point.y >= Math.min(y1, y2) &&
    point.y <= Math.max(y1, y2)
  ) {
    return (point.x - x1) * (y2 - y1) === (point.y - y1) * (x2 - x1);
  }
  return false;
}

function wireHasPoint(wire, point, segments = getWireSegments(wire)) {
  return Boolean(segments?.some((segment) => pointOnSegment(point, segment)));
}

function getWirePointAt(wireIndex, segmentIndex, position) {
  const segment = getWireSegments(wires[wireIndex])?.[segmentIndex];
  if (!segment) return null;
  const [x1, y1, x2, y2] = segment;
  if (y1 === y2) {
    return {
      x: Math.max(Math.min(x1, x2), Math.min(Math.max(x1, x2), snap(position.x))),
      y: y1,
    };
  }
  if (x1 === x2) {
    return {
      x: x1,
      y: Math.max(Math.min(y1, y2), Math.min(Math.max(y1, y2), snap(position.y))),
    };
  }
  if (
    Math.abs(x2 - x1) === Math.abs(y2 - y1) &&
    x1 !== x2
  ) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const t = Math.max(
      0,
      Math.min(1, ((position.x - x1) * dx + (position.y - y1) * dy) / (dx * dx + dy * dy))
    );
    const stepCount = Math.min(
      Math.floor(Math.abs(dx) / GRID),
      Math.round((t * Math.abs(dx)) / GRID)
    );
    return {
      x: x1 + Math.sign(dx) * stepCount * GRID,
      y: y1 + Math.sign(dy) * stepCount * GRID,
    };
  }
  return null;
}

function addWireJunction(wireIndex, point) {
  const wire = wires[wireIndex];
  if (!wire.junctionPoints) wire.junctionPoints = [];
  if (!wire.junctionPoints.some((junction) => junction.x === point.x && junction.y === point.y)) {
    wire.junctionPoints.push({ x: point.x, y: point.y });
  }
}

function complete45WireDraft(
  endPin,
  targetWireHit,
  pointerWorld,
  freeEndpointOverride = null
) {
  const draft = wireDrawingDraft;
  if (!draft) return false;

  const lastPoint = draft.points[draft.points.length - 1];
  const endPosition = endPin
    ? endPin.pos
    : targetWireHit
      ? getWirePointAt(
          targetWireHit.wireIndex,
          targetWireHit.segmentIndex,
          pointerWorld
        )
        : freeEndpointOverride ?? snap45Point(lastPoint, pointerWorld);
  if (!endPosition) return false;

  const routeTail = route45ToEndpoint(lastPoint, endPosition);
  const points = [...draft.points, ...routeTail];
  if (
    points.length < 2 ||
    (points.length === 2 &&
      points[0].x === points[1].x &&
      points[0].y === points[1].y)
  ) {
    statusMessage = "Add a bend or move the pointer to finish this wire";
    return false;
  }

  const wire = {
    fromPin: draft.start.pin,
    toPin: endPin?.pin ?? null,
    ...(draft.start.pin ? {} : { fromPoint: draft.start.pos }),
    ...(endPin ? {} : { toPoint: endPosition }),
    routePoints: points.slice(1, -1),
    netId:
      draft.start.pin?.netId ??
      endPin?.pin.netId ??
      (draft.branchSource
        ? wires[draft.branchSource.wireIndex]?.netId
        : targetWireHit
          ? wires[targetWireHit.wireIndex]?.netId
          : undefined),
  };
  wires.push(wire);
  const wireIndex = wires.length - 1;
  if (draft.branchSource) {
    addWireJunction(draft.branchSource.wireIndex, draft.branchSource.point);
  }
  if (targetWireHit) addWireJunction(targetWireHit.wireIndex, endPosition);
  if (
    (draft.start.pin && endPin) ||
    draft.branchSource ||
    targetWireHit
  ) {
    syncCircuit();
  }
  selectedWireIndices.clear();
  selectedWireIndices.add(wireIndex);
  clearNodeSelection();
  wireDrawingDraft = null;
  statusMessage =
    targetWireHit || draft.branchSource
      ? "45° wire connected with a junction"
      : endPin
        ? "45° wire connected to pin"
        : "45° free wire added";
  return true;
}

function pruneWireJunctions(candidateWires = wires) {
  const points = new Map();
  for (const wire of candidateWires) {
    for (const point of wire.junctionPoints ?? []) {
      points.set(`${point.x},${point.y}`, point);
    }
  }
  let changed = false;
  for (const [key, point] of points) {
    const participants = candidateWires.filter((wire) => wireHasPoint(wire, point)).length;
    if (participants >= 2) continue;
    for (const wire of candidateWires) {
      const before = wire.junctionPoints?.length ?? 0;
      if (!before) continue;
      wire.junctionPoints = wire.junctionPoints.filter(
        (junction) => `${junction.x},${junction.y}` !== key
      );
      if (wire.junctionPoints.length !== before) changed = true;
      if (wire.junctionPoints.length === 0) delete wire.junctionPoints;
    }
  }
  return changed;
}

function getWirePoints(w) {
  const segments = getWireSegments(w);
  if (!segments) return null;
  return [
    { x: segments[0][0], y: segments[0][1] },
    ...segments.map(([, , x, y]) => ({ x, y })),
  ];
}

function getWireRouteHandles(w) {
  const segments = getWireSegments(w);
  if (!segments) return [];
  const handles = [];
  for (let index = 1; index < segments.length - 1; index++) {
    const run = getWireSegmentRun(segments, index);
    if (!run || !run.axis || run.start !== index || run.end >= segments.length - 1) {
      continue;
    }
    if (
      getSegmentOrientation(segments[run.start - 1])?.startsWith("diagonal") ||
      getSegmentOrientation(segments[run.end + 1])?.startsWith("diagonal")
    ) {
      continue;
    }
    if (wireJunctionInRun(w, run, segments)) continue;
    const [x1, y1] = segments[run.start];
    const [, , x2, y2] = segments[run.end];
    handles.push({
      segmentIndex: run.start,
      axis: run.axis,
      x: run.axis === "y" ? (x1 + x2) * 0.5 : x1,
      y: run.axis === "x" ? (y1 + y2) * 0.5 : y1,
    });
  }
  return handles;
}

function getWireSegmentRun(segments, segmentIndex) {
  const orientation = getSegmentOrientation;
  const selectedOrientation = orientation(segments?.[segmentIndex]);
  if (!selectedOrientation) return null;
  let start = segmentIndex;
  let end = segmentIndex;
  while (start > 0 && orientation(segments[start - 1]) === selectedOrientation) start--;
  while (
    end < segments.length - 1 &&
    orientation(segments[end + 1]) === selectedOrientation
  ) {
    end++;
  }
  return {
    start,
    end,
    axis:
      selectedOrientation === "horizontal"
        ? "y"
        : selectedOrientation === "vertical"
          ? "x"
          : null,
  };
}

function wireJunctionInRun(wire, run, segments) {
  for (let index = run.start; index <= run.end; index++) {
    if (junctionOnWireSegment(wire, index, segments)) return true;
  }
  return false;
}

function hitTestWireRouteHandle(wx, wy) {
  const threshold = 9 / camera.zoom;
  for (const wireIndex of selectedWireIndices) {
    for (const handle of getWireRouteHandles(wires[wireIndex])) {
      if (Math.hypot(wx - handle.x, wy - handle.y) <= threshold) {
        return { wireIndex, ...handle };
      }
    }
  }
  return null;
}

function hitTestFreeWireEndpoint(wx, wy) {
  const threshold = 9 / camera.zoom;
  for (const wireIndex of selectedWireIndices) {
    const wire = wires[wireIndex];
    for (const side of ["from", "to"]) {
      if (wire[`${side}Pin`]) continue;
      const position = getWireEndpointPosition(wire, side);
      if (
        position &&
        Math.hypot(wx - position.x, wy - position.y) <= threshold
      ) {
        return { wireIndex, side };
      }
    }
  }
  return null;
}

function setWireEndpointPosition(wire, side, position) {
  const points = getWirePoints(wire);
  if (!points) return;
  if (points.length > 2) {
    const routeIndex = side === "from" ? 1 : points.length - 2;
    const oldPosition = getWireEndpointPosition(wire, side);
    const routePoint = points[routeIndex];
    if (oldPosition && routePoint.x === oldPosition.x) routePoint.x = position.x;
    else if (oldPosition && routePoint.y === oldPosition.y) routePoint.y = position.y;
    wire.routePoints = points.slice(1, -1);
  } else {
    delete wire.routePoints;
  }
  delete wire.routeX;
  delete wire.routeY;
}

function moveFreeWireEndpoint(wireIndex, side, position) {
  const wire = wires[wireIndex];
  setWireEndpointPosition(wire, side, position);
  wire[`${side}Pin`] = null;
  wire[`${side}Point`] = position;
}

function attachFreeWireEndpoint(wireIndex, side, pin) {
  const wire = wires[wireIndex];
  const owner = findPinOwner(pin);
  if (!owner) throw new Error("Cannot attach wire to a missing pin");
  setWireEndpointPosition(wire, side, getPinWorldPos(owner.node, owner.pin));
  wire[`${side}Pin`] = pin;
  delete wire[`${side}Point`];
}

function canRouteWireAt(index, segmentIndex, position, axis) {
  const wire = wires[index];
  const segments = getWireSegments(wire);
  const run = segments && getWireSegmentRun(segments, segmentIndex);
  if (!segments || !run || run.start === 0 || run.end >= segments.length - 1) {
    return false;
  }
  if (wireJunctionInRun(wire, run, segments)) return false;
  const [x1, y1] = segments[run.start];
  const [, , x2, y2] = segments[run.end];
  if (axis === "y") {
    const minX = Math.min(x1, x2);
    const maxX = Math.max(x1, x2);
    return !nodes.some(
      (node) =>
        position > node.y &&
        position < node.y + node.h &&
        maxX >= node.x &&
        minX <= node.x + node.w
    );
  }
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  return !nodes.some(
    (node) =>
      position > node.x &&
      position < node.x + node.w &&
      maxY >= node.y &&
      minY <= node.y + node.h
  );
}

function junctionOnWireSegment(wire, segmentIndex, segments = getWireSegments(wire)) {
  const segment = segments?.[segmentIndex];
  return Boolean(
    segment &&
      wire.junctionPoints?.some((point) => pointOnSegment(point, segment))
  );
}

function moveWireSegment(index, segmentIndex, position, axis) {
  const wire = wires[index];
  const segments = getWireSegments(wire);
  const run = segments && getWireSegmentRun(segments, segmentIndex);
  const points = getWirePoints(wire);
  if (
    !points ||
    !run ||
    run.axis !== axis ||
    run.start === 0 ||
    run.end >= segments.length - 1 ||
    wireJunctionInRun(wire, run, segments)
  ) {
    return false;
  }
  const currentPosition = axis === "y" ? points[run.start].y : points[run.start].x;
  if (position === currentPosition) return false;
  for (let pointIndex = run.start; pointIndex <= run.end + 1; pointIndex++) {
    points[pointIndex][axis] = position;
  }
  wire.routePoints = points.slice(1, -1);
  delete wire.routeX;
  delete wire.routeY;
  return true;
}

function addWireBend(
  index,
  segmentIndex,
  world,
  use45DegreeBends = wire45DegreeBendsEnabled
) {
  const wire = wires[index];
  const points = getWirePoints(wire);
  if (!points) return false;
  if (points.length - 2 + 4 > 1024) {
    statusMessage = "A wire cannot have more than 1024 bend points";
    return false;
  }
  const start = points[segmentIndex];
  const end = points[segmentIndex + 1];
  if (junctionOnWireSegment(wire, segmentIndex)) {
    statusMessage = "Disconnect the branch before bending this segment";
    return false;
  }
  const horizontal = start.y === end.y;
  if (!horizontal && start.x !== end.x) {
    statusMessage = "Only orthogonal wire segments can be bent";
    return false;
  }
  const length = horizontal
    ? Math.abs(end.x - start.x)
    : Math.abs(end.y - start.y);
  if (length < (use45DegreeBends ? 4 : 2) * GRID) {
    statusMessage = "This segment is too short for a grid bend";
    return false;
  }

  const step = GRID;
  if (use45DegreeBends && horizontal) {
    const direction = end.x >= start.x ? 1 : -1;
    const centerX = snap((start.x + end.x) * 0.5);
    const firstX = centerX - direction * 2 * step;
    const lastX = centerX + direction * 2 * step;
    if ((firstX - start.x) * direction < 0 || (end.x - lastX) * direction < 0) {
      statusMessage = "This segment is too short for a grid bend";
      return false;
    }
    const offsetY = world.y >= start.y ? step : -step;
    points.splice(
      segmentIndex + 1,
      0,
      { x: firstX, y: start.y },
      { x: centerX - direction * step, y: start.y + offsetY },
      { x: centerX + direction * step, y: start.y + offsetY },
      { x: lastX, y: start.y }
    );
  } else if (use45DegreeBends) {
    const direction = end.y >= start.y ? 1 : -1;
    const centerY = snap((start.y + end.y) * 0.5);
    const firstY = centerY - direction * 2 * step;
    const lastY = centerY + direction * 2 * step;
    if ((firstY - start.y) * direction < 0 || (end.y - lastY) * direction < 0) {
      statusMessage = "This segment is too short for a grid bend";
      return false;
    }
    const offsetX = world.x >= start.x ? step : -step;
    points.splice(
      segmentIndex + 1,
      0,
      { x: start.x, y: firstY },
      { x: start.x + offsetX, y: centerY - direction * step },
      { x: start.x + offsetX, y: centerY + direction * step },
      { x: start.x, y: lastY }
    );
  } else if (horizontal) {
    const centerX = snap((start.x + end.x) * 0.5);
    const direction = end.x >= start.x ? 1 : -1;
    const offsetY = world.y >= start.y ? step : -step;
    points.splice(
      segmentIndex + 1,
      0,
      { x: centerX - direction * step, y: start.y },
      { x: centerX - direction * step, y: start.y + offsetY },
      { x: centerX + direction * step, y: start.y + offsetY },
      { x: centerX + direction * step, y: start.y }
    );
  } else {
    const centerY = snap((start.y + end.y) * 0.5);
    const direction = end.y >= start.y ? 1 : -1;
    const offsetX = world.x >= start.x ? step : -step;
    points.splice(
      segmentIndex + 1,
      0,
      { x: start.x, y: centerY - direction * step },
      { x: start.x + offsetX, y: centerY - direction * step },
      { x: start.x + offsetX, y: centerY + direction * step },
      { x: start.x, y: centerY + direction * step }
    );
  }
  wire.routePoints = points.slice(1, -1);
  delete wire.routeX;
  delete wire.routeY;
  return true;
}

function hitTestWire(wx, wy, threshold = 7) {
  for (let i = wires.length - 1; i >= 0; i--) {
    const segs = getWireSegments(wires[i]);
    if (!segs) continue;
    let bestDistance = threshold;
    let bestSegmentIndex = -1;
    for (let segmentIndex = 0; segmentIndex < segs.length; segmentIndex++) {
      const [ax, ay, bx, by] = segs[segmentIndex];
      const distance = distToSegment(wx, wy, ax, ay, bx, by);
      if (distance <= bestDistance) {
        bestDistance = distance;
        bestSegmentIndex = segmentIndex;
      }
    }
    if (bestSegmentIndex !== -1) return { wireIndex: i, segmentIndex: bestSegmentIndex };
  }
  return null;
}

function deleteSelected() {
  if (selectedNoteId !== null) {
    notes = notes.filter((note) => note.id !== selectedNoteId);
    activeCircuit.notes = notes;
    selectedNoteId = null;
    return;
  }

  if (selectedWireIndices.size > 0) {
    wires = wires.filter((_, index) => !selectedWireIndices.has(index));
    activeCircuit.wires = wires;
    pruneWireBundles(wires);
    pruneWireJunctions(wires);
    selectedWireIndices.clear();
    syncCircuit();
    return;
  }

  if (selectedNodeIds.size > 0) {
    const selectedPins = new Set(
      nodes
        .filter((node) => selectedNodeIds.has(node.id))
        .flatMap((node) => node.pins.map((pin) => pin.id))
    );
    wires = wires.filter(
      (wire) =>
        !selectedPins.has(wire.fromPin?.id) &&
        !selectedPins.has(wire.toPin?.id)
    );
    activeCircuit.wires = wires;
    nodes = nodes.filter((node) => !selectedNodeIds.has(node.id));
    activeCircuit.nodes = nodes;
    clearNodeSelection();
    selectedWireIndices.clear();
    pruneWireJunctions(wires);
    pruneWireBundles(wires);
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

function copySelectedNode() {
  const selectedNodes = nodes.filter((node) => selectedNodeIds.has(node.id));
  if (selectedNodes.length === 0) return false;
  const selectedPinIds = new Set(
    selectedNodes.flatMap((node) => node.pins.map((pin) => pin.id))
  );
  copiedSelection = {
    nodes: structuredClone(selectedNodes),
    wires: wires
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
  statusMessage = `Copied ${selectedNodes.length} component${selectedNodes.length === 1 ? "" : "s"}`;
  return true;
}

function pasteCopiedSelection() {
  if (!copiedSelection || copiedSelection.nodes.length === 0) return false;
  const sourceNodes = copiedSelection.nodes;
  const requiredNets = sourceNodes.reduce(
    (count, node) => count + node.pins.length,
    0
  );
  if (nodes.length + sourceNodes.length > MAX_NODES) {
    throw new Error(`Circuit cannot contain more than ${MAX_NODES} components`);
  }
  if (nextNetId + requiredNets > MAX_NETS) {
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
      nextNodeId++,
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

  nodes.push(...clones);
  for (const sourceWire of copiedSelection.wires) {
    const fromPin = pinMap.get(sourceWire.fromPinId);
    const toPin = pinMap.get(sourceWire.toPinId);
    if (!fromPin || !toPin) continue;
    unifyNets(fromPin.netId, toPin.netId);
    wires.push({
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
  selectedNodeId = clones[clones.length - 1].id;
  rebuildWasmAndDriveSwitches();
  statusMessage = `Pasted ${clones.length} component${clones.length === 1 ? "" : "s"}`;
  return true;
}

function selectNode(id) {
  selectedNoteId = null;
  selectedNodeIds.clear();
  selectedNodeIds.add(id);
  selectedNodeId = id;
}

function clearNodeSelection() {
  selectedNodeIds.clear();
  selectedNodeId = null;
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

function setWireToolEnabled(enabled) {
  wireToolEnabled = enabled;
  if (enabled) parallelToolEnabled = false;
  else {
    wireDrawingDraft = null;
    wire45DegreeBendsEnabled = false;
    document
      .getElementById("btn-wire-45")
      .setAttribute("aria-pressed", "false");
  }
  document.getElementById("btn-wire").setAttribute("aria-pressed", String(enabled));
  document.getElementById("btn-parallel").setAttribute("aria-pressed", String(parallelToolEnabled));
  canvas.style.cursor = enabled ? "crosshair" : "";
  statusMessage = enabled
    ? wire45DegreeBendsEnabled
      ? "45° routing active — click bends, a pin to connect, or double-click to finish"
      : "Wire tool active — drag on the grid to draw"
    : "Wire tool off";
}

function setParallelToolEnabled(enabled) {
  parallelToolEnabled = enabled;
  if (enabled) {
    wireToolEnabled = false;
    wireDrawingDraft = null;
    wire45DegreeBendsEnabled = false;
    document
      .getElementById("btn-wire-45")
      .setAttribute("aria-pressed", "false");
  }
  document.getElementById("btn-parallel").setAttribute("aria-pressed", String(enabled));
  document.getElementById("btn-wire").setAttribute("aria-pressed", String(wireToolEnabled));
  canvas.style.cursor = enabled ? "crosshair" : "";
  statusMessage = enabled
    ? "Parallel tool active — drag from one wire to another"
    : "Parallel tool off";
}

function setWire45DegreeBendsEnabled(enabled) {
  wire45DegreeBendsEnabled = enabled;
  document
    .getElementById("btn-wire-45")
    .setAttribute("aria-pressed", String(enabled));
  if (enabled) {
    setWireToolEnabled(true);
    statusMessage =
      "45° routing active — click to add bends, click a pin to connect, Enter or double-click to finish; Esc cancels";
  } else {
    wireDrawingDraft = null;
    statusMessage = "45° routing off; wire drawing uses orthogonal routes";
  }
}

window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLElement && e.target.matches("input, select, textarea")) return;
  const commandKey = e.ctrlKey || e.metaKey;
  if (commandKey && e.key.toLowerCase() === "c") {
    if (copySelectedNode()) e.preventDefault();
    return;
  }
  if (commandKey && e.key.toLowerCase() === "d") {
    if (copySelectedNode() && pasteCopiedSelection()) e.preventDefault();
    return;
  }
  if (commandKey && e.key.toLowerCase() === "v") {
    if (pasteCopiedSelection()) e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "r") {
    rotateSelectedNode(e.shiftKey ? -90 : 90);
    e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "w") {
    setWireToolEnabled(!wireToolEnabled);
    e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "p") {
    setParallelToolEnabled(!parallelToolEnabled);
    e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "n") {
    createNote();
    e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "l") {
    setWaveOpen(!WAVE.open);
    e.preventDefault();
    return;
  }
  if (
    e.key === "Escape" &&
    (wireToolEnabled ||
      parallelToolEnabled ||
      wireDrawingDraft ||
      interaction.mode === "wiring")
  ) {
    if (wireToolEnabled) setWireToolEnabled(false);
    if (parallelToolEnabled) setParallelToolEnabled(false);
    wireDrawingDraft = null;
    if (interaction.mode === "wiring") {
      interaction.mode = "idle";
      interaction.wireStart = null;
    }
    e.preventDefault();
    return;
  }
  if (e.key === "Enter" && wireDrawingDraft) {
    const lastPoint =
      wireDrawingDraft.points[wireDrawingDraft.points.length - 1];
    complete45WireDraft(null, null, interaction.pointerWorld, lastPoint);
    e.preventDefault();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    deleteSelected();
  }
});
document.getElementById("btn-delete").onclick = deleteSelected;
document.getElementById("btn-wire").onclick = () => setWireToolEnabled(!wireToolEnabled);
document.getElementById("btn-parallel").onclick = () =>
  setParallelToolEnabled(!parallelToolEnabled);
document.getElementById("btn-wire-45").onclick = () =>
  setWire45DegreeBendsEnabled(!wire45DegreeBendsEnabled);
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
  branchIfRewound();
  sim.run_until(sim.now() + 1n, 1_000);
  drainTrace();
};

document.getElementById("btn-next-ev").onclick = () => {
  running = false;
  document.getElementById("btn-play").textContent = "Play";
  branchIfRewound();
  sim.step_to_next_event(1_000);
  drainTrace();
};

document.getElementById("btn-wave").onclick = () => setWaveOpen(!WAVE.open);
const testbenchDialog = document.getElementById("testbench-dialog");
const testbenchScript = document.getElementById("testbench-script");
const testbenchSignalSearch = document.getElementById("testbench-signal-search");
const testbenchSignalResults = document.getElementById("testbench-signal-results");
const testbenchSignalCount = document.getElementById("testbench-signal-count");
const TESTBENCH_SIGNAL_RESULT_LIMIT = 100;
let testbenchSignalRefs = [];
testbenchScript.value = testbenchText;
testbenchScript.addEventListener("input", () => {
  testbenchText = testbenchScript.value;
  document.getElementById("testbench-results").replaceChildren();
  document.getElementById("testbench-summary").textContent = "";
});
function renderTestbenchSignals() {
  const query = testbenchSignalSearch.value.trim().toLowerCase();
  const matches = testbenchSignalRefs.filter((reference) =>
    reference.toLowerCase().includes(query)
  );
  const visible = matches.slice(0, TESTBENCH_SIGNAL_RESULT_LIMIT);
  testbenchSignalResults.replaceChildren();
  for (const reference of visible) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = reference;
    button.title = "Insert signal reference at the script cursor";
    button.addEventListener("click", () => {
      const start = testbenchScript.selectionStart;
      const end = testbenchScript.selectionEnd;
      testbenchScript.setRangeText(reference, start, end, "end");
      testbenchScript.focus();
      testbenchScript.dispatchEvent(new Event("input", { bubbles: true }));
    });
    item.append(button);
    testbenchSignalResults.append(item);
  }
  if (matches.length === 0) {
    testbenchSignalCount.textContent = testbenchSignalRefs.length
      ? "No matching signals."
      : "No circuit signals available yet.";
  } else {
    const shown = Math.min(matches.length, TESTBENCH_SIGNAL_RESULT_LIMIT);
    testbenchSignalCount.textContent = matches.length > shown
      ? `Showing ${shown} of ${matches.length} matches; refine your search.`
      : `${shown} matching signal${shown === 1 ? "" : "s"}`;
  }
}
function updateTestbenchSignals() {
  testbenchSignalRefs = rootCircuit.nodes.flatMap((node) =>
    node.pins.map((pin) => pinLabel(node, pin))
  );
  renderTestbenchSignals();
}
testbenchSignalSearch.addEventListener("input", renderTestbenchSignals);
document.getElementById("btn-testbench").onclick = () => {
  updateTestbenchSignals();
  testbenchDialog.showModal();
  testbenchSignalSearch.focus();
};
document.getElementById("testbench-close").onclick = () => testbenchDialog.close();
document.getElementById("testbench-run").onclick = runTestbench;

// ---------------------------------------------------------------------------
// Pointer & Wheel Interactions
// ---------------------------------------------------------------------------
const interaction = {
  mode: "idle", // "idle" | "panning" | "dragging" | "wiring" | "endpoint" | "routing"
  dragNode: null,
  dragNodePositions: [],
  dragStartNodePosition: { x: 0, y: 0 },
  dragOffset: { x: 0, y: 0 },
  dragMoved: false,
  wireStart: null,
  wirePointerStart: null,
  wireMoved: false,
  routeWireIndex: null,
  routeSegmentIndex: null,
  routeAxis: null,
  routeMoved: false,
  branchSource: null,
  endpointWireIndex: null,
  endpointSide: null,
  endpointMoved: false,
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
  interaction.wireMoved = false;
  interaction.wirePointerStart = { x: sx, y: sy };
  interaction.branchSource = null;

  if (wireDrawingDraft) {
    const points = wireDrawingDraft.points;
    interaction.mode = "wiring";
    interaction.wireStart = {
      pin: null,
      pos: points[points.length - 1],
    };
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  const pinHit = hitTestPin(world.x, world.y);
  if (pinHit) {
    interaction.mode = "wiring";
    interaction.wireStart = { pin: pinHit.pin, pos: pinHit.pos };
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  const endpointHit = hitTestFreeWireEndpoint(world.x, world.y);
  if (endpointHit && !parallelToolEnabled) {
    interaction.mode = "endpoint";
    interaction.endpointWireIndex = endpointHit.wireIndex;
    interaction.endpointSide = endpointHit.side;
    interaction.endpointMoved = false;
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  const routeHandleHit = hitTestWireRouteHandle(world.x, world.y);
  if (routeHandleHit && !parallelToolEnabled) {
    interaction.mode = "routing";
    interaction.routeWireIndex = routeHandleHit.wireIndex;
    interaction.routeSegmentIndex = routeHandleHit.segmentIndex;
    interaction.routeAxis = routeHandleHit.axis;
    interaction.routeMoved = false;
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  if (wire45DegreeBendsEnabled && wireToolEnabled) {
    const wireHit = hitTestWire(world.x, world.y);
    if (wireHit) {
      const point = getWirePointAt(wireHit.wireIndex, wireHit.segmentIndex, world);
      if (point) {
        interaction.mode = "wiring";
        interaction.wireStart = { pin: null, pos: point };
        interaction.branchSource = { wireIndex: wireHit.wireIndex, point };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
  }

  if (parallelToolEnabled) {
    const wireHit = hitTestWire(world.x, world.y);
    if (wireHit) {
      const point = getWirePointAt(wireHit.wireIndex, wireHit.segmentIndex, world);
      if (point) {
        interaction.mode = "wiring";
        interaction.wireStart = { pin: null, pos: point };
        interaction.branchSource = { wireIndex: wireHit.wireIndex, point };
        canvas.setPointerCapture(e.pointerId);
      }
    } else {
      statusMessage = "Start a parallel branch on an existing wire";
    }
    return;
  }

  if (wireToolEnabled) {
    interaction.mode = "wiring";
    interaction.wireStart = {
      pin: null,
      pos: { x: snap(world.x), y: snap(world.y) },
    };
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  const nodeHit = hitTestNode(world.x, world.y);
  if (nodeHit) {
    if (e.shiftKey) {
      if (selectedNodeIds.has(nodeHit.id)) {
        selectedNodeIds.delete(nodeHit.id);
        if (selectedNodeId === nodeHit.id) {
          selectedNodeId = [...selectedNodeIds].pop() ?? null;
        }
        interaction.mode = "idle";
        return;
      } else {
        selectedNodeIds.add(nodeHit.id);
        selectedNodeId = nodeHit.id;
      }
    } else {
      selectNode(nodeHit.id);
    }
    selectedWireIndices.clear();
    interaction.mode = "dragging";
    interaction.dragNode = nodeHit;
    interaction.dragNodePositions = nodes
      .filter((node) => selectedNodeIds.has(node.id))
      .map((node) => ({
        node,
        x: node.x,
        y: node.y,
      }));
    interaction.dragStartNodePosition = { x: nodeHit.x, y: nodeHit.y };
    interaction.dragOffset = { x: world.x - nodeHit.x, y: world.y - nodeHit.y };
    if (nodeHit.type === "button" && !e.shiftKey) {
      setButtonPressed(nodeHit, true);
      interaction.heldButton = nodeHit;
      canvas.setPointerCapture(e.pointerId); // so release outside the canvas still fires
    }
    return;
  }

  const wireHit = hitTestWire(world.x, world.y);
  if (wireHit) {
    if (e.ctrlKey || e.metaKey) {
      if (selectedWireIndices.has(wireHit.wireIndex)) selectedWireIndices.delete(wireHit.wireIndex);
      else selectedWireIndices.add(wireHit.wireIndex);
    } else {
      selectedWireIndices.clear();
      selectedWireIndices.add(wireHit.wireIndex);
    }
    clearNodeSelection();
    interaction.mode = "idle";
    return;
  }

    // ...after the `if (wireHit) { ... return; }` block:

  const noteHit = hitTestNote(world.x, world.y);
  if (noteHit) {
    selectedNoteId = noteHit.id;
    selectedWireIndices.clear();
    clearNodeSelection();
    interaction.mode = "noteDragging";
    interaction.dragNote = noteHit;
    interaction.dragOffset = { x: world.x - noteHit.x, y: world.y - noteHit.y };
    return;
  }

  selectedNoteId = null;
  selectedWireIndices.clear();
  clearNodeSelection();
  interaction.mode = "panning";
});

canvas.addEventListener("pointermove", (e) => {
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);
  interaction.pointerWorld = world;
  interaction.hoveredPin = hitTestPin(world.x, world.y);
  const hoveringRouteHandle = hitTestWireRouteHandle(world.x, world.y);
  const hoveringWireEndpoint = hitTestFreeWireEndpoint(world.x, world.y);
  canvas.style.cursor =
    interaction.mode === "routing" || interaction.mode === "endpoint"
      ? "grabbing"
      : hoveringRouteHandle || hoveringWireEndpoint
        ? "grab"
        : wireToolEnabled || parallelToolEnabled
          ? "crosshair"
          : "";

  if (
    interaction.mode === "wiring" &&
    interaction.wirePointerStart &&
    Math.hypot(
      sx - interaction.wirePointerStart.x,
      sy - interaction.wirePointerStart.y
    ) >= 6 * devicePixelRatio
  ) {
    interaction.wireMoved = true;
  }

  if (interaction.mode === "panning") {
    camera.x += sx - interaction.lastScreen.x;
    camera.y += sy - interaction.lastScreen.y;
  } else if (interaction.mode === "routing") {
    const position = snap(interaction.routeAxis === "y" ? world.y : world.x);
    const routeWire = wires[interaction.routeWireIndex];
    const routeSegments = getWireSegments(routeWire);
    const routeRun =
      routeSegments &&
      getWireSegmentRun(routeSegments, interaction.routeSegmentIndex);
    if (
      routeWire &&
      routeRun &&
      wireJunctionInRun(routeWire, routeRun, routeSegments)
    ) {
      statusMessage = "Disconnect the branch before bending this segment";
    } else if (
      canRouteWireAt(
        interaction.routeWireIndex,
        interaction.routeSegmentIndex,
        position,
        interaction.routeAxis
      )
    ) {
      interaction.routeMoved =
        moveWireSegment(
          interaction.routeWireIndex,
          interaction.routeSegmentIndex,
          position,
          interaction.routeAxis
        ) || interaction.routeMoved;
      if (statusMessage === "Route cannot cross a component") statusMessage = "";
    } else {
      statusMessage = "Route cannot cross a component";
    }
  } else if (interaction.mode === "endpoint") {
    moveFreeWireEndpoint(
      interaction.endpointWireIndex,
      interaction.endpointSide,
      { x: snap(world.x), y: snap(world.y) }
    );
    interaction.endpointMoved = true;
  } else if (interaction.mode === "noteDragging" && interaction.dragNote) {
    interaction.dragNote.x = snap(world.x - interaction.dragOffset.x);
    interaction.dragNote.y = snap(world.y - interaction.dragOffset.y)
  } else if (interaction.mode === "dragging" && interaction.dragNode) {
    interaction.dragMoved = true;
    const targetX = snap(world.x - interaction.dragOffset.x);
    const targetY = snap(world.y - interaction.dragOffset.y);
    const deltaX = targetX - interaction.dragStartNodePosition.x;
    const deltaY = targetY - interaction.dragStartNodePosition.y;
    for (const { node, x, y } of interaction.dragNodePositions) {
      const previousPinPositions = getNodePinPositions(node);
      node.x = snap(x + deltaX);
      node.y = snap(y + deltaY);
      updateWireRoutesForNodeChange(node, previousPinPositions);
    }
  }

  interaction.lastScreen = { x: sx, y: sy };
});

canvas.addEventListener("pointerup", (e) => {
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);

  interaction.dragNote = null;

  if (interaction.heldButton) {
    setButtonPressed(interaction.heldButton, false);
    interaction.heldButton = null;
  }

  if (
    wire45DegreeBendsEnabled &&
    interaction.mode === "wiring" &&
    interaction.wireStart
  ) {
    const endPin = hitTestPin(world.x, world.y, 10);
    const targetWireHit = endPin ? null : hitTestWire(world.x, world.y);
    const start = interaction.wireStart;
    if (wireDrawingDraft) {
      const repeatsStartPin =
        endPin &&
        endPin.pin.id === wireDrawingDraft.start.pin?.id &&
        wireDrawingDraft.points.length === 1;
      if (repeatsStartPin && !interaction.wireMoved) {
        statusMessage = "45° route started — click bends, then a pin to connect";
      } else if (endPin || targetWireHit) {
        complete45WireDraft(endPin, targetWireHit, world);
      } else if (interaction.wireMoved || e.detail >= 2) {
        complete45WireDraft(null, null, world);
      } else {
        const lastPoint =
          wireDrawingDraft.points[wireDrawingDraft.points.length - 1];
        const point = snap45Point(lastPoint, world);
        if (
          point.x !== lastPoint.x ||
          point.y !== lastPoint.y
        ) {
          wireDrawingDraft.points.push(point);
          statusMessage =
            "Bend added — click another bend, a pin to connect, or double-click to finish";
        }
      }
    } else {
      const draft = {
        start,
        points: [start.pos],
        branchSource: interaction.branchSource,
      };
      wireDrawingDraft = draft;
      const samePin = endPin && endPin.pin.id === start.pin?.id;
      const sameBranchPoint =
        targetWireHit &&
        interaction.branchSource &&
        targetWireHit.wireIndex === interaction.branchSource.wireIndex &&
        !interaction.wireMoved;
      if ((samePin || sameBranchPoint) && !interaction.wireMoved) {
        statusMessage =
          "45° route started — click bends, then a pin to connect";
      } else if (endPin || targetWireHit || interaction.wireMoved) {
        complete45WireDraft(endPin, targetWireHit, world);
      } else {
        statusMessage =
          "45° route started — click bends, then a pin to connect; double-click for a free end";
      }
    }
  } else if (interaction.mode === "wiring" && interaction.wireStart) {
    const endPin = hitTestPin(world.x, world.y, 10);
    const targetWireHit = endPin ? null : hitTestWire(world.x, world.y);
    const junctionEnd = targetWireHit
      ? getWirePointAt(targetWireHit.wireIndex, targetWireHit.segmentIndex, world)
      : null;
    const endPosition = endPin
      ? endPin.pos
      : junctionEnd ?? { x: snap(world.x), y: snap(world.y) };
    const start = interaction.wireStart;
    if (
      (endPin && endPin.pin.id === start.pin?.id) ||
      (!endPin &&
        Math.hypot(endPosition.x - start.pos.x, endPosition.y - start.pos.y) < GRID)
    ) {
      statusMessage = "Wire cancelled";
    } else {
      const wire = {
        fromPin: start.pin,
        toPin: endPin?.pin ?? null,
        ...(start.pin ? {} : { fromPoint: start.pos }),
        ...(endPin ? {} : { toPoint: endPosition }),
      };
      wire.netId = start.pin?.netId ?? endPin?.pin.netId;
      wires.push(wire);
      const newWireIndex = wires.length - 1;
      if (interaction.branchSource) {
        addWireJunction(interaction.branchSource.wireIndex, interaction.branchSource.point);
      }
      if (targetWireHit) addWireJunction(targetWireHit.wireIndex, endPosition);
      if ((start.pin && endPin) || interaction.branchSource || targetWireHit) syncCircuit();
      selectedWireIndices.clear();
      selectedWireIndices.add(newWireIndex);
      clearNodeSelection();
      statusMessage =
        interaction.branchSource || targetWireHit
          ? "Parallel branch added with junction dots"
          : start.pin || endPin
            ? "Wire added; drag the free endpoint to connect it"
            : "Free wire added";
    }
  } else if (interaction.mode === "endpoint") {
    const wire = wires[interaction.endpointWireIndex];
    if (wire) {
      const endPin = hitTestPin(world.x, world.y, 10);
      const targetWireHit = endPin ? null : hitTestWire(world.x, world.y);
      const junctionEnd = targetWireHit
        ? getWirePointAt(targetWireHit.wireIndex, targetWireHit.segmentIndex, world)
        : null;
      const otherPin = wire[
        interaction.endpointSide === "from" ? "toPin" : "fromPin"
      ];
      if (endPin && endPin.pin.id !== otherPin?.id) {
        attachFreeWireEndpoint(
          interaction.endpointWireIndex,
          interaction.endpointSide,
          endPin.pin
        );
        const junctionsPruned = pruneWireJunctions();
        if ((wire.fromPin && wire.toPin) || junctionsPruned) syncCircuit();
        else wire.netId = wire.fromPin?.netId ?? wire.toPin?.netId;
        statusMessage = "Wire connected to pin";
      } else if (targetWireHit && junctionEnd) {
        moveFreeWireEndpoint(interaction.endpointWireIndex, interaction.endpointSide, junctionEnd);
        addWireJunction(targetWireHit.wireIndex, junctionEnd);
        if (pruneWireJunctions()) syncCircuit();
        statusMessage = "Wire joined at a junction";
      } else if (interaction.endpointMoved) {
        statusMessage = "Free endpoint moved";
        if (pruneWireJunctions()) syncCircuit();
      }
    }
  } else if (interaction.mode === "routing" && interaction.routeMoved) {
    statusMessage = "Updated wire route";
    if (pruneWireJunctions()) syncCircuit();
  } else if (
    interaction.mode === "dragging" &&
    interaction.dragNode &&
    interaction.dragMoved &&
    pruneWireJunctions()
  ) {
    syncCircuit();
  } else if (
    interaction.mode === "dragging" &&
    interaction.dragNode &&
    !interaction.dragMoved &&
    interaction.dragNode.type === "switch"
  ) {
    // Quick click on a switch toggles 0 <-> 1
    const sw = interaction.dragNode;
    const previous = sw.value;
    sw.value = sw.value === STATE_ONE ? STATE_ZERO : STATE_ONE;
    recordInput(sw, previous, sw.value);
    sim.drive_input(0n, sw.driverId, sw.pins[0].netId, sw.value);
  }

  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.dragNodePositions = [];
  interaction.wireStart = null;
  interaction.wirePointerStart = null;
  interaction.wireMoved = false;
  interaction.branchSource = null;
  interaction.routeWireIndex = null;
  interaction.routeSegmentIndex = null;
  interaction.routeAxis = null;
  interaction.endpointWireIndex = null;
  interaction.endpointSide = null;
});

canvas.addEventListener("pointercancel", () => {
  interaction.dragNote = null;
  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.dragNodePositions = [];
  interaction.wireStart = null;
  interaction.wirePointerStart = null;
  interaction.wireMoved = false;
  interaction.branchSource = null;
  interaction.routeWireIndex = null;
  interaction.routeSegmentIndex = null;
  interaction.routeAxis = null;
  interaction.endpointWireIndex = null;
  interaction.endpointSide = null;
  if (interaction.heldButton) {
    setButtonPressed(interaction.heldButton, false);
    interaction.heldButton = null;
  }
});

canvas.addEventListener("dblclick", (e) => {

  const pointer = getCanvasPointer(e);
  const noteWorld = screenToWorld(pointer.sx, pointer.sy);
  const noteUnderPointer = hitTestNote(noteWorld.x, noteWorld.y);
  if (noteUnderPointer && !hitTestWire(noteWorld.x, noteWorld.y)) {
    selectedNoteId = noteUnderPointer.id;
    openNoteDialog(noteUnderPointer);
    return;
  }

  if (wire45DegreeBendsEnabled) {
    if (wireDrawingDraft) {
      const { sx, sy } = getCanvasPointer(e);
      complete45WireDraft(
        null,
        null,
        screenToWorld(sx, sy)
      );
    }
    return;
  }
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);
  const hit = hitTestWire(world.x, world.y);
  if (!hit) return;
  selectedWireIndices.clear();
  selectedWireIndices.add(hit.wireIndex);
  clearNodeSelection();
  if (addWireBend(hit.wireIndex, hit.segmentIndex, world)) {
    statusMessage = wire45DegreeBendsEnabled
      ? "Added 45° jog to wire"
      : "Added bend; drag a cyan handle to reshape it";
  }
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
document.getElementById("btn-ground")?.addEventListener("click", () => createGroundNode(120, 200));
document.getElementById("btn-button")?.addEventListener("click", () => createButtonNode(120, 260, true));
document.getElementById("btn-button-low")?.addEventListener("click", () => createButtonNode(120, 320, false));
document.getElementById("btn-tribuf").onclick = () => createGateNode("triBuf", 260, 430);
document.getElementById("btn-switch").onclick = () => createSwitchNode(120, 120);
document.getElementById("btn-power").onclick = () => createPowerNode(120, 120);
document.getElementById("btn-and").onclick = () => createGateNode("and", 260, 110);
document.getElementById("btn-or").onclick = () => createGateNode("or", 260, 220);
document.getElementById("btn-not").onclick = () => createGateNode("not", 260, 290);
document.getElementById("btn-xor").onclick = () => createGateNode("xor", 260, 360);
document.getElementById("btn-add-input").onclick = addGateInput;
document.getElementById("btn-output").onclick = () => createOutputNode(560, 200);
document.getElementById("btn-seven-segment").onclick = () =>
  createSevenSegmentNode(560, 260);
document.getElementById("btn-matrix").onclick = () =>
  createMatrixNode(560, 320);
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
document.getElementById("btn-clock").onclick = () => createClockNode(260, 290);
document.getElementById("btn-dff").onclick = () => createDffNode(400, 200);
document.getElementById("btn-dlatch").onclick = () => createDlatchNode(400, 200);
document.getElementById("btn-jkff").onclick = () => createJkffNode(400, 200);
document.getElementById("btn-export").onclick = (e) => {
  try {
    exportCircuitFile(e.shiftKey);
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
  if (running) branchIfRewound();
};

const helpButton = document.getElementById("btn-help");
const helpPanel = document.getElementById("help-panel");
function setHelpOpen(open) {
  helpPanel.hidden = !open;
  helpButton.setAttribute("aria-expanded", String(open));
}
helpButton.onclick = () => setHelpOpen(helpPanel.hidden);
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLElement && e.target.matches("input, select, textarea")) return;
  if (e.key === "?") setHelpOpen(helpPanel.hidden);
  else if (e.key === "Escape" && !helpPanel.hidden) setHelpOpen(false);
});

await loadStdlib();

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
if (EMBED) enterEmbedMode();
await loadFromHash();
resetHistory();

// ---------------------------------------------------------------------------
// Rendering Loop
// ---------------------------------------------------------------------------
function findPinOwner(targetPin) {
  if (!targetPin) return null;
  for (const node of nodes) {
    for (const pin of node.pins) {
      if (pin.id === targetPin.id) return { node, pin };
    }
  }
  return null;
}

function drawOrthogonal(x1, y1, x2, y2, color, width = 3, routeX, routeY) {
  const midX = routeX ?? snap((x1 + x2) * 0.5);
  const midY = routeY ?? snap((y1 + y2) * 0.5);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  if (routeY !== undefined) {
    ctx.lineTo(x1, midY);
    ctx.lineTo(x2, midY);
    ctx.lineTo(x2, y2);
  } else {
    ctx.lineTo(midX, y1);
    ctx.lineTo(midX, y2);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
}

function drawWirePolyline(points, color, width = 3) {
  if (points.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index++) {
    ctx.lineTo(points[index].x, points[index].y);
  }
  ctx.stroke();
}

function drawWire(wire, color, width = 3) {
  const segments = getWireSegments(wire);
  if (!segments) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(segments[0][0], segments[0][1]);
  for (const [, , x, y] of segments) ctx.lineTo(x, y);
  ctx.stroke();
}

function getBundleColor(bundleId) {
  return `hsl(${(bundleId * 137.5) % 360} 75% 65%)`;
}

function computeNetAssignments(candidateNodes, candidateWires) {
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

function applyNetAssignments(candidateWires, assignments) {
  for (const pin of assignments.allPins) {
    pin.netId = assignments.pinToNet.get(pin.id);
  }

  for (let index = 0; index < candidateWires.length; index++) {
    const mapped = assignments.wireToNet.get(index);
    if (mapped !== undefined) candidateWires[index].netId = mapped;
    else delete candidateWires[index].netId;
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

function exportProjectData(includeStdlib = false) {
  storeActiveCircuitState();
  return {
    format: "strobe-circuit",
    version: 14,
    top: serializeCircuitGraph(rootCircuit),
    testbench: testbenchText,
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

function readCircuitProject(data, externalModules = modules) {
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
  let importedNodeId = nextNodeId;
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
  nextNoteId = importedNoteId;
  rootCircuit.wires.push(...stagedTop.wires);
  if (project.testbench) {
    testbenchText = importedTestbench;
    const testbenchEditor = document.getElementById("testbench-script");
    if (testbenchEditor) testbenchEditor.value = testbenchText;
    document.getElementById("testbench-results")?.replaceChildren();
    const testbenchSummary = document.getElementById("testbench-summary");
    if (testbenchSummary) testbenchSummary.textContent = "";
  }
  rootCircuit.nextNodeId = importedNodeId;
  applyNetAssignments(rootCircuit.wires, assignments);
  nextNetId = assignments.netCount;
  nextNodeId = importedNodeId;
  updateModuleControls();
  selectedWireIndices.clear();
  clearNodeSelection();
  interaction.mode = "idle";
  interaction.dragNode = null;
  interaction.wireStart = null;
  rebuildWasmAndDriveSwitches();
  statusMessage = `Imported ${stagedTop.nodes.length} components and ${stagedModules.size} modules`;
  scheduleCommit();
}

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

    if (typeof statusMessage !== "undefined") {
      statusMessage = `Successfully imported Verilog file: ${file.name}`;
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
      case "and": case "or": case "xor": {
        const op = { and: "&", or: "|", xor: "^" }[node.type];
        const ins = node.pins.slice(0, -1).map((_, i) => P(node, i));
        body.push(`assign ${P(node, last)} = ${ins.join(` ${op} `)};`);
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

async function loadStdlib(url = STDLIB_URL) {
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
    statusMessage = `Loaded stdlib: ${stdlibModuleNames.size} modules`;
  } catch (error) {
    console.warn("Could not load stdlib:", error);
    statusMessage = `Stdlib not loaded: ${error.message}`;
  }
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
    const midY = y + node.h / 2;
    ctx.moveTo(x, midY - 20);
    ctx.lineTo(x + 54, midY);
    ctx.lineTo(x, midY + 20);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 62, midY, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 68, midY);
    ctx.lineTo(x + 80, midY);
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

function drawSevenSegment(node, states) {
  const inputStates = node.pins.map((pin) => states[pin.netId] ?? STATE_Z);
  const isUnknown = inputStates.includes(STATE_X);
  const isFloating = inputStates.includes(STATE_Z);
  let value = 0;
  inputStates.forEach((state, bit) => {
    if (state === STATE_ONE) value |= 1 << bit;
  });
  const activeSegments = isUnknown
    ? "g"
    : isFloating
      ? ""
      : SEVEN_SEGMENT_DIGITS[value];

  ctx.save();
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  for (const [segment, [x1, y1, x2, y2]] of Object.entries(SEVEN_SEGMENT_LINES)) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = activeSegments.includes(segment)
      ? isUnknown
        ? "#ef4444"
        : "#f0cf65"
      : "#493f25";
    ctx.stroke();
  }
  ctx.restore();
}

function drawMatrix(node) {
  const size = node.size === 16 ? 16 : 8;
  const left = 48;
  const top = 20;
  const displaySize = size * GRID;

  ctx.fillStyle = "#0b1017";
  ctx.fillRect(left, top, displaySize, displaySize);
  ctx.strokeStyle = "#273449";
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, displaySize, displaySize);

  let pixels = null;
  const id = matrixPrimitiveIds.get(node.id);
  if (id !== undefined && !editingModuleName) {
    const ptr = sim.matrix_pixels_ptr(id);
    if (ptr) pixels = new Uint8Array(wasm.memory.buffer, ptr, size * size);
  }

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      ctx.beginPath();
      ctx.arc(
        left + col * GRID + GRID / 2,
        top + row * GRID + GRID / 2,
        GRID * 0.32,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = pixels && pixels[row * size + col] ? "#f0cf65" : "#493f25";
      ctx.fill();
    }
  }
}

function getConnectionDiagnostics() {
  const driversByNet = new Map();
  for (const node of nodes) {
    for (const pin of node.pins) {
      if (pin.dir === "out" || pin.dir === "inout") {
        driversByNet.set(pin.netId, (driversByNet.get(pin.netId) ?? 0) + 1);
      }
    }
  }

  const diagnostics = [];
  for (const node of nodes) {
    for (const pin of node.pins) {
      if (pin.dir !== "in" || (driversByNet.get(pin.netId) ?? 0) > 0) continue;

      const component =
        node.type === "moduleInstance"
          ? node.moduleName
          : node.type === "port"
            ? `${node.direction} port '${node.name}'`
            : node.type === "memory"
              ? `RAM ${2 ** node.addressWidth} x ${node.wordWidth}`
              : node.type.toUpperCase();
      const input = pin.portName ?? pin.label ?? pin.id.slice(pin.id.indexOf(":") + 1);
      diagnostics.push({
        node,
        pin,
        message: `${component} #${node.id}: input ${input} has no driver`,
      });
    }
  }
  return diagnostics;
}

function focusConnectionDiagnostic(diagnostic) {
  selectNode(diagnostic.node.id);
  selectedWireIndices.clear();
  camera.x =
    canvas.width / 2 -
    (diagnostic.node.x + diagnostic.node.w / 2) * camera.zoom;
  camera.y =
    canvas.height / 2 -
    (diagnostic.node.y + diagnostic.node.h / 2) * camera.zoom;
}

function updateDiagnosticsPanel(diagnostics) {
  const signature = diagnostics.map((diagnostic) => diagnostic.message).join("\n");
  if (diagnosticsPanel.dataset.signature === signature) return;

  diagnosticsPanel.dataset.signature = signature;
  diagnosticsPanel.classList.toggle("has-errors", diagnostics.length > 0);
  diagnosticsSummary.textContent =
    diagnostics.length === 0
      ? "No connection errors"
      : `${diagnostics.length} connection error${diagnostics.length === 1 ? "" : "s"} · click to locate`;
  diagnosticsList.replaceChildren();
  for (const diagnostic of diagnostics) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = diagnostic.message;
    button.addEventListener("click", () => focusConnectionDiagnostic(diagnostic));
    item.append(button);
    diagnosticsList.append(item);
  }
}

function render(nowMs = performance.now()) {
  const dtMs = Math.min(100, nowMs - lastFrameMs);
  lastFrameMs = nowMs;

  if (running && !editingModuleName) {
    tickAccumulatorMs += dtMs;
    const msPerTick = 1000 / ticksPerSecond;
    const ticksToRun = Math.min(50, Math.floor(tickAccumulatorMs / msPerTick));
    if (ticksToRun > 0) {
      branchIfRewound();
      tickAccumulatorMs -= ticksToRun * msPerTick;
      sim.run_until(sim.now() + BigInt(ticksToRun), 5_000);
      drainTrace();
    }
  }

  const states = editingModuleName
    ? new Uint8Array(MAX_NETS).fill(STATE_Z)
    : new Uint8Array(wasm.memory.buffer, sim.net_states_ptr(), sim.net_count());
  const connectionDiagnostics = getConnectionDiagnostics();
  const diagnosticPinIds = new Set(
    connectionDiagnostics.map((diagnostic) => diagnostic.pin.id)
  );
  const diagnosticNodeIds = new Set(
    connectionDiagnostics.map((diagnostic) => diagnostic.node.id)
  );
  const diagnosticNetIds = new Set(
    connectionDiagnostics.map((diagnostic) => diagnostic.pin.netId)
  );
  updateDiagnosticsPanel(connectionDiagnostics);

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.setTransform(camera.zoom, 0, 0, camera.zoom, camera.x, camera.y);

  // Keep the grid visible while panning and avoid dense dots at low zoom.
  ctx.fillStyle = "#1e293b";
  const visibleTopLeft = screenToWorld(0, 0);
  const visibleBottomRight = screenToWorld(canvas.width, canvas.height);
  const gridStep =
    GRID * Math.max(1, Math.ceil(12 / (GRID * camera.zoom)));
  const gridLeft = Math.floor(visibleTopLeft.x / gridStep) * gridStep;
  const gridTop = Math.floor(visibleTopLeft.y / gridStep) * gridStep;
  for (let gx = gridLeft; gx <= visibleBottomRight.x; gx += gridStep) {
    for (let gy = gridTop; gy <= visibleBottomRight.y; gy += gridStep) {
      ctx.fillRect(gx - 1, gy - 1, 2, 2);
    }
  }

  drawNotes();

  // Wires colored by live Wasm net state
  const bundleLabels = new Map();
  for (let i = 0; i < wires.length; i++) {
    const w = wires[i];
    const fromPosition = getWireEndpointPosition(w, "from");
    const toPosition = getWireEndpointPosition(w, "to");
    if (!fromPosition || !toPosition) continue;
    const stateVal = states[w.netId] ?? STATE_Z;
    const selected = selectedWireIndices.has(i);
    const stateColor = diagnosticNetIds.has(w.netId)
      ? "#ef4444"
      : STATE_COLORS[stateVal] ?? STATE_COLORS[STATE_Z];
    if (w.bundleId !== undefined) {
      drawWire(w, "#020617", selected ? 9 : 7);
      drawWire(w, selected ? "#38bdf8" : getBundleColor(w.bundleId), 5);
      if (!selected) drawWire(w, stateColor, 2);
      let label = bundleLabels.get(w.bundleId);
      if (!label) {
        label = { count: 0, x: 0, y: 0 };
        bundleLabels.set(w.bundleId, label);
      }
      label.count++;
      label.x += (fromPosition.x + toPosition.x) / 2;
      label.y += (fromPosition.y + toPosition.y) / 2;
    } else {
      drawWire(w, "#020617", selected ? 8 : 6);
      if (CRITICAL.nets.has(w.netId)) {
        drawWire(w, "#020617", 8);
        drawWire(w, "#f0cf65", selected ? 6 : 4);
      } else {
        drawWire(w, selected ? "#38bdf8" : stateColor, selected ? 5 : 3);
      }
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

  if (wireDrawingDraft) {
    const points = wireDrawingDraft.points;
    const lastPoint = points[points.length - 1];
    const end = interaction.hoveredPin
      ? interaction.hoveredPin.pos
      : snap45Point(lastPoint, interaction.pointerWorld);
    drawWirePolyline(
      [...points, ...route45ToEndpoint(lastPoint, end)],
      "#38bdf8"
    );
    for (const point of points.slice(1)) {
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(point.x, point.y, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (interaction.mode === "wiring" && interaction.wireStart) {
    const start = interaction.wireStart.pos;
    const end = interaction.hoveredPin
      ? interaction.hoveredPin.pos
      : { x: snap(interaction.pointerWorld.x), y: snap(interaction.pointerWorld.y) };
    if (wire45DegreeBendsEnabled) {
      const end = interaction.hoveredPin
        ? interaction.hoveredPin.pos
        : snap45Point(start, interaction.pointerWorld);
      drawWirePolyline(
        [start, ...route45ToEndpoint(start, end)],
        "#38bdf8"
      );
    } else {
      drawOrthogonal(start.x, start.y, end.x, end.y, "#38bdf8");
    }
  }

  // Nodes & pins
  for (const node of nodes) {
    const hasDiagnostic = diagnosticNodeIds.has(node.id);
    const isCritical = CRITICAL.nodes.has(node.id);
    ctx.strokeStyle = hasDiagnostic
      ? "#ef4444"
      : isCritical
        ? "#f0cf65"
      : selectedNodeIds.has(node.id)
        ? "#38bdf8"
        : "#64748b";
    ctx.lineWidth = hasDiagnostic || isCritical ? 3 : 2;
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
    } else if (node.type === "sevenSegment") {
      drawSevenSegment(node, states);
    } else if (node.type === "matrix") {
      drawMatrix(node, states);
    }
    ctx.restore();

    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 12px monospace";
    if (node.type === "switch") {
      ctx.fillText(`SW: ${node.value === STATE_ONE ? "1" : "0"}`, node.x + 12, node.y + node.h / 2 + 4);
    } else if (node.type === "power") {
      ctx.fillText("PWR: 1", node.x + 12, node.y + node.h / 2 + 4);
    } else if (node.type === "jkff") {
      ctx.textAlign = "center";
      ctx.fillText("JK FF", node.x + node.w / 2, node.y + node.h / 2 + 4);
      ctx.textAlign = "start";
    } else if (
      node.type === "halfAdder" ||
      node.type === "mux2" ||
      node.type === "moduleInstance" ||
      node.type === "triBuf" ||
      node.type === "dlatch" ||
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
              : node.type === "triBuf" ? "TRI-BUF"
                :node.type === "dlatch" ? "D LATCH"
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
    } else if (node.type === "ground") {
      ctx.fillText("GND: 0", node.x + 12, node.y + node.h / 2 + 4);
    } else if (node.type === "button") {
      ctx.fillText(
        `BTN ${node.activeHigh ? "H" : "L"} ${node.pressed ? "▼" : "▲"}`,
        node.x + 12, node.y + node.h / 2 + 4
      );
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

      ctx.fillStyle = diagnosticPinIds.has(pin.id)
        ? "#ef4444"
        : STATE_COLORS[pState] ?? STATE_COLORS[STATE_Z];
      ctx.beginPath();
      ctx.arc(
        pos.x,
        pos.y,
        diagnosticPinIds.has(pin.id) ? 7 : isHovered ? 7 : 5,
        0,
        Math.PI * 2
      );
      ctx.fill();

      if (isHovered || diagnosticPinIds.has(pin.id)) {
        ctx.strokeStyle = diagnosticPinIds.has(pin.id) ? "#fecaca" : "#f8fafc";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }

  for (let index = 0; index < wires.length; index++) {
    const wire = wires[index];
    const selected = selectedWireIndices.has(index);
    if (selected) {
      for (const handle of getWireRouteHandles(wire)) {
        ctx.fillStyle = "#020617";
        ctx.fillRect(handle.x - 7, handle.y - 7, 14, 14);
        ctx.fillStyle = "#38bdf8";
        ctx.fillRect(handle.x - 4, handle.y - 4, 8, 8);
      }
    }
    for (const side of ["from", "to"]) {
      if (wire[`${side}Pin`]) continue;
      const position = getWireEndpointPosition(wire, side);
      if (!position) continue;
      ctx.fillStyle = "#020617";
      ctx.beginPath();
      ctx.arc(position.x, position.y, selected ? 8 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(position.x, position.y, selected ? 5 : 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  const junctions = new Map();
  for (const wire of wires) {
    for (const point of wire.junctionPoints ?? []) {
      junctions.set(`${point.x},${point.y}`, point);
    }
  }
  for (const point of junctions.values()) {
    const participants = wires.filter((wire) => wireHasPoint(wire, point));
    if (participants.length < 2) continue;
    const stateColor =
      STATE_COLORS[states[participants[0].netId] ?? STATE_Z] ?? STATE_COLORS[STATE_Z];
    ctx.beginPath();
    ctx.arc(point.x, point.y, 7 / camera.zoom, 0, Math.PI * 2);
    ctx.fillStyle = "#020617";
    ctx.fill();
    ctx.beginPath();
    ctx.arc(point.x, point.y, 4 / camera.zoom, 0, Math.PI * 2);
    ctx.fillStyle = stateColor;
    ctx.fill();
  }

  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const hasSelection = selectedWireIndices.size > 0 || selectedNodeIds.size > 0 || selectedNoteId !== null;
  document.getElementById("btn-delete").hidden = !hasSelection;
  document.getElementById("btn-edit-memory").hidden =
    !selectedNode || selectedNode.type !== "memory";
  document.getElementById("btn-rotate-ccw").hidden = !selectedNode;
  document.getElementById("btn-rotate-cw").hidden = !selectedNode;
  document.getElementById("btn-add-input").hidden =
    !selectedNode || !["and", "or", "xor"].includes(selectedNode.type);
  document.getElementById("btn-bundle").hidden = selectedWireIndices.size < 2;
  document.getElementById("btn-unbundle").hidden =
    ![...selectedWireIndices].some((index) => wires[index]?.bundleId !== undefined);
  
  const context = editingModuleName
    ? `Editing module ${editingModuleName}`
    : `${running ? "Running" : "Paused"}`;
  hud.textContent = `t=${sim.now()} · ${context} · ${connectionDiagnostics.length} connection error${connectionDiagnostics.length === 1 ? "" : "s"}${statusMessage ? ` · ${statusMessage}` : ""}`;
  
  drawWaveforms();
  requestAnimationFrame(render);
}

requestAnimationFrame(render);