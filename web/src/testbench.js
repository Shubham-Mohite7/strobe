// Text testbench: parser, runner, and dialog.

import { app, inputLog, modules, rootCircuit, watched } from "./app.js";
import { STATE_ONE, STATE_X, STATE_Z, STATE_ZERO } from "./constants.js";
import { flattenCircuitGraph } from "./netlist.js";
import { rebuildWasmAndDriveSwitches } from "./sim.js";
import { wasm } from "./wasm.js";
import { pinLabel } from "./waveform.js";

export const MAX_TESTBENCH_CHARS = 65_536;
const MAX_TESTBENCH_LINES = 2_000;
const MAX_TESTBENCH_TICK = 100_000n;

// set by jumpToTick; the next input or run branches the timeline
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
    app.sim.run_until(targetTime, 10_000);
    const nextTime = app.sim.next_event_time();
    if (nextTime === undefined || nextTime > targetTime) {
      if (app.sim.now() < targetTime) app.sim.run_until(targetTime, 1);
      if (app.sim.now() === targetTime) return;
    }
  }
  throw new Error(`Simulation exceeded its event budget at t=${targetTime}`);
}

function runTestbench() {
  const results = document.getElementById("testbench-results");
  const summary = document.getElementById("testbench-summary");
  results.replaceChildren();
  summary.textContent = "";
  const previousTime = app.sim.now();
  const savedInputLog = new Map(inputLog);
  const savedWatched = watched.slice();
  let checks = [];
  let failure;

  app.running = false;
  document.getElementById("btn-play").textContent = "Play";
  try {
    const flattened = flattenCircuitGraph(rootCircuit, modules);
    const actions = parseTestbench(app.testbenchText, flattened);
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
          app.sim.drive_input(0n, action.drive.driverId, action.drive.netId, action.value);
        }
      }
      runTestbenchSimulationTo(time);
      const states = new Uint8Array(wasm.memory.buffer, app.sim.net_states_ptr(), app.sim.net_count());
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

const testbenchDialog = document.getElementById("testbench-dialog");
const testbenchScript = document.getElementById("testbench-script");
const testbenchSignalSearch = document.getElementById("testbench-signal-search");
const testbenchSignalResults = document.getElementById("testbench-signal-results");
const testbenchSignalCount = document.getElementById("testbench-signal-count");
const TESTBENCH_SIGNAL_RESULT_LIMIT = 100;

testbenchScript.value = app.testbenchText;
testbenchScript.addEventListener("input", () => {
  app.testbenchText = testbenchScript.value;
  document.getElementById("testbench-results").replaceChildren();
  document.getElementById("testbench-summary").textContent = "";
});
function renderTestbenchSignals() {
  const query = testbenchSignalSearch.value.trim().toLowerCase();
  const matches = app.testbenchSignalRefs.filter((reference) =>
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
    testbenchSignalCount.textContent = app.testbenchSignalRefs.length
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
  app.testbenchSignalRefs = rootCircuit.nodes.flatMap((node) =>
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
