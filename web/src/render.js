// Main render loop.

import { WAVE } from "./waveform.js";
import { app, camera, interaction, selectedNodeIds, selectedWireIndices } from "./app.js";
import { GRID, MAX_NETS, STATE_COLORS, STATE_ONE, STATE_Z } from "./constants.js";
import { getConnectionDiagnostics, updateDiagnosticsPanel } from "./diagnostics.js";
import { canvas, ctx } from "./dom.js";
import {
  drawGateSymbol,
  drawMatrix,
  drawOrthogonal,
  drawSevenSegment,
  drawWire,
  drawWirePolyline,
  getBundleColor,
} from "./draw.js";
import { getOrientedPinOffset, getPinWorldPos, screenToWorld, snap } from "./geometry.js";
import { drawNotes } from "./notes.js";
import { branchIfRewound, drainTrace } from "./sim.js";
import { wasm } from "./wasm.js";
import { drawWaveforms } from "./waveform.js";
import {
  getWireEndpointPosition,
  getWireRouteHandles,
  route45ToEndpoint,
  snap45Point,
  wireHasPoint,
} from "./wire-geometry.js";

const hud = document.getElementById("hud");

export function render(nowMs = performance.now()) {
  const dtMs = Math.min(100, nowMs - app.lastFrameMs);
  app.lastFrameMs = nowMs;

  if (app.running && !app.editingModuleName) {
    app.tickAccumulatorMs += dtMs;
    const msPerTick = 1000 / app.ticksPerSecond;
    const ticksToRun = Math.min(50, Math.floor(app.tickAccumulatorMs / msPerTick));
    if (ticksToRun > 0) {
      branchIfRewound();
      app.tickAccumulatorMs -= ticksToRun * msPerTick;
      app.sim.run_until(app.sim.now() + BigInt(ticksToRun), 5_000);
      drainTrace();
    }
  }

  const states = app.editingModuleName
    ? new Uint8Array(MAX_NETS).fill(STATE_Z)
    : new Uint8Array(wasm.memory.buffer, app.sim.net_states_ptr(), app.sim.net_count());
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
  const showCritical = WAVE.open && WAVE.showCritical;
  for (let i = 0; i < app.wires.length; i++) {
    const w = app.wires[i];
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
      if (showCritical && app.CRITICAL.nets.has(w.netId)) {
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

  if (app.wireDrawingDraft) {
    const points = app.wireDrawingDraft.points;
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
    if (app.wire45DegreeBendsEnabled) {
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
  for (const node of app.nodes) {
    const hasDiagnostic = diagnosticNodeIds.has(node.id);
    const isCritical = showCritical && app.CRITICAL.nodes.has(node.id);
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
    if (["and", "or", "not", "xor", "nand", "nor", "xnor"].includes(node.type)) {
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

  for (let index = 0; index < app.wires.length; index++) {
    const wire = app.wires[index];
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
  for (const wire of app.wires) {
    for (const point of wire.junctionPoints ?? []) {
      junctions.set(`${point.x},${point.y}`, point);
    }
  }
  for (const point of junctions.values()) {
    const participants = app.wires.filter((wire) => wireHasPoint(wire, point));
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

  const selectedNode = app.nodes.find((node) => node.id === app.selectedNodeId);
  const hasSelection = selectedWireIndices.size > 0 || selectedNodeIds.size > 0 || app.selectedNoteId !== null;
  document.getElementById("btn-delete").hidden = !hasSelection;
  document.getElementById("btn-edit-memory").hidden =
    !selectedNode || selectedNode.type !== "memory";
  document.getElementById("btn-rotate-ccw").hidden = !selectedNode;
  document.getElementById("btn-rotate-cw").hidden = !selectedNode;
  document.getElementById("btn-add-input").hidden =
    !selectedNode || !["and", "or", "xor", "nand", "nor", "xnor"].includes(selectedNode.type);
  document.getElementById("btn-bundle").hidden = selectedWireIndices.size < 2;
  document.getElementById("btn-unbundle").hidden =
    ![...selectedWireIndices].some((index) => app.wires[index]?.bundleId !== undefined);
  
  const context = app.editingModuleName
    ? `Editing module ${app.editingModuleName}`
    : `${app.running ? "Running" : "Paused"}`;
  hud.textContent = `t=${app.sim.now()} · ${context} · ${connectionDiagnostics.length} connection error${connectionDiagnostics.length === 1 ? "" : "s"}${app.statusMessage ? ` · ${app.statusMessage}` : ""}`;
  
  drawWaveforms();
  requestAnimationFrame(render);
}
