// Waveform window: drawer UI, drawing, breakpoints, watch list, pin context menu.

import { app, watched } from "./app.js";
import { STATE_COLORS, STATE_ONE, STATE_X, STATE_Z, STATE_ZERO } from "./constants.js";
import { canvas } from "./dom.js";
import { findPinOwner, getCanvasPointer, hitTestPin, screenToWorld } from "./geometry.js";
import { jumpToTick, rebuildWasmAndDriveSwitches } from "./sim.js";
import { wasm } from "./wasm.js";
import { hitTestWire } from "./wire-geometry.js";

// { pinId, label, netId, events: [{t: BigInt, v}], lastT: BigInt }
export const WAVE = { open: false, height: 220, ticksPerPx: 0.25, scrollT: 0, follow: true,
               cursorT: null, rowH: 26, nameW: 150, breakpoints: [] };

// --- Floating, movable, dockable waveform window ---

WAVE.showCritical = false;
const WAVE_KEY = "strobe-wave-rect";
const WAVE_MIN = { w: 320, h: 120 };
Object.assign(WAVE, { docked: true, rect: { x: 0, y: 0, w: 760, h: 220 } });
try {
  const saved = JSON.parse(localStorage.getItem(WAVE_KEY));
  if (saved && [saved.x, saved.y, saved.w, saved.h].every(Number.isFinite)) {
    WAVE.rect = { x: saved.x, y: saved.y, w: saved.w, h: saved.h };
    WAVE.docked = saved.docked !== false;
  }
} catch {}

export const waveDrawer = document.createElement("div");
waveDrawer.id = "wave-drawer";
Object.assign(waveDrawer.style, {
  position: "fixed", display: "none", flexDirection: "column", zIndex: 5,
  background: "#0a0a0a", border: "1px solid #8a7326", borderRadius: "6px",
  boxShadow: "0 8px 24px rgba(0,0,0,.5)", overflow: "hidden",
});
waveDrawer.innerHTML = `
  <div id="wave-head" style="display:flex;align-items:center;gap:8px;padding:3px 8px;font:11px monospace;color:#e8e2d0;cursor:grab;user-select:none;flex:none;border-bottom:1px solid #3a3314">
    <span>WAVEFORM</span>
    <button id="wave-critical" type="button">Show critical</button>
    <button id="wave-follow" type="button">Follow</button>
    <button id="wave-clear" type="button">Clear</button>
    <select id="wave-break-signal" title="Watched signal"></select>
    <select id="wave-break-state" title="Stop condition">
      <option value="1">rises</option>
      <option value="0">falls</option>
      <option value="2">becomes X</option>
      <option value="3">becomes Z</option>
    </select>
    <button id="wave-break" type="button">Break</button>
    <button id="wave-run-break" type="button">Run to</button>
    <button id="wave-dock" type="button">Float</button>
    <span id="wave-info" style="flex:1"></span>
    <button id="wave-close" type="button" title="Close">✕</button>
  </div>
  <div style="flex:1;position:relative;min-height:0">
    <canvas id="wave-canvas" style="position:absolute;inset:0;width:100%;height:100%"></canvas>
  </div>
  <div id="wave-resize" style="position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize;background:linear-gradient(135deg,transparent 50%,#8a7326 50%)"></div>`;
document.body.append(waveDrawer);
const waveCanvas = waveDrawer.querySelector("#wave-canvas");
const wctx = waveCanvas.getContext("2d");
const waveHead = waveDrawer.querySelector("#wave-head");

function layoutWave() {
  const r = WAVE.rect;
  r.w = Math.min(Math.max(WAVE_MIN.w, r.w), window.innerWidth);
  r.h = Math.min(Math.max(WAVE_MIN.h, r.h), window.innerHeight);
  if (WAVE.docked) {                       // bottom edge, horizontally centered
    r.x = (window.innerWidth - r.w) / 2;
    r.y = window.innerHeight - r.h;
  } else {                                 // free, kept on screen
    r.x = Math.min(Math.max(0, r.x), window.innerWidth - r.w);
    r.y = Math.min(Math.max(0, r.y), window.innerHeight - r.h);
  }
  Object.assign(waveDrawer.style, {
    left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px`,
    borderBottomLeftRadius: WAVE.docked ? "0" : "6px",
    borderBottomRightRadius: WAVE.docked ? "0" : "6px",
  });
  waveDrawer.querySelector("#wave-dock").textContent = WAVE.docked ? "Float" : "Dock";
}
function saveWave() {
  try { localStorage.setItem(WAVE_KEY, JSON.stringify({ ...WAVE.rect, docked: WAVE.docked })); } catch {}
}
window.addEventListener("resize", layoutWave);

export function setWaveOpen(open) {
  WAVE.open = open;
  waveDrawer.style.display = open ? "flex" : "none";
  if (open) layoutWave();
  document.getElementById("btn-wave")?.setAttribute("aria-pressed", String(open));
}

// Drag by the header; dropping within 24px of the bottom re-docks.
waveHead.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return;
  const sx = e.clientX, sy = e.clientY, r0 = { ...WAVE.rect };
  waveHead.setPointerCapture(e.pointerId);
  waveHead.style.cursor = "grabbing";
  const move = (ev) => {
    WAVE.docked = false;
    WAVE.rect.x = r0.x + ev.clientX - sx;
    WAVE.rect.y = r0.y + ev.clientY - sy;
    layoutWave();
  };
  const up = () => {
    waveHead.removeEventListener("pointermove", move);
    waveHead.removeEventListener("pointerup", up);
    waveHead.style.cursor = "grab";
    if (WAVE.rect.y + WAVE.rect.h >= window.innerHeight - 24) WAVE.docked = true;
    layoutWave();
    saveWave();
  };
  waveHead.addEventListener("pointermove", move);
  waveHead.addEventListener("pointerup", up);
});

// Resize from the bottom-right grip.
waveDrawer.querySelector("#wave-resize").addEventListener("pointerdown", (e) => {
  e.preventDefault();
  const grip = e.currentTarget;
  const sx = e.clientX, sy = e.clientY, r0 = { ...WAVE.rect };
  grip.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = ev.clientX - sx, dy = ev.clientY - sy;
    WAVE.rect.w = r0.w + (WAVE.docked ? dx * 2 : dx);  // docked stays centered
    WAVE.rect.h = r0.h + (WAVE.docked ? -dy : dy);     // docked grows upward
    layoutWave();
  };
  const up = () => {
    grip.removeEventListener("pointermove", move);
    grip.removeEventListener("pointerup", up);
    saveWave();
  };
  grip.addEventListener("pointermove", move);
  grip.addEventListener("pointerup", up);
});

waveDrawer.querySelector("#wave-dock").onclick = () => {
  WAVE.docked = !WAVE.docked;
  if (!WAVE.docked) WAVE.rect.y -= 40;     // lift it so the change is visible
  layoutWave();
  saveWave();
};

waveDrawer.querySelector("#wave-critical").onclick = (e) => {
  WAVE.showCritical = !WAVE.showCritical;
  e.currentTarget.textContent = WAVE.showCritical ? "Hide critical" : "Show critical";
};

waveDrawer.querySelector("#wave-close").onclick = () => setWaveOpen(false);

export function pinLabel(node, pin) {
  return `${node.type}#${node.id}.${pin.label ?? pin.id.slice(pin.id.indexOf(":") + 1)}`;
}

function addToWaveform(pinId) {
  if (watched.some((s) => s.pinId === pinId)) return;
  const owner = findPinOwner({ id: pinId });
  if (!owner) return;
  watched.push({ pinId, label: pinLabel(owner.node, owner.pin),
                 netId: owner.pin.netId, events: [], lastT: -1n });
  syncBreakSignalOptions();
  setWaveOpen(true);
  app.preserveTrace = true;           // keep other signals' history
  rebuildWasmAndDriveSwitches();  // replay so the new signal gets history
  app.preserveTrace = false;
}

export function applyWatches() {
  for (const s of watched) {
    const net = app.lastRootPinNet.get(s.pinId);
    if (net === undefined) continue;
    s.netId = net;
    app.sim.watch_net(net);
  }
  for (const bp of WAVE.breakpoints) {
    const signal = watched.find((item) => String(item.pinId) === String(bp.pinId));
    if (signal) bp.netId = signal.netId;
  }
}

export function drawWaveforms() {
  if (!WAVE.open) return;
  const r = waveCanvas.getBoundingClientRect();
  const pw = Math.round(r.width * devicePixelRatio);
  const ph = Math.round(r.height * devicePixelRatio);
  if (waveCanvas.width !== pw || waveCanvas.height !== ph) {
    waveCanvas.width = pw;
    waveCanvas.height = ph;
  }
  const c = wctx;
  c.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  c.clearRect(0, 0, r.width, r.height);

  const now = Number(app.sim.now());
  const plotW = r.width - WAVE.nameW;
  if (WAVE.follow) WAVE.scrollT = Math.max(0, now - plotW * WAVE.ticksPerPx);
  const tx = (t) => WAVE.nameW + (Number(t) - WAVE.scrollT) / WAVE.ticksPerPx;

  c.font = "10px monospace";
  c.textBaseline = "middle";
  watched.forEach((s, i) => {
    const y0 = 8 + i * WAVE.rowH, hi = y0 + 4, lo = y0 + WAVE.rowH - 8, mid = (hi + lo) / 2;
    c.fillStyle = "#cbd5e1";
    c.fillText(s.label, 6, mid);

    const evs = s.events;
    for (let k = 0; k < evs.length; k++) {
      const x1 = Math.max(WAVE.nameW, tx(evs[k].t));
      const x2 = Math.min(r.width, k + 1 < evs.length ? tx(evs[k + 1].t) : tx(now));
      if (x2 < WAVE.nameW || x1 > r.width || x2 <= x1) continue;
      const v = evs[k].v;
      c.strokeStyle = STATE_COLORS[v]; c.fillStyle = STATE_COLORS[v]; c.lineWidth = 2;
      if (v === STATE_X) { c.globalAlpha = 0.35; c.fillRect(x1, hi, x2 - x1, lo - hi); c.globalAlpha = 1; }
      const y = v === STATE_ONE ? hi : v === STATE_ZERO ? lo : mid;
      c.beginPath(); c.moveTo(x1, y); c.lineTo(x2, y); c.stroke();
      if (k > 0) {                       // vertical edge from previous level
        const pv = evs[k - 1].v;
        const py = pv === STATE_ONE ? hi : pv === STATE_ZERO ? lo : mid;
        c.beginPath(); c.moveTo(x1, py); c.lineTo(x1, y); c.stroke();
      }
    }

    for (let k = 1; k + 1 < evs.length; k++) {
      const prev = evs[k - 1].v;
      const pulse = evs[k].v;
      const next = evs[k + 1].v;
      const width = evs[k + 1].t - evs[k].t;
      if (pulse !== prev && next === prev && width >= 0n && width < 2n) {
        const x = tx(evs[k].t);
        c.strokeStyle = "#fb7185";
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(x - 4, y0 + WAVE.rowH - 4);
        c.lineTo(x, y0 + 2);
        c.lineTo(x + 4, y0 + WAVE.rowH - 4);
        c.stroke();
      }
    }
  });

  const nowX = tx(now);                  // "now" marker
  c.strokeStyle = "#38bdf8"; c.lineWidth = 1;
  c.beginPath(); c.moveTo(nowX, 0); c.lineTo(nowX, r.height); c.stroke();
  if (WAVE.cursorT !== null) {           // clicked cursor
    c.strokeStyle = "#f0cf65";
    const cx = tx(WAVE.cursorT);
    c.beginPath(); c.moveTo(cx, 0); c.lineTo(cx, r.height); c.stroke();
  }
  for (const bp of WAVE.breakpoints) {
    const signal = watched.find((item) => String(item.pinId) === String(bp.pinId));
    if (!signal) continue;
    for (const ev of signal.events) {
      if (ev.v !== bp.state) continue;
      const bx = tx(ev.t);
      if (bx < WAVE.nameW || bx > r.width) continue;
      c.fillStyle = "#fb7185";
      c.beginPath();
      c.moveTo(bx, 0);
      c.lineTo(bx - 5, 8);
      c.lineTo(bx + 5, 8);
      c.closePath();
      c.fill();
      break;
    }
  }
  syncBreakSignalOptions();
  waveDrawer.querySelector("#wave-info").textContent =
    `t=${now}${WAVE.cursorT !== null ? ` · cursor=${WAVE.cursorT}` : ""} · critical=${app.CRITICAL.delay} ticks${WAVE.breakpoints.length ? ` · breakpoints=${WAVE.breakpoints.length}` : ""}`;
}

waveCanvas.addEventListener("pointerdown", (e) => {
  const r = waveCanvas.getBoundingClientRect();
  if (e.clientX - r.left < WAVE.nameW) return;
  const t = Math.max(0, Math.round(WAVE.scrollT + (e.clientX - r.left - WAVE.nameW) * WAVE.ticksPerPx));
  WAVE.cursorT = t;
  jumpToTick(t);
});
waveCanvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  WAVE.ticksPerPx = Math.min(64, Math.max(0.02, WAVE.ticksPerPx * (e.deltaY < 0 ? 0.8 : 1.25)));
  if (!e.shiftKey) return;
  WAVE.follow = false; WAVE.scrollT = Math.max(0, WAVE.scrollT + e.deltaY * WAVE.ticksPerPx);
}, { passive: false });
waveDrawer.querySelector("#wave-follow").onclick = () => (WAVE.follow = true);
waveDrawer.querySelector("#wave-clear").onclick = () => {
  watched.length = 0;
  WAVE.breakpoints.length = 0;
  syncBreakSignalOptions();
};
const waveBreakSignal = waveDrawer.querySelector("#wave-break-signal");
const waveBreakState = waveDrawer.querySelector("#wave-break-state");

export function syncBreakSignalOptions() {
  const selected = waveBreakSignal.value;
  waveBreakSignal.replaceChildren();
  for (const signal of watched) {
    const option = document.createElement("option");
    option.value = signal.pinId;
    option.textContent = signal.label;
    waveBreakSignal.append(option);
  }
  if ([...waveBreakSignal.options].some((option) => option.value === selected)) {
    waveBreakSignal.value = selected;
  }
  waveBreakSignal.disabled = watched.length === 0;
  waveBreakState.disabled = watched.length === 0;
  waveDrawer.querySelector("#wave-break").disabled = watched.length === 0;
  waveDrawer.querySelector("#wave-run-break").disabled = WAVE.breakpoints.length === 0;
}

function getWatchedState(signal) {
  const states = new Uint8Array(wasm.memory.buffer, app.sim.net_states_ptr(), app.sim.net_count());
  return states[signal.netId] ?? STATE_Z;
}

function addWaveBreakpoint() {
  const pinId = waveBreakSignal.value;
  const signal = watched.find((item) => String(item.pinId) === String(pinId));
  if (!signal) return;
  const state = Number(waveBreakState.value);
  const current = getWatchedState(signal);
  if (WAVE.breakpoints.some((bp) => String(bp.pinId) === String(pinId) && bp.state === state)) return;
  WAVE.breakpoints.push({
    pinId,
    netId: signal.netId,
    state,
    label: `${signal.label} ${state === 1 ? "rises" : state === 0 ? "falls" : `= ${state === 2 ? "X" : "Z"}`}`,
    armed: current !== state,
  });
  syncBreakSignalOptions();
  app.statusMessage = `Breakpoint: ${WAVE.breakpoints.at(-1).label}`;
}

export function checkWaveBreakpoints() {
  const states = new Uint8Array(wasm.memory.buffer, app.sim.net_states_ptr(), app.sim.net_count());
  let hit = false;
  for (const bp of WAVE.breakpoints) {
    const state = states[bp.netId] ?? STATE_Z;
    if (state !== bp.state) {
      bp.armed = true;
    } else if (bp.armed) {
      bp.armed = false;
      hit = true;
      app.statusMessage = `Breakpoint hit: ${bp.label} at t=${app.sim.now()}`;
      if (bp.state === 1 || bp.state === 0) bp.armed = true;
    }
  }
  if (hit) {
    app.running = false;
    document.getElementById("btn-play").textContent = "Play";
  }
  return hit;
}

waveDrawer.querySelector("#wave-break").onclick = () => {
  addWaveBreakpoint();
};
waveDrawer.querySelector("#wave-run-break").onclick = () => {
  if (WAVE.breakpoints.length === 0) return;
  app.running = true;
  WAVE.follow = true;
  document.getElementById("btn-play").textContent = "Pause";
};

// Right-click -> "Add to Waveform" (pin first, then wire)
canvas.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const { sx, sy } = getCanvasPointer(e);
  const w = screenToWorld(sx, sy);
  const pinHit = hitTestPin(w.x, w.y);
  const wireHit = pinHit ? null : hitTestWire(w.x, w.y);
  const pinId = pinHit?.pin.id
    ?? (wireHit && (app.wires[wireHit.wireIndex].fromPin ?? app.wires[wireHit.wireIndex].toPin)?.id);
  if (!pinId) return;
  showMiniMenu(e.clientX, e.clientY, [["Add to Waveform", () => addToWaveform(pinId)]]);
});

function showMiniMenu(x, y, items) {
  document.getElementById("mini-menu")?.remove();
  const m = document.createElement("div");
  m.id = "mini-menu";
  Object.assign(m.style, { position: "fixed", left: `${x}px`, top: `${y}px`, zIndex: 10,
    background: "#0a0a0a", border: "1px solid #8a7326", font: "12px monospace" });
  for (const [label, fn] of items) {
    const b = document.createElement("button");
    b.textContent = label; b.style.cssText = "display:block;width:100%;text-align:left";
    b.onclick = () => { m.remove(); fn(); };
    m.append(b);
  }
  document.body.append(m);
  setTimeout(() => window.addEventListener("pointerdown", (ev) => {
    if (!m.contains(ev.target)) m.remove();
  }, { once: true }), 0);
}

document.getElementById("btn-wave").onclick = () => setWaveOpen(!WAVE.open);
