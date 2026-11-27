# SUBMISSION.md — X Layer TapeOut Accelerate 2026 (draft, not submitted)

## Project

**TapeOut Circuit Inspector & Verifier** — a static web app that browses every TapeOut
CPU on X Layer, decodes any circuit netlist into a NAND/LATCH/REF graph, simulates it
in the browser, explains it in plain language, and verifies the simulation against the
on-chain `eval()`/`step()` (green match / red mismatch with the differing vector).
Plus our own circuit: an 8-bit ripple-carry adder (72 NAND, 0 LATCH), generated in-app
and proven against all 65,536 input pairs locally.

- **Live URL:** _TODO — deploy `inspector/` to static hosting (Vercel / any static host /
  DeWEB) and paste the URL here. The app is dependency-free except the vendored
  ethers.js; it is a plain static site with no build step and no backend._
- **Demo video:** _TODO — record per `DEMO_SCRIPT.md` (≤ 3 min), upload (YouTube), paste link._
- **Processor contract address / circuit ID:** _not applicable yet._ The Inspector is a
  tool that "uses TapeOut circuits, contracts, and on-chain data on X Layer" (an allowed
  entry shape per the hackathon rules/FAQ, which explicitly allow building on existing
  processors and running the UI off-chain). It needs no processor of its own.
  Our adder's tape-out is a stretch goal: it needs a local anvil mainnet-fork rehearsal
  first, then a real mainnet tape-out (~0.01–0.02 OKB total incl. `createCPU` + mint +
  0.0013 OKB tape-out fee) **only with Shunn's explicit approval and OKB**. If that
  happens before the deadline, add its processor address + circuit ID here.

## Purpose, users, revenue

**Problem.** TapeOut has no explorer that decodes a netlist, no in-browser simulator,
and no way to check a circuit does what its author claims before trusting it — a real
gap when circuits gate money (e.g. ViperX's Risk Guardian, which blocks leveraged
trades). **Users:** circuit developers (check a netlist before paying the tape-out
fee), auditors (verify a risk/settlement circuit), traders (see the exact rule that can
block a trade). **Revenue:** free core (reads are free `eth_call`s); paid verified-audit
reports, a pro tier (saved verification reports, CI-style checks), and sales of our own
taped-out building-block circuits (adder first). **Cost to users:** $0 for all inspection
and verification.

## How it works (setup)

- Static site: `index.html` + `app.js` + `tapeout.js` (+ vendored `vendor/ethers.umd.min.js`
  v6.17.0). No build step, no backend, no wallet, no accounts.
- Data: X Layer mainnet RPC `https://rpc.xlayer.tech` (chain 196), factory
  `0x1f09daefa827f02cbb40967cc91b259763760761`.
- Run locally: `cd inspector && python3 -m http.server 8931` → `http://127.0.0.1:8931/`.

## Addresses (all verified live 2026-11-27, block 77,003,365+)

| What | Address |
|---|---|
| TapeOut factory (proxy) | `0x1f09daefa827f02cbb40967cc91b259763760761` |
| CPU #0 — OnlyTestXLayer (106 circuits) | `0x839bdD6fa7A66416A609A735e11DE5411B98574e` |
| ViperX Risk Guardian (VXRG, 4 circuits) | `0xb57b56034e2dc25161e2512CfC40b24EA3bee1Fb` |
| ViperX tape-out fee (read live) | 0.0013 OKB |

## Verified claims (evidence in TESTS.md)

- XOR (CPU0 #1): 4-NAND netlist decoded; truth table 00→0, 01→1, 10→1, 11→0; local == on-chain.
- ViperX #1–#4: exhaustive local truth tables (65,536 inputs each) recover the exact
  rules (leverage ≤20x, slippage ≤2%, drawdown ≤25%, cooldown ≥10s); 21 on-chain spot
  vectors per circuit match local simulation.
- REF circuit CPU0 #106 (30 REFs, 90 flattened gates) and stateful CPU0 #101
  (2 latch bits via REF, `step()` walk) both verify local == on-chain.
- 8-bit adder: 72 NAND, 504-byte netlist, exhaustive 65,536-pair check passes.
- **Not claimed:** no tape-out has happened; no fork rehearsal yet; factory fee units
  (`deployFee` 10,000,000 / `protocolFee` 1,000,000 raw) are unverified; no real-browser
  test yet (jsdom only) — the demo recording covers the real-browser pass.

## Checklist before submitting (deadline 7 Dec 2026 23:59 UTC = 8 Dec 06:59 Saigon)

- [ ] Deploy `inspector/` to a public static URL; smoke-test the live URL (XOR + ViperX #1 verify).
- [ ] Record the ≤3-min demo video per DEMO_SCRIPT.md; upload; add link above.
- [ ] (Optional, needs Shunn's OKB + approval) Anvil fork rehearsal → tape out the adder
      on mainnet → add processor address + circuit ID above.
- [ ] Re-read `TAPEOUT_FEE()` and factory fees live on submission day (contracts are
      upgradeable; fees can change) and update the numbers above if they moved.
- [ ] Fill in the submission form's purpose/users/revenue fields from this file.
