// Canvas, 2D context, and canvas sizing.

export const canvas = document.getElementById("sim-canvas");
export const ctx = canvas.getContext("2d");

function resizeCanvas() {
  canvas.width = Math.floor(window.innerWidth * devicePixelRatio);
  canvas.height = Math.floor(window.innerHeight * devicePixelRatio);
}
window.addEventListener("resize", resizeCanvas);
resizeCanvas();
