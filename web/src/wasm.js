// Loads and initialises the Wasm simulator core. Importing this module guarantees init() has finished.
import init from "../pkg/strobe.js";

export const wasm = await init();
