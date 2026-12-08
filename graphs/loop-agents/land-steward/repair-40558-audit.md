# PR #40558 landing repair audit

Snapshot: 2026-12-08 08:52 UTC. Fetched `origin/main` and `pull/40558/head` directly; no checkout or modification of the PR branch. Audit worktree `hand-agy-1/land-repair-40558-1-20261208` starts at fetched main.

- Fetched main: `84a2044e6d69e9b54b6aebb57f1eb238c4fd4760`
- Fetched PR head: `2bf1b2745c7f76c7b555648d99bd55ef10dd174c`
- Merge base: `589a7feab09d43d6aab0fac498e58b3100545c7c`

## Supersession assessment

**Not superseded on the evidence inspected.** PR head `src/loop-agent/v3/evolve.ts` describes and implements `proposeFromRetro`: `evolve.tunable` plus active failure lessons and measured failing journal rows create bounded numeric policy proposals, with one open proposal per policy, and describe `proposal ls|show|apply|reject` backed by `src/loop-agent/v3/agent-overlay.ts`. Those files (`src/loop-agent/v3/evolve.ts`, `src/loop-agent/v3/evolve.test.ts`, `src/loop-agent/v3/agent-overlay.ts`, and `src/loop-agent/chat-intents.ts`) do not exist on this main snapshot. Main `src/loop-agent/cli.ts:246-260` writes and lists retros via `writeRetro`/`readRetros`; the inspected command path does not create these proposals.

Main does have a **different** evolution-card proposal system: `src/loop-agent/cli.ts:378-450` uses `v3/evolution-patterns.js`, lists EP cards, and handles `ls`, `measure`, `approve`, `edit`, `reply`, and `ignore`; its fallback rejects other verbs. Therefore `proposal ls` exists, but it lists the different EP store, and the requested numeric-policy proposal `show`, `apply`, and `reject` are not implemented in this main CLI branch. Similar names do not establish functional equivalence. PR head CLI includes both systems and advertises both verb sets, so conflict-free textual auto-merge of CLI alone is not proof of semantic compatibility; reconciliation must preserve both stores and command dispatch.

## Conflict inventory

Read-only `git merge-tree --write-tree <main> <PR-head>` exited 1 (resulting tree `0996af4f969e0406b9f94971c9e43d6a6199e114`). Exactly one unmerged path was reported: **content conflict `src/loop-agent/v3/agent-yaml.ts`** (stage 1 `753f6e2968f13885a9a7bf921baec330f66a455f`, main stage 2 `86cac12e2fe17af0ecad584180c747505e38218d`, PR stage 3 `a64b0af68a24607286c95b4b8da976935a7c656a`). Git also auto-merged `src/loop-agent/cli.ts`, `src/loop-agent/runtime.ts`, `src/loop-agent/v3/learn-knowhow-node.test.ts`, `src/loop-agent/v3/supervisor.ts`, `src/ux-sim/worlds/expect/supervisors.json`, and `src/ux-sim/worlds/sim-world-supervisors.yaml`; auto-merge is not a semantic validation. Inventory is only valid for the pinned SHAs above.

## Blocker / next action

Cannot merge as-is: stack on or wait for `#40556` (`agent-overlay.ts`) if still required, resolve the `src/loop-agent/v3/agent-yaml.ts` conflict on an authorized repair branch, and explicitly verify interaction of the two proposal command systems, retro generation, overlay safety, and authorization with focused tests against freshly fetched main. This audit does not modify the PR branch or perform a merge; it makes no claim that the PR is otherwise ready.
