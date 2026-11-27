/* TapeOut circuit simulator core — pure JS, no dependencies.
 * UMD: works as a classic <script> in the browser (window.TapeOutLib)
 * and via require() in Node for testing.
 * Wire format (verified live on X Layer mainnet + Cerebr TAPEOUT.md):
 *   NAND  00 a:u24 b:u24        (7 bytes, 1 output)
 *   LATCH 01 d:u24             (4 bytes, 1 output)
 *   REF   02 cpu:20B id:u64 nIns:u8 nOut:u8 ins:u24*nIns
 * Signals: 0=const0, 1=const1, inputs 2..1+nIn, then each element's outputs
 * (a REF appends nOut). Outputs = last nOut element signals.
 * Bits LSB-first per byte: bit i = (byte[i>>3] >> (i&7)) & 1.
 * LATCH outputs its CURRENT state bit; newState samples `d` (d may point forward).
 * REF state bits are concatenated into the parent's nState in element order.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) { module.exports = factory(); }
  else { root.TapeOutLib = factory(); }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function u24be(buf, off) { return (buf[off] << 16) | (buf[off + 1] << 8) | buf[off + 2]; }
  function u64be(buf, off) {
    let v = 0n;
    for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(buf[off + i]);
    return v;
  }
  function bytesToHex(bytes) {
    return '0x' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  }
  function hexToBytes(hex) {
    if (typeof hex === 'string') {
      hex = hex.startsWith('0x') || hex.startsWith('0X') ? hex.slice(2) : hex;
      if (hex.length % 2) hex = '0' + hex;
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
      return out;
    }
    return Uint8Array.from(hex); // ethers BytesLike / Uint8Array
  }

  // ---- bit packing (LSB-first) ----
  function getBit(bytes, i) { return (bytes[i >> 3] >> (i & 7)) & 1; }
  function bitsToBytes(bits) {
    const out = new Uint8Array(Math.ceil(bits.length / 8));
    for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= (1 << (i & 7));
    return out;
  }
  function numToBits(value, width) { // value: number or bigint
    const v = BigInt(value);
    const bits = new Array(width).fill(0);
    for (let i = 0; i < width; i++) bits[i] = Number((v >> BigInt(i)) & 1n);
    return bits;
  }
  function bitsToNum(bits) {
    let v = 0n;
    for (let i = bits.length - 1; i >= 0; i--) v = (v << 1n) | BigInt(bits[i] ? 1 : 0);
    return v;
  }

  // ---- netlist parsing ----
  // Returns { elements, nSignals, nState, counts:{nand,latch,ref} }
  // element: {type:'nand',a,b,out} | {type:'latch',d,out} | {type:'ref',cpu,id,nIns,nOuts,ins,out0}
  function parseNetlist(netlistBytes, nIn) {
    const buf = hexToBytes(netlistBytes);
    const elements = [];
    let nextSig = 2 + nIn;
    let nState = 0;
    const counts = { nand: 0, latch: 0, ref: 0 };
    let off = 0;
    while (off < buf.length) {
      const op = buf[off];
      if (op === 0x00) {
        if (off + 7 > buf.length) throw new Error('truncated NAND at offset ' + off);
        elements.push({ type: 'nand', a: u24be(buf, off + 1), b: u24be(buf, off + 4), out: nextSig });
        nextSig += 1; counts.nand++; off += 7;
      } else if (op === 0x01) {
        if (off + 4 > buf.length) throw new Error('truncated LATCH at offset ' + off);
        elements.push({ type: 'latch', d: u24be(buf, off + 1), out: nextSig });
        nextSig += 1; nState += 1; counts.latch++; off += 4;
      } else if (op === 0x02) {
        if (off + 31 > buf.length) throw new Error('truncated REF at offset ' + off);
        const cpu = bytesToHex(buf.slice(off + 1, off + 21));
        const id = u64be(buf, off + 21);
        const nIns = buf[off + 29], nOuts = buf[off + 30];
        const ins = [];
        for (let k = 0; k < nIns; k++) ins.push(u24be(buf, off + 31 + 3 * k));
        elements.push({ type: 'ref', cpu, id, nIns, nOuts, ins, out0: nextSig });
        nextSig += nOuts; counts.ref++; off += 31 + 3 * nIns;
      } else {
        throw new Error('unknown netlist opcode 0x' + op.toString(16) + ' at offset ' + off);
      }
    }
    return { elements, nSignals: nextSig, nState, counts };
  }

  // ---- simulation ----
  // parsed: from parseNetlist. inputBits: array of 0/1 length nIn.
  // stateBits: array of 0/1 length parsed.nState (all 0 if omitted).
  // resolveRef: async (cpu, id) => { parsed, nIn, nOut, nState } for REF targets.
  //   May be null if the circuit has no REFs (throws if a REF is hit).
  // Returns { outBits (length nOut), newStateBits (length nState) }.
  // Semantics match on-chain eval (state all-zero) / step (given state):
  // LATCH outputs current state; newState samples d after all elements evaluated.
  async function simulate(parsed, nIn, nOut, inputBits, stateBits, resolveRef, depth) {
    depth = depth || 0;
    if (depth > 40) throw new Error('REF nesting exceeds 40 levels');
    const sig = new Array(parsed.nSignals).fill(0);
    sig[0] = 0; sig[1] = 1;
    for (let i = 0; i < nIn; i++) sig[2 + i] = inputBits[i] ? 1 : 0;
    const state = stateBits || new Array(parsed.nState).fill(0);
    const newState = new Array(parsed.nState).fill(0);
    let stateCursor = 0; // walks parent state bits in element order
    const latchDs = [];  // [stateIndex, dSignal] resolved after the pass
    for (const el of parsed.elements) {
      if (el.type === 'nand') {
        sig[el.out] = (sig[el.a] && sig[el.b]) ? 0 : 1;
      } else if (el.type === 'latch') {
        sig[el.out] = state[stateCursor] ? 1 : 0;
        latchDs.push([stateCursor, el.d]);
        stateCursor += 1;
      } else if (el.type === 'ref') {
        if (!resolveRef) throw new Error('REF to ' + el.cpu + ' #' + el.id.toString() + ' needs a resolver');
        const target = await resolveRef(el.cpu, el.id);
        if (target.nIn !== el.nIns || target.nOut !== el.nOuts) {
          throw new Error('REF pin mismatch: target ' + el.cpu + ' #' + el.id.toString() +
            ' is ' + target.nIn + '/' + target.nOut + ', REF declares ' + el.nIns + '/' + el.nOuts);
        }
        const subIn = el.ins.map(s => sig[s]);
        const subState = state.slice(stateCursor, stateCursor + target.nState);
        const sub = await simulate(target.parsed, target.nIn, target.nOut, subIn, subState, resolveRef, depth + 1);
        for (let k = 0; k < el.nOuts; k++) sig[el.out0 + k] = sub.outBits[k];
        for (let k = 0; k < target.nState; k++) newState[stateCursor + k] = sub.newStateBits[k];
        stateCursor += target.nState;
      }
    }
    for (const [idx, d] of latchDs) newState[idx] = sig[d] ? 1 : 0;
    const outBits = [];
    for (let k = 0; k < nOut; k++) outBits.push(sig[parsed.nSignals - nOut + k] ? 1 : 0);
    return { outBits, newStateBits: newState };
  }

  // Convenience: simulate from raw netlist bytes + input bytes (LSB-first).
  // NOTE on input encoding: to evaluate the NUMBER v (nIn bits), the input
  // bytes must be LITTLE-endian — byte0 holds bits 0..7. Use numToInputHex(v, nIn)
  // to build the hex; passing a big-endian hex string silently evaluates the
  // byte-swapped value (caught live 2026-11-27: ViperX 500 must be 0xf401, not 0x01f4).
  // opts.nState overrides the state length (flattened nState from circuitInfo,
  // which includes state contributed by REF targets; parsed.nState counts only
  // direct LATCH elements).
  function numToInputHex(value, nIn) { return bytesToHex(bitsToBytes(numToBits(value, nIn))); }
  async function computeNState(parsed, resolveRef) {
    let total = 0;
    for (const el of parsed.elements) {
      if (el.type === 'latch') total += 1;
      else if (el.type === 'ref') {
        if (!resolveRef) throw new Error('REF needs a resolver to compute flattened nState');
        const target = await resolveRef(el.cpu, el.id);
        total += await computeNState(target.parsed, resolveRef);
      }
    }
    return total;
  }
  async function evalBytes(netlistBytes, nIn, nOut, inputBytes, resolveRef, opts) {
    const parsed = parseNetlist(netlistBytes, nIn);
    const flatNState = (opts && opts.nState != null) ? opts.nState : parsed.nState;
    const ib = hexToBytes(inputBytes);
    const bits = [];
    for (let i = 0; i < nIn; i++) bits.push(getBit(ib, i));
    const r = await simulate(parsed, nIn, nOut, bits, new Array(flatNState).fill(0), resolveRef);
    return { outBytes: bitsToBytes(r.outBits), outBits: r.outBits, parsed };
  }
  async function stepBytes(netlistBytes, nIn, nOut, stateBytes, inputBytes, resolveRef, opts) {
    const parsed = parseNetlist(netlistBytes, nIn);
    const flatNState = (opts && opts.nState != null) ? opts.nState : parsed.nState;
    const ib = hexToBytes(inputBytes), sb = hexToBytes(stateBytes);
    const inBits = [], stBits = [];
    for (let i = 0; i < nIn; i++) inBits.push(getBit(ib, i));
    for (let i = 0; i < flatNState; i++) stBits.push(getBit(sb, i));
    const r = await simulate(parsed, nIn, nOut, inBits, stBits, resolveRef);
    return { outBytes: bitsToBytes(r.outBits), newStateBytes: bitsToBytes(r.newStateBits), outBits: r.outBits, newStateBits: r.newStateBits, parsed };
  }

  // ---- encoders (for building netlists) ----
  function encNand(a, b) {
    const o = new Uint8Array(7); o[0] = 0;
    o[1] = (a >> 16) & 255; o[2] = (a >> 8) & 255; o[3] = a & 255;
    o[4] = (b >> 16) & 255; o[5] = (b >> 8) & 255; o[6] = b & 255;
    return o;
  }
  function encLatch(d) {
    const o = new Uint8Array(4); o[0] = 1;
    o[1] = (d >> 16) & 255; o[2] = (d >> 8) & 255; o[3] = d & 255;
    return o;
  }
  function concatBytes(parts) {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  // ---- 8-bit ripple-carry adder: 72 NAND, 0 LATCH ----
  // nIn 16: bits 0..7 = A (LSB-first), bits 8..15 = B. nOut 9: bits 0..7 = sum,
  // bit 8 = carry-out. Full adder = 9 NANDs (protocol's reference number):
  //   n1=NAND(a,b); n2=NAND(a,n1); n3=NAND(b,n1); x=NAND(n2,n3) (=a xor b)
  //   n5=NAND(x,cin); n6=NAND(x,n5); n7=NAND(cin,n5)
  //   sum=NAND(n6,n7) (=x xor cin); cout=NAND(n1,n5) (=ab + x.cin)
  // Element order: outputs must be the LAST 9 element signals, so all 8 sum
  // gates and the final carry gate are emitted last (sums first, carry last).
  function buildAdder() {
    const nIn = 16, nOut = 9;
    const parts = [];
    let nextSig = 2 + nIn;
    const emit = (a, b) => { parts.push(encNand(a, b)); const s = nextSig; nextSig += 1; return s; };
    const sums = []; // {n6,n7} per bit, sum gate emitted at the end
    let fa7 = null;
    for (let i = 0; i < 8; i++) {
      const a = 2 + i, b = 10 + i;
      const cin = i === 0 ? 0 : sums[i - 1].cout;
      const n1 = emit(a, b);
      const n2 = emit(a, n1);
      const n3 = emit(b, n1);
      const x = emit(n2, n3);
      const n5 = emit(x, cin);
      const n6 = emit(x, n5);
      const n7 = emit(cin, n5);
      if (i < 7) {
        const cout = emit(n1, n5);
        sums.push({ n6, n7, cout });
      } else {
        fa7 = { n1, n5, n6, n7 };
      }
    }
    for (let i = 0; i < 7; i++) sums[i].sumSig = emit(sums[i].n6, sums[i].n7);
    const sum7 = emit(fa7.n6, fa7.n7);
    const cout7 = emit(fa7.n1, fa7.n5);
    void sum7; void cout7;
    const netlist = concatBytes(parts);
    return { netlist, netlistHex: bytesToHex(netlist), nIn, nOut, nState: 0, gates: 72, counts: { nand: 72, latch: 0, ref: 0 } };
  }

  // ---- plain-language explanation from a truth table ----
  // samples: [{in: number|bigint, out: number|bigint}] — full table if nIn<=16.
  // Returns a short English description.
  function explainFunction(nIn, nOut, samples) {
    const total = samples.length;
    const ones = samples.filter(s => BigInt(s.out) !== 0n).length;
    if (nOut === 1) {
      const isOne = v => BigInt(v) !== 0n;
      // constant?
      if (ones === 0) return 'Constant 0 — output is always 0, whatever the input.';
      if (ones === total) return 'Constant 1 — output is always 1, whatever the input.';
      // single-threshold comparator on the unsigned input value?
      const sorted = samples.slice().sort((a, b) => (BigInt(a.in) < BigInt(b.in) ? -1 : 1));
      let tLE = null, tLT = null, tGE = null, tGT = null;
      for (let t = 0; t < total; t++) {
        const v = BigInt(sorted[t].in);
        if (tLE === null && sorted.every(s => isOne(s.out) === (BigInt(s.in) <= v))) tLE = v;
        if (tLT === null && sorted.every(s => isOne(s.out) === (BigInt(s.in) < v))) tLT = v;
        if (tGE === null && sorted.every(s => isOne(s.out) === (BigInt(s.in) >= v))) tGE = v;
        if (tGT === null && sorted.every(s => isOne(s.out) === (BigInt(s.in) > v))) tGT = v;
      }
      if (tLE !== null) return 'Comparator: passes (outputs 1) exactly when the ' + nIn + '-bit input x ≤ ' + tLE.toString() + '.';
      if (tLT !== null) return 'Comparator: passes (outputs 1) exactly when the ' + nIn + '-bit input x < ' + tLT.toString() + '.';
      if (tGE !== null) return 'Comparator: passes (outputs 1) exactly when the ' + nIn + '-bit input x ≥ ' + tGE.toString() + '.';
      if (tGT !== null) return 'Comparator: passes (outputs 1) exactly when the ' + nIn + '-bit input x > ' + tGT.toString() + '.';
      if (nIn === 1) return 'Single-input logic gate (NOT or buffer) — see the truth table.';
      if (nIn === 2) {
        const t = {};
        for (const s of samples) t[Number(BigInt(s.in))] = isOne(s.out) ? 1 : 0;
        const key = '' + t[0] + t[1] + t[2] + t[3];
        const names = { '0001': 'AND', '0111': 'OR', '0110': 'XOR', '1001': 'XNOR (equality)', '1110': 'NAND', '1000': 'NOR', '1011': 'implication (a → b)', '1101': 'implication (b → a)' };
        if (names[key]) return names[key] + ' gate — truth table ' + key.split('').join(', ') + ' for inputs 00, 01, 10, 11.';
      }
      return 'Boolean function of ' + nIn + ' inputs → 1 output; true for ' + ones + ' of ' + total + ' input combinations (' +
        (100 * ones / total).toFixed(1) + '%). No simple threshold or 2-input gate pattern detected.';
    }
    // multi-output: try adder detection (low bits = sum of two halves, top bit = carry)
    if (nIn % 2 === 0 && nOut === nIn / 2 + 1) {
      const half = nIn / 2;
      const mask = (1n << BigInt(half)) - 1n;
      const isAdder = samples.every(s => {
        const a = BigInt(s.in) & mask, b = (BigInt(s.in) >> BigInt(half)) & mask;
        return BigInt(s.out) === a + b;
      });
      if (isAdder) return half + '-bit ripple-carry adder: output = A + B, low ' + half + ' bits are the sum, bit ' + half + ' is the carry-out.';
    }
    return 'Combinational function: ' + nIn + ' inputs → ' + nOut + ' outputs; ' + total + ' combinations sampled.';
  }

  return {
    u24be, bytesToHex, hexToBytes, getBit, bitsToBytes, numToBits, bitsToNum,
    parseNetlist, simulate, evalBytes, stepBytes, computeNState, numToInputHex,
    encNand, encLatch, concatBytes, buildAdder, explainFunction
  };
});
