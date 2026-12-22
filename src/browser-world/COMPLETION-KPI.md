# Daily browser completion without hints

S: Browser actors already write correlated step receipts and explicit completion markers.
C: Successful individual actions do not prove a task completed without human help.
Q: How can daily reports expose completion without another outcome ledger?
A: Run `eln work browser world kpi --day YYYY-MM-DD --json` for one UTC daily row;
without `--day`, it reports today. This is an on-demand report, not a new scheduler.

The denominator is actor/run pairs whose first task step occurred on that UTC day.
Failures and unfinished tasks remain in it. The numerator requires a successful final
`run-complete` receipt with no recorded hint, handoff, takeover or decision card.
Duplicate completion markers do not add tasks. Cross-midnight completion updates the
original start-day cohort. Empty days have `rate: null`, never a fabricated success.
Uncorrelated legacy steps are reported separately; they cannot establish task identity.

Record external human assistance with `eln work browser world hint <actorId> <runId>`.
It stores no hint content. This metric measures recorded assistance, not undetectable
out-of-band advice. Decision cards conservatively count as assistance, including 2FA;
there is no inferred 2FA exemption without typed evidence.

Observation: JSON exposes numerator, denominator, assisted tasks and uncorrelated steps.
Decision basis: the shared step ledger is the source; rates are fractions from 0 to 1.
Recovery/handoff: inspect `world steps --run <id>`; fix missing actor/run correlation or
record a missed hint, then re-read the row. No duplicate KPI ledger needs repair.

Proof: `supervisors/GOAL-BROWSER-COMPLETION-NO-HINT-KPI-PROOF` injects receipts through
StepLedger and executes the public hint/KPI commands. Removing assistance filtering
changes the pinned rate from 1/8 to 4/8 and fails. Process lifecycle edges are n/a:
this reporting path spawns no children.
