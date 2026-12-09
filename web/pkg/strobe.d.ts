/* tslint:disable */
/* eslint-disable */

export class WasmCircuitSim {
    free(): void;
    [Symbol.dispose](): void;
    add_clock(id: number, half_period: bigint, initial_val: number, clk_net: number): void;
    add_dff(id: number, rising_edge: boolean, delay: bigint, d_net: number, clk_net: number, q_net: number): void;
    add_dlatch(id: number, delay: bigint, d: number, en: number, q: number): void;
    add_gate(id: number, kind_code: number, delay: bigint, inputs: Uint32Array | number[], outputs: Uint32Array | number[]): void;
    add_jkff(id: number, rising_edge: boolean, delay: bigint, j_net: number, k_net: number, clk_net: number, q_net: number, q_bar_net: number): void;
    add_matrix(id: number, address_bits: number, row_nets: Uint32Array | number[], col_nets: Uint32Array | number[], data_net: number, plot_net: number, fill_net: number, clock_net: number): void;
    add_memory(id: number, address_width: number, word_width: number, delay: bigint, address_nets: Uint32Array | number[], data_in_nets: Uint32Array | number[], write_enable_net: number, clock_net: number, data_out_nets: Uint32Array | number[], initial_words: BigUint64Array | bigint[]): void;
    /**
     * Returns and clears recorded transitions, packed as `time << 16 | net << 2 | state`.
     * wasm-bindgen exposes this to JS as a BigUint64Array.
     */
    drain_trace(): BigUint64Array;
    drive_input(delay: bigint, driver_id: number, net_id: number, state_val: number): void;
    /**
     * Pointer to a matrix's pixel bytes (row-major, 0/1), or null if `id` isn't a matrix.
     */
    matrix_pixels_ptr(id: number): number;
    net_count(): number;
    net_states_ptr(): number;
    constructor(num_nets: number);
    next_event_time(): bigint | undefined;
    now(): bigint;
    run_until(target_time: bigint, max_events: number): number;
    start_clocks(): void;
    step(max_events: number): number;
    /**
     * Advances time to the next scheduled event(s) and processes up to `max_events`.
     */
    step_to_next_event(max_events: number): number;
    /**
     * Start recording transitions on `net_id`. Call before `start_clocks()` so t=0 events are captured.
     */
    watch_net(net_id: number): void;
}

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_wasmcircuitsim_free: (a: number, b: number) => void;
    readonly wasmcircuitsim_add_clock: (a: number, b: number, c: bigint, d: number, e: number) => void;
    readonly wasmcircuitsim_add_dff: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number) => void;
    readonly wasmcircuitsim_add_dlatch: (a: number, b: number, c: bigint, d: number, e: number, f: number) => void;
    readonly wasmcircuitsim_add_gate: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number, h: number) => void;
    readonly wasmcircuitsim_add_jkff: (a: number, b: number, c: number, d: bigint, e: number, f: number, g: number, h: number, i: number) => void;
    readonly wasmcircuitsim_add_matrix: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number];
    readonly wasmcircuitsim_add_memory: (a: number, b: number, c: number, d: number, e: bigint, f: number, g: number, h: number, i: number, j: number, k: number, l: number, m: number, n: number, o: number) => [number, number];
    readonly wasmcircuitsim_drain_trace: (a: number) => [number, number];
    readonly wasmcircuitsim_drive_input: (a: number, b: bigint, c: number, d: number, e: number) => void;
    readonly wasmcircuitsim_matrix_pixels_ptr: (a: number, b: number) => number;
    readonly wasmcircuitsim_net_count: (a: number) => number;
    readonly wasmcircuitsim_net_states_ptr: (a: number) => number;
    readonly wasmcircuitsim_new: (a: number) => number;
    readonly wasmcircuitsim_next_event_time: (a: number) => [number, bigint];
    readonly wasmcircuitsim_now: (a: number) => bigint;
    readonly wasmcircuitsim_run_until: (a: number, b: bigint, c: number) => number;
    readonly wasmcircuitsim_start_clocks: (a: number) => void;
    readonly wasmcircuitsim_step: (a: number, b: number) => number;
    readonly wasmcircuitsim_step_to_next_event: (a: number, b: number) => number;
    readonly wasmcircuitsim_watch_net: (a: number, b: number) => void;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
