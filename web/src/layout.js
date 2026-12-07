import { app } from "./app.js";
import { GRID } from "./constants.js";
import { findPinOwner, getOrientedPinOffset, getPinWorldPos, snap } from "./geometry.js";
import { scheduleCommit } from "./history.js";
import { setNodeRotation } from "./nodes.js";
import { addWireJunction, getWireSegments, pruneWireJunctions } from "./wire-geometry.js";

const ROW_GAP = 3 * GRID; // leaves two corridor lanes between rows

// Directed node graph derived from nets (not from wires).
function buildGraph(nodes) {
  const nets = new Map();
  for (const node of nodes) {
    for (const pin of node.pins) {
      let net = nets.get(pin.netId);
      if (!net) nets.set(pin.netId, (net = { out: new Set(), in: new Set(), io: new Set() }));
      (pin.dir === "out" ? net.out : pin.dir === "in" ? net.in : net.io).add(node.id);
    }
  }
  const succ = new Map(nodes.map((n) => [n.id, new Set()]));
  const pred = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const net of nets.values()) {
    // inout pins read the net if something drives it, otherwise they drive it
    const drivers = net.out.size ? net.out : net.io;
    const sinks = net.out.size ? new Set([...net.in, ...net.io]) : net.in;
    for (const d of drivers)
      for (const s of sinks) {
        if (d === s) continue;
        succ.get(d).add(s);
        pred.get(s).add(d);
      }
  }
  return { succ, pred };
}

// Latches/flip-flops make cycles. Drop back-edges for layering, remember them for routing.
function breakCycles(nodes, succ, pred) {
  const state = new Map(); // 1 = on stack, 2 = done
  const feedback = [];
  const visit = (id) => {
    state.set(id, 1);
    for (const next of [...succ.get(id)]) {
      if (state.get(next) === 1) feedback.push([id, next]);
      else if (!state.has(next)) visit(next);
    }
    state.set(id, 2);
  };
  const starts = nodes.filter((n) => pred.get(n.id).size === 0).concat(nodes);
  for (const n of starts) if (!state.has(n.id)) visit(n.id);
  for (const [a, b] of feedback) {
    succ.get(a).delete(b);
    pred.get(b).delete(a);
  }
  return feedback;
}

function assignLayers(nodes, succ, pred) {
  const layer = new Map();
  const indeg = new Map(nodes.map((n) => [n.id, pred.get(n.id).size]));
  const order = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  order.forEach((id) => layer.set(id, 0));
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    for (const next of succ.get(id)) {
      layer.set(next, Math.max(layer.get(next) ?? 0, layer.get(id) + 1));
      const d = indeg.get(next) - 1;
      indeg.set(next, d);
      if (d === 0) order.push(next);
    }
  }
  // Pull sources next to their first consumer; push pure sinks to the last column.
  for (const id of [...order].reverse()) {
    if (pred.get(id).size === 0 && succ.get(id).size) {
      layer.set(id, Math.min(...[...succ.get(id)].map((s) => layer.get(s))) - 1);
    }
  }
  const last = Math.max(...layer.values());
  for (const id of order) {
    if (pred.get(id).size && !succ.get(id).size) layer.set(id, last);
  }
  return layer;
}

// Barycenter crossing reduction. Seeds from current y so reruns are stable.
function orderLayers(nodes, layer, succ, pred) {
  const columns = [];
  for (const n of [...nodes].sort((a, b) => a.y - b.y)) {
    (columns[layer.get(n.id)] ??= []).push(n.id);
  }
  const pos = new Map();
  columns.forEach((col) => col?.forEach((id, i) => pos.set(id, i)));

  const sweep = (cols, neighbors) => {
    for (const col of cols) {
      if (!col) continue;
      const key = new Map(
        col.map((id) => {
          const ns = [...neighbors.get(id)];
          const avg = ns.length ? ns.reduce((s, n) => s + pos.get(n), 0) / ns.length : pos.get(id);
          return [id, avg];
        })
      );
      col.sort((a, b) => key.get(a) - key.get(b));
      col.forEach((id, i) => pos.set(id, i));
    }
  };
  for (let i = 0; i < 4; i++) {
    sweep(columns.slice(1), pred);
    sweep(columns.slice(0, -1).reverse(), succ);
  }
  return columns;
}

// Channel g sits between column g and g+1. Channel -1 is left of column 0.
// A pin on a node's right side exits into channel `layer`, a left-side pin into `layer - 1`.
const pinSide = (node, pin) => (getOrientedPinOffset(node, pin).ox === 0 ? "L" : "R");
const exitGap = (node, pin, layer) =>
  layer.get(node.id) - (pinSide(node, pin) === "L" ? 1 : 0);

function collectRoutes(nodes, layer) {
  const inSet = new Set(nodes.map((n) => n.id));
  const routes = [];
  const reset = [];
  for (const wire of app.wires) {
    const a = wire.fromPin && findPinOwner(wire.fromPin);
    const b = wire.toPin && findPinOwner(wire.toPin);
    if (!a || !b) continue; // free endpoint: left alone (see limitations)
    if (!inSet.has(a.node.id) || !inSet.has(b.node.id)) {
      reset.push(wire); // touches a locked node: fall back to the default route
      continue;
    }
    // Orient driver -> sink. The wire may have been drawn from either end.
    let swap = a.pin.dir === "in" || b.pin.dir === "out";
    if (a.pin.dir === "inout" && b.pin.dir === "inout") {
      swap = layer.get(a.node.id) > layer.get(b.node.id);
    }
    const [src, dst] = swap ? [b, a] : [a, b];
    routes.push({
      wire, swap, src, dst,
      gapA: exitGap(src.node, src.pin, layer),
      gapB: exitGap(dst.node, dst.pin, layer),
    });
  }
  return { routes, reset };
}

// Each channel is as wide as the number of distinct nets that need a lane in it.
function gapWidths(routes) {
  const nets = new Map();
  for (const r of routes) {
    for (const g of [r.gapA, r.gapB]) {
      if (!nets.has(g)) nets.set(g, new Set());
      nets.get(g).add(r.wire.netId);
    }
  }
  return (g) => Math.max(5, (nets.get(g)?.size ?? 0) + 3) * GRID;
}

function placeColumns(columns, byId, origin, gw) {
  const positions = new Map();
  const extents = [];
  const heights = columns.map((col) =>
    col.reduce((sum, id) => sum + byId.get(id).h + ROW_GAP, -ROW_GAP)
  );
  const tallest = Math.max(...heights);
  let x = origin.x + gw(-1);
  columns.forEach((col, i) => {
    let y = origin.y + (tallest - heights[i]) / 2;
    let width = 0;
    for (const id of col) {
      const n = byId.get(id);
      positions.set(id, { x: snap(x), y: snap(y) });
      y += n.h + ROW_GAP;
      width = Math.max(width, n.w);
    }
    extents[i] = { left: snap(x), right: snap(x) + width };
    x = snap(x + width + gw(i));
  });
  return { positions, extents };
}

export function computeLayout(nodes) {
  const { succ, pred } = buildGraph(nodes);
  breakCycles(nodes, succ, pred);
  const layer = assignLayers(nodes, succ, pred);
  compactLayers(layer);
  const columns = orderLayers(nodes, layer, succ, pred);
  const { routes, reset } = collectRoutes(nodes, layer);
  const gw = gapWidths(routes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const origin = {
    x: Math.min(...nodes.map((n) => n.x)),
    y: Math.min(...nodes.map((n) => n.y)),
  };
  const { positions, extents } = placeColumns(columns, byId, origin, gw);
  return { positions, extents, layer, routes, reset, gw };
}

// ---------- routing ----------

function routeAll({ extents, routes, reset, gw }) {
  const laneLeft = (g) => (g < 0 ? extents[0].left - gw(-1) : extents[g].right);

  // 1. Pin positions (nodes have already moved) and lane order per channel.
  const lanes = new Map(); // gap -> Map(netId -> { sum, n, idx })
  for (const r of routes) {
    r.p1 = getPinWorldPos(r.src.node, r.src.pin);
    r.p2 = getPinWorldPos(r.dst.node, r.dst.pin);
    for (const [g, p] of [[r.gapA, r.p1], [r.gapB, r.p2]]) {
      if (!lanes.has(g)) lanes.set(g, new Map());
      const m = lanes.get(g);
      const net = r.wire.netId;
      if (!m.has(net)) m.set(net, { sum: 0, n: 0 });
      m.get(net).sum += p.y;
      m.get(net).n++;
    }
  }
  for (const m of lanes.values()) {
    [...m.values()]
      .sort((a, b) => a.sum / a.n - b.sum / b.n)
      .forEach((entry, i) => (entry.idx = i));
  }
  const laneX = (g, net) => laneLeft(g) + (lanes.get(g).get(net).idx + 1) * GRID;

  // 2. Horizontal corridors for wires that skip columns (or run backwards).
  const bottom = Math.max(...app.nodes.map((n) => n.y + n.h));
  const candidates = [
    ...new Set(
      app.nodes.flatMap((n) => [
        snap(n.y - GRID), snap(n.y - 2 * GRID),
        snap(n.y + n.h + GRID), snap(n.y + n.h + 2 * GRID),
      ])
    ),
  ];
  const claimed = [];
  const isFree = (y, x1, x2, net) =>
    !app.nodes.some((n) => y > n.y && y < n.y + n.h && x2 > n.x && x1 < n.x + n.w) &&
    !claimed.some((c) => c.y === y && c.net !== net && x2 > c.x1 && x1 < c.x2);
  const corridor = (target, x1, x2, net) => {
    let y = candidates
      .filter((c) => isFree(c, x1, x2, net))
      .sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
    for (let k = 1; y === undefined; k++) {
      if (isFree(bottom + k * GRID, x1, x2, net)) y = bottom + k * GRID;
    }
    claimed.push({ y, x1, x2, net });
    return y;
  };

  // 3. Route long wires first so they get the best corridors.
  routes.sort((a, b) => Math.abs(b.p2.x - b.p1.x) - Math.abs(a.p2.x - a.p1.x));
  for (const r of routes) {
    const { wire, p1, p2 } = r;
    const net = wire.netId;
    const xa = laneX(r.gapA, net);
    const xb = laneX(r.gapB, net);
    let pts;
    if (r.gapA === r.gapB) {
      pts = [{ x: xa, y: p1.y }, { x: xa, y: p2.y }];
    } else {
      const cy = corridor((p1.y + p2.y) / 2, Math.min(xa, xb), Math.max(xa, xb), net);
      pts = [{ x: xa, y: p1.y }, { x: xa, y: cy }, { x: xb, y: cy }, { x: xb, y: p2.y }];
    }
    wire.routePoints = r.swap ? pts.reverse() : pts; // points run from -> to
    delete wire.routeX;
    delete wire.routeY;
  }
  for (const wire of reset) {
    delete wire.routePoints;
    delete wire.routeX;
    delete wire.routeY;
  }

  rebuildJunctions([...routes.map((r) => r.wire), ...reset]);
}

// ---------- junctions ----------

// How many distinct directions do this net's wires leave point v in?
function armsAt(v, group) {
  const arms = new Set();
  for (const w of group) {
    for (const [x1, y1, x2, y2] of getWireSegments(w) ?? []) {
      if (x1 === x2 && v.x === x1) {
        const lo = Math.min(y1, y2), hi = Math.max(y1, y2);
        if (v.y < lo || v.y > hi) continue;
        if (v.y > lo) arms.add("U");
        if (v.y < hi) arms.add("D");
      } else if (y1 === y2 && v.y === y1) {
        const lo = Math.min(x1, x2), hi = Math.max(x1, x2);
        if (v.x < lo || v.x > hi) continue;
        if (v.x > lo) arms.add("L");
        if (v.x < hi) arms.add("R");
      }
    }
  }
  return arms.size;
}

function rebuildJunctions(touched) {
  const byNet = new Map();
  for (const w of app.wires) {
    if (!byNet.has(w.netId)) byNet.set(w.netId, []);
    byNet.get(w.netId).push(w);
  }
  for (const w of touched) delete w.junctionPoints;
  for (const w of touched) {
    const group = byNet.get(w.netId);
    if (group.length < 2) continue;
    const segs = getWireSegments(w);
    if (!segs) continue;
    const index = app.wires.indexOf(w);
    for (const [, , x, y] of segs.slice(0, -1)) {   // interior vertices only
      if (armsAt({ x, y }, group) >= 3) addWireJunction(index, { x, y });
    }
  }
  pruneWireJunctions();
}

// ---------- entry point ----------

export function autoArrange() {
  const nodes = app.nodes.filter((n) => !n.locked);
  if (nodes.length < 2) return;
  for (const n of nodes) if (n.rotation) setNodeRotation(n, 0); // layering assumes in-left/out-right
  const layout = computeLayout(nodes);
  for (const n of nodes) {
    const p = layout.positions.get(n.id);
    n.x = p.x;
    n.y = p.y;
  }
  routeAll(layout);
  app.statusMessage = `Arranged ${nodes.length} components`;
  scheduleCommit(); // the toolbar click triggers this too, but calling it covers other callers
}

function compactLayers(layer) {
  const used = [...new Set(layer.values())].sort((a, b) => a - b);
  const remap = new Map(used.map((l, i) => [l, i]));
  for (const [id, l] of layer) layer.set(id, remap.get(l));
}