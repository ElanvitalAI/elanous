# Office QA

Two slices live here: the recipe walks each clone runs, and the daily farm scheduler that drives them.

## Office QA recipe walks

S: The desktop recipe runner already selects API before screen targets, replays
stored recipes and writes repair rows when the UI changes.
C: Daily clone QA needs three ordered recipes per clone, concurrent clone walks,
per-step capture receipts and a bounded update-feed wait.
Q: How can the daily farm consume those guarantees without another executor?
A: Call `runOfficeQaFarm` with distinct `OfficeClone` ports from scoped world facts.
It runs installer → onboarding → auto-update serially per clone and clones in parallel.

Observation: the awaited `emit` port receives capture handles, wait reasons and
terminal results; the existing recipe store retains replay/repair evidence.
Decision basis: recipe intents and feed limits come from `graphs/policies/office-qa-walk.yaml`.
Recovery/handoff: changed UI uses existing replanning; feed timeout stops that
clone's walk; secure desktop returns `needs-human`; a stop latch prevents inputs.
The adapter must enforce the stop latch atomically at execution as well.

Integration boundary: `blocked=needs SKYDIVE-REMOTE-WIN-ACT` for live remote
execution and `blocked=needs WIN-VIRTUAL-OFFICE-CLONES` for clone provisioning.
This slice does not open a new live execution mode. The existing runner's mode
checks remain enforced; API drive is not accepted because it bypasses per-step
captures. No native Windows execution is claimed by the synthetic-frame proof.
The daily farm must supply scoped capture persistence, supervisor verdicts,
recipe stores and a feed port that honors AbortSignal. Only handles enter receipts.

Proof: `bun test src/ux-sim/sim-world/desktop/office-qa-installer-walk.sim.test.ts`.
Five registered scenes cover three concurrent clones, repair, slow feed, secure
desktop and stop. Removing capture emission from the source makes the same proof RED.

## Daily office QA farm — scheduler slice

S: The Windows gate already defines Windows-touching paths and machine receipt fields.
C: WIN-VIRTUAL-OFFICE-CLONES and the office Skydive adapter are not present in this checkout.
Q: Which behavior can be verified without manufacturing machine evidence?
A: `farmScheduler` accepts daily and landed events and drives explicit `FarmPorts`. The desktop
SimKit pack injects both events at that entry, including boot loss, stale bases and missing builds.

Observation: one committed receipt per deduplicated event, stage capture handles, per-clone
machine-shaped rows, safe reason codes and recovery outcomes.
Decision: YAML bounds allocation and snapshot freshness; the existing Windows gate policy
filters landed paths. Failed clones do not cancel siblings. Missing builds are skipped receipts,
not successful machine evidence. A receipt without clones cannot pass.
Recovery/handoff: revert every failed clone; record needs-human if reversion fails. The adapter
must stop input on UAC/secure desktop, obey supervisor verdicts and the stop latch, and bound
all operations with cancellation-aware deadlines.

Integration remains blocked=needs WIN-VIRTUAL-OFFICE-CLONES. Bind Automations daily and
landed-PR subscriptions to the scheduler after installing a live adapter. `once` must implement
org-scoped durable deduplication and leases; `commit` must atomically persist the farm receipt
and its N judge rows. The adapter must verify the feed build's commit before attributing results
to a landed head. Do not write individual clone results to `winStore` in succession: a final
passing clone could mask an earlier failure. Publish the aggregate result only after all rows
are committed; skipped runs cannot satisfy WIN-REAL-MACHINE-GATE.

No live adapter, scheduled daily run, real clone execution, or judge publication is claimed by
this slice. The synthetic port is used only by tests. Customer inventory and credentials remain
in org scope; ports accept opaque handles and never persist remote exception text.
