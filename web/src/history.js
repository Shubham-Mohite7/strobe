// Undo / redo (snapshot history).

import { app, rootCircuit } from "./app.js";
import { canvas } from "./dom.js";
import { installProject, stdlibOnly } from "./project.js";
import { exportProjectData, readCircuitProject } from "./serialization.js";

export const HIST = { undo: [], redo: [], current: null };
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

export function resetHistory() {
  HIST.undo.length = 0;
  HIST.redo.length = 0;
  HIST.current = app.editingModuleName ? null : snapshotProject();
  updateHistoryButtons();
}

function commitHistory() {
  if (app.editingModuleName || app.restoring) return;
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

export function scheduleCommit() {          // runs after every other handler for this event
  clearTimeout(app.commitTimer);
  app.commitTimer = setTimeout(commitHistory, 0);
}

function stepHistory(from, to, label) {
  if (app.editingModuleName) {
    app.statusMessage = "Finish editing the module before using undo/redo";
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
    app.statusMessage = `${label} (${from.length} more)`;
  } catch (error) {
    app.statusMessage = `${label} failed: ${error.message}`;
  }
  updateHistoryButtons();
}
const undo = () => stepHistory(HIST.undo, HIST.redo, "Undo");
const redo = () => stepHistory(HIST.redo, HIST.undo, "Redo");

canvas.addEventListener("pointerup", scheduleCommit);
canvas.addEventListener("pointercancel", scheduleCommit);
canvas.addEventListener("dblclick", scheduleCommit);
document.addEventListener("click", scheduleCommit);

// toolbar buttons and dialogs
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
