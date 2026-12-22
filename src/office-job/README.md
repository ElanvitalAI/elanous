# Verified office relay handoff

Situation: grant relay files already exist; an office job must hand an artifact from one worker to another.
Complication: a downloaded file may be corrupt, or the receiving worker may be offline.
Question: when may the dependent unit start?
Answer: `createOfficeRelayJobEntry` persists the handoff in the caller's user/org-scoped SQLite DB,
then verifies a bounded snapshot of the received bytes before passing that same snapshot to `startUnit`.

Observation: persisted state and `handoffCard` expose green completion, red mismatch, or amber parking with expiry.
Decision: the producer's trusted SHA-256 manifest and YAML retention/size policy govern admission.
Repair/handoff: retry parked jobs by ID until their original expiry. Re-enqueue cannot extend the TTL.
A `receiving`/`starting` row after a crash requires reconciliation; it is never automatically dispatched again.

Integration boundary: current main has no OFFICE-FANOUT-JOB or WIN-OUTBOUND-PULL-WORKER entry.
Those cells must call this entry and implement `OfficeRelayPort` on the receiving worker, using the existing
authorized grant relay or sub-captain share. The port must enforce streaming limits, supervisor verdicts,
stop latches and needs-human for secure desktop/UAC. This slice adds no transport or desktop UI route.
The desktop SimKit pack exercises the entry with a synthetic two-PC worker over the real grant file store.
