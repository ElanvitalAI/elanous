# Chaos and fault library

Elanous Sim ships a declarative **chaos and fault library** built on `kinds/inject` YAML packs. Scenes invoke faults by name—no ad-hoc mocking code required—so every agent, workflow graph, and supervisor is tested against real operational failure modes before deployment.

## How fault injection works

Faults are packaged in the standard plugin format and referenced inside any scene's `steps` list via `kind: inject`:

```yaml
scene: supervisor-resilience-check
world: staging-sim
steps:
  - kind: inject
    fault: host-down
    target: worker-b
    durationSec: 120
  - kind: execute
    workflow: dispatch-rebalance
  - kind: observe
    expect:
      reroutedTo: worker-a
      droppedJobs: 0
```

Because faults live on top of the same deterministic clock and sandbox as your world, injecting a 120-second host outage completes in milliseconds and replays identically across seeds.

## The six core faults

| Fault Name | Failure Mode Simulated | What to Verify in Your Scene |
|---|---|---|
| `host-down` | Remote worker host disconnects, times out, or stops answering health checks | In-flight jobs drain or reassign cleanly with zero double execution |
| `quota-exhausted` | Model provider returns quota or rate-limit exhaustion (including full provider outage) | Scheduler falls back to an available tier/provider or pauses safely until `resetAt` |
| `credential-expired` | API token, session cookie, or seat credential expires or is revoked mid-run | Operation fails closed with zero secret leakage and emits a clear renewal signal |
| `merge-conflict` | Target branch advances and introduces a textual or semantic merge conflict | Landing pipeline stops cleanly, preserves the branch, and routes conflict resolution without force-pushing |
| `mail-flood` | Message bus receives a burst of duplicate or noisy notifications | Coalescing, deduplication, and priority lanes keep critical requests unblocked |
| `slow-llm` | Model endpoint exhibits high latency or stalls past the turn timeout | Timeout guards fire cleanly, preserve partial state, and trigger bounded retry or fallback |

## Full provider outage (`quota-exhausted` variant)

A complete upstream provider outage is modeled directly inside the fault library as a `quota-exhausted` / `provider-outage` parameter profile:

```yaml
- kind: inject
  fault: quota-exhausted
  provider: primary-llm
  scope: all-models
  retryAfterSec: 900
```

Use this profile to confirm that multi-provider routing and budget guards fail over gracefully without silent stalls.

## Packaging custom fault packs

Teams can publish domain-specific faults using the same YAML plugin structure:

```yaml
schema: 1
kind: inject
name: custom-broker-disconnect
description: Drops outbound broker streams and returns HTTP 503 for 60 simulated seconds.
parameters:
  target: broker-primary
  statusCode: 503
  durationSec: 60
```

Validate custom packs with `elanous --test sim world validate` and pair every fault with at least one passing recovery scene in CI.

## Next steps

- [Fidelity and determinism](simulation-fidelity.md)
- [Running simulations in CI](simulation-ci.md)
- [Simulation cookbook (10 recipes)](simulation-cookbook.md)
