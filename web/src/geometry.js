// Coordinate transforms, grid helpers, pin positions, and node/pin hit-testing.

import { app, camera } from "./app.js";
import { GRID } from "./constants.js";
import { canvas } from "./dom.js";

export function snap(v) {
  return Math.round(v / GRID) * GRID;
}

export function gridHeightForPinCount(pinCount, minimumHeight = 80) {
  const requiredHeight = Math.max(minimumHeight, (pinCount + 1) * GRID);
  return Math.ceil(requiredHeight / (2 * GRID)) * 2 * GRID;
}

export function gridPinOffsets(pinCount, height) {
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

export function screenToWorld(sx, sy) {
  return {
    x: (sx - camera.x) / camera.zoom,
    y: (sy - camera.y) / camera.zoom,
  };
}

export function getCanvasPointer(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    sx: (e.clientX - rect.left) * devicePixelRatio,
    sy: (e.clientY - rect.top) * devicePixelRatio,
  };
}

export function getPinWorldPos(node, pin) {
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

export function getNodePinPositions(node) {
  return new Map(node.pins.map((pin) => [pin.id, getPinWorldPos(node, pin)]));
}

export function getOrientedPinOffset(node, pin) {
  const pos = getPinWorldPos(node, pin);
  return { ox: pos.x - node.x, oy: pos.y - node.y };
}

export function hitTestPin(wx, wy, radius = 8) {
  const r2 = radius * radius;
  for (const node of app.nodes) {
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

export function hitTestNode(wx, wy) {
  for (let i = app.nodes.length - 1; i >= 0; i--) {
    const n = app.nodes[i];
    if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) {
      return n;
    }
  }
  return null;
}

export function findPinOwner(targetPin) {
  if (!targetPin) return null;
  for (const node of app.nodes) {
    for (const pin of node.pins) {
      if (pin.id === targetPin.id) return { node, pin };
    }
  }
  return null;
}
