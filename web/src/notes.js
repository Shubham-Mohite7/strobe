// Canvas notes: layout, drawing, hit-testing and the edit dialog.

import { app, selectedWireIndices } from "./app.js";
import { MAX_NOTES, NOTE_LINE, NOTE_MAX_CHARS, NOTE_PAD } from "./constants.js";
import { canvas, ctx } from "./dom.js";
import { clearNodeSelection } from "./editing.js";
import { screenToWorld, snap } from "./geometry.js";

function wrapNoteText(text, maxWidth) {
  ctx.font = "12px Inter, system-ui, sans-serif";
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

function layoutNote(note) {
  const lines = wrapNoteText(note.text, note.w - NOTE_PAD * 2);
  note.h = Math.max(40, lines.length * NOTE_LINE + NOTE_PAD * 2);
  return lines;
}

export function drawNotes() {
  for (const note of app.notes) {
    const lines = layoutNote(note);
    const selected = note.id === app.selectedNoteId;

    ctx.beginPath();
    ctx.roundRect(note.x, note.y, note.w, note.h, 4);
    ctx.fillStyle = "#0a0a0a";
    ctx.fill();
    ctx.strokeStyle = selected ? "#f0cf65" : "#8a7326";
    ctx.lineWidth = selected ? 2 : 1;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(note.x, note.y, note.w, note.h, 4);
    ctx.clip();

    // gold accent bar on the left edge
    ctx.fillStyle = selected ? "#f0cf65" : "#d4af37";
    ctx.fillRect(note.x, note.y, 3, note.h);

    ctx.fillStyle = "#e8e2d0";
    ctx.font = "12px Inter, system-ui, sans-serif";
    ctx.textBaseline = "top";
    lines.forEach((line, i) => {
      ctx.fillText(line, note.x + NOTE_PAD + 2, note.y + NOTE_PAD + i * NOTE_LINE);
    });
    ctx.restore();
  }
}

export function hitTestNote(wx, wy) {
  for (let i = app.notes.length - 1; i >= 0; i--) {
    const n = app.notes[i];
    if (wx >= n.x && wx <= n.x + n.w && wy >= n.y && wy <= n.y + n.h) return n;
  }
  return null;
}

const noteDialog = document.createElement("dialog");
noteDialog.id = "note-dialog";
noteDialog.setAttribute("aria-labelledby", "note-dialog-title");
noteDialog.innerHTML = `
  <div class="note-form">
    <strong id="note-dialog-title">Edit note</strong>
    <textarea id="note-text" rows="8" maxlength="${NOTE_MAX_CHARS}" spellcheck="false"></textarea>
    <div class="note-actions">
      <button type="button" id="note-cancel">Cancel</button>
      <button type="button" id="note-save">Save</button>
    </div>
  </div>`;
document.body.append(noteDialog);
const noteTextArea = noteDialog.querySelector("#note-text");

export function openNoteDialog(note) {
  app.editingNoteId = note.id;
  noteTextArea.value = note.text;
  noteDialog.showModal();
  noteTextArea.focus();
  noteTextArea.select();
}

function closeNoteDialog() {
  noteDialog.close();
  app.editingNoteId = null;
}

noteDialog.querySelector("#note-cancel").onclick = closeNoteDialog;
noteDialog.querySelector("#note-save").onclick = () => {
  const note = app.notes.find((n) => n.id === app.editingNoteId);
  if (note) note.text = noteTextArea.value.slice(0, NOTE_MAX_CHARS);
  closeNoteDialog();
};

export function createNote() {
  if (app.notes.length >= MAX_NOTES) {
    window.alert(`A circuit cannot contain more than ${MAX_NOTES} notes`);
    return;
  }
  const center = screenToWorld(canvas.width / 2, canvas.height / 2);
  const note = {
    id: app.nextNoteId++,
    x: snap(center.x),
    y: snap(center.y),
    w: 200,
    h: 40,
    text: "New note",
  };
  app.notes.push(note);
  selectedWireIndices.clear();
  clearNodeSelection();
  app.selectedNoteId = note.id;
  openNoteDialog(note);
}

document.getElementById("btn-note")?.addEventListener("click", createNote);
