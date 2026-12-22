# Windows office briefing rehearsal — 01-08

S: The briefing needs one Windows captain driving three office PCs concurrently.
C: Fan-out and receipt reduction are landed; Windows sub-captain and remote Skydive adapters are still integration dependencies.
Q: What can be rehearsed now, and what evidence makes a real-machine take acceptable?
A: Run the pinned simulation now; use the checklist below once the adapters and WIN-VIRTUAL-OFFICE-CLONES are available.

The adjacent YAML is the scenario source. `src/rtcu/office-demo.ts` is its executable entry point;
`OfficeAdapter` is the explicit W77/W78/W80 integration seam. No live transport is supplied by this pack.

## Reproduce the simulation

```sh
bun test src/ux-sim/sim-world/supervisors/GOAL-SKYDIVE-WIN-OFFICE-DEMO-SCENE-PROOF.sim.test.ts
```

The pack registers success, host loss, UAC and stop-latch scenes with pinned expectations.
Each scene writes one text card and one JSON card into its isolated universe and emits
`office.plan`, `office.result`, and `office.capture` events for replay. Test teardown removes
these universes; use the SimKit receipt/event capture when retaining a rehearsal.
Fake members and frame references are labelled simulation; they are not Windows evidence.

## Real-machine runbook (integration pending)

1. Resolve the captain and three ready clones from current world facts using the YAML selector.
   Obtain VM and clean snapshot identities from WIN-VIRTUAL-OFFICE-CLONES, never copied host names.
   Reserve those clones for this take; retain their initial snapshot and power-state receipts.
2. On each clone, run the landed Windows doctor/readiness checks. Record the private PS7
   7.6 LTS path or the 5.1 fallback result. Provision the restricted JEA endpoint once with
   administrator consent. Require HTTPS or Kerberos and an allowlisted preparation operation.
3. Bind `OfficeAdapter.prepare` to the sub-captain's PS/COM/CIM preparation operation;
   bind `verify` to remote Skydive's first-screen verification and redacted screen-ledger receipt.
   Bind `gate` to current supervisor verdict, stop latch and secure-desktop observation.
   Adapters must recheck gates at action time, bound remote calls, cancel on host loss,
   and report unavailable rather than fabricate evidence. Do not run with placeholder adapters.
4. Invoke `runOfficeDemo` with the YAML request, the selected world facts, the bound adapter,
   and an observer that persists the plan/result events. The L0/L1 planning wrapper supplies
   those facts; this slice resolves the registered request deterministically without an LLM.
   Save the returned JSON and `renderOfficeDemo` text as the take's single result card.
5. For Atelier Motion, record the captain's request and plan, then three synchronized member
   panels, then the result card. Keep run ID, head, UTC start/end, per-PC receipt and redacted
   capture references together. Use only synthetic office content. Never capture a secure desktop.
6. Repeat with one disconnected clone and with a stop latch raised after preparation.
   Successful siblings must remain on the card. For UAC, pause as needs-human; a person approves
   locally and starts a new run. Never send screen input across UAC or use an elevated workaround.
7. Report wall-clock end-to-end seconds, PCs succeeded, and the take's observed human touches.
   The card counts zero completed touches because this slice never resumes a human handoff;
   `humanTouchesRequired` counts pending UAC requests. Record actual approvals separately across
   reruns. Do not describe simulation time or pending requests as measured live performance.
8. In a finally/cleanup step restore every clone to its recorded snapshot and power state using
   the landed `withSnapshot` transport. A failed restore invalidates the take; quarantine that
   clone and hand its receipt to the virtual-office owner before reuse.

Observation: plan/result events, per-PC rows and redacted screen references.
Judgment: success requires verification plus a frame reference and an unretracted supervisor verdict.
Recovery/handoff: preserve siblings, stop the affected member, request local UAC consent, retain failure receipts.
Remaining: live transport wiring, clone provisioning, visual three-panel compositor, and actual Windows/Motion take.
Process lifecycle cases (setsid, double-fork, sync-busy, reaper, Windows child cleanup, inherited-fd)
are not applicable to this slice: it launches no processes; W77 owns the worker lifecycle evidence.
