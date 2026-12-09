/* @ts-self-types="./strobe.d.ts" */

export class WasmCircuitSim {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmCircuitSimFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmcircuitsim_free(ptr, 0);
    }
    /**
     * @param {number} id
     * @param {bigint} half_period
     * @param {number} initial_val
     * @param {number} clk_net
     */
    add_clock(id, half_period, initial_val, clk_net) {
        wasm.wasmcircuitsim_add_clock(this.__wbg_ptr, id, half_period, initial_val, clk_net);
    }
    /**
     * @param {number} id
     * @param {boolean} rising_edge
     * @param {bigint} delay
     * @param {number} d_net
     * @param {number} clk_net
     * @param {number} q_net
     */
    add_dff(id, rising_edge, delay, d_net, clk_net, q_net) {
        wasm.wasmcircuitsim_add_dff(this.__wbg_ptr, id, rising_edge, delay, d_net, clk_net, q_net);
    }
    /**
     * @param {number} id
     * @param {bigint} delay
     * @param {number} d
     * @param {number} en
     * @param {number} q
     */
    add_dlatch(id, delay, d, en, q) {
        wasm.wasmcircuitsim_add_dlatch(this.__wbg_ptr, id, delay, d, en, q);
    }
    /**
     * @param {number} id
     * @param {number} kind_code
     * @param {bigint} delay
     * @param {Uint32Array | number[]} inputs
     * @param {Uint32Array | number[]} outputs
     */
    add_gate(id, kind_code, delay, inputs, outputs) {
        const val3 = +id;
        const val4 = +kind_code;
        const val5 = BigInt.asIntN(64, delay);
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray32ToWasm0(inputs, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray32ToWasm0(outputs, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        wasm.wasmcircuitsim_add_gate(this.__wbg_ptr, val3, val4, val5, ptr0, len0, ptr1, len1);
    }
    /**
     * @param {number} id
     * @param {boolean} rising_edge
     * @param {bigint} delay
     * @param {number} j_net
     * @param {number} k_net
     * @param {number} clk_net
     * @param {number} q_net
     * @param {number} q_bar_net
     */
    add_jkff(id, rising_edge, delay, j_net, k_net, clk_net, q_net, q_bar_net) {
        wasm.wasmcircuitsim_add_jkff(this.__wbg_ptr, id, rising_edge, delay, j_net, k_net, clk_net, q_net, q_bar_net);
    }
    /**
     * @param {number} id
     * @param {number} address_bits
     * @param {Uint32Array | number[]} row_nets
     * @param {Uint32Array | number[]} col_nets
     * @param {number} data_net
     * @param {number} plot_net
     * @param {number} fill_net
     * @param {number} clock_net
     */
    add_matrix(id, address_bits, row_nets, col_nets, data_net, plot_net, fill_net, clock_net) {
        const val3 = +id;
        const val4 = +address_bits;
        const val5 = +data_net;
        const val6 = +plot_net;
        const val7 = +fill_net;
        const val8 = +clock_net;
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passArray32ToWasm0(row_nets, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray32ToWasm0(col_nets, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        const ret = wasm.wasmcircuitsim_add_matrix(this.__wbg_ptr, val3, val4, ptr0, len0, ptr1, len1, val5, val6, val7, val8);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {number} id
     * @param {number} address_width
     * @param {number} word_width
     * @param {bigint} delay
     * @param {Uint32Array | number[]} address_nets
     * @param {Uint32Array | number[]} data_in_nets
     * @param {number} write_enable_net
     * @param {number} clock_net
     * @param {Uint32Array | number[]} data_out_nets
     * @param {BigUint64Array | bigint[]} initial_words
     */
    add_memory(id, address_width, word_width, delay, address_nets, data_in_nets, write_enable_net, clock_net, data_out_nets, initial_words) {
        const val5 = +id;
        const val6 = +address_width;
        const val7 = +word_width;
        const val8 = BigInt.asIntN(64, delay);
        const val9 = +write_enable_net;
        const val10 = +clock_net;
        let ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3;
        try {
            ptr0 = passArray32ToWasm0(address_nets, wasm.__wbindgen_malloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passArray32ToWasm0(data_in_nets, wasm.__wbindgen_malloc);
            len1 = WASM_VECTOR_LEN;
            ptr2 = passArray32ToWasm0(data_out_nets, wasm.__wbindgen_malloc);
            len2 = WASM_VECTOR_LEN;
            ptr3 = passArray64ToWasm0(initial_words, wasm.__wbindgen_malloc);
            len3 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr3) { wasm.__wbindgen_free(ptr3, len3 * 8, 8); }
            if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 4, 4); }
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
            throw e;
        }
        const ret = wasm.wasmcircuitsim_add_memory(this.__wbg_ptr, val5, val6, val7, val8, ptr0, len0, ptr1, len1, val9, val10, ptr2, len2, ptr3, len3);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Returns and clears recorded transitions, packed as `time << 16 | net << 2 | state`.
     * wasm-bindgen exposes this to JS as a BigUint64Array.
     * @returns {BigUint64Array}
     */
    drain_trace() {
        const ret = wasm.wasmcircuitsim_drain_trace(this.__wbg_ptr);
        var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
    /**
     * @param {bigint} delay
     * @param {number} driver_id
     * @param {number} net_id
     * @param {number} state_val
     */
    drive_input(delay, driver_id, net_id, state_val) {
        wasm.wasmcircuitsim_drive_input(this.__wbg_ptr, delay, driver_id, net_id, state_val);
    }
    /**
     * Pointer to a matrix's pixel bytes (row-major, 0/1), or null if `id` isn't a matrix.
     * @param {number} id
     * @returns {number}
     */
    matrix_pixels_ptr(id) {
        const ret = wasm.wasmcircuitsim_matrix_pixels_ptr(this.__wbg_ptr, id);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    net_count() {
        const ret = wasm.wasmcircuitsim_net_count(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    net_states_ptr() {
        const ret = wasm.wasmcircuitsim_net_states_ptr(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} num_nets
     */
    constructor(num_nets) {
        const ret = wasm.wasmcircuitsim_new(num_nets);
        this.__wbg_ptr = ret;
        WasmCircuitSimFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {bigint | undefined}
     */
    next_event_time() {
        const ret = wasm.wasmcircuitsim_next_event_time(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * @returns {bigint}
     */
    now() {
        const ret = wasm.wasmcircuitsim_now(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * @param {bigint} target_time
     * @param {number} max_events
     * @returns {number}
     */
    run_until(target_time, max_events) {
        const ret = wasm.wasmcircuitsim_run_until(this.__wbg_ptr, target_time, max_events);
        return ret >>> 0;
    }
    start_clocks() {
        wasm.wasmcircuitsim_start_clocks(this.__wbg_ptr);
    }
    /**
     * @param {number} max_events
     * @returns {number}
     */
    step(max_events) {
        const ret = wasm.wasmcircuitsim_step(this.__wbg_ptr, max_events);
        return ret >>> 0;
    }
    /**
     * Advances time to the next scheduled event(s) and processes up to `max_events`.
     * @param {number} max_events
     * @returns {number}
     */
    step_to_next_event(max_events) {
        const ret = wasm.wasmcircuitsim_step_to_next_event(this.__wbg_ptr, max_events);
        return ret >>> 0;
    }
    /**
     * Start recording transitions on `net_id`. Call before `start_clocks()` so t=0 events are captured.
     * @param {number} net_id
     */
    watch_net(net_id) {
        wasm.wasmcircuitsim_watch_net(this.__wbg_ptr, net_id);
    }
}
if (Symbol.dispose) WasmCircuitSim.prototype[Symbol.dispose] = WasmCircuitSim.prototype.free;
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./strobe_bg.js": import0,
    };
}

const WasmCircuitSimFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmcircuitsim_free(ptr, 1));

function getArrayU64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getBigUint64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

let cachedBigUint64ArrayMemory0 = null;
function getBigUint64ArrayMemory0() {
    if (cachedBigUint64ArrayMemory0 === null || cachedBigUint64ArrayMemory0.byteLength === 0) {
        cachedBigUint64ArrayMemory0 = new BigUint64Array(wasm.memory.buffer);
    }
    return cachedBigUint64ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function passArray32ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 4, 4) >>> 0;
    getUint32ArrayMemory0().set(arg, ptr / 4);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArray64ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 8, 8) >>> 0;
    getBigUint64ArrayMemory0().set(arg, ptr / 8);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedBigUint64ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('strobe_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
