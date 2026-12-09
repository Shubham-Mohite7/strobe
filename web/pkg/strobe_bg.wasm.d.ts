/* tslint:disable */
/* eslint-disable */
export const memory: WebAssembly.Memory;
export const __wbg_wasmcircuitsim_free: (a: number, b: number) => void;
export const wasmcircuitsim_add_clock: (a: number, b: number, c: bigint, d: number, e: number) => void;
export const wasmcircuitsim_add_dff: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number) => void;
export const wasmcircuitsim_add_dlatch: (a: number, b: number, c: bigint, d: number, e: number, f: number) => void;
export const wasmcircuitsim_add_gate: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number, h: number) => void;
export const wasmcircuitsim_add_jkff: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number, h: number, i: number) => void;
export const wasmcircuitsim_add_matrix: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
export const wasmcircuitsim_add_memory: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
export const wasmcircuitsim_drain_trace: (a: number) => [number, number];
export const wasmcircuitsim_drive_input: (a: number, b: bigint, c: number, d: number, e: number) => void;
export const wasmcircuitsim_matrix_pixels_ptr: (a: number, b: number) => number;
export const wasmcircuitsim_net_count: (a: number) => number;
export const wasmcircuitsim_net_states_ptr: (a: number) => number;
export const wasmcircuitsim_new: (a: number) => number;
export const wasmcircuitsim_next_event_time: (a: number) => [number, bigint];
export const wasmcircuitsim_now: (a: number) => bigint;
export const wasmcircuitsim_run_until: (a: number, b: bigint, c: number) => number;
export const wasmcircuitsim_start_clocks: (a: number) => void;
export const wasmcircuitsim_step: (a: number, b: number) => number;
export const wasmcircuitsim_step_to_next_event: (a: number, b: number) => number;
export const wasmcircuitsim_watch_net: (a: number, b: number) => void;
export const __wbindgen_externrefs: WebAssembly.Table;
export const __wbindgen_malloc: (a: number, b: number) => number;
export const __wbindgen_free: (a: number, b: number, c: number) => void;
export const __externref_table_dealloc: (a: number) => void;
export const __wbindgen_start: () => void;
