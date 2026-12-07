// Canvas drawing primitives: wires, gate symbols, seven-segment and matrix displays.

import { app, matrixPrimitiveIds } from "./app.js";
import {
  GRID,
  SEVEN_SEGMENT_DIGITS,
  SEVEN_SEGMENT_LINES,
  STATE_ONE,
  STATE_X,
  STATE_Z,
} from "./constants.js";
import { ctx } from "./dom.js";
import { snap } from "./geometry.js";
import { wasm } from "./wasm.js";
import { getWireSegments } from "./wire-geometry.js";

const INVERTED_BASE = { nand: "and", nor: "or", xnor: "xor" };

export function drawOrthogonal(x1, y1, x2, y2, color, width = 3, routeX, routeY) {
  const midX = routeX ?? snap((x1 + x2) * 0.5);
  const midY = routeY ?? snap((y1 + y2) * 0.5);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  if (routeY !== undefined) {
    ctx.lineTo(x1, midY);
    ctx.lineTo(x2, midY);
    ctx.lineTo(x2, y2);
  } else {
    ctx.lineTo(midX, y1);
    ctx.lineTo(midX, y2);
    ctx.lineTo(x2, y2);
  }
  ctx.stroke();
}

export function drawWirePolyline(points, color, width = 3) {
  if (points.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index++) {
    ctx.lineTo(points[index].x, points[index].y);
  }
  ctx.stroke();
}

export function drawWire(wire, color, width = 3) {
  const segments = getWireSegments(wire);
  if (!segments) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(segments[0][0], segments[0][1]);
  for (const [, , x, y] of segments) ctx.lineTo(x, y);
  ctx.stroke();
}

export function getBundleColor(bundleId) {
  return `hsl(${(bundleId * 137.5) % 360} 75% 65%)`;
}

export function drawGateSymbol(node) {
  const { x, y } = node;
  const base = INVERTED_BASE[node.type] ?? node.type;
  const inverted = base !== node.type;
  // Inverted gates end their body early to leave room for the bubble.
  const tip = inverted ? 66 : 78;
  const midY = y + node.h / 2;

  ctx.beginPath();

  if (base === "and") {
    ctx.moveTo(x, y + 5);
    ctx.lineTo(x + 38, y + 5);
    ctx.quadraticCurveTo(x + tip, y + 5, x + tip, midY);
    ctx.quadraticCurveTo(x + tip, y + node.h - 5, x + 38, y + node.h - 5);
    ctx.lineTo(x, y + node.h - 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else if (base === "not") {
    ctx.moveTo(x, midY - 20);
    ctx.lineTo(x + 54, midY);
    ctx.lineTo(x, midY + 20);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x + 62, midY, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 68, midY);
    ctx.lineTo(x + 80, midY);
    ctx.stroke();
    return;
  } else {
    // "or" and "xor"
    if (base === "xor") {
      ctx.moveTo(x - 8, y + 5);
      ctx.quadraticCurveTo(x + 10, midY, x - 8, y + node.h - 5);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(x, y + 5);
    ctx.quadraticCurveTo(x + 18, midY, x, y + node.h - 5);
    ctx.quadraticCurveTo(x + 38, y + node.h - 5, x + tip, midY);
    ctx.quadraticCurveTo(x + 38, y + 5, x, y + 5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  if (inverted) {
    ctx.beginPath();
    ctx.arc(x + tip + 6, midY, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + tip + 12, midY);
    ctx.lineTo(x + 80, midY);
    ctx.stroke();
  }
}

export function drawSevenSegment(node, states) {
  const inputStates = node.pins.map((pin) => states[pin.netId] ?? STATE_Z);
  const isUnknown = inputStates.includes(STATE_X);
  const isFloating = inputStates.includes(STATE_Z);
  let value = 0;
  inputStates.forEach((state, bit) => {
    if (state === STATE_ONE) value |= 1 << bit;
  });
  const activeSegments = isUnknown
    ? "g"
    : isFloating
      ? ""
      : SEVEN_SEGMENT_DIGITS[value];

  ctx.save();
  ctx.lineWidth = 7;
  ctx.lineCap = "round";
  for (const [segment, [x1, y1, x2, y2]] of Object.entries(SEVEN_SEGMENT_LINES)) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.strokeStyle = activeSegments.includes(segment)
      ? isUnknown
        ? "#ef4444"
        : "#f0cf65"
      : "#493f25";
    ctx.stroke();
  }
  ctx.restore();
}

export function drawMatrix(node) {
  const size = node.size === 16 ? 16 : 8;
  const left = 48;
  const top = 20;
  const displaySize = size * GRID;

  ctx.fillStyle = "#0b1017";
  ctx.fillRect(left, top, displaySize, displaySize);
  ctx.strokeStyle = "#273449";
  ctx.lineWidth = 1;
  ctx.strokeRect(left, top, displaySize, displaySize);

  let pixels = null;
  const id = matrixPrimitiveIds.get(node.id);
  if (id !== undefined && !app.editingModuleName) {
    const ptr = app.sim.matrix_pixels_ptr(id);
    if (ptr) pixels = new Uint8Array(wasm.memory.buffer, ptr, size * size);
  }

  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      ctx.beginPath();
      ctx.arc(
        left + col * GRID + GRID / 2,
        top + row * GRID + GRID / 2,
        GRID * 0.32,
        0,
        Math.PI * 2
      );
      ctx.fillStyle = pixels && pixels[row * size + col] ? "#f0cf65" : "#493f25";
      ctx.fill();
    }
  }
}
