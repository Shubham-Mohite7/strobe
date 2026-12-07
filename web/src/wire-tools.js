// Wire drawing tools (orthogonal / parallel / 45°) and tool toggles.

import { app, selectedWireIndices } from "./app.js";
import { canvas } from "./dom.js";
import { clearNodeSelection } from "./editing.js";
import { syncCircuit } from "./netlist.js";
import {
  addWireJunction,
  getWirePointAt,
  route45ToEndpoint,
  snap45Point,
} from "./wire-geometry.js";

export function complete45WireDraft(
  endPin,
  targetWireHit,
  pointerWorld,
  freeEndpointOverride = null
) {
  const draft = app.wireDrawingDraft;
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
    app.statusMessage = "Add a bend or move the pointer to finish this wire";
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
        ? app.wires[draft.branchSource.wireIndex]?.netId
        : targetWireHit
          ? app.wires[targetWireHit.wireIndex]?.netId
          : undefined),
  };
  app.wires.push(wire);
  const wireIndex = app.wires.length - 1;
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
  app.wireDrawingDraft = null;
  app.statusMessage =
    targetWireHit || draft.branchSource
      ? "45° wire connected with a junction"
      : endPin
        ? "45° wire connected to pin"
        : "45° free wire added";
  return true;
}

export function setWireToolEnabled(enabled) {
  app.wireToolEnabled = enabled;
  if (enabled) app.parallelToolEnabled = false;
  else {
    app.wireDrawingDraft = null;
    app.wire45DegreeBendsEnabled = false;
    document
      .getElementById("btn-wire-45")
      .setAttribute("aria-pressed", "false");
  }
  document.getElementById("btn-wire").setAttribute("aria-pressed", String(enabled));
  document.getElementById("btn-parallel").setAttribute("aria-pressed", String(app.parallelToolEnabled));
  canvas.style.cursor = enabled ? "crosshair" : "";
  app.statusMessage = enabled
    ? app.wire45DegreeBendsEnabled
      ? "45° routing active — click bends, a pin to connect, or double-click to finish"
      : "Wire tool active — drag on the grid to draw"
    : "Wire tool off";
}

export function setParallelToolEnabled(enabled) {
  app.parallelToolEnabled = enabled;
  if (enabled) {
    app.wireToolEnabled = false;
    app.wireDrawingDraft = null;
    app.wire45DegreeBendsEnabled = false;
    document
      .getElementById("btn-wire-45")
      .setAttribute("aria-pressed", "false");
  }
  document.getElementById("btn-parallel").setAttribute("aria-pressed", String(enabled));
  document.getElementById("btn-wire").setAttribute("aria-pressed", String(app.wireToolEnabled));
  canvas.style.cursor = enabled ? "crosshair" : "";
  app.statusMessage = enabled
    ? "Parallel tool active — drag from one wire to another"
    : "Parallel tool off";
}

function setWire45DegreeBendsEnabled(enabled) {
  app.wire45DegreeBendsEnabled = enabled;
  document
    .getElementById("btn-wire-45")
    .setAttribute("aria-pressed", String(enabled));
  if (enabled) {
    setWireToolEnabled(true);
    app.statusMessage =
      "45° routing active — click to add bends, click a pin to connect, Enter or double-click to finish; Esc cancels";
  } else {
    app.wireDrawingDraft = null;
    app.statusMessage = "45° routing off; wire drawing uses orthogonal routes";
  }
}

document.getElementById("btn-wire").onclick = () => setWireToolEnabled(!app.wireToolEnabled);
document.getElementById("btn-parallel").onclick = () =>
  setParallelToolEnabled(!app.parallelToolEnabled);
document.getElementById("btn-wire-45").onclick = () =>
  setWire45DegreeBendsEnabled(!app.wire45DegreeBendsEnabled);
