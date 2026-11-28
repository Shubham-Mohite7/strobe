use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};

#[cfg(target_arch = "wasm32")]
pub mod wasm;

// ============================================================================
// 1. 4-State Logic & Gate Truth Tables
// ============================================================================

#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash)]
#[repr(u8)]
pub enum Logic {
    Zero = 0,
    One = 1,
    X = 2, // Unknown / bus contention
    Z = 3, // High impedance (floating)
}

impl Logic {
    /// Normalizes Z to X when a signal enters a standard logic gate.
    #[inline]
    pub fn resolve_input(self) -> Logic {
        match self {
            Logic::Z => Logic::X,
            other => other,
        }
    }

    pub fn not(self) -> Logic {
        match self.resolve_input() {
            Logic::Zero => Logic::One,
            Logic::One => Logic::Zero,
            _ => Logic::X,
        }
    }

    pub fn and(self, other: Logic) -> Logic {
        match (self.resolve_input(), other.resolve_input()) {
            (Logic::Zero, _) | (_, Logic::Zero) => Logic::Zero,
            (Logic::One, Logic::One) => Logic::One,
            _ => Logic::X,
        }
    }

    pub fn or(self, other: Logic) -> Logic {
        match (self.resolve_input(), other.resolve_input()) {
            (Logic::One, _) | (_, Logic::One) => Logic::One,
            (Logic::Zero, Logic::Zero) => Logic::Zero,
            _ => Logic::X,
        }
    }

    pub fn xor(self, other: Logic) -> Logic {
        match (self.resolve_input(), other.resolve_input()) {
            (Logic::Zero, Logic::Zero) | (Logic::One, Logic::One) => Logic::Zero,
            (Logic::Zero, Logic::One) | (Logic::One, Logic::Zero) => Logic::One,
            _ => Logic::X,
        }
    }

    #[inline]
    pub fn nand(self, other: Logic) -> Logic {
        self.and(other).not()
    }

    #[inline]
    pub fn nor(self, other: Logic) -> Logic {
        self.or(other).not()
    }

    #[inline]
    pub fn xnor(self, other: Logic) -> Logic {
        self.xor(other).not()
    }

    /// Active-high tri-state buffer: outputs `data` when `oe == One`, `Z` when `oe == Zero`.
    pub fn tri_buf(data: Logic, oe: Logic) -> Logic {
        match oe {
            Logic::One => data.resolve_input(),
            Logic::Zero => Logic::Z,
            Logic::X | Logic::Z => Logic::X,
        }
    }
}

// ============================================================================
// 2. Multi-Driver Net Resolution
// ============================================================================

#[derive(Clone, Debug)]
pub struct Net {
    pub state: Logic,
    pub drivers: Vec<(u32, Logic)>,
    pub subscribers: Vec<u32>,
}

impl Default for Net {
    fn default() -> Self {
        Self::new()
    }
}

impl Net {
    pub fn new() -> Self {
        Self {
            state: Logic::Z,
            drivers: Vec::new(),
            subscribers: Vec::new(),
        }
    }

    pub fn compute_state(&self) -> Logic {
        let mut saw_zero = false;
        let mut saw_one = false;
        let mut saw_x = false;

        for &(_, val) in &self.drivers {
            match val {
                Logic::Z => {}
                Logic::Zero => saw_zero = true,
                Logic::One => saw_one = true,
                Logic::X => saw_x = true,
            }
        }

        if saw_x || (saw_zero && saw_one) {
            Logic::X
        } else if saw_one {
            Logic::One
        } else if saw_zero {
            Logic::Zero
        } else {
            Logic::Z
        }
    }

    /// Updates `driver_id`'s driven value; returns `Some(new_state)` if net state changed.
    pub fn set_driver(&mut self, driver_id: u32, val: Logic) -> Option<Logic> {
        if let Some(entry) = self.drivers.iter_mut().find(|(id, _)| *id == driver_id) {
            entry.1 = val;
        } else {
            self.drivers.push((driver_id, val));
        }

        let next = self.compute_state();
        if next != self.state {
            self.state = next;
            Some(next)
        } else {
            None
        }
    }
}

// ============================================================================
// 3. Primitives, Clock Edges & Discrete-Event Queue
// ============================================================================

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum ClockEdge {
    Rising,
    Falling,
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum PrimitiveKind {
    Not,
    And,
    Or,
    Xor,
    Nand,
    Nor,
    Xnor,
    /// `inputs[0]` = data, `inputs[1]` = output enable (active high)
    TriBuf,
    /// `inputs[0]` = D, `inputs[1]` = CLK, `inputs[2]` (optional) = async clear (active high)
    Dff {
        edge: ClockEdge,
        q_state: Logic,
        prev_clk: Logic,
    },
    /// Edge-triggered JK flip-flop with Q and complementary Q outputs.
    Jkff {
        edge: ClockEdge,
        q_state: Logic,
        prev_clk: Logic,
    },
    /// Level-sensitive latch. `inputs[0]` = D, `inputs[1]` = EN (active high).
    DLatch { q_state: Logic },
    /// Word-addressed RAM with combinational reads and rising-edge writes.
    Memory {
        address_width: u8,
        word_width: u8,
    },
    /// Self-toggling clock generator
    Clock {
        half_period: u64,
        current_val: Logic,
        enabled: bool,
    },
    /// Pixel matrix: inputs = rows, cols, D, PLOT, FILL, CLK. Writes on rising CLK.
    Matrix {
        address_bits: u8,
    },
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub struct ScheduleRequest {
    pub delay: u64,
    pub net_id: u32,
    pub val: Logic,
}

#[derive(Clone, Debug)]
pub struct Primitive {
    pub id: u32,
    pub delay: u64,
    pub inputs: Vec<u32>,
    pub outputs: Vec<u32>,
    pub kind: PrimitiveKind,
    memory_words: Vec<u64>,
    memory_prev_clk: Logic,
    matrix_pixels: Vec<u8>,
}

impl Primitive {
    pub fn new_gate(id: u32, kind: PrimitiveKind, delay: u64, inputs: Vec<u32>, outputs: Vec<u32>) -> Self {
        Self {
            id,
            delay,
            inputs,
            outputs,
            kind,
            memory_words: Vec::new(),
            memory_prev_clk: Logic::Zero,
            matrix_pixels: Vec::new(),
        }
    }

    pub fn new_dff(
        id: u32,
        edge: ClockEdge,
        delay: u64,
        d_net: u32,
        clk_net: u32,
        rst_net: Option<u32>,
        q_net: u32,
    ) -> Self {
        let mut inputs = vec![d_net, clk_net];
        if let Some(r) = rst_net {
            inputs.push(r);
        }
        Self {
            id,
            delay,
            inputs,
            outputs: vec![q_net],
            kind: PrimitiveKind::Dff {
                edge,
                q_state: Logic::Zero,
                prev_clk: Logic::Zero,
            },
            memory_words: Vec::new(),
            memory_prev_clk: Logic::Zero,
            matrix_pixels: Vec::new(),
        }
    }

    pub fn new_dlatch(id: u32, delay: u64, d_net: u32, en_net: u32, q_net: u32) -> Self {
        Self {
            id,
            delay,
            inputs: vec![d_net, en_net],
            outputs: vec![q_net],
            kind: PrimitiveKind::DLatch { q_state: Logic::Zero },
            memory_words: Vec::new(),
            memory_prev_clk: Logic::Zero,
            matrix_pixels: Vec::new(),
        }
    }

    pub fn new_jkff(
        id: u32,
        edge: ClockEdge,
        delay: u64,
        j_net: u32,
        k_net: u32,
        clk_net: u32,
        q_net: u32,
        q_bar_net: u32,
    ) -> Self {
        Self {
            id,
            delay,
            inputs: vec![j_net, k_net, clk_net],
            outputs: vec![q_net, q_bar_net],
            kind: PrimitiveKind::Jkff {
                edge,
                q_state: Logic::Zero,
                prev_clk: Logic::Zero,
            },
            memory_words: Vec::new(),
            memory_prev_clk: Logic::Zero,
            matrix_pixels: Vec::new(),
        }
    }

    pub fn new_memory(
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
    ) -> Self {
        let depth = 1usize << address_width;
        let mut words = vec![0; depth];
        let initialized = initial_words.len().min(depth);
        words[..initialized].copy_from_slice(&initial_words[..initialized]);
        let mut inputs = Vec::with_capacity(address_nets.len() + data_in_nets.len() + 2);
        inputs.extend_from_slice(address_nets);
        inputs.extend_from_slice(data_in_nets);
        inputs.push(write_enable_net);
        inputs.push(clock_net);
        Self {
            id,
            delay,
            inputs,
            outputs: data_out_nets.to_vec(),
            kind: PrimitiveKind::Memory {
                address_width,
                word_width,
            },
            memory_words: words,
            memory_prev_clk: Logic::Zero,
            matrix_pixels: Vec::new(),
        }
    }

    pub fn new_matrix(
        id: u32,
        address_bits: u8,
        row_nets: &[u32],
        col_nets: &[u32],
        data_net: u32,
        plot_net: u32,
        fill_net: u32,
        clock_net: u32,
    ) -> Self {
        let size = 1usize << address_bits;
        let mut inputs = Vec::with_capacity(row_nets.len() + col_nets.len() + 4);
        inputs.extend_from_slice(row_nets);
        inputs.extend_from_slice(col_nets);
        inputs.extend_from_slice(&[data_net, plot_net, fill_net, clock_net]);
        Self {
            id,
            delay: 0,
            inputs,
            outputs: Vec::new(),
            kind: PrimitiveKind::Matrix { address_bits },
            memory_words: Vec::new(),
            memory_prev_clk: Logic::Zero,
            matrix_pixels: vec![0; size * size],
        }
    }

    pub fn new_clock(id: u32, half_period: u64, initial_val: Logic, clk_net: u32) -> Self {
        Self {
            id,
            delay: 0,
            inputs: Vec::new(),
            outputs: vec![clk_net],
            kind: PrimitiveKind::Clock {
                half_period,
                current_val: initial_val,
                enabled: true,
            },
            memory_words: Vec::new(),
            memory_prev_clk: Logic::Zero,
            matrix_pixels: Vec::new(),
        }
    }

    pub fn evaluate_inputs(&mut self, input_states: &[Logic], out: &mut Vec<ScheduleRequest>) {
        let mut memory_output = None;
        match &mut self.kind {
            PrimitiveKind::Not => {
                self.push_primary_output(input_states[0].not(), out);
            }
            PrimitiveKind::And => {
                self.push_primary_output(fold_inputs(input_states, Logic::and), out);
            }
            PrimitiveKind::Or => {
                self.push_primary_output(fold_inputs(input_states, Logic::or), out);
            }
            PrimitiveKind::Xor => {
                self.push_primary_output(fold_inputs(input_states, Logic::xor), out);
            }
            PrimitiveKind::Nand => {
                self.push_primary_output(fold_inputs(input_states, Logic::and).not(), out);
            }
            PrimitiveKind::Nor => {
                self.push_primary_output(fold_inputs(input_states, Logic::or).not(), out);
            }
            PrimitiveKind::Xnor => {
                self.push_primary_output(fold_inputs(input_states, Logic::xor).not(), out);
            }
            PrimitiveKind::TriBuf => {
                self.push_primary_output(Logic::tri_buf(input_states[0], input_states[1]), out);
            }
            PrimitiveKind::Dff {
                edge,
                q_state,
                prev_clk,
            } => {
                let d = input_states[0];
                let clk = input_states[1];
                let rst = input_states.get(2).copied().unwrap_or(Logic::Zero);

                if rst == Logic::One {
                    *prev_clk = clk;
                    if *q_state != Logic::Zero {
                        *q_state = Logic::Zero;
                        self.push_primary_output(Logic::Zero, out);
                    }
                    return;
                }

                let triggered = match edge {
                    ClockEdge::Rising => *prev_clk == Logic::Zero && clk == Logic::One,
                    ClockEdge::Falling => *prev_clk == Logic::One && clk == Logic::Zero,
                };

                *prev_clk = clk;

                if triggered {
                    let sampled = d.resolve_input();
                    *q_state = sampled;
                    self.push_primary_output(sampled, out);
                }
            }
            PrimitiveKind::DLatch { q_state } => {
                let d = input_states[0];
                let en = input_states[1];
                match en {
                    Logic::One => {
                        let sampled = d.resolve_input();
                        *q_state = sampled;
                        self.push_primary_output(sampled, out);
                    }
                    Logic::Zero => {} // hold: the existing driver value on Q persists
                    Logic::X | Logic::Z => {
                        *q_state = Logic::X;
                        self.push_primary_output(Logic::X, out);
                    }
                }
            }
            PrimitiveKind::Jkff {
                edge,
                q_state,
                prev_clk,
            } => {
                let j = input_states[0];
                let k = input_states[1];
                let clk = input_states[2];
                let triggered = match edge {
                    ClockEdge::Rising => *prev_clk == Logic::Zero && clk == Logic::One,
                    ClockEdge::Falling => *prev_clk == Logic::One && clk == Logic::Zero,
                };
                *prev_clk = clk;

                if triggered {
                    let sampled = j.and(q_state.not()).or(k.not().and(*q_state));
                    *q_state = sampled;
                    self.push_jk_outputs(sampled, out);
                }
            }
            PrimitiveKind::Memory {
                address_width,
                word_width,
            } => {
                let address_width = *address_width as usize;
                let word_width = *word_width as usize;
                let address = input_states[..address_width].iter().enumerate().try_fold(
                    0usize,
                    |value, (bit, state)| match state {
                        Logic::Zero => Some(value),
                        Logic::One => Some(value | (1usize << bit)),
                        Logic::X | Logic::Z => None,
                    },
                );
                let data_start = address_width;
                let write_enable = input_states[data_start + word_width];
                let clock = input_states[data_start + word_width + 1];
                let rising_edge = self.memory_prev_clk == Logic::Zero && clock == Logic::One;
                self.memory_prev_clk = clock;

                if rising_edge && write_enable == Logic::One {
                    if let Some(address) = address {
                        let data = input_states[data_start..data_start + word_width]
                            .iter()
                            .enumerate()
                            .try_fold(0u64, |value, (bit, state)| match state {
                                Logic::Zero => Some(value),
                                Logic::One => Some(value | (1u64 << bit)),
                                Logic::X | Logic::Z => None,
                            });
                        if let Some(data) = data {
                            self.memory_words[address] = data;
                        }
                    }
                }

                memory_output = Some(match address {
                    Some(address) => (0..word_width)
                        .map(|bit| {
                            if self.memory_words[address] & (1u64 << bit) == 0 {
                                Logic::Zero
                            } else {
                                Logic::One
                            }
                        })
                        .collect(),
                    None => vec![Logic::X; word_width],
                });
            }
            PrimitiveKind::Clock { .. } => {}
            PrimitiveKind::Matrix { address_bits } => {
                let bits = *address_bits as usize;
                let size = 1usize << bits;
                let row = decode_bits(&input_states[..bits]);
                let col = decode_bits(&input_states[bits..2 * bits]);
                let data = input_states[2 * bits];
                let plot = input_states[2 * bits + 1];
                let fill = input_states[2 * bits + 2];
                let clock = input_states[2 * bits + 3];

                let rising = self.memory_prev_clk == Logic::Zero && clock == Logic::One;
                self.memory_prev_clk = clock;

                if rising {
                    let value = match data {
                        Logic::Zero => Some(0u8),
                        Logic::One => Some(1u8),
                        _ => None,
                    };
                    if let Some(value) = value {
                        if fill == Logic::One {
                            self.matrix_pixels.fill(value); // FILL beats PLOT
                        } else if plot == Logic::One {
                            if let (Some(r), Some(c)) = (row, col) {
                                self.matrix_pixels[r * size + c] = value;
                            }
                        }
                    }
                }
            }
        }
        if let Some(values) = memory_output {
            for (&net_id, val) in self.outputs.iter().zip(values) {
                out.push(ScheduleRequest {
                    delay: self.delay,
                    net_id,
                    val,
                });
            }
        }
    }

    #[inline]
    fn push_primary_output(&self, val: Logic, out: &mut Vec<ScheduleRequest>) {
        if let Some(&out_net) = self.outputs.first() {
            out.push(ScheduleRequest {
                delay: self.delay,
                net_id: out_net,
                val,
            });
        }
    }

    #[inline]
    fn push_jk_outputs(&self, q: Logic, out: &mut Vec<ScheduleRequest>) {
        for (&net_id, val) in self.outputs.iter().zip([q, q.not()]) {
            out.push(ScheduleRequest {
                delay: self.delay,
                net_id,
                val,
            });
        }
    }
}

fn fold_inputs(input_states: &[Logic], operation: fn(Logic, Logic) -> Logic) -> Logic {
    let Some((&first, rest)) = input_states.split_first() else {
        return Logic::X;
    };
    rest.iter().copied().fold(first, operation)
}

fn decode_bits(states: &[Logic]) -> Option<usize> {
    states.iter().enumerate().try_fold(0usize, |value, (bit, state)| match state {
        Logic::Zero => Some(value),
        Logic::One => Some(value | (1usize << bit)),
        Logic::X | Logic::Z => None,
    })
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum EventPayload {
    DriveNet {
        driver_id: u32,
        net_id: u32,
        val: Logic,
        generation: u64,
    },
    ClockTick {
        clock_id: u32,
    },
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
struct Event {
    time: u64,
    seq: u64,
    payload: EventPayload,
}

impl Ord for Event {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.time, self.seq).cmp(&(other.time, other.seq))
    }
}

impl PartialOrd for Event {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

pub struct CircuitSim {
    pub now: u64,
    next_seq: u64,
    queue: BinaryHeap<Reverse<Event>>,
    latest_gen: HashMap<(u32, u32), u64>,
    pub nets: Vec<Net>,
    pub primitives: Vec<Primitive>,
    input_scratch: Vec<Logic>,
    req_scratch: Vec<ScheduleRequest>,
    watched: Vec<bool>,
    trace: Vec<u64>,
}

impl CircuitSim {
    pub fn new(num_nets: usize, primitives: Vec<Primitive>) -> Self {
        let mut nets = vec![Net::new(); num_nets];
        for prim in &primitives {
            for &in_net in &prim.inputs {
                if let Some(net) = nets.get_mut(in_net as usize) {
                    if !net.subscribers.contains(&prim.id) {
                        net.subscribers.push(prim.id);
                    }
                }
            }
        }

        Self {
            now: 0,
            next_seq: 0,
            queue: BinaryHeap::new(),
            latest_gen: HashMap::new(),
            nets,
            primitives,
            input_scratch: Vec::with_capacity(16),
            req_scratch: Vec::with_capacity(16),
            watched: vec![false; num_nets], 
            trace: Vec::new(),
        }
    }

    /// Advances simulation time up to `target_time` (or until `max_events` is hit).
    pub fn run_until(&mut self, target_time: u64, max_events: usize) -> (usize, bool) {
        let mut processed = 0;

        while processed < max_events {
            // Drop superseded events so the time check sees a live one.
            while let Some(&Reverse(ev)) = self.queue.peek() {
                let stale = matches!(
                    ev.payload,
                    EventPayload::DriveNet { driver_id, net_id, generation, .. }
                        if self.latest_gen.get(&(driver_id, net_id)).copied().unwrap_or(0) != generation
                );
                if stale { self.queue.pop(); } else { break; }
            }

            let Some(Reverse(next_ev)) = self.queue.peek() else {
                self.now = target_time;
                break;
            };

            if next_ev.time > target_time {
                self.now = target_time;
                break;
            }

            let (n, _) = self.step(1);
            processed += n;
        }

        let hit_budget = processed >= max_events && !self.queue.is_empty();
        (processed, hit_budget)
    }

    pub fn schedule_drive(&mut self, delay: u64, driver_id: u32, net_id: u32, val: Logic) {
        let key = (driver_id, net_id);
        let generation = {
            let g = self.latest_gen.entry(key).or_insert(0);
            *g += 1;
            *g
        };

        let seq = self.next_seq;
        self.next_seq += 1;

        self.queue.push(Reverse(Event {
            time: self.now + delay,
            seq,
            payload: EventPayload::DriveNet {
                driver_id,
                net_id,
                val,
                generation,
            },
        }));
    }

    pub fn schedule_clock_tick(&mut self, delay: u64, clock_id: u32) {
        let seq = self.next_seq;
        self.next_seq += 1;
        self.queue.push(Reverse(Event {
            time: self.now + delay,
            seq,
            payload: EventPayload::ClockTick { clock_id },
        }));
    }

    /// Initializes clocks so each drives its initial level at `t = 0` and toggles every `half_period`.
    pub fn start_clocks(&mut self) {
        let clocks: Vec<(u32, u64, Logic, Option<u32>)> = self
            .primitives
            .iter()
            .filter_map(|p| match &p.kind {
                PrimitiveKind::Clock {
                    half_period,
                    current_val,
                    enabled: true,
                } => Some((p.id, *half_period, *current_val, p.outputs.first().copied())),
                _ => None,
            })
            .collect();

        for (clk_id, half_period, val, out_net) in clocks {
            if let Some(net_id) = out_net {
                self.schedule_drive(0, clk_id, net_id, val);
            }
            self.schedule_clock_tick(half_period, clk_id);
        }

        let dff_outputs: Vec<(u32, u32, Logic)> = self
            .primitives
            .iter()
            .filter_map(|p| match &p.kind {
                PrimitiveKind::Dff { q_state, .. } => p
                    .outputs
                    .first()
                    .copied()
                    .map(|net_id| (p.id, net_id, *q_state)),
                _ => None,
            })
            .collect();

        for (dff_id, q_net, q_state) in dff_outputs {
            self.schedule_drive(0, dff_id, q_net, q_state);
        }

        let latch_outputs: Vec<(u32, u32, Logic)> = self
            .primitives
            .iter()
            .filter_map(|p| match &p.kind {
                PrimitiveKind::DLatch { q_state } => {
                    p.outputs.first().copied().map(|n| (p.id, n, *q_state))
                }
                _ => None,
            })
            .collect();
        for (id, q_net, q_state) in latch_outputs {
            self.schedule_drive(0, id, q_net, q_state);
        }

        let jkff_outputs: Vec<(u32, u32, u32, Logic)> = self
            .primitives
            .iter()
            .filter_map(|p| match &p.kind {
                PrimitiveKind::Jkff { q_state, .. } if p.outputs.len() >= 2 => {
                    Some((p.id, p.outputs[0], p.outputs[1], *q_state))
                }
                _ => None,
            })
            .collect();

        for (jkff_id, q_net, q_bar_net, q_state) in jkff_outputs {
            self.schedule_drive(0, jkff_id, q_net, q_state);
            self.schedule_drive(0, jkff_id, q_bar_net, q_state.not());
        }
    }

    /// Runs up to `max_events`; returns `(events_processed, hit_budget)`.
    pub fn step(&mut self, max_events: usize) -> (usize, bool) {
        let mut processed = 0;

        while processed < max_events {
            let Some(Reverse(ev)) = self.queue.pop() else {
                break;
            };

            match ev.payload {
                EventPayload::ClockTick { clock_id } => {
                    self.now = ev.time;
                    processed += 1;

                    let next_tick = if let Some(prim) = self.primitives.get_mut(clock_id as usize) {
                        if let PrimitiveKind::Clock {
                            half_period,
                            current_val,
                            enabled,
                        } = &mut prim.kind
                        {
                            if *enabled {
                                *current_val = match *current_val {
                                    Logic::One => Logic::Zero,
                                    _ => Logic::One,
                                };
                                let out_net = prim.outputs.first().copied();
                                Some((prim.id, *current_val, out_net, *half_period))
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    };

                    if let Some((id, val, Some(out_net), half_period)) = next_tick {
                        self.schedule_drive(0, id, out_net, val);
                        self.schedule_clock_tick(half_period, id);
                    }
                }
                EventPayload::DriveNet {
                    driver_id,
                    net_id,
                    val,
                    generation,
                } => {
                    let current_gen = self
                        .latest_gen
                        .get(&(driver_id, net_id))
                        .copied()
                        .unwrap_or(0);
                    if generation != current_gen {
                        continue;
                    }

                    self.now = ev.time;
                    processed += 1;

                    let changed = self
                        .nets
                        .get_mut(net_id as usize)
                        .and_then(|n| n.set_driver(driver_id, val));

                    if changed.is_some() {
                        self.propagate_net_change(net_id);
                    }

                    if let Some(new_state) = changed {
                        if self.watched.get(net_id as usize).copied().unwrap_or(false)
                            && self.trace.len() < 1_000_000
                        {
                            self.trace.push((ev.time << 16) | ((net_id as u64) << 2) | new_state as u64);
                        }
                        self.propagate_net_change(net_id);
                    }
                }
            }
        }

        let hit_budget = processed >= max_events && !self.queue.is_empty();
        (processed, hit_budget)
    }

    fn propagate_net_change(&mut self, changed_net_id: u32) {
        let subscribers = match self.nets.get(changed_net_id as usize) {
            Some(n) => n.subscribers.clone(),
            None => return,
        };

        for prim_id in subscribers {
            let Some(prim) = self.primitives.get_mut(prim_id as usize) else {
                continue;
            };

            self.input_scratch.clear();
            for &in_net in &prim.inputs {
                let state = self
                    .nets
                    .get(in_net as usize)
                    .map(|n| n.state)
                    .unwrap_or(Logic::Z);
                self.input_scratch.push(state);
            }

            self.req_scratch.clear();
            prim.evaluate_inputs(&self.input_scratch, &mut self.req_scratch);

            let driver_id = prim.id;
            // Move `self.req_scratch` out temporarily so `&mut self` is free inside the loop.
            let mut pending = std::mem::take(&mut self.req_scratch);
            for req in pending.drain(..) {
                self.schedule_drive(req.delay, driver_id, req.net_id, req.val);
            }
            // Put the (now-empty) allocated Vec back so capacity is reused.
            self.req_scratch = pending;
        }
    }

    pub fn watch_net(&mut self, net_id: u32) {
        if let Some(w) = self.watched.get_mut(net_id as usize) { *w = true; }
    }

    pub fn drain_trace(&mut self) -> Vec<u64> {
        std::mem::take(&mut self.trace)
    }
}

// ============================================================================
// 4. Circuit Elaboration: Buses and Reusable Modules
// ============================================================================

#[derive(Copy, Clone, Debug, Eq, PartialEq, Hash, Ord, PartialOrd)]
pub struct NetId(u32);

impl NetId {
    pub fn index(self) -> u32 {
        self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bus {
    bits: Vec<NetId>,
}

impl Bus {
    pub fn width(&self) -> usize {
        self.bits.len()
    }

    pub fn bits(&self) -> &[NetId] {
        &self.bits
    }

    /// Returns the bit at `index`, where bit zero is the least-significant bit.
    pub fn bit(&self, index: usize) -> Option<NetId> {
        self.bits.get(index).copied()
    }

    /// Returns a half-open range of bits using the same least-significant-bit-first order.
    pub fn slice(&self, start: usize, end: usize) -> Result<Bus, BuildError> {
        if start >= end || end > self.bits.len() {
            return Err(BuildError::InvalidBusSlice {
                start,
                end,
                width: self.bits.len(),
            });
        }
        Ok(Bus {
            bits: self.bits[start..end].to_vec(),
        })
    }

    /// Appends `upper` above `self`; `self` remains the least-significant portion.
    pub fn concat(&self, upper: &Bus) -> Bus {
        let mut bits = Vec::with_capacity(self.width() + upper.width());
        bits.extend_from_slice(&self.bits);
        bits.extend_from_slice(&upper.bits);
        Bus { bits }
    }
}

#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum PortDirection {
    Input,
    Output,
    InOut,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PortSpec {
    pub name: String,
    pub direction: PortDirection,
    pub width: usize,
}

impl PortSpec {
    pub fn new(name: impl Into<String>, direction: PortDirection, width: usize) -> Self {
        Self {
            name: name.into(),
            direction,
            width,
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct ModulePorts {
    buses: HashMap<String, Bus>,
}

impl ModulePorts {
    pub fn get(&self, name: &str) -> Option<&Bus> {
        self.buses.get(name)
    }
}

/// A reusable circuit definition. Implementations add ordinary single-bit
/// primitives to the builder, so the resulting simulator graph is flat.
pub trait Module {
    fn name(&self) -> &str;
    fn ports(&self) -> Vec<PortSpec>;
    fn elaborate(
        &self,
        builder: &mut CircuitBuilder,
        ports: &ModulePorts,
    ) -> Result<(), BuildError>;
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ModuleInstance {
    pub path: String,
    pub module_name: String,
    pub ports: HashMap<String, Bus>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BuildError {
    ZeroWidthBus,
    NetIdExhausted,
    PrimitiveIdExhausted,
    InvalidNet(NetId),
    InvalidGateKind,
    InvalidGateArity {
        inputs: usize,
        outputs: usize,
        expected_inputs: usize,
    },
    WidthMismatch {
        left: usize,
        right: usize,
    },
    InvalidBusSlice {
        start: usize,
        end: usize,
        width: usize,
    },
    InvalidModuleName,
    InvalidInstanceName,
    DuplicatePort(String),
    MissingPort(String),
    UnexpectedPort(String),
    InvalidPortWidth {
        name: String,
        width: usize,
    },
    PortWidthMismatch {
        name: String,
        expected: usize,
        actual: usize,
    },
    DuplicateInstance(String),
    RecursiveModule(String),
    ZeroClockPeriod,
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::ZeroWidthBus => write!(f, "bus width must be greater than zero"),
            Self::NetIdExhausted => write!(f, "net ID space exhausted"),
            Self::PrimitiveIdExhausted => write!(f, "primitive ID space exhausted"),
            Self::InvalidNet(id) => write!(f, "net {} is not part of this circuit", id.0),
            Self::InvalidGateKind => write!(f, "expected a combinational gate kind"),
            Self::InvalidGateArity {
                inputs,
                outputs,
                expected_inputs,
            } => write!(
                f,
                "gate expects {expected_inputs} inputs and one output, got {inputs} inputs and {outputs} outputs"
            ),
            Self::WidthMismatch { left, right } => {
                write!(f, "bus widths differ: {left} and {right}")
            }
            Self::InvalidBusSlice { start, end, width } => {
                write!(f, "invalid bus slice {start}..{end} for width {width}")
            }
            Self::InvalidModuleName => write!(f, "module name must not be empty"),
            Self::InvalidInstanceName => write!(f, "instance name must not be empty"),
            Self::DuplicatePort(name) => write!(f, "duplicate module port '{name}'"),
            Self::MissingPort(name) => write!(f, "missing connection for port '{name}'"),
            Self::UnexpectedPort(name) => write!(f, "unknown module port '{name}'"),
            Self::InvalidPortWidth { name, width } => {
                write!(f, "port '{name}' has invalid width {width}")
            }
            Self::PortWidthMismatch {
                name,
                expected,
                actual,
            } => write!(
                f,
                "port '{name}' expects width {expected}, got width {actual}"
            ),
            Self::DuplicateInstance(path) => write!(f, "duplicate module instance '{path}'"),
            Self::RecursiveModule(name) => {
                write!(f, "recursive module instantiation detected for '{name}'")
            }
            Self::ZeroClockPeriod => write!(f, "clock half-period must be greater than zero"),
        }
    }
}

impl std::error::Error for BuildError {}

#[derive(Default)]
pub struct CircuitBuilder {
    net_count: u32,
    primitives: Vec<Primitive>,
    module_instances: Vec<ModuleInstance>,
    instance_path: Vec<String>,
    module_stack: Vec<String>,
}

impl CircuitBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn new_net(&mut self) -> Result<NetId, BuildError> {
        let id = NetId(self.net_count);
        self.net_count = self
            .net_count
            .checked_add(1)
            .ok_or(BuildError::NetIdExhausted)?;
        Ok(id)
    }

    /// Allocates a bus with bit zero as its least-significant bit.
    pub fn new_bus(&mut self, width: usize) -> Result<Bus, BuildError> {
        if width == 0 {
            return Err(BuildError::ZeroWidthBus);
        }
        let mut bits = Vec::with_capacity(width);
        for _ in 0..width {
            bits.push(self.new_net()?);
        }
        Ok(Bus { bits })
    }

    pub fn add_gate(
        &mut self,
        kind: PrimitiveKind,
        delay: u64,
        inputs: &[NetId],
        output: NetId,
    ) -> Result<u32, BuildError> {
        let expected_inputs = match &kind {
            PrimitiveKind::Not => 1,
            PrimitiveKind::And
            | PrimitiveKind::Or
            | PrimitiveKind::Xor
            | PrimitiveKind::Nand
            | PrimitiveKind::Nor
            | PrimitiveKind::Xnor
            | PrimitiveKind::TriBuf => 2,
            PrimitiveKind::Dff { .. }
            | PrimitiveKind::DLatch { .. }
            | PrimitiveKind::Jkff { .. }
            | PrimitiveKind::Memory { .. }
            | PrimitiveKind::Matrix { .. }
            | PrimitiveKind::Clock { .. } => {
                return Err(BuildError::InvalidGateKind);
            }
        };
        let valid_arity = if expected_inputs == 2 {
            inputs.len() >= expected_inputs
        } else {
            inputs.len() == expected_inputs
        };
        if !valid_arity {
            return Err(BuildError::InvalidGateArity {
                inputs: inputs.len(),
                outputs: 1,
                expected_inputs,
            });
        }
        self.validate_nets(inputs.iter().copied().chain(std::iter::once(output)))?;

        let id = self.next_primitive_id()?;
        self.primitives.push(Primitive::new_gate(
            id,
            kind,
            delay,
            inputs.iter().map(|net| net.0).collect(),
            vec![output.0],
        ));
        Ok(id)
    }

    pub fn add_dff(
        &mut self,
        edge: ClockEdge,
        delay: u64,
        d: NetId,
        clk: NetId,
        rst: Option<NetId>,
        q: NetId,
    ) -> Result<u32, BuildError> {
        self.validate_nets([d, clk, q].into_iter().chain(rst))?;
        let id = self.next_primitive_id()?;
        self.primitives.push(Primitive::new_dff(
            id,
            edge,
            delay,
            d.0,
            clk.0,
            rst.map(|net| net.0),
            q.0,
        ));
        Ok(id)
    }

    pub fn add_dlatch(&mut self, delay: u64, d: NetId, en: NetId, q: NetId) -> Result<u32, BuildError> {
        self.validate_nets([d, en, q])?;
        let id = self.next_primitive_id()?;
        self.primitives.push(Primitive::new_dlatch(id, delay, d.0, en.0, q.0));
        Ok(id)
    }

    pub fn add_jkff(
        &mut self,
        edge: ClockEdge,
        delay: u64,
        j: NetId,
        k: NetId,
        clk: NetId,
        q: NetId,
        q_bar: NetId,
    ) -> Result<u32, BuildError> {
        self.validate_nets([j, k, clk, q, q_bar])?;
        let id = self.next_primitive_id()?;
        self.primitives.push(Primitive::new_jkff(
            id, edge, delay, j.0, k.0, clk.0, q.0, q_bar.0,
        ));
        Ok(id)
    }

    pub fn add_clock(
        &mut self,
        half_period: u64,
        initial_val: Logic,
        output: NetId,
    ) -> Result<u32, BuildError> {
        if half_period == 0 {
            return Err(BuildError::ZeroClockPeriod);
        }
        self.validate_nets([output])?;
        let id = self.next_primitive_id()?;
        self.primitives
            .push(Primitive::new_clock(id, half_period, initial_val, output.0));
        Ok(id)
    }

    pub fn map_unary(
        &mut self,
        kind: PrimitiveKind,
        delay: u64,
        input: &Bus,
    ) -> Result<Bus, BuildError> {
        if kind != PrimitiveKind::Not {
            return Err(BuildError::InvalidGateKind);
        }
        self.validate_nets(input.bits.iter().copied())?;
        let output = self.new_bus(input.width())?;
        for (&input_bit, &output_bit) in input.bits.iter().zip(&output.bits) {
            self.add_gate(kind, delay, &[input_bit], output_bit)?;
        }
        Ok(output)
    }

    pub fn map_binary(
        &mut self,
        kind: PrimitiveKind,
        delay: u64,
        left: &Bus,
        right: &Bus,
    ) -> Result<Bus, BuildError> {
        if !matches!(
            kind,
            PrimitiveKind::And
                | PrimitiveKind::Or
                | PrimitiveKind::Xor
                | PrimitiveKind::Nand
                | PrimitiveKind::Nor
                | PrimitiveKind::Xnor
        ) {
            return Err(BuildError::InvalidGateKind);
        }

        if left.width() != right.width() {
            return Err(BuildError::WidthMismatch {
                left: left.width(),
                right: right.width(),
            });
        }
        self.validate_nets(left.bits.iter().chain(&right.bits).copied())?;
        let output = self.new_bus(left.width())?;
        for ((&left_bit, &right_bit), &output_bit) in
            left.bits.iter().zip(&right.bits).zip(&output.bits)
        {
            self.add_gate(kind, delay, &[left_bit, right_bit], output_bit)?;
        }
        Ok(output)
    }

    pub fn map_multi(
        &mut self,
        kind: PrimitiveKind,
        delay: u64,
        inputs: &[&Bus],
    ) -> Result<Bus, BuildError> {
        if inputs.is_empty() {
            return Err(BuildError::InvalidGateArity {
                inputs: 0,
                outputs: 1,
                expected_inputs: 2,
            });
        }
        let width = inputs[0].width();
        if inputs.iter().any(|input| input.width() != width) {
            let actual = inputs
                .iter()
                .find(|input| input.width() != width)
                .map_or(width, |input| input.width());
            return Err(BuildError::WidthMismatch {
                left: width,
                right: actual,
            });
        }
        let output = self.new_bus(width)?;
        for bit in 0..width {
            let bit_inputs: Vec<_> = inputs.iter().map(|input| input.bits()[bit]).collect();
            self.add_gate(kind, delay, &bit_inputs, output.bits()[bit])?;
        }
        Ok(output)
    }

    pub fn map_tri_buf(
        &mut self,
        delay: u64,
        data: &Bus,
        enable: NetId,
    ) -> Result<Bus, BuildError> {
        self.validate_nets(data.bits.iter().copied().chain(std::iter::once(enable)))?;
        let output = self.new_bus(data.width())?;
        for (&data_bit, &output_bit) in data.bits.iter().zip(&output.bits) {
            self.add_gate(
                PrimitiveKind::TriBuf,
                delay,
                &[data_bit, enable],
                output_bit,
            )?;
        }
        Ok(output)
    }

    /// Elaborates a named instance by connecting its declared ports to buses.
    /// Instance hierarchy is retained as metadata while primitives are flattened.
    pub fn instantiate<M: Module>(
        &mut self,
        instance_name: &str,
        module: &M,
        connections: &[(&str, &Bus)],
    ) -> Result<(), BuildError> {
        if instance_name.is_empty() {
            return Err(BuildError::InvalidInstanceName);
        }
        let module_name = module.name();
        if module_name.is_empty() {
            return Err(BuildError::InvalidModuleName);
        }
        if self.module_stack.iter().any(|name| name == module_name) {
            return Err(BuildError::RecursiveModule(module_name.to_owned()));
        }

        let path = if self.instance_path.is_empty() {
            instance_name.to_owned()
        } else {
            format!("{}/{}", self.instance_path.join("/"), instance_name)
        };
        if self
            .module_instances
            .iter()
            .any(|instance| instance.path == path)
        {
            return Err(BuildError::DuplicateInstance(path));
        }

        let specs = module.ports();
        let mut declared = HashMap::with_capacity(specs.len());
        for spec in specs {
            if spec.width == 0 {
                return Err(BuildError::InvalidPortWidth {
                    name: spec.name,
                    width: 0,
                });
            }
            if declared.contains_key(&spec.name) {
                return Err(BuildError::DuplicatePort(spec.name));
            }
            declared.insert(spec.name.clone(), spec);
        }

        let mut connected = HashMap::with_capacity(connections.len());
        for (name, bus) in connections {
            if connected.contains_key(*name) {
                return Err(BuildError::DuplicatePort((*name).to_owned()));
            }
            let spec = declared
                .get(*name)
                .ok_or_else(|| BuildError::UnexpectedPort((*name).to_owned()))?;
            if bus.width() != spec.width {
                return Err(BuildError::PortWidthMismatch {
                    name: (*name).to_owned(),
                    expected: spec.width,
                    actual: bus.width(),
                });
            }
            self.validate_nets(bus.bits.iter().copied())?;
            connected.insert((*name).to_owned(), (*bus).clone());
        }
        for name in declared.keys() {
            if !connected.contains_key(name) {
                return Err(BuildError::MissingPort(name.clone()));
            }
        }

        let ports = ModulePorts { buses: connected };
        let instance = ModuleInstance {
            path: path.clone(),
            module_name: module_name.to_owned(),
            ports: ports.buses.clone(),
        };
        let net_count = self.net_count;
        let primitive_count = self.primitives.len();
        let instance_count = self.module_instances.len();

        self.module_instances.push(instance);
        self.module_stack.push(module_name.to_owned());
        self.instance_path.push(instance_name.to_owned());
        let result = module.elaborate(self, &ports);
        self.instance_path.pop();
        self.module_stack.pop();

        if let Err(error) = result {
            self.net_count = net_count;
            self.primitives.truncate(primitive_count);
            self.module_instances.truncate(instance_count);
            return Err(error);
        }
        Ok(())
    }

    pub fn module_instances(&self) -> &[ModuleInstance] {
        &self.module_instances
    }

    pub fn finish(self) -> ElaboratedCircuit {
        ElaboratedCircuit {
            sim: CircuitSim::new(self.net_count as usize, self.primitives),
            module_instances: self.module_instances,
        }
    }

    fn next_primitive_id(&self) -> Result<u32, BuildError> {
        u32::try_from(self.primitives.len()).map_err(|_| BuildError::PrimitiveIdExhausted)
    }

    fn validate_nets(&self, nets: impl IntoIterator<Item = NetId>) -> Result<(), BuildError> {
        for net in nets {
            if net.0 >= self.net_count {
                return Err(BuildError::InvalidNet(net));
            }
        }
        Ok(())
    }
}

pub struct ElaboratedCircuit {
    pub sim: CircuitSim,
    pub module_instances: Vec<ModuleInstance>,
}

impl ElaboratedCircuit {
    pub fn into_sim(self) -> CircuitSim {
        self.sim
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct InvertBusModule {
        width: usize,
    }

    impl Module for InvertBusModule {
        fn name(&self) -> &str {
            "invert_bus"
        }

        fn ports(&self) -> Vec<PortSpec> {
            vec![
                PortSpec::new("input", PortDirection::Input, self.width),
                PortSpec::new("output", PortDirection::Output, self.width),
            ]
        }

        fn elaborate(
            &self,
            builder: &mut CircuitBuilder,
            ports: &ModulePorts,
        ) -> Result<(), BuildError> {
            let input = ports.get("input").expect("declared input port");
            let output = ports.get("output").expect("declared output port");
            for (&input_bit, &output_bit) in input.bits().iter().zip(output.bits()) {
                builder.add_gate(PrimitiveKind::Not, 1, &[input_bit], output_bit)?;
            }
            Ok(())
        }
    }

    #[test]
    fn bus_contention_produces_x_and_recovers() {
        // Net 0 driven by tri-state buffers 0 and 1
        let mut sim = CircuitSim::new(1, Vec::new());
        // Buffer 0 drives Zero, Buffer 1 drives One at t = 0 -> X
        sim.schedule_drive(0, 0, 0, Logic::Zero);
        sim.schedule_drive(0, 1, 0, Logic::One);
        sim.step(10);
        assert_eq!(sim.nets[0].state, Logic::X);

        // Buffer 1 goes high-impedance (Z) at t = 5 -> net resolves to Zero
        sim.schedule_drive(5, 1, 0, Logic::Z);
        sim.step(10);
        assert_eq!(sim.nets[0].state, Logic::Zero);
    }

    #[test]
    fn inertial_delay_cancels_short_glitch() {
        // NOT gate (id 0, delay 5) on net 0 -> net 1
        let inv = Primitive::new_gate(0, PrimitiveKind::Not, 5, vec![0], vec![1]);
        let mut sim = CircuitSim::new(2, vec![inv]);

        // Net 0 starts at Zero
        sim.schedule_drive(0, 99, 0, Logic::Zero);
        sim.step(10);
        assert_eq!(sim.nets[1].state, Logic::One);

        // Pulse net 0 to One at t = 10, then back to Zero at t = 12 (2 < 5 delay)
        sim.schedule_drive(10, 99, 0, Logic::One);
        sim.schedule_drive(12, 99, 0, Logic::Zero);
        sim.step(50);

        // Output stays One because the One pulse was shorter than propagation delay 5
        assert_eq!(sim.nets[1].state, Logic::One);
    }

    #[test]
    fn associative_gates_accept_multiple_inputs() {
        let and_gate = Primitive::new_gate(0, PrimitiveKind::And, 0, vec![0, 1, 2], vec![3]);
        let mut sim = CircuitSim::new(4, vec![and_gate]);
        sim.schedule_drive(0, 10, 0, Logic::One);
        sim.schedule_drive(0, 11, 1, Logic::One);
        sim.schedule_drive(0, 12, 2, Logic::Zero);
        sim.step(100);
        assert_eq!(sim.nets[3].state, Logic::Zero);

        sim.schedule_drive(1, 12, 2, Logic::One);
        sim.step(100);
        assert_eq!(sim.nets[3].state, Logic::One);
    }

    #[test]
    fn rising_edge_dff_latches_on_posedge() {
        // Nets: 0 = CLK, 1 = D, 2 = Q
        let clk = Primitive::new_clock(0, 5, Logic::Zero, 0); // rises at t = 5
        let dff = Primitive::new_dff(1, ClockEdge::Rising, 1, 1, 0, None, 2);
        let mut sim = CircuitSim::new(3, vec![clk, dff]);
    
        sim.start_clocks();
        // Drive D = One at t = 0 (external driver 99)
        sim.schedule_drive(0, 99, 1, Logic::One);
    
        // Run until t = 6: CLK rises at t = 5, DFF output updates at t = 5 + 1 = 6
        sim.run_until(6, 100);
        assert_eq!(sim.nets[2].state, Logic::One);
    
        // Run until t = 10 (still before next rising edge at t = 15)
        sim.run_until(10, 100);
        assert_eq!(sim.now, 10);
        assert_eq!(sim.nets[2].state, Logic::One);
    }

    #[test]
    fn d_latch_is_transparent_when_enabled_and_holds_when_disabled() {
        // Nets: 0 = D, 1 = EN, 2 = Q
        let latch = Primitive::new_dlatch(0, 1, 0, 1, 2);
        let mut sim = CircuitSim::new(3, vec![latch]);
        sim.start_clocks();
        sim.schedule_drive(0, 10, 0, Logic::One);
        sim.schedule_drive(0, 11, 1, Logic::One);
        sim.run_until(5, 100);
        assert_eq!(sim.nets[2].state, Logic::One);

        sim.schedule_drive(0, 11, 1, Logic::Zero); // close
        sim.run_until(10, 100);
        sim.schedule_drive(0, 10, 0, Logic::Zero); // D changes while held
        sim.run_until(15, 100);
        assert_eq!(sim.nets[2].state, Logic::One);

        sim.schedule_drive(0, 11, 1, Logic::One); // reopen
        sim.run_until(20, 100);
        assert_eq!(sim.nets[2].state, Logic::Zero);
    }

    #[test]
    fn jk_flip_flop_toggles_once_per_rising_edge_and_drives_q_bar() {
        // Nets: 0 = CLK, 1 = J, 2 = K, 3 = Q, 4 = Q-bar
        let jkff = Primitive::new_jkff(0, ClockEdge::Rising, 1, 1, 2, 0, 3, 4);
        let mut sim = CircuitSim::new(5, vec![jkff]);
        sim.start_clocks();
        sim.schedule_drive(0, 10, 0, Logic::Zero);
        sim.schedule_drive(0, 11, 1, Logic::One);
        sim.schedule_drive(0, 12, 2, Logic::One);
        sim.run_until(0, 100);
        assert_eq!(sim.nets[3].state, Logic::Zero);
        assert_eq!(sim.nets[4].state, Logic::One);

        sim.schedule_drive(1, 10, 0, Logic::One);
        sim.run_until(2, 100);
        assert_eq!(sim.nets[3].state, Logic::One);
        assert_eq!(sim.nets[4].state, Logic::Zero);

        sim.run_until(10, 100);
        assert_eq!(sim.nets[3].state, Logic::One);
        assert_eq!(sim.nets[4].state, Logic::Zero);

        sim.schedule_drive(1, 10, 0, Logic::Zero);
        sim.run_until(11, 100);
        sim.schedule_drive(1, 10, 0, Logic::One);
        sim.run_until(13, 100);
        assert_eq!(sim.nets[3].state, Logic::Zero);
        assert_eq!(sim.nets[4].state, Logic::One);
    }

    #[test]
    fn jk_flip_flops_make_a_synchronous_down_counter() {
        // Nets: Q0-Q3 = 0-3, Q-bar0-Q-bar3 = 4-7, CLK = 8, ENABLE = 9.
        // The higher bits toggle when all lower bits are zero.
        let primitives = vec![
            Primitive::new_jkff(0, ClockEdge::Rising, 1, 9, 9, 8, 0, 4),
            Primitive::new_jkff(1, ClockEdge::Rising, 1, 10, 10, 8, 1, 5),
            Primitive::new_jkff(2, ClockEdge::Rising, 1, 11, 11, 8, 2, 6),
            Primitive::new_jkff(3, ClockEdge::Rising, 1, 12, 12, 8, 3, 7),
            Primitive::new_gate(4, PrimitiveKind::And, 1, vec![9, 4], vec![10]),
            Primitive::new_gate(5, PrimitiveKind::And, 1, vec![10, 5], vec![11]),
            Primitive::new_gate(6, PrimitiveKind::And, 1, vec![11, 6], vec![12]),
        ];
        let mut sim = CircuitSim::new(13, primitives);
        sim.start_clocks();
        sim.schedule_drive(0, 20, 8, Logic::Zero);
        sim.schedule_drive(0, 21, 9, Logic::One);
        sim.run_until(0, 100);

        let mut observed = Vec::new();
        for expected_count in [15, 14, 13, 12, 11] {
            sim.schedule_drive(5, 20, 8, Logic::One);
            sim.run_until(sim.now + 6, 100);
            let count = (0..4).fold(0u8, |value, bit| {
                value | ((sim.nets[bit].state as u8) << bit)
            });
            observed.push(count);

            assert_eq!(count, expected_count);
            sim.schedule_drive(1, 20, 8, Logic::Zero);
            sim.run_until(sim.now + 1, 100);
        }

        assert_eq!(observed, [15, 14, 13, 12, 11]);
    }

    #[test]
    fn memory_reads_initialized_words_and_writes_on_rising_edge() {
        // Address, two data inputs, write enable, clock, and two data outputs.
        let memory = Primitive::new_memory(0, 1, 2, 0, &[0], &[1, 2], 3, 4, &[5, 6], &[1, 2]);
        let mut sim = CircuitSim::new(7, vec![memory]);
        for (driver, net, value) in [
            (10, 0, Logic::Zero),
            (11, 1, Logic::Zero),
            (12, 2, Logic::One),
            (13, 3, Logic::Zero),
            (14, 4, Logic::Zero),
        ] {
            sim.schedule_drive(0, driver, net, value);
        }
        sim.run_until(0, 100);
        assert_eq!(sim.nets[5].state, Logic::One);
        assert_eq!(sim.nets[6].state, Logic::Zero);

        sim.schedule_drive(1, 13, 3, Logic::One);
        sim.schedule_drive(2, 14, 4, Logic::One);
        sim.run_until(2, 100);
        assert_eq!(sim.nets[5].state, Logic::Zero);
        assert_eq!(sim.nets[6].state, Logic::One);

        sim.schedule_drive(3, 13, 3, Logic::Zero);
        sim.schedule_drive(4, 14, 4, Logic::Zero);
        sim.schedule_drive(4, 11, 1, Logic::One);
        sim.run_until(4, 100);
        assert_eq!(sim.nets[5].state, Logic::Zero);
        assert_eq!(sim.nets[6].state, Logic::One);
    }

    #[test]
    fn toggle_dff_flips_on_each_rising_edge() {
        // Nets: 0 = CLK, 1 = Q, 2 = D (not_q)
        // Primitives:
        //   0 = Clock (half_period = 5, starts Zero -> rises at t = 5, 15, 25...)
        //   1 = Rising-edge DFF (delay = 1): D=2, CLK=0 -> Q=1
        //   2 = NOT gate (delay = 1): input=1 (Q) -> output=2 (D)
        let clk = Primitive::new_clock(0, 5, Logic::Zero, 0);
        let dff = Primitive::new_dff(1, ClockEdge::Rising, 1, 2, 0, None, 1);
        let inv = Primitive::new_gate(2, PrimitiveKind::Not, 1, vec![1], vec![2]);

        let mut sim = CircuitSim::new(3, vec![clk, dff, inv]);
        sim.start_clocks();

        // Advance just past first rising edge (t = 5) and DFF output update (t = 6)
        sim.run_until(7, 100);
        assert_eq!(sim.nets[1].state, Logic::One);

        // Advance past second rising edge (t = 15) and DFF output update (t = 16)
        sim.run_until(17, 100);
        assert_eq!(sim.nets[1].state, Logic::Zero);
    }

    #[test]
    fn bus_operations_flatten_into_single_bit_primitives() {
        let mut builder = CircuitBuilder::new();
        let left = builder.new_bus(2).unwrap();
        let right = builder.new_bus(2).unwrap();
        let joined = left.concat(&right);
        assert_eq!(joined.width(), 4);
        assert_eq!(
            joined.slice(1, 3).unwrap().bits(),
            &[left.bits()[1], right.bits()[0]]
        );
        let xor = builder
            .map_binary(PrimitiveKind::Xor, 0, &left, &right)
            .unwrap();
        assert_eq!(xor.width(), 2);

        let mut sim = builder.finish().sim;
        for (index, net) in left.bits().iter().enumerate() {
            let value = [Logic::Zero, Logic::One][index];
            sim.schedule_drive(0, 100 + index as u32, net.index(), value);
        }
        for (index, net) in right.bits().iter().enumerate() {
            let value = Logic::One;
            sim.schedule_drive(0, 200 + index as u32, net.index(), value);
        }
        sim.step(100);

        assert_eq!(
            sim.nets[xor.bit(0).unwrap().index() as usize].state,
            Logic::One
        );
        assert_eq!(
            sim.nets[xor.bit(1).unwrap().index() as usize].state,
            Logic::Zero
        );
        assert_eq!(sim.primitives.len(), 2);
        assert!(sim
            .primitives
            .iter()
            .enumerate()
            .all(|(index, primitive)| primitive.id as usize == index));
    }

    #[test]
    fn module_instances_are_flattened_and_hierarchy_is_retained() {
        let mut builder = CircuitBuilder::new();
        let input_a = builder.new_bus(2).unwrap();
        let output_a = builder.new_bus(2).unwrap();
        let input_b = builder.new_bus(2).unwrap();
        let output_b = builder.new_bus(2).unwrap();
        let inverter = InvertBusModule { width: 2 };

        builder
            .instantiate(
                "first",
                &inverter,
                &[("input", &input_a), ("output", &output_a)],
            )
            .unwrap();
        builder
            .instantiate(
                "second",
                &inverter,
                &[("input", &input_b), ("output", &output_b)],
            )
            .unwrap();

        let mut circuit = builder.finish();
        assert_eq!(circuit.module_instances.len(), 2);
        assert_eq!(circuit.module_instances[0].path, "first");
        assert_eq!(circuit.module_instances[1].path, "second");
        assert_eq!(circuit.sim.primitives.len(), 4);

        circuit
            .sim
            .schedule_drive(0, 100, input_a.bit(0).unwrap().index(), Logic::Zero);
        circuit
            .sim
            .schedule_drive(0, 101, input_a.bit(1).unwrap().index(), Logic::One);
        circuit.sim.step(100);

        assert_eq!(
            circuit.sim.nets[output_a.bit(0).unwrap().index() as usize].state,
            Logic::One
        );
        assert_eq!(
            circuit.sim.nets[output_a.bit(1).unwrap().index() as usize].state,
            Logic::Zero
        );
    }

    #[test]
    fn module_port_width_mismatch_is_rejected_without_partial_elaboration() {
        let mut builder = CircuitBuilder::new();
        let input = builder.new_bus(2).unwrap();
        let output = builder.new_bus(1).unwrap();
        let inverter = InvertBusModule { width: 2 };

        let result =
            builder.instantiate("bad", &inverter, &[("input", &input), ("output", &output)]);

        assert_eq!(
            result,
            Err(BuildError::PortWidthMismatch {
                name: "output".to_owned(),
                expected: 2,
                actual: 1,
            })
        );
        assert!(builder.module_instances().is_empty());
    }

    #[test]
    fn matrix_plots_and_fills_on_rising_edge() {
        // Nets: 0 = row0, 1 = col0, 2 = D, 3 = PLOT, 4 = FILL, 5 = CLK (1-bit address -> 2x2)
        let m = Primitive::new_matrix(0, 1, &[0], &[1], 2, 3, 4, 5);
        let mut sim = CircuitSim::new(6, vec![m]);
        for (drv, net, v) in [
            (10, 0, Logic::One), (11, 1, Logic::Zero), (12, 2, Logic::One),
            (13, 3, Logic::One), (14, 4, Logic::Zero), (15, 5, Logic::Zero),
        ] {
            sim.schedule_drive(0, drv, net, v);
        }
        sim.run_until(0, 100);
        sim.schedule_drive(1, 15, 5, Logic::One);
        sim.run_until(1, 100);
        assert_eq!(sim.primitives[0].matrix_pixels, vec![0, 0, 1, 0]); // row 1, col 0
    }
}