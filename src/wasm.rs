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
}