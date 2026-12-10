# PR #40558 landing repair audit

Snapshot: 2026-12-08 14:18 UTC. Fetched `origin/main` and `pull/40558/head` directly; no checkout or modification of the PR branch. Audit worktree `hand-agy-2/land-repair-40558-1-20261208` starts at fetched main.

- Fetched main: `2d1c64aaafae0c8aca25697890b4821dfc82ea9a`
- Fetched PR head: `2bf1b2745c7f76c7b555648d99bd55ef10dd174c`
- Merge base: `589a7feab09d43d6aab0fac498e58b3100545c7c`

## Supersession assessment

**Not superseded on the evidence inspected.** PR head `src/loop-agent/v3/evolve.ts` describes and implements `proposeFromRetro`: `evolve.tunable` plus active failure lessons and measured failing journal rows create bounded numeric policy proposals, with one open proposal per policy, and describe `proposal ls|show|apply|reject` backed by `src/loop-agent/v3/agent-overlay.ts`. Those files (`src/loop-agent/v3/evolve.ts`, `src/loop-agent/v3/evolve.test.ts`, `src/loop-agent/v3/agent-overlay.ts`, and `src/loop-agent/chat-intents.ts`) do not exist on this main snapshot. Main `src/loop-agent/cli.ts:246-260` writes and lists retros via `writeRetro`/`readRetros`; the inspected command path does not create these proposals.

Main does have a **different** evolution-card proposal system: `src/loop-agent/cli.ts:378-450` uses `v3/evolution-patterns.js`, lists EP cards, and handles `ls`, `measure`, `approve`, `edit`, `reply`, and `ignore`; its fallback rejects other verbs. Therefore `proposal ls` exists, but it lists the different EP store, and the requested numeric-policy proposal `show`, `apply`, and `reject` are not implemented in this main CLI branch. Similar names do not establish functional equivalence. PR head CLI includes both systems and advertises both verb sets, so conflict-free textual auto-merge of CLI alone is not proof of semantic compatibility; reconciliation must preserve both stores and command dispatch.

## Conflict inventory

Read-only `git merge-tree --write-tree <main> <PR-head>` exited 1 (resulting tree `63c769cd87ff2461daa27bdfa246c6bfbac72e12`). Exactly one unmerged path was reported: **content conflict `src/loop-agent/v3/agent-yaml.ts`** (stage 1 `753f6e2968f13885a9a7bf921baec330f66a455f`, main stage 2 `84cfe768ea9bdee744c3ecdb796c81f1ca7d4e91`, PR stage 3 `a64b0af68a24607286c95b4b8da976935a7c656a`). Git also auto-merged `src/loop-agent/cli.ts`, `src/loop-agent/runtime.ts`, `src/loop-agent/v3/learn-knowhow-node.test.ts`, `src/loop-agent/v3/supervisor.ts`, `src/ux-sim/worlds/expect/supervisors.json`, and `src/ux-sim/worlds/sim-world-supervisors.yaml`; auto-merge is not a semantic validation. Inventory is only valid for the pinned SHAs above.

## Blocker / next action

Cannot merge as-is: stack on or wait for `#40556` (`agent-overlay.ts`) if still required, resolve the `src/loop-agent/v3/agent-yaml.ts` conflict on an authorized repair branch, and explicitly verify interaction of the two proposal command systems, retro generation, overlay safety, and authorization with focused tests against freshly fetched main. This audit does not modify the PR branch or perform a merge; it makes no claim that the PR is otherwise ready.
## LAND-REPAIR-40558-2 terminal disposition — BLOCKED (2026-12-08)

Not verified superseded: PR #40558 is OPEN at `2bf1b2745c7f76c7b555648d99bd55ef10dd174c`; the fetched main is `ebf111735f821e4e79dc074bba99a1143d3e5d94`. Main still lacks `src/loop-agent/v3/evolve.ts`, `src/loop-agent/v3/agent-overlay.ts` and `src/loop-agent/chat-intents.ts`, so the earlier non-supersession finding has not been overturned. No supersession PR comment was posted, and no PR branch push was performed.

Read-only `git merge-tree --write-tree --merge-base=589a7feab09d43d6aab0fac498e58b3100545c7c --name-only ebf111735f821e4e79dc074bba99a1143d3e5d94 2bf1b2745c7f76c7b555648d99bd55ef10dd174c` exited 1 and named exactly **one** content-conflict path: `src/loop-agent/v3/agent-yaml.ts`. The checkout is shallow, so local `merge-base --is-ancestor` cannot certify that this historic pinned base is an ancestor of the latest main; this is an explicit-base merge simulation, not a claim about an independently discovered latest merge base. `gh pr view 40558 --json files` reports **27 changed paths**, of which **19 exist on that main** and 8 are new. The cell's phrase “25 conflicting paths” is not supported by this observation: 27 changed is not 25 Git conflicts. Recheck the natural merge base in a non-shallow checkout before resolving or pushing.

**Scope expansion required from the cell coordinator before implementation.** Current cell permissions name only `graphs/loop-agents/land-steward/repair-cell.yaml` and this audit. None of the 27 PR paths below is permitted. Authorize two separately owned repair cells, each under the 16-file maximum, with the exact extra write permissions below (12 + 15); coordinate any concurrent owners before assigning them. Both must integrate with current main, preserve the existing card proposal flow, and pass focused tests and a same-head gate before a PR push/landing claim:

1. Dependency/chat/overlay cell — **12 extra paths**: `src/els/channel-log.ts`, `src/els/channel-loops.test.ts`, `src/els/channel-mentions.test.ts`, `src/kit/resource-facts/llm-accounts.ts`, `src/loop-agent/chat-intents.test.ts`, `src/loop-agent/chat-intents.ts`, `src/loop-agent/journal.ts`, `src/loop-agent/loop-agent-room.test.ts`, `src/loop-agent/room.ts`, `src/loop-agent/v3/agent-overlay.ts`, `src/ux-sim/sim-world/supervisors/chat.test.ts`, `src/ux-sim/sim-world/supervisors/chat.ts`.
2. Evolution/merge cell (after dependency handoff) — **15 extra paths**: `src/loop-agent/cli.ts`, `src/loop-agent/runtime.ts`, `src/loop-agent/v3/agent-trigger.ts`, `src/loop-agent/v3/agent-yaml.ts`, `src/loop-agent/v3/evolve.test.ts`, `src/loop-agent/v3/evolve.ts`, `src/loop-agent/v3/learn-knowhow-node.test.ts`, `src/loop-agent/v3/smart.test.ts`, `src/loop-agent/v3/smart.ts`, `src/loop-agent/v3/supervisor.ts`, `src/ux-sim/sim-world/supervisors/fixtures/run-supervisor/agent.yaml`, `src/ux-sim/sim-world/supervisors/v3-smart.test.ts`, `src/ux-sim/sim-world/supervisors/v3-smart.ts`, `src/ux-sim/worlds/expect/supervisors.json`, `src/ux-sim/worlds/sim-world-supervisors.yaml`.

Disposition is blocked for repair, not completed/superseded. This audit-only write does not modify any of those 27 paths or the PR branch.

### Exact permission request and independent subcell proposal (OP decision 2026-12-08 16:04Z)

These are **requested permissions, not permissions granted**. The counts are from `git diff --name-only 589a7feab09d43d6aab0fac498e58b3100545c7c 2bf1b2745c7f76c7b555648d99bd55ef10dd174c` and PR #40558's reported file list. The evidence column identifies the changed PR hunk/role, not a claim that the entire PR should be cherry-picked. In particular, shared `cli.ts` and scenario registry files require a single writer and reconciliation with current main.

**Proposed subcell A — dependency/chat/overlay (12 paths, cap 16):** establish the chat/overlay contract as a separately testable dependency, **without** writing `cli.ts` or any evolution paths. The integration seam is the exported chat-intent/overlay functions and channel hub; if CLI wiring proves indispensable, OP must explicitly move `cli.ts` from B to A and coordinate the sole writer (A 13, B 14), not silently add an overlapping permission. #40556 may already own this behavior: inspect its merged/current-main implementation before changing a path, and mark a path unnecessary if equivalent behavior exists.

| Extra path requested for A | Why this path is needed in PR #40558 |
| --- | --- |
| `src/els/channel-log.ts` | Adds `ws:agent-<id>`/mention routing and loop-target dispatch so a channel utterance reaches an agent. |
| `src/els/channel-loops.test.ts` | Adjusts channel voice/loop hub expectations to cover that dispatch. |
| `src/els/channel-mentions.test.ts` | Adds mention, agent-workspace, reply/thread and proposal-card acknowledgement coverage. |
| `src/kit/resource-facts/llm-accounts.ts` | Exposes raw pack loading and adjusts pack/overlay reads for chat policy corrections without losing the live overlay. |
| `src/loop-agent/chat-intents.test.ts` | Verifies chat-intent parsing/authorization and correction flows in the new chat layer. |
| `src/loop-agent/chat-intents.ts` | Implements the sentence-to-reviewed-intent layer (knowhow, policy, pack and explanation) consumed by the agent voice. |
| `src/loop-agent/journal.ts` | Records/aggregates explicit correction-failure reasons for chat's «why did it fail?» answer. |
| `src/loop-agent/loop-agent-room.test.ts` | Tests registration and introduction of voices even for agents without a v2 body card. |
| `src/loop-agent/room.ts` | Registers those agent voices and their workspace introduction lines. |
| `src/loop-agent/v3/agent-overlay.ts` | Supplies live policy overlay read/merge/write used by authorized policy changes and later proposal apply; never overwrites installed YAML. |
| `src/ux-sim/sim-world/supervisors/chat.test.ts` | Runs the SUP-CHAT-LINE simulation assertion under Bun. |
| `src/ux-sim/sim-world/supervisors/chat.ts` | Defines SUP-CHAT-LINE using real channel hub and chat intents; testable independently of proposal evolution. |

A done-when proposal: under a fresh current-main base, preserve existing agent/card and ELS behavior; focused channel/chat/overlay and SUP-CHAT-LINE tests pass; publish a **separate** same-head PR/gate receipt or document an already-landed equivalent, then hand off the API/commit SHA to B. The scenario registry is reserved to B: A can run the scene directly and must not modify the registry without a new explicit scope decision.

**Proposed subcell B — evolution/integration (15 paths, cap 16; only after A handoff):** reconcile bounded retro proposals with the existing evolution-card CLI, apply only with L0/HQ approval via A's live overlay, resolve the YAML content conflict, and run focused evolution/supervisor tests. If A is already implemented on main, B targets that landed API; no simultaneous writes to shared paths.

| Extra path requested for B | Why this path is needed in PR #40558 |
| --- | --- |
| `src/loop-agent/cli.ts` | Exposes retro/proposal commands and authorized `show/apply/reject` while preserving main's existing EP-card `ls/measure/approve/edit/reply/ignore` dispatch; main's auto-merge is not a behavioral check. |
| `src/loop-agent/runtime.ts` | Connects runtime/retro scheduling to proposal creation and effective policy values. |
| `src/loop-agent/v3/agent-trigger.ts` | Loads effective shipped YAML plus A's live overlay on wake/trigger registration. |
| `src/loop-agent/v3/agent-yaml.ts` | Declares/parses `evolve.tunable`, loads effective overlay, and resolves the **one observed textual merge conflict** with current main's agent schema. |
| `src/loop-agent/v3/evolve.test.ts` | Checks proposal threshold/bounds/deduplication, authorized apply, stale/reject, and rollback behavior. |
| `src/loop-agent/v3/evolve.ts` | Creates bounded numeric proposals from active failure lessons plus measured journal failures; never auto-applies. |
| `src/loop-agent/v3/learn-knowhow-node.test.ts` | Updates the smart-config fixture for the added `evolve` field, preserving knowhow regression coverage. |
| `src/loop-agent/v3/smart.test.ts` | Verifies tunable lint (declared action, numeric bounds, nonzero step) and current smart behavior. |
| `src/loop-agent/v3/smart.ts` | Carries the `evolve.tunable` policy/config in the v3 smart configuration. |
| `src/loop-agent/v3/supervisor.ts` | Lints/loads the effective live overlay with installed-policy parity when supervising an agent. |
| `src/ux-sim/sim-world/supervisors/fixtures/run-supervisor/agent.yaml` | Declares the `stale_record_min` tunable and failing action for SUP-V3-EVOLVE. |
| `src/ux-sim/sim-world/supervisors/v3-smart.test.ts` | Asserts the supervisor scenario list includes SUP-V3-EVOLVE. |
| `src/ux-sim/sim-world/supervisors/v3-smart.ts` | Drives the bounded proposal, approved overlay apply and stale-case supervisor simulation. |
| `src/ux-sim/worlds/expect/supervisors.json` | Adds explicit green expectations for SUP-V3-EVOLVE and the A-provided SUP-CHAT-LINE scene. |
| `src/ux-sim/worlds/sim-world-supervisors.yaml` | Registers both independent scenes with the supervisor world runner. |

B done-when proposal: start after A's handoff on fresh main; reconcile both CLI proposal stores and the YAML conflict; focused evolution/smart/supervisor and both scenario tests pass; a new same-head gate receipt and PR are handed to the landing owner. OP must authorize the 15 listed paths **only for B**, and assign distinct sequential owners. Neither subcell is authorized by this proposal to change files now; each remains within the 16-file cap.

**Reproducible explicit-base conflict evidence:** PR #40558 is OPEN at `2bf1b2745c7f76c7b555648d99bd55ef10dd174c` (GitHub `gh pr view 40558 --json headRefOid,state,files`); merge base argument `589a7feab09d43d6aab0fac498e58b3100545c7c`; observed main snapshot `ebf111735f821e4e79dc074bba99a1143d3e5d94`. `git merge-tree --write-tree --merge-base=589a7feab09d43d6aab0fac498e58b3100545c7c --name-only ebf111735f821e4e79dc074bba99a1143d3e5d94 2bf1b2745c7f76c7b555648d99bd55ef10dd174c` exited **1**, emitted result tree `0b188ccc9d93401c28b07d673091aeacb9f08b5e`, named only `src/loop-agent/v3/agent-yaml.ts`, and printed `CONFLICT (content)` for that path. This is a pinned **explicit-base** simulation in a shallow checkout, not a natural merge-base result and not evidence that all 27 changed paths conflict. Verify ancestry on full history before attempting an actual merge.
