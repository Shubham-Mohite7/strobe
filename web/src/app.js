// Shared mutable application state.
// Anything that used to be a reassigned top-level `let` is now a property of `app`
// (ES modules cannot reassign imported bindings). Long-lived objects are plain exports.

import "./wasm.js"; // wasm must be initialised before WasmCircuitSim is constructed
import { WasmCircuitSim } from "../pkg/strobe.js";
import { MAX_NETS } from "./constants.js";

export const stdlibModuleNames = new Set();

export const matrixPrimitiveIds = new Map();

export const camera = { x: 300, y: 80, zoom: 1 };

export const rootCircuit = { name: "top", nodes: [], wires: [], notes: [], nextNodeId: 1, nextNoteId: 1, viewport: { ...camera } };
export const modules = new Map();

export const inputLog = new Map();

export const watched = [];

export const selectedWireIndices = new Set();
export const selectedNodeIds = new Set();

export const interaction = {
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

export const app = {
  editingNoteId: null,
  nextNetId: 0,
  nextNodeId: 1,
  running: true,
  statusMessage: "",
  activeCircuit: rootCircuit,
  editingModuleName: null,
  nodes: rootCircuit.nodes,
  wires: rootCircuit.wires,
  notes: rootCircuit.notes,
  nextNoteId: 1,
  selectedNoteId: null,
  memoryDialogMode: null,
  memoryDialogNodeId: null,
  sim: new WasmCircuitSim(MAX_NETS),
  preserveTrace: false,
  CRITICAL: { nets: new Set(), nodes: new Set(), delay: 0n },
  testbenchText: "",
  rewound: false,
  lastRootPinNet: new Map(),
  restoring: false,
  commitTimer: 0,
  selectedNodeId: null,
  copiedSelection: null,
  wireToolEnabled: false,
  parallelToolEnabled: false,
  wire45DegreeBendsEnabled: false,
  wireDrawingDraft: null,
  ticksPerSecond: 10,
  tickAccumulatorMs: 0,
  lastFrameMs: performance.now(),
  testbenchSignalRefs: [],
};
