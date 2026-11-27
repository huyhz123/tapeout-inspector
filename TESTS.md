# TESTS.md — TapeOut Circuit Inspector & Verifier

All tests run **2026-11-27** against the **live X Layer mainnet RPC** (`https://rpc.xlayer.tech`, chain 196).
No wallet, no transactions, no OKB spent anywhere. Nothing was deployed, taped out, or submitted.

## 0. SPIKE.md verification — did any spike fact turn out wrong?

**No. Every SPIKE.md fact re-checked live was confirmed.** Full CPU0 address
(`0x839bdD6fa7A66416A609A735e11DE5411B98574e`, previously truncated as `0x839bdD6f…574e`)
was confirmed via `cpuAt(0)` at block 77,003,365. One correction was to *my own first
test script*, not to the spike: `cpuName()`/`cpuSymbol()` live on the **transistors**
contract, not on circuits (circuits exposes ERC-721 `name()`/`symbol()`) — exactly as
SPIKE §3 already states. Testnet having no factory was **not** re-checked this session
(it was verified in the spike); everything else below was re-verified live.

Live chain state at verification (block **77,003,365**):
- `cpuCount()` = **456**; `cpuAt(0)` = `0x839bdD6fa7A66416A609A735e11DE5411B98574e` (OnlyTestXLayer, `nextId` 106)
- `deployFee()` raw = `10000000`, `protocolFee()` raw = `1000000` (units still unverified — see §4)
- `owner()` = `0xB3D85b42A045c1A88D800CAD0F55d2566a4D3138`, `isSealed()` = `false`
- Gas price = **0.02 gwei**
- ViperX `0xb57b56034e2dc25161e2512CfC40b24EA3bee1Fb` (VXRG, `nextId` 4),
  `TAPEOUT_FEE()` = **1,300,000,000,000,000 wei = 0.0013 OKB** exactly
- `eval(9999)` reverts `"no circuit"`; `eval` on a stateful circuit reverts `"has latch: use step"` (both as specified)

## 1. Core simulator tests (Node, `tapeout.js` — the exact file shipped in the app)

Harnesses: `/tmp/xlayer-spike/harness.mjs`, `harness2.mjs`, `harness3.mjs`
(ethers v6, public RPC, read-only; local sim via `require()` of the shipped `tapeout.js`).

| ID | What | Result |
|---|---|---|
| T1 | CPU0 circuit #1 (XOR, 4 NAND): parse counts; local sim vs on-chain `eval` for all 4 inputs (00→0, 01→1, 10→1, 11→0); `explainFunction` → "XOR gate" | **PASS** |
| T2 | ViperX circuits 1–4: local sim **exhaustive over all 65,536 inputs each** vs the documented thresholds (c1 x≤2000, c2 x≤200, c3 x≤2500, c4 x≥10); `explainFunction` returns the exact threshold sentence for each; **21 on-chain spot-check vectors per circuit** (boundaries + deterministic pseudo-random) match local | **PASS (14/14 in harness2)** |
| T3 | CPU0 circuit #106 (30 REFs to CPU0 #2, 90 flattened gates): parse counts (30 REF / 0 NAND / 0 LATCH); local sim with live REF resolver vs on-chain `eval` for 0x00, 0x01, 0x03, 0x15, 0x1f (→ 0x00, 0x00, 0x00, 0x02, 0x04) | **PASS** |
| T4 | CPU0 circuit #101 (state via REF to `0xf044d395c91e77459e6b2155015e14f0dd9b349f` #102, 8 NAND + 2 LATCH): `computeNState` = 2 (flattened via REF); local `step()` vs on-chain `step()` for states 0x00 (→ newState 0x01, out 1) and 0x03 (→ 0x00, out 0); **4-step chained walk** local == chain | **PASS** |
| T5 | 8-bit ripple-carry adder (72 NAND, 0 LATCH, 504-byte netlist): parse counts; local sim **exhaustive over all 65,536 A/B pairs** — output == A+B for every pair (bits 0–7 sum, bit 8 carry); edge cases 0+0=0, 255+1=256, 255+255=510, 127+128=255, 200+100=300; `explainFunction` → "8-bit ripple-carry adder" | **PASS (5/5)** |

### Bugs found by testing (both fixed in the shipped code — not worked around)

1. **Input byte order (harness bug, caught by T2).** My first harness built input hex
   big-endian (`500` → `0x01f4`). The local sim then agreed with on-chain `eval` on the
   *same wrong bytes*, but the exhaustive pattern looked like "x ≤ 7" instead of "x ≤ 2000".
   Root cause: TapeOut bit packing is LSB-first **per byte**, so the number 500 must be
   encoded little-endian (`0xf401`). Fix: `numToInputHex(value, nIn)` in `tapeout.js`
   (little-endian by construction) + a comment warning in the code; the app only ever
   encodes inputs through this helper. After the fix, all four ViperX thresholds match
   exhaustively.
2. **Flattened `nState` through REFs (library bug, caught by T4).** `parseNetlist`
   counted only direct LATCH elements, so a circuit whose state comes via a REF
   (CPU0 #101: `nState` 2, zero direct latches) got a zero-length state array and
   `step()` threw. Fix: `evalBytes`/`stepBytes` accept `opts.nState` (flattened value
   from `circuitInfo`), plus an async `computeNState(parsed, resolveRef)` helper.
   The app always passes `circuitInfo`'s `nState`.

### New facts discovered while testing (not in SPIKE.md)

- CPU0 #106: 5-in/3-out, 30 REFs, 90 flattened gates — the best live REF demo.
- CPU0 #101/#102/#103: stateful (nState 2) via a REF to another CPU
  (`0xf044d395c91e77459e6b2155015e14f0dd9b349f` #102: 8 NAND + 2 LATCH, nIn 0).
  #101's state machine cycles `0x00 → 0x01 → 0x02 → 0x00` with outputs `1, 0, 0`.
- CPU0 #104: 1 gate, nIn 0; #105: 1 gate, nIn 2.
- **Public RPC throttles concurrency:** a 20-way concurrent `circuitInfo` batch failed
  for ~100 of 106 calls, while the same calls succeed sequentially. The app therefore
  caps bulk reads at **4 concurrent** with retries + backoff (`poolMap` in `app.js`).

## 2. App end-to-end smoke test (jsdom + live RPC)

Harness: `/tmp/jsdom-test/smoke2.mjs` — loads `http://127.0.0.1:8931/index.html`
(Python `http.server`), drives `window.Inspector` against the live RPC.
(jsdom needed Node's `fetch`/`AbortController`/`AbortSignal` injected — a jsdom-only
quirk, not an app issue; real browsers have them natively.)

| # | Step | Result |
|---|---|---|
| S1 | Connect: chain 196, block 77,003,995, gas 0.020 gwei, `cpuCount` 456 | **PASS** |
| S2 | XOR example: explanation "XOR gate…", sim in=3 → 0, on-chain verify **MATCH** (in=3, in=1) | **PASS** |
| S3 | ViperX #1: explanation "x ≤ 2000" (exhaustive 65,536 local), sim 500 → 1 **MATCH**, 2500 → 0 **MATCH** | **PASS** |
| S4 | XOR full truth-table check: **ALL 4 VECTORS MATCH** (exhaustive, on-chain) | **PASS** |
| S5 | REF c106: sim 0x1f → 0x04, on-chain verify **MATCH** | **PASS** |
| S6 | LATCH c101: step sim + on-chain verify **MATCH** (incl. new state) | **PASS** |
| S7 | Adder: 200+100=300 ✓; edge-case table 7/7 ✓ (0+0, 255+1→256, 255+255→510, 127+128, 200+100, 1+1, 85+170→255) | **PASS** |
| S8 | Browse: first 20 CPUs listed (#0 OnlyTestXLayer, 106 ckts); opening CPU0 lists **all 106 circuits** | **PASS** |

App bug found by the smoke test and fixed: unguarded `scrollIntoView()` call in the
adder example (missing in jsdom; harmless in real browsers) — now feature-checked.

Also verified: `node --check` passes for `app.js` and `tapeout.js`; all three files
serve HTTP 200 locally; the vendored `vendor/ethers.umd.min.js` (v6.17.0, 526 KB) loads.

## 3. What was NOT tested

- **No real-browser test.** The app was exercised in jsdom, not in Chrome/Firefox.
  A human should open it in a real browser and click through the XOR and ViperX
  examples once (takes ~2 minutes). The demo-video recording will cover this.
- **No anvil mainnet-fork rehearsal** of taping out the adder (Foundry not installed
  in this sandbox; tape-out itself is out of scope — no real OKB may be spent without
  Shunn's approval). Rehearsal commands for later:
  `anvil --fork-url https://rpc.xlayer.tech --chain-id 196`, then `createCPU` →
  mint 72 NAND → `tapeout(netlist, 16, 9)` with value exactly `TAPEOUT_FEE()` (re-read live).
- **No tape-out, no mainnet spend, no submission.** The adder netlist is generated and
  proven locally only; it has no circuit ID and no processor address yet.
- **Factory fee units** (`deployFee` 10,000,000 / `protocolFee` 1,000,000 raw) remain
  unverified — the app labels them as such and never quotes them as OKB amounts.
- On-chain **exhaustive** verification in the app is capped at nIn ≤ 8 (256 calls);
  larger circuits use boundary + random vectors. This is a deliberate RPC-load cap.

## 4. How to re-run

```bash
cd ~/workspace/extra-jobs/xlayer-tapeout/inspector
python3 -m http.server 8931        # then open http://127.0.0.1:8931/
node --check app.js && node --check tapeout.js
# Node core tests (needs ethers in /tmp/xlayer-spike/node_modules):
cd /tmp/xlayer-spike && node harness2.mjs && node harness3.mjs
# jsdom app smoke test (needs /tmp/jsdom-test/node_modules):
cd /tmp/jsdom-test && node smoke2.mjs
```
