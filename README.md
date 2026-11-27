# TapeOut Circuit Inspector & Verifier

Static web app for the X Layer TapeOut Accelerate 2026 hackathon. Browse TapeOut CPUs,
decode + simulate + explain any circuit, and verify the simulation against on-chain
`eval()`/`step()`. No build step, no backend, no wallet — all reads are free `eth_call`s.

## Run

```bash
python3 -m http.server 8931   # in this folder
# open http://127.0.0.1:8931/
```

Or deploy the folder to any static host (Vercel, GitHub Pages, DeWEB).

## Files

- `index.html` — UI (dark terminal style)
- `app.js` — chain reads (ethers v6), browse / simulate / verify / examples
- `tapeout.js` — pure simulator core (netlist decode, NAND/LATCH/REF eval + step,
  8-bit adder generator, plain-language explainer). No dependencies; also `require()`-able in Node.
- `vendor/ethers.umd.min.js` — ethers.js v6.17.0, vendored so the app has no external
  script dependency (CDN equivalent: jsdelivr `ethers@6.17.0/dist/ethers.umd.min.js`)
- `TESTS.md` — live test evidence (Node harnesses + jsdom app smoke test)
- `DEMO_SCRIPT.md` — ≤3-min demo video script
- `SUBMISSION.md` — submission draft (description, addresses, pre-submit checklist)

## Notes

- Inputs are encoded **little-endian** (500 with 16 inputs is `0xf401`) — see TESTS.md §1.
- Bulk RPC reads are capped at 4 concurrent with retries; the public RPC throttles bursts.
- Nothing here deploys, tapes out, or spends anything. The 8-bit adder is generated and
  proven locally only; taping it out needs a fork rehearsal + Shunn's approval + real OKB.
