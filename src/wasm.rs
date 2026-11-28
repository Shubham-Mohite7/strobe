use wasm_bindgen::prelude::*;

use crate::{CircuitSim, ClockEdge, Logic, Primitive, PrimitiveKind};

#[wasm_bindgen]
pub struct WasmCircuitSim {
    sim: CircuitSim,
    /// Mirrors `sim.nets[i].state as u8` for fast JS `Uint8Array` reads.
    state_view: Vec<u8>,
}

fn u8_to_logic(v: u8) -> Logic {
    match v {
        0 => Logic::Zero,
        1 => Logic::One,
        2 => Logic::X,
        _ => Logic::Z,
    }
}

#[wasm_bindgen]
impl WasmCircuitSim {
    #[wasm_bindgen(constructor)]
    pub fn new(num_nets: usize) -> Self {
        let sim = CircuitSim::new(num_nets, Vec::new());
        let state_view = vec![Logic::Z as u8; num_nets];
        Self { sim, state_view }
    }

    pub fn add_gate(
        &mut self,
        id: u32,
        kind_code: u8,
        delay: u64,
        inputs: &[u32],
        outputs: &[u32],
    ) {
        let kind = match kind_code {
            0 => PrimitiveKind::Not,
            1 => PrimitiveKind::And,
            2 => PrimitiveKind::Or,
            3 => PrimitiveKind::Xor,
            4 => PrimitiveKind::Nand,
            5 => PrimitiveKind::Nor,
            6 => PrimitiveKind::Xnor,
            7 => PrimitiveKind::TriBuf,
            _ => PrimitiveKind::And,
        };
        let prim = Primitive::new_gate(id, kind, delay, inputs.to_vec(), outputs.to_vec());
        self.sim.primitives.push(prim);
        self.rebuild_subscribers();
    }

    pub fn add_clock(&mut self, id: u32, half_period: u64, initial_val: u8, clk_net: u32) {
        let prim = Primitive::new_clock(id, half_period, u8_to_logic(initial_val), clk_net);
        self.sim.primitives.push(prim);
        self.rebuild_subscribers();
    }

    pub fn add_dff(
        &mut self,
        id: u32,
        rising_edge: bool,
        delay: u64,
        d_net: u32,
        clk_net: u32,
        q_net: u32,
    ) {
        let edge = if rising_edge {
            ClockEdge::Rising
        } else {
            ClockEdge::Falling
        };
        let prim = Primitive::new_dff(id, edge, delay, d_net, clk_net, None, q_net);
        self.sim.primitives.push(prim);
        self.rebuild_subscribers();
    }

    pub fn add_dlatch(&mut self, id: u32, delay: u64, d: u32, en: u32, q: u32) 
    {
        let prim = Primitive::new_dlatch(id, delay, d, en, q);
        self.sim.primitives.push(prim);
        self.rebuild_subscribers();
    }

    pub fn add_jkff(
        &mut self,
        id: u32,
        rising_edge: bool,
        delay: u64,
        j_net: u32,
        k_net: u32,
        clk_net: u32,
        q_net: u32,
        q_bar_net: u32,
    ) {
        let edge = if rising_edge {
            ClockEdge::Rising
        } else {
            ClockEdge::Falling
        };
        let jkff = Primitive::new_jkff(id, edge, delay, j_net, k_net, clk_net, q_net, q_bar_net);
        self.sim.primitives.push(jkff);
        self.rebuild_subscribers();
    }

    pub fn add_memory(
        &mut self,
        id: u32,
        address_width: u8,
        word_width: u8,
        delay: u64,
        address_nets: &[u32],
        data_in_nets: &[u32],
        write_enable_net: u32,
        clock_net: u32,
        data_out_nets: &[u32],
        initial_words: &[u64],
    ) -> Result<(), JsValue> {
        if !(1..=12).contains(&address_width)
            || !(1..=16).contains(&word_width)
            || address_nets.len() != address_width as usize
            || data_in_nets.len() != word_width as usize
            || data_out_nets.len() != word_width as usize
        {
            return Err(JsValue::from_str("Invalid RAM dimensions or pin counts"));
        }
        let depth = 1usize << address_width;
        if initial_words.len() > depth {
            return Err(JsValue::from_str("RAM initializer exceeds its depth"));
        }
        let all_nets = address_nets
            .iter()
            .chain(data_in_nets)
            .chain(data_out_nets)
            .copied()
            .chain([write_enable_net, clock_net]);
        if all_nets
            .into_iter()
            .any(|net| net as usize >= self.sim.nets.len())
        {
            return Err(JsValue::from_str("RAM pin references an invalid net"));
        }

        self.sim.primitives.push(Primitive::new_memory(
            id,
            address_width,
            word_width,
            delay,
            address_nets,
            data_in_nets,
            write_enable_net,
            clock_net,
            data_out_nets,
            initial_words,
        ));
        self.rebuild_subscribers();
        Ok(())
    }

    pub fn start_clocks(&mut self) {
        self.sim.start_clocks();
        self.sync_state_view();
    }

    pub fn drive_input(&mut self, delay: u64, driver_id: u32, net_id: u32, state_val: u8) {
        self.sim
            .schedule_drive(delay, driver_id, net_id, u8_to_logic(state_val));
    }

    pub fn step(&mut self, max_events: usize) -> usize {
        let (processed, _hit_budget) = self.sim.step(max_events);
        self.sync_state_view();
        processed
    }

    pub fn run_until(&mut self, target_time: u64, max_events: usize) -> usize {
        let (processed, _hit_budget) = self.sim.run_until(target_time, max_events);
        self.sync_state_view();
        processed
    }

    pub fn now(&self) -> u64 {
        self.sim.now
    }

    pub fn net_count(&self) -> usize {
        self.state_view.len()
    }

    pub fn net_states_ptr(&self) -> *const u8 {
        self.state_view.as_ptr()
    }

    fn sync_state_view(&mut self) {
        for (i, net) in self.sim.nets.iter().enumerate() {
            if let Some(slot) = self.state_view.get_mut(i) {
                *slot = net.state as u8;
            }
        }
    }

    fn rebuild_subscribers(&mut self) {
        for net in &mut self.sim.nets {
            net.subscribers.clear();
        }
        for prim in &self.sim.primitives {
            for &in_net in &prim.inputs {
                if let Some(net) = self.sim.nets.get_mut(in_net as usize) {
                    if !net.subscribers.contains(&prim.id) {
                        net.subscribers.push(prim.id);
                    }
                }
            }
        }
    }

    /// Start recording transitions on `net_id`. Call before `start_clocks()` so t=0 events are captured.
    pub fn watch_net(&mut self, net_id: u32) {
        self.sim.watch_net(net_id);
    }
    
    /// Returns and clears recorded transitions, packed as `time << 16 | net << 2 | state`.
    /// wasm-bindgen exposes this to JS as a BigUint64Array.
    pub fn drain_trace(&mut self) -> Vec<u64> {
        self.sim.drain_trace()
    }

    pub fn next_event_time(&self) -> Option<u64> {
        self.sim.queue.peek().map(|std::cmp::Reverse(ev)| ev.time)
    }

    /// Advances time to the next scheduled event(s) and processes up to `max_events`.
    pub fn step_to_next_event(&mut self, max_events: usize) -> usize {
        let Some(std::cmp::Reverse(next_ev)) = self.sim.queue.peek() else {
            return 0;
        };
        let target = next_ev.time;
        let (processed, _hit_budget) = self.sim.run_until(target, max_events);
        self.sync_state_view();
        processed
    }

    pub fn add_matrix(
        &mut self,
        id: u32,
        address_bits: u8,
        row_nets: &[u32],
        col_nets: &[u32],
        data_net: u32,
        plot_net: u32,
        fill_net: u32,
        clock_net: u32,
    ) -> Result<(), JsValue> {
        if !(1..=4).contains(&address_bits)
            || row_nets.len() != address_bits as usize
            || col_nets.len() != address_bits as usize
        {
            return Err(JsValue::from_str("Invalid matrix dimensions or pin counts"));
        }
        let all = row_nets.iter().chain(col_nets).copied()
            .chain([data_net, plot_net, fill_net, clock_net]);
        if all.into_iter().any(|n| n as usize >= self.sim.nets.len()) {
            return Err(JsValue::from_str("Matrix pin references an invalid net"));
        }
        self.sim.primitives.push(Primitive::new_matrix(
            id, address_bits, row_nets, col_nets, data_net, plot_net, fill_net, clock_net,
        ));
        self.rebuild_subscribers();
        Ok(())
    }
    
    /// Pointer to a matrix's pixel bytes (row-major, 0/1), or null if `id` isn't a matrix.
    pub fn matrix_pixels_ptr(&self, id: u32) -> *const u8 {
        self.sim
            .primitives
            .get(id as usize)
            .filter(|p| matches!(p.kind, PrimitiveKind::Matrix { .. }))
            .map_or(std::ptr::null(), |p| p.matrix_pixels.as_ptr())
    }
}