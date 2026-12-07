// RAM component: hex image parsing and the configure/edit dialog.

import { app, selectedWireIndices } from "./app.js";
import { MAX_MEMORY_IMAGE_CHARS, MAX_NETS } from "./constants.js";
import { selectNode } from "./editing.js";
import { snap } from "./geometry.js";
import { allocNet, makeNode } from "./nodes.js";
import { rebuildWasmAndDriveSwitches } from "./sim.js";

export function parseMemoryImage(image, wordWidth, depth) {
  if (typeof image !== "string" || image.length > MAX_MEMORY_IMAGE_CHARS) {
    throw new Error("RAM hex image must be text no larger than 1 MiB");
  }
  const tokens = image.trim() ? image.trim().split(/[\s,]+/) : [];
  if (tokens.length > depth) throw new Error(`RAM image exceeds its ${depth}-word capacity`);

  const maxValue = (1n << BigInt(wordWidth)) - 1n;
  const hexDigits = Math.ceil(wordWidth / 4);
  const words = new BigUint64Array(depth);
  const normalized = tokens.map((token, index) => {
    const digits = token.replace(/^0x/i, "");
    if (!/^[0-9a-fA-F]+$/.test(digits)) {
      throw new Error(`RAM word ${index} is not a hexadecimal value`);
    }
    const value = BigInt(`0x${digits}`);
    if (value > maxValue) {
      throw new Error(`RAM word ${index} does not fit in ${wordWidth} bits`);
    }
    words[index] = value;
    return value.toString(16).toUpperCase().padStart(hexDigits, "0");
  });
  return { words, hexImage: normalized.join("\n") };
}

function openMemoryDialog(mode) {
  const node = mode === "edit"
    ? app.nodes.find((candidate) => candidate.id === app.selectedNodeId && candidate.type === "memory")
    : null;
  if (mode === "edit" && !node) return;
  app.memoryDialogMode = mode;
  app.memoryDialogNodeId = node?.id ?? null;
  document.getElementById("memory-dialog-title").textContent =
    mode === "edit" ? "Edit RAM initializer" : "Configure RAM";
  document.getElementById("memory-save").textContent =
    mode === "edit" ? "Save image" : "Create RAM";
  const addressWidthInput = document.getElementById("memory-address-width");
  const wordWidthInput = document.getElementById("memory-word-width");
  addressWidthInput.value = String(node?.addressWidth ?? 4);
  wordWidthInput.value = String(node?.wordWidth ?? 8);
  addressWidthInput.disabled = Boolean(node);
  wordWidthInput.disabled = Boolean(node);
  document.getElementById("memory-image").value = node?.hexImage ?? "";
  document.getElementById("memory-dialog").showModal();
}

function saveMemoryDialog() {
  const addressWidth = document.getElementById("memory-address-width").valueAsNumber;
  const wordWidth = document.getElementById("memory-word-width").valueAsNumber;
  if (!Number.isInteger(addressWidth) || addressWidth < 1 || addressWidth > 12) {
    window.alert("RAM address width must be an integer from 1 to 12");
    return;
  }
  if (!Number.isInteger(wordWidth) || wordWidth < 1 || wordWidth > 16) {
    window.alert("RAM word width must be an integer from 1 to 16");
    return;
  }
  try {
    const parsedImage = parseMemoryImage(
      document.getElementById("memory-image").value,
      wordWidth,
      2 ** addressWidth
    );
    if (app.memoryDialogMode === "edit") {
      const node = app.nodes.find(
        (candidate) => candidate.id === app.memoryDialogNodeId && candidate.type === "memory"
      );
      if (!node) throw new Error("The selected RAM no longer exists");
      node.hexImage = parsedImage.hexImage;
      app.statusMessage = `RAM ${node.id} initializer saved (${parsedImage.hexImage ? parsedImage.hexImage.split("\n").length : 0} words)`;
    } else {
      const netCount = addressWidth + wordWidth * 2 + 2;
      if (app.nextNetId + netCount > MAX_NETS) {
        throw new Error("Circuit exceeds the prototype MAX_NETS limit");
      }
      const node = makeNode(
        "memory",
        app.nextNodeId++,
        snap(420),
        snap(200),
        { addressWidth, wordWidth, hexImage: parsedImage.hexImage },
        allocNet
      );
      app.nodes.push(node);
      selectNode(node.id);
      selectedWireIndices.clear();
      app.statusMessage = `Created ${2 ** addressWidth} x ${wordWidth} RAM`;
    }
    rebuildWasmAndDriveSwitches();
    document.getElementById("memory-dialog").close();
    app.memoryDialogMode = null;
    app.memoryDialogNodeId = null;
  } catch (error) {
    window.alert(`Could not save RAM image: ${error.message}`);
  }
}

function editSelectedMemoryImage() {
  openMemoryDialog("edit");
}

function createMemoryNode() {
  openMemoryDialog("create");
}

document.getElementById("btn-edit-memory").onclick = editSelectedMemoryImage;
document.getElementById("btn-memory").onclick = () => {
  createMemoryNode();
};
document.getElementById("memory-save").onclick = saveMemoryDialog;
document.getElementById("memory-cancel").onclick = () => {
  document.getElementById("memory-dialog").close();
  app.memoryDialogMode = null;
  app.memoryDialogNodeId = null;
};
