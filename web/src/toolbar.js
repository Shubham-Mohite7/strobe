// Toolbar wiring: component buttons, file menu, import/export buttons, help panel.

import { autoArrange } from "./layout.js";
import {
  addGateInput,
  createButtonNode,
  createClockNode,
  createDffNode,
  createDlatchNode,
  createGateNode,
  createGroundNode,
  createJkffNode,
  createMatrixNode,
  createModuleNode,
  createOutputNode,
  createPowerNode,
  createSevenSegmentNode,
  createSwitchNode,
} from "./nodes.js";
import { exportCircuitFile, importCircuitFile } from "./project.js";
import { toggleTheme } from "./theme.js";

const fileMenu = document.getElementById("file-menu");
document.addEventListener("pointerdown", (e) => {
  if (!fileMenu.contains(e.target)) fileMenu.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") fileMenu.open = false;
});
fileMenu.addEventListener("click", (e) => {
  if (e.target.closest(".menu-panel button")) fileMenu.open = false;
});

document.getElementById("btn-auto").onclick = autoArrange;
document.getElementById("btn-ground")?.addEventListener("click", () => createGroundNode(120, 200));
document.getElementById("btn-button")?.addEventListener("click", () => createButtonNode(120, 260, true));
document.getElementById("btn-button-low")?.addEventListener("click", () => createButtonNode(120, 320, false));
document.getElementById("btn-tribuf").onclick = () => createGateNode("triBuf", 260, 430);
document.getElementById("btn-switch").onclick = () => createSwitchNode(120, 120);
document.getElementById("btn-power").onclick = () => createPowerNode(120, 120);
document.getElementById("btn-and").onclick = () => createGateNode("and", 260, 110);
document.getElementById("btn-or").onclick = () => createGateNode("or", 260, 220);
document.getElementById("btn-not").onclick = () => createGateNode("not", 260, 290);
document.getElementById("btn-xor").onclick = () => createGateNode("xor", 260, 360);
document.getElementById("btn-nand").onclick = () => createGateNode("nand", 340, 110);
document.getElementById("btn-nor").onclick = () => createGateNode("nor", 340, 220);
document.getElementById("btn-xnor").onclick = () => createGateNode("xnor", 340, 360);
document.getElementById("btn-add-input").onclick = addGateInput;
document.getElementById("btn-output").onclick = () => createOutputNode(560, 200);
document.getElementById("btn-seven-segment").onclick = () =>
  createSevenSegmentNode(560, 260);
document.getElementById("btn-matrix").onclick = () =>
  createMatrixNode(560, 320);
function addLibraryCircuit(type, x, y) {
  try {
    createModuleNode(type, x, y);
  } catch (error) {
    window.alert(`Could not add circuit: ${error.message}`);
  }
}
document.getElementById("btn-half-adder").onclick = () =>
  addLibraryCircuit("halfAdder", 420, 240);
document.getElementById("btn-mux").onclick = () => addLibraryCircuit("mux2", 420, 360);

document.getElementById("btn-clock").onclick = () => createClockNode(260, 290);
document.getElementById("btn-dff").onclick = () => createDffNode(400, 200);
document.getElementById("btn-dlatch").onclick = () => createDlatchNode(400, 200);
document.getElementById("btn-jkff").onclick = () => createJkffNode(400, 200);
document.getElementById("btn-export").onclick = (e) => {
  try {
    exportCircuitFile(e.shiftKey);
  } catch (error) {
    window.alert(`Export failed: ${error.message}`);
  }
};
const importFileInput = document.getElementById("file-import");
document.getElementById("btn-import").onclick = () => importFileInput.click();
importFileInput.addEventListener("change", async () => {
  const file = importFileInput.files?.[0];
  if (!file) return;
  try {
    await importCircuitFile(file);
  } catch (error) {
    window.alert(`Import failed: ${error.message}`);
  } finally {
    importFileInput.value = "";
  }
});

const helpButton = document.getElementById("btn-help");
const helpPanel = document.getElementById("help-panel");
function setHelpOpen(open) {
  helpPanel.hidden = !open;
  helpButton.setAttribute("aria-expanded", String(open));
}
helpButton.onclick = () => setHelpOpen(helpPanel.hidden);
window.addEventListener("keydown", (e) => {
  if (e.target instanceof HTMLElement && e.target.matches("input, select, textarea")) return;
  if (e.key === "?") setHelpOpen(helpPanel.hidden);
  else if (e.key === "Escape" && !helpPanel.hidden) setHelpOpen(false);
});

// Theme toggle button
document.getElementById("btn-theme")?.addEventListener("click", toggleTheme);
