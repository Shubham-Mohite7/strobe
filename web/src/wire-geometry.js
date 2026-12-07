// Wire geometry: segments, routing, junctions, bends, and wire hit-testing.

import { app, camera, selectedWireIndices } from "./app.js";
import { GRID } from "./constants.js";
import { findPinOwner, getNodePinPositions, getPinWorldPos, snap } from "./geometry.js";

export function getWireEndpointPosition(wire, side) {
  if (!wire) return null;
  const pin = wire[`${side}Pin`];
  if (pin) {
    const owner = findPinOwner(pin);
    return owner ? getPinWorldPos(owner.node, owner.pin) : null;
  }
  return wire[`${side}Point`] ?? null;
}

export function updateWireRoutesForNodeChange(node, previousPinPositions) {
  const currentPinPositions = getNodePinPositions(node);
  const updateEndpoint = (wire, pin, pointIndex) => {
    const previous = previousPinPositions.get(pin.id);
    const current = currentPinPositions.get(pin.id);
    const point = wire.routePoints?.[pointIndex];
    if (!previous || !current || !point) return;
    if (point.x === previous.x) point.x = current.x;
    else if (point.y === previous.y) point.y = current.y;
  };
  for (const wire of app.wires) {
    if (!wire.routePoints?.length) continue;
    if (wire.fromPin && previousPinPositions.has(wire.fromPin.id)) {
      updateEndpoint(wire, wire.fromPin, 0);
    }
    if (wire.toPin && previousPinPositions.has(wire.toPin.id)) {
      updateEndpoint(wire, wire.toPin, wire.routePoints.length - 1);
    }
  }
}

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

export function getWireSegments(w) {
  if (!w) return null;
  const p1 = getWireEndpointPosition(w, "from");
  const p2 = getWireEndpointPosition(w, "to");
  if (!p1 || !p2) return null;
  return getWireSegmentsBetween(w, p1, p2);
}

export function getWireSegmentsBetween(w, p1, p2) {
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

export function wireSegmentOrientation(start, end) {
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

export function snap45Point(start, target) {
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

export function route45ToEndpoint(start, end) {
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

export function normalizeWireRoutePoints(wire, start, end) {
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

export function wireHasPoint(wire, point, segments = getWireSegments(wire)) {
  return Boolean(segments?.some((segment) => pointOnSegment(point, segment)));
}

export function getWirePointAt(wireIndex, segmentIndex, position) {
  const segment = getWireSegments(app.wires[wireIndex])?.[segmentIndex];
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

export function addWireJunction(wireIndex, point) {
  const wire = app.wires[wireIndex];
  if (!wire.junctionPoints) wire.junctionPoints = [];
  if (!wire.junctionPoints.some((junction) => junction.x === point.x && junction.y === point.y)) {
    wire.junctionPoints.push({ x: point.x, y: point.y });
  }
}

export function pruneWireJunctions(candidateWires = app.wires) {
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

export function getWireRouteHandles(w) {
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

export function getWireSegmentRun(segments, segmentIndex) {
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

export function wireJunctionInRun(wire, run, segments) {
  for (let index = run.start; index <= run.end; index++) {
    if (junctionOnWireSegment(wire, index, segments)) return true;
  }
  return false;
}

export function hitTestWireRouteHandle(wx, wy) {
  const threshold = 9 / camera.zoom;
  for (const wireIndex of selectedWireIndices) {
    for (const handle of getWireRouteHandles(app.wires[wireIndex])) {
      if (Math.hypot(wx - handle.x, wy - handle.y) <= threshold) {
        return { wireIndex, ...handle };
      }
    }
  }
  return null;
}

export function hitTestFreeWireEndpoint(wx, wy) {
  const threshold = 9 / camera.zoom;
  for (const wireIndex of selectedWireIndices) {
    const wire = app.wires[wireIndex];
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

export function moveFreeWireEndpoint(wireIndex, side, position) {
  const wire = app.wires[wireIndex];
  setWireEndpointPosition(wire, side, position);
  wire[`${side}Pin`] = null;
  wire[`${side}Point`] = position;
}

export function attachFreeWireEndpoint(wireIndex, side, pin) {
  const wire = app.wires[wireIndex];
  const owner = findPinOwner(pin);
  if (!owner) throw new Error("Cannot attach wire to a missing pin");
  setWireEndpointPosition(wire, side, getPinWorldPos(owner.node, owner.pin));
  wire[`${side}Pin`] = pin;
  delete wire[`${side}Point`];
}

export function canRouteWireAt(index, segmentIndex, position, axis) {
  const wire = app.wires[index];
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
    return !app.nodes.some(
      (node) =>
        position > node.y &&
        position < node.y + node.h &&
        maxX >= node.x &&
        minX <= node.x + node.w
    );
  }
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  return !app.nodes.some(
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

export function moveWireSegment(index, segmentIndex, position, axis) {
  const wire = app.wires[index];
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

export function addWireBend(
  index,
  segmentIndex,
  world,
  use45DegreeBends = app.wire45DegreeBendsEnabled
) {
  const wire = app.wires[index];
  const points = getWirePoints(wire);
  if (!points) return false;
  if (points.length - 2 + 4 > 1024) {
    app.statusMessage = "A wire cannot have more than 1024 bend points";
    return false;
  }
  const start = points[segmentIndex];
  const end = points[segmentIndex + 1];
  if (junctionOnWireSegment(wire, segmentIndex)) {
    app.statusMessage = "Disconnect the branch before bending this segment";
    return false;
  }
  const horizontal = start.y === end.y;
  if (!horizontal && start.x !== end.x) {
    app.statusMessage = "Only orthogonal wire segments can be bent";
    return false;
  }
  const length = horizontal
    ? Math.abs(end.x - start.x)
    : Math.abs(end.y - start.y);
  if (length < (use45DegreeBends ? 4 : 2) * GRID) {
    app.statusMessage = "This segment is too short for a grid bend";
    return false;
  }

  const step = GRID;
  if (use45DegreeBends && horizontal) {
    const direction = end.x >= start.x ? 1 : -1;
    const centerX = snap((start.x + end.x) * 0.5);
    const firstX = centerX - direction * 2 * step;
    const lastX = centerX + direction * 2 * step;
    if ((firstX - start.x) * direction < 0 || (end.x - lastX) * direction < 0) {
      app.statusMessage = "This segment is too short for a grid bend";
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
      app.statusMessage = "This segment is too short for a grid bend";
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

export function hitTestWire(wx, wy, threshold = 7) {
  for (let i = app.wires.length - 1; i >= 0; i--) {
    const segs = getWireSegments(app.wires[i]);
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
