# Landing-rate watch counterfactual evidence

Changes: tests only — this repair records proof-only counterfactual evidence for SCENE-RATE-MISS-OPENS-ONE-REPAIR; no product line changes.

HQ handoff: add this exact line to the actual PR #57992 body: `Changes: tests only — this repair records proof-only counterfactual evidence for SCENE-RATE-MISS-OPENS-ONE-REPAIR; no product line changes.` A line in this file is not a substitute for the PR body. Then rerun review and light pregate on the shipped head and remove draft after they pass; none of those remote actions was performed here.

Local recovery: merged the locally available origin/main `4bd252a84a` without conflicts; the remote PR body and same-head receipt remain unverified.

Local recovery: merged origin/main `e1414312d023` without conflicts. No GitHub access was used; the PR body, draft status, review and same-head pregate remain for HQ to update and verify.

Local merge evidence: origin/main `d8a9690720` merged without conflicts into `90baa64adc56`. On that merged head the scene passed 5/5 seeds on both engines (digest `035d3e7bd67a`); this is not a same-head landing receipt for a later commit.

Additional local merge: origin/main `395143cf27ae` was merged without conflicts into `a02dd58fa1b3`. At that head the command below reported 5/5 seeds on both engines, digest `035d3e7bd67a`, rc 0. This measures the scene, not the PR body, review, pregate, draft status, or landing; HQ must update the actual PR body and re-run those checks at the final shipped head.

Command: `bun bin/elanous.mjs sim run ops/FAIL-STRUCT-9AA42639F3500E42032A-27 --cell SCENE-RATE-MISS-OPENS-ONE-REPAIR`.
Baseline head `24f10b04a655`: seeds 1–5 pass on both engines. The following are separate temporary product mutations, restored immediately after each run; they are counterfactual mutations, not removal of a fix introduced by this commit. Each failed all five seeds on both engines.

| Check | Temporary mutation | Seed 1 failure |
|---|---|---|
| One repair after 2 misses | Register a second uniquely named repair when the first is registered | Expected 1 landing-rate repair after 2 misses; observed 2 |
| One repair after 13 misses | Remove the open-repair lookup in `liveSurgery.repair` | Expected 1 landing-rate repair after 13 misses; observed 3 |
| Refusal reaches owner | Remove the refusal mail in `watchHeal` | Expected one owner line naming HEAL-FIX-LANDING-RATE-BELOW-TARGET-; observed [] |
| Refusal identifies repair | Remove the repair ID from the refusal mail | Expected one owner line naming HEAL-FIX-LANDING-RATE-BELOW-TARGET-; observed ["Could not open repair for watch:Landing rate below target:main."] |
| No repeated refusal on next look | Add another refusal mail when retrying the debt | Expected the same single refusal line on the next look; observed ["Could not open repair HEAL-FIX-LANDING-RATE-BELOW-TARGET-2612220152 for watch:Landing rate below target:main.","Could not open repair HEAL-FIX-LANDING-RATE-BELOW-TARGET-2612220152 for watch:Landing rate below target:main."] |
