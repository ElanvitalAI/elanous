# Daily desktop regression

A: The scheduler runs the existing real-host desktop suite at 09:00 UTC each day.
It stores the gate table and creates blocked repair cells for every non-passing
OS/slot/flow on the current board. The board's contract intake drafts their
contracts; no failure is claimed repaired automatically.

S: The desktop suite previously ran at release cuts.
C: Between cuts there was no daily receipt or automatic failure-cell handoff.
Q: How can scheduled retries retain evidence without repeating desktop actions?
A: A per-day receipt is saved before handoff. Retries reuse it, deduplicate cell
IDs, and drain pending handoffs from earlier days against their original board.

Observation: `desktop-scenario-suite/daily/<UTC day>/daily.json` contains the
cut, gate table, board and handed-off cell IDs; `latest.json` is scheduler evidence.
Judgment: the existing suite's verdict and failed step/frame determine the cells.
Recovery: a board-write failure retains evidence for the next tick. Missing hosts
remain `missing`. A concurrent run is refused by `daily.lock`; after a process
crash, inspect `daily.lock/owner.json` and confirm its process is gone before
removing that lock and retrying. A completed suite ledger is reused on recovery;
an interrupted suite without a gate table is rerun. Real hardware availability
and the existing SSH desktop-scenario subsystem remain deployment prerequisites.

Proof: `supervisors/GOAL-RTCU-DESKTOP-SCENARIO-SUITE-NEXT-PROOF` injects synthetic
host replies through the production suite and daily entry point. Suppressing the
failure-cell filter turns the scene RED. Process lifecycle changes are n/a: this
slice reuses the existing host transport and introduces no child-process manager.
