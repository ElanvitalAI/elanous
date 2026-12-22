# Daily mission canary

S: The mission lifecycle already records terminal verdicts and external hints.
C: Ad-hoc runs do not give a stable daily sample; retries can hide failures.
Q: Did today's mission complete without external help?
A: The `elan-canary-mission` registry trigger runs the live mission template once per UTC day.
The goal and owner come from `graphs/policies/elan-canary-mission.yaml`; budget and organs remain owned by the template/world.

Observe history without launching work:
`bun scripts/elan-canary-mission.ts --status` (uses the effective instance root).
Run today's sample: `bun scripts/elan-canary-mission.ts`.
Each row is one attempted mission: completionRate is 0 or 1; hintFreeCompletionRate additionally requires explicitly recorded zero hints.
These are lifecycle completion measurements, not an independent content-quality score.

The day is reserved before launch, including concurrent ticks. Refusals/errors remain failed samples.
A killed runner leaves a running row with null rates and its run ID when available; inspect that run through the existing Elan status door.
Do not delete a red row to retry into green. The next UTC day takes a fresh sample; unresolved failures belong to the trigger's TC supervisor.
Logs: `elan.canary` / `daily.started` and `daily.finished`. Memory: the instance's daily SQLite ledger.
Proof: `supervisors/GOAL-M5-ELAN-CANARY-MISSION-PROOF`; removing the zero-hints condition makes both engines RED.
Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) are n/a: this slice adds no process management.
