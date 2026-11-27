# DEMO_SCRIPT.md — TapeOut Circuit Inspector & Verifier (≤ 3 min video)

Target length: **~2:45**. Record in one take over the live app at the deployed URL.
No wallet connection anywhere in the video — every click is a free read.
Spoken text is timed for a calm pace (~140 wpm). Bracketed notes are actions, not speech.

---

## 0:00–0:20 — The problem (20 s)

> "TapeOut turns the blockchain into a silicon wafer: every circuit is just NAND gates
> and latches, taped out as an NFT. But once a circuit is on-chain, how do you know
> what it actually does? There is no explorer that decodes a netlist, no simulator,
> and no way to check a circuit does what its author claims — before you trust it
> with real money. So I built one."

[Show the app header + factory panel: 456 CPUs, chain 196, connected.]

## 0:20–1:20 — Live demo, part 1: browse + explain + simulate (60 s)

> "This is the Circuit Inspector. It reads X Layer mainnet directly — no wallet, no
> backend, every call is a free eth_call. Here are all 456 TapeOut CPUs. I'll open
> CPU zero, TapeOut's own test processor, with 106 circuits."

[Click "Load CPU list", click CPU #0, circuit list fills.]

> "Take circuit one — the reference XOR, four NAND gates. The app decodes its netlist
> byte by byte, explains it in plain language — 'XOR gate' — and simulates it in the
> browser. Input three, that's binary one-one… output zero. Correct."

[Click the XOR example card; toggle bits to 11; click "Simulate locally" → out 0.]

> "And it works on real risk circuits, not just toys. This is ViperX's Risk Guardian —
> a live hackathon processor that gates leveraged trades. Circuit one passes when
> leverage is at most twenty-x. Five-x… passes. Twenty-five-x… fails. The app worked
> that rule out itself, by running the full 65,536-entry truth table locally."

[Click ViperX #1 card; the explanation "x ≤ 2000" is visible; set input 500 → simulate → 1;
set input 2500 → simulate → 0.]

## 1:20–2:05 — Live demo, part 2: verify + our own circuit (45 s)

> "Simulation is only half the story. The verifier runs the same inputs against the
> on-chain eval function and diffs them. Green means the circuit on-chain is exactly
> the circuit I simulated. Four out of four vectors match — exhaustive."

[Click "Verify current input on-chain" → MATCH pill; click "Full truth-table check" → ALL 4 VECTORS MATCH.]

> "The app also handles the hard cases: circuits that reuse other circuits through
> REFs, and sequential circuits with latch state, stepped against on-chain step().
> And it ships our own design: an 8-bit ripple-carry adder — 72 NAND gates, generated
> here, proven against all 65,536 input pairs locally. Two hundred plus one hundred…
> three hundred, carry set. It is ready to tape out; the tape-out itself is one
> transaction, about a thousandth of an OKB, once the fork rehearsal passes."

[Click REF demo card → verify MATCH; click adder card → 200+100=300; show edge-case table.]

## 2:05–2:45 — Users, business model, TapeOut integration (40 s)

> "Who is this for? Anyone who tapes out, audits, or builds on TapeOut circuits —
> developers checking their own netlist before paying the tape-out fee, auditors
> verifying a risk guardian before trusting it, and traders who want to see the rule
> that can block their trade. It is free to use — reads cost nothing — and it earns
> by selling the thing it proves: verified circuit audits, a pro tier with saved
> verification reports, and our own taped-out building blocks, starting with the adder.
> Everything you saw runs on TapeOut primitives — factory CPUs, circuit netlists,
> eval and step — on X Layer mainnet, plus the DeWEB-ready static build. Thank you."

[End card: app URL + factory/CPU addresses.]

---

## Recording checklist

- [ ] Deploy the app first (see SUBMISSION.md) and record against the **live URL**, not localhost.
- [ ] Before recording, re-run the XOR + ViperX #1 verifies once (RPC must be up).
- [ ] Keep the mouse slow; let each MATCH pill stay visible ~2 s.
- [ ] No wallet prompt should ever appear — if one does, stop: that is not part of this app.
- [ ] Export ≤ 3:00, 1080p, captions on. File: `demo-3min.mp4`.
