// Canvas pointer and wheel interaction.

import { app, camera, interaction, selectedNodeIds, selectedWireIndices } from "./app.js";
import { GRID, STATE_ONE, STATE_ZERO } from "./constants.js";
import { canvas } from "./dom.js";
import { clearNodeSelection, selectNode } from "./editing.js";
import {
  getCanvasPointer,
  getNodePinPositions,
  hitTestNode,
  hitTestPin,
  screenToWorld,
  snap,
} from "./geometry.js";
import { syncCircuit } from "./netlist.js";
import { setButtonPressed } from "./nodes.js";
import { hitTestNote, openNoteDialog } from "./notes.js";
import { recordInput } from "./sim.js";
import {
  addWireBend,
  addWireJunction,
  attachFreeWireEndpoint,
  canRouteWireAt,
  getWirePointAt,
  getWireSegmentRun,
  getWireSegments,
  hitTestFreeWireEndpoint,
  hitTestWire,
  hitTestWireRouteHandle,
  moveFreeWireEndpoint,
  moveWireSegment,
  pruneWireJunctions,
  snap45Point,
  updateWireRoutesForNodeChange,
  wireJunctionInRun,
} from "./wire-geometry.js";
import { complete45WireDraft } from "./wire-tools.js";

canvas.addEventListener("pointerdown", (e) => {
  const { sx, sy } = getCanvasPointer(e);
  const world = screenToWorld(sx, sy);
  interaction.pointerWorld = world;
  interaction.lastScreen = { x: sx, y: sy };
  interaction.dragMoved = false;
  interaction.wireMoved = false;
  interaction.wirePointerStart = { x: sx, y: sy };
  interaction.branchSource = null;

  if (app.wireDrawingDraft) {
    const points = app.wireDrawingDraft.points;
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
  if (endpointHit && !app.parallelToolEnabled) {
    interaction.mode = "endpoint";
    interaction.endpointWireIndex = endpointHit.wireIndex;
    interaction.endpointSide = endpointHit.side;
    interaction.endpointMoved = false;
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  const routeHandleHit = hitTestWireRouteHandle(world.x, world.y);
  if (routeHandleHit && !app.parallelToolEnabled) {
    interaction.mode = "routing";
    interaction.routeWireIndex = routeHandleHit.wireIndex;
    interaction.routeSegmentIndex = routeHandleHit.segmentIndex;
    interaction.routeAxis = routeHandleHit.axis;
    interaction.routeMoved = false;
    canvas.setPointerCapture(e.pointerId);
    return;
  }

  if (app.wire45DegreeBendsEnabled && app.wireToolEnabled) {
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

  if (app.parallelToolEnabled) {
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
      app.statusMessage = "Start a parallel branch on an existing wire";
    }
    return;
  }

  if (app.wireToolEnabled) {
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
        if (app.selectedNodeId === nodeHit.id) {
          app.selectedNodeId = [...selectedNodeIds].pop() ?? null;
        }
        interaction.mode = "idle";
        return;
      } else {
        selectedNodeIds.add(nodeHit.id);
        app.selectedNodeId = nodeHit.id;
      }
    } else {
      selectNode(nodeHit.id);
    }
    selectedWireIndices.clear();
    interaction.mode = "dragging";
    interaction.dragNode = nodeHit;
    interaction.dragNodePositions = app.nodes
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
    app.selectedNoteId = noteHit.id;
    selectedWireIndices.clear();
    clearNodeSelection();
    interaction.mode = "noteDragging";
    interaction.dragNote = noteHit;
    interaction.dragOffset = { x: world.x - noteHit.x, y: world.y - noteHit.y };
    return;
  }

  app.selectedNoteId = null;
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
        : app.wireToolEnabled || app.parallelToolEnabled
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
    const routeWire = app.wires[interaction.routeWireIndex];
    const routeSegments = getWireSegments(routeWire);
    const routeRun =
      routeSegments &&
      getWireSegmentRun(routeSegments, interaction.routeSegmentIndex);
    if (
      routeWire &&
      routeRun &&
      wireJunctionInRun(routeWire, routeRun, routeSegments)
    ) {
      app.statusMessage = "Disconnect the branch before bending this segment";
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
      if (app.statusMessage === "Route cannot cross a component") app.statusMessage = "";
    } else {
      app.statusMessage = "Route cannot cross a component";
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
    app.wire45DegreeBendsEnabled &&
    interaction.mode === "wiring" &&
    interaction.wireStart
  ) {
    const endPin = hitTestPin(world.x, world.y, 10);
    const targetWireHit = endPin ? null : hitTestWire(world.x, world.y);
    const start = interaction.wireStart;
    if (app.wireDrawingDraft) {
      const repeatsStartPin =
        endPin &&
        endPin.pin.id === app.wireDrawingDraft.start.pin?.id &&
        app.wireDrawingDraft.points.length === 1;
      if (repeatsStartPin && !interaction.wireMoved) {
        app.statusMessage = "45° route started — click bends, then a pin to connect";
      } else if (endPin || targetWireHit) {
        complete45WireDraft(endPin, targetWireHit, world);
      } else if (interaction.wireMoved || e.detail >= 2) {
        complete45WireDraft(null, null, world);
      } else {
        const lastPoint =
          app.wireDrawingDraft.points[app.wireDrawingDraft.points.length - 1];
        const point = snap45Point(lastPoint, world);
        if (
          point.x !== lastPoint.x ||
          point.y !== lastPoint.y
        ) {
          app.wireDrawingDraft.points.push(point);
          app.statusMessage =
            "Bend added — click another bend, a pin to connect, or double-click to finish";
        }
      }
    } else {
      const draft = {
        start,
        points: [start.pos],
        branchSource: interaction.branchSource,
      };
      app.wireDrawingDraft = draft;
      const samePin = endPin && endPin.pin.id === start.pin?.id;
      const sameBranchPoint =
        targetWireHit &&
        interaction.branchSource &&
        targetWireHit.wireIndex === interaction.branchSource.wireIndex &&
        !interaction.wireMoved;
      if ((samePin || sameBranchPoint) && !interaction.wireMoved) {
        app.statusMessage =
          "45° route started — click bends, then a pin to connect";
      } else if (endPin || targetWireHit || interaction.wireMoved) {
        complete45WireDraft(endPin, targetWireHit, world);
      } else {
        app.statusMessage =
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
      app.statusMessage = "Wire cancelled";
    } else {
      const wire = {
        fromPin: start.pin,
        toPin: endPin?.pin ?? null,
        ...(start.pin ? {} : { fromPoint: start.pos }),
        ...(endPin ? {} : { toPoint: endPosition }),
      };
      wire.netId = start.pin?.netId ?? endPin?.pin.netId;
      app.wires.push(wire);
      const newWireIndex = app.wires.length - 1;
      if (interaction.branchSource) {
        addWireJunction(interaction.branchSource.wireIndex, interaction.branchSource.point);
      }
      if (targetWireHit) addWireJunction(targetWireHit.wireIndex, endPosition);
      if ((start.pin && endPin) || interaction.branchSource || targetWireHit) syncCircuit();
      selectedWireIndices.clear();
      selectedWireIndices.add(newWireIndex);
      clearNodeSelection();
      app.statusMessage =
        interaction.branchSource || targetWireHit
          ? "Parallel branch added with junction dots"
          : start.pin || endPin
            ? "Wire added; drag the free endpoint to connect it"
            : "Free wire added";
    }
  } else if (interaction.mode === "endpoint") {
    const wire = app.wires[interaction.endpointWireIndex];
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
        app.statusMessage = "Wire connected to pin";
      } else if (targetWireHit && junctionEnd) {
        moveFreeWireEndpoint(interaction.endpointWireIndex, interaction.endpointSide, junctionEnd);
        addWireJunction(targetWireHit.wireIndex, junctionEnd);
        if (pruneWireJunctions()) syncCircuit();
        app.statusMessage = "Wire joined at a junction";
      } else if (interaction.endpointMoved) {
        app.statusMessage = "Free endpoint moved";
        if (pruneWireJunctions()) syncCircuit();
      }
    }
  } else if (interaction.mode === "routing" && interaction.routeMoved) {
    app.statusMessage = "Updated wire route";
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
    app.sim.drive_input(0n, sw.driverId, sw.pins[0].netId, sw.value);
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
    app.selectedNoteId = noteUnderPointer.id;
    openNoteDialog(noteUnderPointer);
    return;
  }

  if (app.wire45DegreeBendsEnabled) {
    if (app.wireDrawingDraft) {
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
    app.statusMessage = app.wire45DegreeBendsEnabled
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
