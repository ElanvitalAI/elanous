# Office helpdesk recipe slice

S: Browser/RTCU already persist signed recipe@1 data. Windows office work needs a
symptom → diagnosis → repair → screen confirmation sequence with one receipt.

C: OFFICE-FANOUT-JOB is not implemented in this checkout. Its Windows transport,
Skydive supervisor and desktop conversation adapter cannot be claimed as live here.

Q: What can be delivered without duplicating those in-flight implementations?

A: `runHelpdesk` is the callable entry for desktop/office-job integration, also
exposed by `eln recipe helpdesk` (JSON stdin: symptom and opaque targetHandle).
It loads signed office recipe@1 envelopes from the resolved user's configuration
root (`recipes/office`); an authenticated organization owner may supply its own
root and signing key. It reuses browser envelope signing and the RTCU secret
resolver. Generic fixtures are not installed or trusted automatically.

The CLI currently has no office adapter: a matched recipe pauses with
`needs-OFFICE-FANOUT-JOB`. Unknown/ambiguous symptoms return only a diagnosis card.
The port must enforce target authorization, HTTPS/Kerberos and JEA's limited
functions, supervisor verdicts and stop latch. It accepts operation identifiers,
never scripts. UAC/secure desktop returns needs-human; it must never be automated.

Observation: one persisted receipt contains phase/layer rows and capture handles;
the debug event records run/status/reason without symptom or host data.
Judgment: both CIM and event-log evidence must support the signed finding before
repair; the final screen must match the signed expectation.
Recovery/handoff: missing evidence returns diagnosis; elevation, cancellation or
host loss pauses; mismatch writes a needs-repair row. No automatic repair retry.
A paused result is a handoff, not a resumable remote execution checkpoint.

Proof: desktop/GOAL-OFFICE-HELPDESK-SELF-HEAL-RECIPE-PROOF and five edge scenes use
synthetic office-job facts at this entry. The real Windows transport and desktop
chat wiring remain blocked=needs OFFICE-FANOUT-JOB. The scenes are not real-PC QA.
