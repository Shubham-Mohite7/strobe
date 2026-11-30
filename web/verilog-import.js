// verilog-import.js
//
// Converts a Verilog subset into a Strobe project object
// ({ format: "strobe-circuit", version: 13 }) that main.js feeds to
// readCircuitProject() / appendCircuitProject().
//
// Supported (all single-bit):
//   * module / endmodule, ANSI and non-ANSI port lists (input / output / inout)
//   * wire / tri / reg declarations (reg initial values are ignored)
//   * assign with  ~ ! & | ^ ~^ ^~ && ||  ?:  ( )  and 1'b0 / 1'b1 / 1'bz
//       - `en ? d : 1'bz` becomes a tri-state buffer, other `?:` becomes a 2:1 MUX
//   * gate primitives: and nand or nor xor xnor not buf bufif0 bufif1
//   * module instances (named or positional ports), including library/stdlib modules
//   * always @(posedge|negedge clk) with begin/end, if/else and = / <=   -> D flip-flop
//   * always @(*) with the same statements                               -> gates, MUX or D latch
//   * always #N clk = ~clk;                                              -> clock
// Not supported: vectors, parameters, generate, functions, case, loops,
// async resets, memories, JK flip-flop patterns.

export class VerilogError extends Error {
  constructor(message, line = 0) {
    super(line ? `line ${line}: ${message}` : message);
    this.name = "VerilogError";
    this.rawMessage = message;
    this.line = line;
  }
}

const GRID = 20;
const COL_W = 260;
const ROW_GAP = 40;
const MAX_NOTES = 512;

const VECTOR_MSG =
  "Vectors, bit-selects and concatenations are not supported (Strobe nets are single-bit)";

const RESERVED = new Set([
  "module", "endmodule", "input", "output", "inout", "wire", "reg", "tri",
  "assign", "always", "initial", "begin", "end", "if", "else", "posedge",
  "negedge", "or", "and", "nand", "nor", "xor", "xnor", "not", "buf",
  "bufif0", "bufif1", "case", "casez", "casex", "endcase", "for", "while",
  "parameter", "localparam", "integer", "function", "endfunction", "task",
  "endtask", "generate", "endgenerate", "genvar",
]);

const UNSUPPORTED_ITEMS = new Set([
  "parameter", "localparam", "integer", "genvar", "generate", "function",
  "task", "defparam", "supply0", "supply1", "specify",
]);
const UNSUPPORTED_STMTS = new Set([
  "case", "casez", "casex", "for", "while", "repeat", "forever", "wait",
]);

const GATE_PRIMS = {
  and: ["and", false], nand: ["and", true],
  or: ["or", false], nor: ["or", true],
  xor: ["xor", false], xnor: ["xor", true],
};

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------
const TOKEN_RE =
  /(\s+)|(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`[^\n]*)|(\d+'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ_]+)|(\d+)|([A-Za-z_][A-Za-z0-9_$]*)|(<=|>=|===|!==|==|!=|&&|\|\||~\^|\^~|<<|>>|[\s\S])/y;

const countNewlines = (s) => s.split("\n").length - 1;

function tokenize(src) {
  const tokens = [];
  let line = 1;
  TOKEN_RE.lastIndex = 0;
  while (TOKEN_RE.lastIndex < src.length) {
    const m = TOKEN_RE.exec(src);
    if (!m) break;
    const text = m[0];
    if (m[1] || m[2]) {
      line += countNewlines(text);
    } else if (m[3]) {
      if (!/^`(timescale|default_nettype|celldefine|endcelldefine|resetall)\b/.test(text)) {
        throw new VerilogError(
          `Unsupported compiler directive '${text.trim().split(/\s/)[0]}'`,
          line
        );
      }
    } else if (m[4] || m[5]) {
      tokens.push({ t: "num", v: text, line });
    } else if (m[6]) {
      tokens.push({ t: "id", v: text, line });
    } else {
      tokens.push({ t: "sym", v: text, line });
    }
  }
  tokens.push({ t: "eof", v: "<end of file>", line });
  return tokens;
}

function parseNumber(text, line) {
  if (text === "0" || text === "1") return text;
  const m = /^(\d+)'[sS]?([bBoOdDhH])([0-9a-fA-FxXzZ_]+)$/.exec(text);
  if (m && Number(m[1]) === 1) {
    const digit = m[3].toLowerCase();
    if (["0", "1", "x", "z"].includes(digit)) return digit;
  }
  throw new VerilogError(
    `Unsupported constant '${text}' (only single-bit constants are supported)`,
    line
  );
}

// ---------------------------------------------------------------------------
// Parser  (source text -> module ASTs)
// ---------------------------------------------------------------------------
const NORMALIZE_OP = { "||": "|", "&&": "&", "^~": "~^" };

class Parser {
  constructor(tokens, warnings) {
    this.tokens = tokens;
    this.i = 0;
    this.warnings = warnings;
  }

  get tok() { return this.tokens[this.i]; }
  is(v) { const t = this.tok; return t.v === v && t.t !== "num"; }
  next() { const t = this.tok; if (t.t !== "eof") this.i++; return t; }
  accept(v) { if (this.is(v)) { this.i++; return true; } return false; }
  expect(v) {
    if (!this.accept(v)) this.fail(`expected '${v}' but found '${this.tok.v}'`);
  }
  fail(msg) { throw new VerilogError(msg, this.tok.line); }
  warn(line, msg) { this.warnings.push(`line ${line}: ${msg}`); }
  name(what = "identifier") {
    const t = this.tok;
    if (t.t !== "id" || RESERVED.has(t.v)) {
      this.fail(`expected ${what} but found '${t.v}'`);
    }
    this.i++;
    return t.v;
  }

  parseSource() {
    const modules = [];
    while (this.tok.t !== "eof") {
      if (!this.is("module")) this.fail(`expected 'module' but found '${this.tok.v}'`);
      modules.push(this.parseModule());
    }
    return modules;
  }

  skipNetType() {
    while (this.is("wire") || this.is("reg") || this.is("tri")) this.next();
  }

  parseModule() {
    const line = this.tok.line;
    this.expect("module");
    const name = this.name("module name");
    if (this.is("#")) this.fail("Module parameters are not supported");

    const ports = [];
    if (this.accept("(")) {
      let lastDir = null;
      if (!this.accept(")")) {
        do {
          let dir = null;
          if (this.is("input") || this.is("output") || this.is("inout")) {
            dir = this.next().v;
            lastDir = dir;
            this.skipNetType();
          }
          if (this.is("[")) this.fail(VECTOR_MSG);
          const portName = this.name("port name");
          if (ports.some((p) => p.name === portName)) {
            this.fail(`duplicate port '${portName}'`);
          }
          ports.push({ name: portName, dir: dir ?? lastDir });
        } while (this.accept(","));
        this.expect(")");
      }
    }
    this.expect(";");

    const portIndex = new Map(ports.map((p) => [p.name, p]));
    const items = [];
    while (!this.is("endmodule")) {
      if (this.tok.t === "eof") this.fail(`module '${name}' is missing 'endmodule'`);
      this.parseItem(items, portIndex);
    }
    this.expect("endmodule");

    for (const p of ports) {
      if (!p.dir) {
        throw new VerilogError(`Port '${p.name}' of module '${name}' has no direction`, line);
      }
    }
    return { name, line, ports, items };
  }

  skipDelay() {
    this.expect("#");
    if (this.tok.t === "num") { this.next(); return; }
    if (!this.accept("(")) this.fail("malformed delay");
    let depth = 1;
    while (depth > 0) {
      if (this.tok.t === "eof") this.fail("unterminated delay expression");
      if (this.is("(")) depth++;
      else if (this.is(")")) depth--;
      this.next();
    }
  }

  skipStatement() {
    if (this.accept("begin")) {
      let depth = 1;
      while (depth > 0) {
        if (this.tok.t === "eof") this.fail("unterminated begin/end block");
        if (this.is("begin")) depth++;
        else if (this.is("end")) depth--;
        this.next();
      }
    } else {
      while (!this.is(";")) {
        if (this.tok.t === "eof") this.fail("unterminated statement");
        this.next();
      }
      this.next();
    }
  }

  parseItem(items, portIndex) {
    const t = this.tok;
    const line = t.line;

    if (t.t !== "num") {
      switch (t.v) {
        case "input": case "output": case "inout": {
          this.next();
          this.skipNetType();
          if (this.is("[")) this.fail(VECTOR_MSG);
          do {
            const n = this.name("port name");
            const port = portIndex.get(n);
            if (!port) {
              throw new VerilogError(
                `'${n}' is declared ${t.v} but is not in the module port list`, line
              );
            }
            port.dir = t.v;
          } while (this.accept(","));
          this.expect(";");
          return;
        }
        case "wire": case "tri": case "reg": {
          this.next();
          if (this.is("[")) this.fail(VECTOR_MSG);
          do {
            const n = this.name("net name");
            if (this.is("[")) this.fail(VECTOR_MSG);
            if (this.accept("=")) {
              const rhs = this.expr();
              if (t.v === "reg") {
                if (!(rhs.k === "num" && rhs.v === "0")) {
                  this.warn(line, `initial value of reg '${n}' is ignored`);
                }
              } else {
                items.push({ k: "assign", lhs: n, rhs, line });
              }
            }
          } while (this.accept(","));
          this.expect(";");
          return;
        }
        case "assign": {
          this.next();
          if (this.is("#")) this.skipDelay();
          do {
            if (this.is("{") || this.is("[")) this.fail(VECTOR_MSG);
            const lhs = this.name("assign target");
            if (this.is("[")) this.fail(VECTOR_MSG);
            this.expect("=");
            items.push({ k: "assign", lhs, rhs: this.expr(), line });
          } while (this.accept(","));
          this.expect(";");
          return;
        }
        case "and": case "nand": case "or": case "nor": case "xor": case "xnor":
        case "not": case "buf": case "bufif0": case "bufif1": {
          this.next();
          if (this.is("#")) this.skipDelay();
          do {
            if (this.tok.t === "id") this.next(); // optional instance name
            this.expect("(");
            const args = [this.expr()];
            while (this.accept(",")) args.push(this.expr());
            this.expect(")");
            items.push({ k: "prim", type: t.v, args, line });
          } while (this.accept(","));
          this.expect(";");
          return;
        }
        case "always":
          this.next();
          items.push(this.parseAlways(line));
          return;
        case "initial":
          this.next();
          this.skipStatement();
          this.warn(line, "initial block ignored");
          return;
        default:
          if (UNSUPPORTED_ITEMS.has(t.v)) this.fail(`'${t.v}' is not supported`);
      }
    }

    // Module instantiation:  modname inst (...), inst2 (...);
    if (t.t !== "id" || RESERVED.has(t.v)) this.fail(`unexpected '${t.v}'`);
    this.next();
    if (this.is("#")) this.fail("Parameter overrides on instances are not supported");
    do {
      const instName = this.name("instance name");
      if (this.is("[")) this.fail("Arrays of instances are not supported");
      this.expect("(");
      const conns = [];
      let named = null;
      if (!this.is(")")) {
        do {
          const isNamed = this.is(".");
          if (named !== null && named !== isNamed) {
            this.fail("cannot mix named and positional port connections");
          }
          named = isNamed;
          if (isNamed) {
            this.next();
            const port = this.name("port name");
            this.expect("(");
            const expr = this.is(")") ? null : this.expr();
            this.expect(")");
            conns.push({ port, expr });
          } else {
            conns.push({ port: null, expr: this.expr() });
          }
        } while (this.accept(","));
      }
      this.expect(")");
      items.push({ k: "inst", module: t.v, name: instName, conns, line });
    } while (this.accept(","));
    this.expect(";");
  }

  parseAlways(line) {
    if (this.accept("#")) {
      const t = this.tok;
      if (t.t !== "num" || !/^\d+$/.test(t.v) || BigInt(t.v) === 0n) {
        this.fail("clock half-period must be a positive integer");
      }
      this.next();
      const reg = this.name("clock register");
      this.expect("=");
      this.expect("~");
      if (this.name("clock register") !== reg) {
        this.fail("only 'always #N clk = ~clk;' clock generators are supported");
      }
      this.expect(";");
      return { k: "clock", reg, halfPeriod: BigInt(t.v).toString(), line };
    }

    this.expect("@");
    let mode;
    let edge = null;
    let clk = null;
    if (this.accept("*")) {
      mode = "comb";
    } else {
      this.expect("(");
      if (this.accept("*")) {
        mode = "comb";
      } else if (this.is("posedge") || this.is("negedge")) {
        edge = this.next().v;
        clk = this.name("clock signal");
        if (this.is("or") || this.is(",")) {
          this.fail("asynchronous resets / multiple edges are not supported");
        }
        mode = "edge";
      } else {
        mode = "comb";
        do { this.name("signal"); } while (this.accept("or") || this.accept(","));
      }
      this.expect(")");
    }
    return { k: "always", mode, edge, clk, stmt: this.stmt(), line };
  }

  stmt() {
    const line = this.tok.line;
    if (this.accept(";")) return { k: "block", stmts: [] };
    if (this.accept("begin")) {
      if (this.accept(":")) this.name("block label");
      const stmts = [];
      while (!this.is("end")) {
        if (this.tok.t === "eof") this.fail("missing 'end'");
        stmts.push(this.stmt());
      }
      this.next();
      return { k: "block", stmts };
    }
    if (this.accept("if")) {
      this.expect("(");
      const cond = this.expr();
      this.expect(")");
      const then = this.stmt();
      const els = this.accept("else") ? this.stmt() : null;
      return { k: "if", cond, then, els };
    }
    if (UNSUPPORTED_STMTS.has(this.tok.v)) {
      this.fail(`'${this.tok.v}' is not supported (only begin/end, if/else and assignments)`);
    }
    if (this.tok.t === "id" && !RESERVED.has(this.tok.v)) {
      const target = this.name("assignment target");
      if (this.is("[")) this.fail(VECTOR_MSG);
      if (!this.accept("=") && !this.accept("<=")) {
        this.fail(`expected '=' or '<=' after '${target}'`);
      }
      if (this.is("#")) this.skipDelay();
      const rhs = this.expr();
      this.expect(";");
      return { k: "set", target, rhs, line };
    }
    this.fail(`unsupported statement starting at '${this.tok.v}'`);
  }

  // ----- expressions -----
  expr() { return this.ternary(); }

  ternary() {
    const c = this.chain(() => this.logAnd(), ["||"]);
    if (!this.accept("?")) return c;
    const t = this.ternary();
    this.expect(":");
    const f = this.ternary();
    return { k: "tern", c, t, f };
  }

  chain(next, ops) {
    let left = next();
    for (;;) {
      const op = ops.find((o) => this.is(o));
      if (!op) return left;
      this.next();
      left = { k: "bin", op: NORMALIZE_OP[op] ?? op, a: left, b: next() };
    }
  }

  logAnd() { return this.chain(() => this.bitOr(), ["&&"]); }
  bitOr() { return this.chain(() => this.bitXor(), ["|"]); }
  bitXor() { return this.chain(() => this.bitAnd(), ["^", "~^", "^~"]); }
  bitAnd() { return this.chain(() => this.unary(), ["&"]); }

  unary() {
    if (this.is("~") || this.is("!")) {
      this.next();
      return { k: "un", a: this.unary() };
    }
    if (this.is("&") || this.is("|") || this.is("^")) {
      this.fail("reduction operators are not supported");
    }
    return this.primary();
  }

  primary() {
    const t = this.tok;
    if (this.accept("(")) {
      const e = this.expr();
      this.expect(")");
      return e;
    }
    if (t.t === "num") {
      this.next();
      return { k: "num", v: parseNumber(t.v, t.line) };
    }
    if (t.t === "id" && !RESERVED.has(t.v)) {
      this.next();
      if (this.is("[")) this.fail(VECTOR_MSG);
      return { k: "id", name: t.v };
    }
    if (this.is("{")) this.fail(VECTOR_MSG);
    this.fail(`unexpected '${t.v}' in expression`);
  }
}

// ---------------------------------------------------------------------------
// Elaboration  (module AST -> cells + nets)
// ---------------------------------------------------------------------------
const pin = (name, dir) => ({ name, dir });
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

function pinsOf(c) {
  switch (c.type) {
    case "switch": case "power": case "ground": return [pin("out", "out")];
    case "output": return [pin("in", "in")];
    case "clock": return [pin("clk_out", "out")];
    case "and": case "or": case "xor":
      return [...range(c.n, (i) => pin(`in${i}`, "in")), pin("out0", "out")];
    case "not": return [pin("in0", "in"), pin("out0", "out")];
    case "triBuf": return [pin("data", "in"), pin("en", "in"), pin("out", "out")];
    case "mux2":
      return [pin("a", "in"), pin("b", "in"), pin("select", "in"), pin("out", "out")];
    case "dff": return [pin("d_in", "in"), pin("clk_in", "in"), pin("q_out", "out")];
    case "dlatch": return [pin("d_in", "in"), pin("en_in", "in"), pin("q_out", "out")];
    case "port":
      return [pin("port", c.direction === "input" ? "out" : c.direction === "output" ? "in" : "inout")];
    case "moduleInstance":
      return c.ports.map((p) =>
        pin(p.name, p.direction === "input" ? "in" : p.direction === "output" ? "out" : "inout")
      );
    default:
      throw new Error(`internal: unknown cell type '${c.type}'`);
  }
}

const refs = (e, name) =>
  e.k === "id" ? e.name === name
  : e.k === "un" ? refs(e.a, name)
  : e.k === "bin" ? refs(e.a, name) || refs(e.b, name)
  : e.k === "tern" ? refs(e.c, name) || refs(e.t, name) || refs(e.f, name)
  : false;

// Symbolically execute a statement: returns Map(reg -> expression AST).
// Registers missing from the map hold their value.
function exec(stmt, env) {
  switch (stmt.k) {
    case "block":
      for (const s of stmt.stmts) env = exec(s, env);
      return env;
    case "set": {
      const next = new Map(env);
      next.set(stmt.target, stmt.rhs);
      return next;
    }
    case "if": {
      const a = exec(stmt.then, new Map(env));
      const b = stmt.els ? exec(stmt.els, new Map(env)) : new Map(env);
      const out = new Map(env);
      for (const reg of new Set([...a.keys(), ...b.keys()])) {
        const ea = a.get(reg) ?? { k: "id", name: reg };
        const eb = b.get(reg) ?? { k: "id", name: reg };
        out.set(reg, ea === eb ? ea : { k: "tern", c: stmt.cond, t: ea, f: eb });
      }
      return out;
    }
    default:
      throw new Error("internal: bad statement");
  }
}

// Recognise `en ? d : q` (possibly nested) as a latch: returns { d, en } ASTs.
function latchForm(expr, reg) {
  if (expr.k !== "tern" || refs(expr.c, reg)) return null;
  const isSelf = (e) => e.k === "id" && e.name === reg;
  const and = (a, b) => (b ? { k: "bin", op: "&", a, b } : a);
  const side = (hold, value, enable) => {
    if (!isSelf(hold)) return null;
    const inner = refs(value, reg) ? latchForm(value, reg) : { d: value, en: null };
    return inner ? { d: inner.d, en: and(enable, inner.en) } : null;
  };
  return (
    side(expr.f, expr.t, expr.c) ??
    side(expr.t, expr.f, { k: "un", a: expr.c })
  );
}

function elaborate(ast, portMap, mode, warnings) {
  const parent = new Map();
  const net = (n) => { if (!parent.has(n)) parent.set(n, n); return n; };
  const find = (n) => {
    let r = net(n);
    while (parent.get(r) !== r) r = parent.get(r);
    for (let c = n; parent.get(c) !== r; ) {
      const nx = parent.get(c);
      parent.set(c, r);
      c = nx;
    }
    return r;
  };
  const alias = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  let tmp = 0;
  const fresh = () => net(`$t${tmp++}`);
  const cells = [];
  let nextId = 1;
  const add = (type, props, conn) => {
    const cell = { id: nextId++, type, ...props, conn };
    cells.push(cell);
    return cell;
  };
  const gate = (type, ins) => {
    const out = fresh();
    const conn = { out0: out };
    ins.forEach((n, i) => { conn[`in${i}`] = n; });
    add(type, { n: ins.length }, conn);
    return out;
  };
  const inv = (a) => {
    const out = fresh();
    add("not", {}, { in0: a, out0: out });
    return out;
  };
  const flatten = (e, op, acc) => {
    if (e.k === "bin" && e.op === op) { flatten(e.a, op, acc); flatten(e.b, op, acc); }
    else acc.push(e);
    return acc;
  };
  const isZ = (e) => e.k === "num" && e.v === "z";

  function lower(e) {
    switch (e.k) {
      case "id": return net(e.name);
      case "num": {
        if (e.v === "x" || e.v === "z") {
          throw new VerilogError(`Constant 1'b${e.v} is only supported as a branch of ?: (tri-state)`);
        }
        const out = fresh();
        add(e.v === "1" ? "power" : "ground", {}, { out });
        return out;
      }
      case "un": return inv(lower(e.a));
      case "bin": {
        if (e.op === "~^") return inv(gate("xor", [lower(e.a), lower(e.b)]));
        const type = e.op === "&" ? "and" : e.op === "|" ? "or" : "xor";
        return gate(type, flatten(e, e.op, []).map(lower));
      }
      case "tern": {
        if (isZ(e.t) && isZ(e.f)) throw new VerilogError("Both branches of ?: are 1'bz");
        const out = fresh();
        if (isZ(e.t) || isZ(e.f)) {
          const data = isZ(e.f) ? e.t : e.f;
          const en = isZ(e.f) ? lower(e.c) : inv(lower(e.c));
          add("triBuf", {}, { data: lower(data), en, out });
        } else {
          add("mux2", {}, { a: lower(e.f), b: lower(e.t), select: lower(e.c), out });
        }
        return out;
      }
      default:
        throw new Error("internal: bad expression");
    }
  }

  // Ports first so they get the lowest node IDs.
  for (const p of ast.ports) {
    if (mode === "top") {
      if (p.dir === "input") {
        add("switch", { label: p.name }, { out: net(p.name) });
      } else {
        if (p.dir === "inout") {
          warnings.push(`top-level inout '${p.name}' was imported as an output (observe-only)`);
        }
        add("output", { label: p.name }, { in: net(p.name) });
      }
    } else {
      add("port", { name: p.name, direction: p.dir }, { port: net(p.name) });
    }
  }

  function lowerItem(item) {
    switch (item.k) {
      case "assign":
        alias(item.lhs, lower(item.rhs));
        return;
      case "prim": {
        const { type, args } = item;
        if (args[0].k !== "id") throw new VerilogError("Gate output must be a plain net name");
        let out;
        if (type === "buf" || type === "not") {
          if (args.length !== 2) throw new VerilogError(`'${type}' with multiple outputs is not supported`);
          const a = lower(args[1]);
          out = type === "buf" ? a : inv(a);
        } else if (type === "bufif1" || type === "bufif0") {
          if (args.length !== 3) throw new VerilogError(`'${type}' needs (out, in, enable)`);
          const data = lower(args[1]);
          const en = type === "bufif1" ? lower(args[2]) : inv(lower(args[2]));
          out = fresh();
          add("triBuf", {}, { data, en, out });
        } else {
          if (args.length < 3) throw new VerilogError(`'${type}' needs an output and at least two inputs`);
          const [base, invert] = GATE_PRIMS[type];
          out = gate(base, args.slice(1).map(lower));
          if (invert) out = inv(out);
        }
        alias(args[0].name, out);
        return;
      }
      case "inst": {
        const spec = portMap.get(item.module);
        if (!spec) throw new VerilogError(`Unknown module '${item.module}'`);
        const given = new Map();
        if (item.conns.length && item.conns[0].port === null) {
          if (item.conns.length > spec.length) {
            throw new VerilogError(`'${item.module}' has ${spec.length} ports but ${item.conns.length} were connected`);
          }
          item.conns.forEach((c, i) => given.set(spec[i].name, c.expr));
        } else {
          for (const c of item.conns) {
            if (!spec.some((p) => p.name === c.port)) {
              throw new VerilogError(`Module '${item.module}' has no port '${c.port}'`);
            }
            if (given.has(c.port)) throw new VerilogError(`Port '${c.port}' connected twice`);
            given.set(c.port, c.expr);
          }
        }
        const conn = {};
        for (const p of spec) {
          const expr = given.get(p.name);
          conn[p.name] = expr ? lower(expr) : fresh();
        }
        add("moduleInstance", { moduleName: item.module, ports: spec }, conn);
        return;
      }
      case "clock":
        add("clock", { halfPeriod: item.halfPeriod }, { clk_out: net(item.reg) });
        return;
      case "always": {
        const env = exec(item.stmt, new Map());
        for (const [reg, expr] of env) {
          if (item.mode === "edge") {
            add("dff", { risingEdge: item.edge === "posedge" }, {
              d_in: lower(expr), clk_in: net(item.clk), q_out: net(reg),
            });
          } else if (!refs(expr, reg)) {
            alias(reg, lower(expr));
          } else {
            const latch = latchForm(expr, reg);
            if (!latch) {
              throw new VerilogError(
                `Unsupported feedback pattern for '${reg}' in combinational always block (expected a simple latch like 'if (en) ${reg} = d;')`
              );
            }
            add("dlatch", {}, { d_in: lower(latch.d), en_in: lower(latch.en), q_out: net(reg) });
          }
        }
        return;
      }
      default:
        throw new Error("internal: bad item");
    }
  }

  for (const item of ast.items) {
    try {
      lowerItem(item);
    } catch (err) {
      if (err instanceof VerilogError && !err.line) {
        throw new VerilogError(`${err.rawMessage} (in module '${ast.name}')`, item.line);
      }
      throw err;
    }
  }
  return { cells, root: find };
}

// ---------------------------------------------------------------------------
// Layout + serialization (cells -> strobe-circuit graph JSON)
// ---------------------------------------------------------------------------
const gridHeight = (pinCount, min = 80) =>
  Math.ceil(Math.max(min, (pinCount + 1) * GRID) / (2 * GRID)) * 2 * GRID;

function heightOf(c) {
  switch (c.type) {
    case "switch": case "power": case "ground": case "output": case "clock": return 40;
    case "and": case "or": case "xor": return gridHeight(c.n);
    case "moduleInstance": {
      const left = c.ports.filter((p) => p.direction !== "output").length;
      return gridHeight(Math.max(left, c.ports.length - left));
    }
    default: return 80;
  }
}

function buildGraph(cells, root) {
  const pins = new Map(cells.map((c) => [c.id, pinsOf(c)]));
  const push = (map, key, value) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  };

  // Which cells drive each net, and each cell's predecessor cells.
  const drivers = new Map();
  for (const c of cells) {
    for (const p of pins.get(c.id)) {
      if (p.dir === "out") push(drivers, root(c.conn[p.name]), c);
    }
  }
  const preds = new Map();
  for (const c of cells) {
    const set = new Set();
    for (const p of pins.get(c.id)) {
      if (p.dir !== "in") continue;
      for (const d of drivers.get(root(c.conn[p.name])) ?? []) if (d !== c) set.add(d);
    }
    preds.set(c.id, [...set]);
  }

  // Longest-path levels; feedback edges are ignored via the `visiting` guard.
  const level = new Map();
  const visiting = new Set();
  const levelOf = (c) => {
    if (level.has(c.id)) return level.get(c.id);
    if (visiting.has(c.id)) return -1;
    visiting.add(c.id);
    let l = 0;
    for (const d of preds.get(c.id)) l = Math.max(l, levelOf(d) + 1);
    visiting.delete(c.id);
    level.set(c.id, l);
    return l;
  };
  const cols = new Map();
  for (const c of cells) push(cols, levelOf(c), c);

  // Columns left-to-right, ordered by the average position of predecessors.
  const pos = new Map();
  for (const l of [...cols.keys()].sort((a, b) => a - b)) {
    const entries = cols.get(l).map((c, i) => {
      const ys = preds.get(c.id).map((d) => pos.get(d.id)?.y).filter((y) => y !== undefined);
      return { c, i, k: ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : null };
    });
    entries.sort((a, b) => {
      const ka = a.k ?? Infinity;
      const kb = b.k ?? Infinity;
      return ka !== kb ? (ka < kb ? -1 : 1) : a.i - b.i;
    });
    let y = 2 * GRID;
    for (const { c } of entries) {
      pos.set(c.id, { x: 5 * GRID + l * COL_W, y });
      y += Math.ceil((heightOf(c) + ROW_GAP) / GRID) * GRID;
    }
  }

  const nodes = cells.map((c) => {
    const p = pos.get(c.id);
    const n = { id: c.id, type: c.type, x: p.x, y: p.y, rotation: 0 };
    if (c.type === "switch") n.value = 0;
    if (c.n !== undefined) n.inputCount = c.n;
    if (c.type === "clock") n.halfPeriod = c.halfPeriod;
    if (c.type === "dff") { n.risingEdge = c.risingEdge; n.delay = "1"; }
    if (c.type === "port") { n.name = c.name; n.direction = c.direction; }
    if (c.type === "moduleInstance") n.moduleName = c.moduleName;
    return n;
  });

  // One wire per extra pin, fanning out from the net's driver.
  const byNet = new Map();
  for (const c of cells) {
    for (const p of pins.get(c.id)) {
      push(byNet, root(c.conn[p.name]), { ref: `${c.id}:${p.name}`, dir: p.dir });
    }
  }
  const wires = [];
  for (const list of byNet.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.dir === "out" ? 0 : 1) - (b.dir === "out" ? 0 : 1));
    for (let i = 1; i < list.length; i++) {
      wires.push({ fromPin: list[0].ref, toPin: list[i].ref });
    }
  }

  // Name labels for top-level switches/outputs (they carry no name themselves).
  const notes = [];
  for (const c of cells) {
    if (!c.label || notes.length >= MAX_NOTES) continue;
    const p = pos.get(c.id);
    const w = Math.max(80, Math.ceil((c.label.length * 8 + 24) / GRID) * GRID);
    notes.push({
      id: notes.length + 1,
      x: c.type === "switch" ? p.x - w - GRID : p.x + 80 + GRID,
      y: p.y,
      w,
      text: c.label,
    });
  }

  return { nodes, wires, notes };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * @param {string} text  Verilog source
 * @param {object} [options]
 * @param {Map<string, {name:string, direction:string}[]>} [options.knownModules]
 *        Ports of modules that already exist in the workspace (library, stdlib).
 * @param {(candidates: string[]) => (string|null)} [options.chooseTop]
 *        Called when several uninstantiated modules exist and none is named "top".
 *        Return the module to place on the canvas, or null for library-only.
 * @returns {{ data: object, warnings: string[], topName: string|null, moduleNames: string[] }}
 */
export function verilogToProject(text, options = {}) {
  const { knownModules = new Map(), chooseTop } = options;
  const warnings = [];
  const asts = new Parser(tokenize(text), warnings).parseSource();
  if (asts.length === 0) throw new VerilogError("No module definitions found");

  const seen = new Set();
  for (const a of asts) {
    if (seen.has(a.name)) throw new VerilogError(`Module '${a.name}' is defined twice`, a.line);
    seen.add(a.name);
  }

  const portMap = toPortMap(knownModules);
  for (const a of asts) {
    portMap.set(a.name, a.ports.map((p) => ({ name: p.name, direction: p.dir })));
  }

  const instantiated = new Set();
  for (const a of asts) {
    for (const item of a.items) if (item.k === "inst") instantiated.add(item.module);
  }
  const candidates = asts.map((a) => a.name).filter((n) => !instantiated.has(n));

  let topName = null;
  if (candidates.length === 1) topName = candidates[0];
  else if (candidates.includes("top")) topName = "top";
  else if (candidates.length > 1) {
    topName = chooseTop ? chooseTop(candidates) || null : candidates[candidates.length - 1];
    if (topName !== null && !seen.has(topName)) {
      throw new VerilogError(`No module named '${topName}' in this file`);
    }
  }

  const libModules = [];
  let topGraph = { nodes: [], wires: [], notes: [] };
  for (const ast of asts) {
    const isTop = ast.name === topName;
    if (!isTop && ast.name === "top") {
      throw new VerilogError("A module named 'top' can only be imported as the top circuit; rename it", ast.line);
    }
    const { cells, root } = elaborate(ast, portMap, isTop ? "top" : "module", warnings);
    const graph = buildGraph(cells, root);
    if (isTop) topGraph = graph;
    else libModules.push({ name: ast.name, ...graph });
  }

  return {
    data: {
      format: "strobe-circuit",
      version: 13,
      top: topGraph,
      modules: libModules,
      viewport: { x: 80, y: 80, zoom: 1 },
    },
    warnings,
    topName,
    moduleNames: libModules.map((m) => m.name),
  };
}

function toPortMap(knownModules) {
  const map = new Map();
  if (!knownModules) return map;

  if (knownModules instanceof Map) {
    for (const [name, ports] of knownModules.entries()) {
      map.set(name, ports);
    }
    return map;
  }

  if (knownModules instanceof Set) {
    for (const name of knownModules) {
      map.set(name, []);
    }
    return map;
  }

  if (Array.isArray(knownModules)) {
    for (const item of knownModules) {
      if (Array.isArray(item) && item.length >= 2) {
        map.set(item[0], item[1]);
      } else if (typeof item === "string") {
        map.set(item, []);
      }
    }
    return map;
  }

  if (typeof knownModules === "object") {
    for (const [name, ports] of Object.entries(knownModules)) {
      map.set(name, ports);
    }
  }

  return map;
}