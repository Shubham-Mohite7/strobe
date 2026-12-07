// Share-by-link (compressed URL hash) and read-only embed mode.

import { app, camera } from "./app.js";
import { MAX_PROJECT_BYTES } from "./constants.js";
import { canvas } from "./dom.js";
import { getCanvasPointer, hitTestNode, screenToWorld } from "./geometry.js";
import { HIST, resetHistory } from "./history.js";
import { setButtonPressed } from "./nodes.js";
import { installProject, stdlibOnly } from "./project.js";
import { exportProjectData, readCircuitProject } from "./serialization.js";
import { toggleSwitch } from "./sim.js";
import { waveDrawer } from "./waveform.js";

document.getElementById("btn-share-embed")
  ?.addEventListener("click", () => shareCircuit({ shiftKey: true }));

async function encodeShare(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function decodeShare(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  const reader = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"))
    .getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_PROJECT_BYTES) {          // guards against decompression bombs
      await reader.cancel();
      throw new Error("Shared circuit is larger than 1 MiB");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks).arrayBuffer());
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    window.prompt("Copy this:", text);
    return false;
  }
}

async function shareCircuit(e) {
  try {
    const hash = await encodeShare(JSON.stringify(exportProjectData()));
    const base = location.href.split(/[?#]/)[0];
    const url = `${base}${e.shiftKey ? "?embed" : ""}#c=${hash}`;
    const text = e.shiftKey
      ? `<iframe src="${url}" width="900" height="560" style="border:0" loading="lazy"></iframe>`
      : url;
    const copied = await copyText(text);
    app.statusMessage =
      `${e.shiftKey ? "Embed code" : "Link"} ${copied ? "copied" : "ready"} ` +
      `(${url.length.toLocaleString()} chars)` +
      (url.length > 8000 ? " — long links may be cut off by chat apps" : "");
  } catch (error) {
    window.alert(`Share failed: ${error.message}`);
  }
}
document.getElementById("btn-share")?.addEventListener("click", shareCircuit);

export async function loadFromHash(confirmReplace = false) {
  const match = /^#c=([A-Za-z0-9_-]+)$/.exec(location.hash);
  if (!match) return;
  try {
    const data = JSON.parse(await decodeShare(match[1]));
    const project = readCircuitProject(data, stdlibOnly());   // same validation as file import
    if (
      confirmReplace &&
      HIST.undo.length > 0 &&
      !window.confirm("Replace your current circuit with the shared one?")
    ) {
      return;
    }
    installProject(project, { viewport: true });
    resetHistory();
    app.statusMessage = "Loaded shared circuit";
  } catch (error) {
    console.warn("Could not load shared circuit:", error);
    app.statusMessage = `Could not load shared circuit: ${error.message}`;
  }
}
window.addEventListener("hashchange", () => loadFromHash(true));

// ?embed => read-only viewer: pan, zoom, toggle switches and buttons, play/pause/step.
export const EMBED = new URLSearchParams(location.search).has("embed");
const EMBED_KEEP = new Set(["btn-play", "btn-step", "btn-next-ev", "sel-speed", "btn-wave"]);
export function enterEmbedMode() {
  for (const el of document.querySelectorAll("button, select, input, summary, #diagnostics, #help-panel")) {
    if (EMBED_KEEP.has(el.id) || waveDrawer.contains(el)) continue;
    el.style.display = "none";
  }
  let drag = null;
  let heldButton = null;
  // Capture-phase listeners run first and stop the editing handlers from seeing the event.
  canvas.addEventListener("pointerdown", (e) => {
    e.stopImmediatePropagation();
    const { sx, sy } = getCanvasPointer(e);
    const world = screenToWorld(sx, sy);
    const node = hitTestNode(world.x, world.y);
    canvas.setPointerCapture(e.pointerId);
    if (node?.type === "switch") toggleSwitch(node);
    else if (node?.type === "button") { setButtonPressed(node, true); heldButton = node; }
    else drag = { sx, sy };
  }, true);
  canvas.addEventListener("pointermove", (e) => {
    e.stopImmediatePropagation();
    if (!drag) return;
    const { sx, sy } = getCanvasPointer(e);
    camera.x += sx - drag.sx;
    camera.y += sy - drag.sy;
    drag = { sx, sy };
  }, true);
  const end = (e) => {
    e.stopImmediatePropagation();
    drag = null;
    if (heldButton) { setButtonPressed(heldButton, false); heldButton = null; }
  };
  canvas.addEventListener("pointerup", end, true);
  canvas.addEventListener("pointercancel", end, true);
  canvas.addEventListener("dblclick", (e) => e.stopImmediatePropagation(), true);
  window.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "l") e.stopImmediatePropagation();  // L still toggles the waveform
  }, true);
}
