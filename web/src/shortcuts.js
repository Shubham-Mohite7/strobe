// Global keyboard shortcuts.

import { app, interaction } from "./app.js";
import { copySelectedNode, deleteSelected, pasteCopiedSelection } from "./editing.js";
import { rotateSelectedNode } from "./nodes.js";
import { createNote } from "./notes.js";
import { WAVE, setWaveOpen } from "./waveform.js";
import { complete45WireDraft, setParallelToolEnabled, setWireToolEnabled } from "./wire-tools.js";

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
    setWireToolEnabled(!app.wireToolEnabled);
    e.preventDefault();
    return;
  }
  if (!commandKey && e.key.toLowerCase() === "p") {
    setParallelToolEnabled(!app.parallelToolEnabled);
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
    (app.wireToolEnabled ||
      app.parallelToolEnabled ||
      app.wireDrawingDraft ||
      interaction.mode === "wiring")
  ) {
    if (app.wireToolEnabled) setWireToolEnabled(false);
    if (app.parallelToolEnabled) setParallelToolEnabled(false);
    app.wireDrawingDraft = null;
    if (interaction.mode === "wiring") {
      interaction.mode = "idle";
      interaction.wireStart = null;
    }
    e.preventDefault();
    return;
  }
  if (e.key === "Enter" && app.wireDrawingDraft) {
    const lastPoint =
      app.wireDrawingDraft.points[app.wireDrawingDraft.points.length - 1];
    complete45WireDraft(null, null, interaction.pointerWorld, lastPoint);
    e.preventDefault();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    deleteSelected();
  }
});
