# Showroom Multi-Model Consensus Template (`plugins/showroom-template`)

Declarative graph template replacing the hardcoded `src/workflow-runtime/nodes/showroom.ts` executor path.

- **Topology**: `gate(fanout)` → `branches(per-model prompt lanes)` → `join` → `cap:llm-judge` / vote aggregator.
- **New kinds**: `0` (reuses core `gate`, `agent`, `branches`, `join`, and `cap:llm-judge` primitives).
- **Supported aggregators**: `first-finalize`, `majority`, `unanimous-or-escalate`, `vote_with_reasoning`.
