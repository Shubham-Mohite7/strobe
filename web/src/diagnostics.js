// Connection diagnostics panel.

import { app, camera, selectedWireIndices } from "./app.js";
import { canvas } from "./dom.js";
import { selectNode } from "./editing.js";

const diagnosticsPanel = document.getElementById("diagnostics");
const diagnosticsSummary = document.getElementById("diagnostics-summary");
const diagnosticsList = document.getElementById("diagnostics-list");

export function getConnectionDiagnostics() {
  const driversByNet = new Map();
  for (const node of app.nodes) {
    for (const pin of node.pins) {
      if (pin.dir === "out" || pin.dir === "inout") {
        driversByNet.set(pin.netId, (driversByNet.get(pin.netId) ?? 0) + 1);
      }
    }
  }

  const diagnostics = [];
  for (const node of app.nodes) {
    for (const pin of node.pins) {
      if (pin.dir !== "in" || (driversByNet.get(pin.netId) ?? 0) > 0) continue;

      const component =
        node.type === "moduleInstance"
          ? node.moduleName
          : node.type === "port"
            ? `${node.direction} port '${node.name}'`
            : node.type === "memory"
              ? `RAM ${2 ** node.addressWidth} x ${node.wordWidth}`
              : node.type.toUpperCase();
      const input = pin.portName ?? pin.label ?? pin.id.slice(pin.id.indexOf(":") + 1);
      diagnostics.push({
        node,
        pin,
        message: `${component} #${node.id}: input ${input} has no driver`,
      });
    }
  }
  return diagnostics;
}

function focusConnectionDiagnostic(diagnostic) {
  selectNode(diagnostic.node.id);
  selectedWireIndices.clear();
  camera.x =
    canvas.width / 2 -
    (diagnostic.node.x + diagnostic.node.w / 2) * camera.zoom;
  camera.y =
    canvas.height / 2 -
    (diagnostic.node.y + diagnostic.node.h / 2) * camera.zoom;
}

export function updateDiagnosticsPanel(diagnostics) {
  const signature = diagnostics.map((diagnostic) => diagnostic.message).join("\n");
  if (diagnosticsPanel.dataset.signature === signature) return;

  diagnosticsPanel.dataset.signature = signature;
  diagnosticsPanel.classList.toggle("has-errors", diagnostics.length > 0);
  diagnosticsSummary.textContent =
    diagnostics.length === 0
      ? "No connection errors"
      : `${diagnostics.length} connection error${diagnostics.length === 1 ? "" : "s"} · click to locate`;
  diagnosticsList.replaceChildren();
  for (const diagnostic of diagnostics) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = diagnostic.message;
    button.addEventListener("click", () => focusConnectionDiagnostic(diagnostic));
    item.append(button);
    diagnosticsList.append(item);
  }
}
