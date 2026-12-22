# Sparse accessibility visual assistance

S: Desktop snapshots already expose AX text and screenshots already use guarded CDP.
C: Empty trees and unnamed canvas controls leave the agent without useful page content.
Q: Can the same snapshot door supply visual context and complete an image-only task?
A: Full-page snapshots below the YAML minimum named-content count include a PNG. Root document titles, ignored nodes and suppressed field-value descendants do not count. Scoped snapshots remain text-only; useful named content avoids capture.

Observation: `namedContentNodes` and `visionFallback.reason` accompany the result. Existing bridge/step logs record the operation; the sim records `browser.accessibility.proof`.
Decision basis: the named-content threshold comes from `graphs/policies/browser-accessibility.yaml`, clamped to the snapshot line budget. No extra model is selected.
Recovery and handoff: capture errors remain failures; protected-page and drive guards run for the capture. A handoff discards late pixels. Ambiguous visual targets require a human handoff.

Proof: the registered supervisor scenes inject synthetic CDP events through the desktop tool runtime and `BrowserPane.agentAction`. Three seeds (7, 41, 97), each twice, cover an image-only gallery task, empty AX tree, empty screenshot, and in-flight handoff. Rich/scoped reads do not capture. Each scene has a pinned green expect row.
Mutation: force the early text-only return in `snapshotWithVision`; the unchanged gallery scene becomes `regression` (test exit 1). Restore the branch and it passes.

Limits: the synthetic visual actor recognizes two pinned PNGs; live renderer fidelity and general-purpose model vision remain live-only. The companion browser keeps its existing explicit screenshot path. Process lifecycle edges (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) are n/a because this change launches no processes.
