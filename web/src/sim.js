// Simulator lifecycle: rebuild from the schematic, input log / rewind, trace draining, playback controls.

import { WasmCircuitSim } from "../pkg/strobe.js";
import { app, inputLog, matrixPrimitiveIds, modules, rootCircuit, watched } from "./app.js";
import { MAX_NETS, MAX_U32, STATE_ONE, STATE_ZERO, SWITCH_DRIVER_BASE } from "./constants.js";
import { analyzeCriticalPath, flattenCircuitGraph } from "./netlist.js";
import { WAVE, applyWatches, checkWaveBreakpoints, syncBreakSignalOptions } from "./waveform.js";

export function rebuildWasmAndDriveSwitches(targetTime = null) {
  if (app.editingModuleName) return;
  const currentTime = targetTime ?? app.sim.now();
  const flattened = flattenCircuitGraph(rootCircuit, modules);
  app.lastRootPinNet = flattened.rootPinNet;
  app.CRITICAL = analyzeCriticalPath(flattened);
  if (flattened.sourceDrives.length > MAX_U32 - SWITCH_DRIVER_BASE) {
    throw new Error("Flattened circuit exceeds the source driver ID limit");
  }
  app.sim = new WasmCircuitSim(MAX_NETS);
  let primitiveId = 0;

  if (!app.preserveTrace) { for (const s of watched) { s.events = []; s.lastT = -1n; } }
  applyWatches(); // must run before start_clocks()

  for (const primitive of flattened.primitives) {
    if (primitive.type === "clock") {
      app.sim.add_clock(primitiveId++, primitive.halfPeriod, primitive.initialValue, primitive.net);
    } else if (primitive.type === "dff") {
      app.sim.add_dff(
        primitiveId++,
        primitive.risingEdge,
        primitive.delay,
        primitive.inputs[0],
        primitive.inputs[1],
        primitive.output
      );
    } else if (primitive.type === "dlatch") {
      app.sim.add_dlatch(primitiveId++, 
        primitive.delay, 
        primitive.inputs[0], 
        primitive.inputs[1], 
        primitive.output);
    } else if (primitive.type === "jkff") {
      app.sim.add_jkff(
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
      app.sim.add_memory(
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
      app.sim.add_matrix(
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
      app.sim.add_gate(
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
    app.sim.drive_input(0n, drive.driverId, drive.netId, entry ? entry.initial : drive.value);
    if (entry) for (const ev of entry.events) logged.push({ t: ev.t, drive, v: ev.v });
  }
  logged.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0)); // stable, BigInt-safe

  app.sim.start_clocks();
  app.sim.run_until(0n, 1_000);

  let i = 0;
  while (i < logged.length && logged[i].t <= currentTime) {
    const t = logged[i].t;
    advanceSim(t);
    for (; i < logged.length && logged[i].t === t; i++) {
      const { drive, v } = logged[i];
      app.sim.drive_input(0n, drive.driverId, drive.netId, v);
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

function advanceSim(t) {
  for (let guard = 0; app.sim.now() < t && guard < 200; guard++) {
    app.sim.run_until(t, 10_000);
    if (app.sim.next_event_time() === undefined) break;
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

export function branchIfRewound() {
  if (!app.rewound) return;
  app.rewound = false;
  truncateFuture(app.sim.now());
}

export function recordInput(node, previous, value) {
  if (app.editingModuleName) return; // module-local IDs would collide with root IDs
  branchIfRewound();
  let entry = inputLog.get(node.id);
  if (!entry) inputLog.set(node.id, (entry = { initial: previous, events: [] }));
  entry.events.push({ t: app.sim.now(), v: value });
}

export function drainTrace() {
  const byNet = new Map(watched.map((s) => [s.netId, s]));
  for (const packed of app.sim.drain_trace()) {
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

export function jumpToTick(t) {
  app.running = false;
  document.getElementById("btn-play").textContent = "Play";
  app.preserveTrace = true;
  rebuildWasmAndDriveSwitches(BigInt(t));
  app.rewound = true;
  app.preserveTrace = false;
  WAVE.follow = false;
}

export function toggleSwitch(node) {
  const previous = node.value;
  node.value = node.value === STATE_ONE ? STATE_ZERO : STATE_ONE;
  recordInput(node, previous, node.value);
  app.sim.drive_input(0n, node.driverId, node.pins[0].netId, node.value);
}

document.getElementById("sel-speed").onchange = (e) => {
  app.ticksPerSecond = Number(e.target.value) || 10;
};

document.getElementById("btn-step").onclick = () => {
  app.running = false;
  document.getElementById("btn-play").textContent = "Play";
  branchIfRewound();
  app.sim.run_until(app.sim.now() + 1n, 1_000);
  drainTrace();
};

document.getElementById("btn-next-ev").onclick = () => {
  app.running = false;
  document.getElementById("btn-play").textContent = "Play";
  branchIfRewound();
  app.sim.step_to_next_event(1_000);
  drainTrace();
};

document.getElementById("btn-play").onclick = (e) => {
  app.running = !app.running;
  e.target.textContent = app.running ? "Pause" : "Play";
  if (app.running) branchIfRewound();
};
