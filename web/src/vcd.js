// VCD export for watched signals.

import { app, watched } from "./app.js";
import { downloadText } from "./util.js";
import { waveDrawer } from "./waveform.js";

const VCD_CHAR = ["0", "1", "x", "z"];

function vcdId(index) {                       // bijective base-94 over printable ASCII
  let id = "";
  do {
    id = String.fromCharCode(33 + (index % 94)) + id;
    index = Math.floor(index / 94) - 1;
  } while (index >= 0);
  return id;
}

function exportVcdText() {
  if (watched.length === 0) throw new Error("Add signals to the waveform first");
  const used = new Set();
  const signals = watched.map((s, i) => {
    let name = s.label.replace(/[^A-Za-z0-9_]/g, "_");
    while (used.has(name)) name += "_";
    used.add(name);
    return { name, id: vcdId(i), events: s.events };
  });

  const out = [
    "$date", `  ${new Date().toISOString()}`, "$end",
    "$version Strobe $end",
    "$timescale 1 ns $end",                   // 1 simulator tick = 1 ns in the file
    "$scope module top $end",
    ...signals.map((s) => `$var wire 1 ${s.id} ${s.name} $end`),
    "$upscope $end",
    "$enddefinitions $end",
    "#0",
    "$dumpvars",
    ...signals.map((s) => `z${s.id}`),        // nets start floating
    "$end",
  ];

  const changes = [];
  for (const s of signals) for (const ev of s.events) changes.push({ t: ev.t, id: s.id, v: ev.v });
  changes.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));

  let current = 0n;
  for (const c of changes) {
    if (c.t !== current) { out.push(`#${c.t}`); current = c.t; }
    out.push(`${VCD_CHAR[c.v]}${c.id}`);
  }
  const end = app.sim.now();
  if (end > current) out.push(`#${end}`);     // so viewers show the full run length
  return out.join("\n") + "\n";
}

const vcdButton = document.createElement("button");
vcdButton.id = "wave-vcd";
vcdButton.type = "button";
vcdButton.textContent = "VCD";
vcdButton.title = "Export watched signals as a .vcd file";
waveDrawer.querySelector("#wave-info").before(vcdButton);
vcdButton.onclick = () => {
  try {
    downloadText("strobe-trace.vcd", exportVcdText());
  } catch (error) {
    app.statusMessage = error.message;
  }
};
