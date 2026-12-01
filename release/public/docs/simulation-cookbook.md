# Simulation cookbook: 10 practical recipes

Each recipe below runs inside an isolated `--test` root and produces inspectable **evidence**. Replace `<scene-id>` or file paths with your own world and scene files as needed.

## Recipe 1: Verify stale-lock recovery with a fake clock

Confirm that a workflow respects active locks while safely recovering from a dead process lock:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world validate docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test="$TEST_ROOT" sim world create-yaml docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test="$TEST_ROOT" sim world run night-train scenarios/ux-sim/night-train-dead-pid-lock.yaml
elanous --test="$TEST_ROOT" sim world destroy-yaml night-train
```

**What to inspect**: `observations` must show `live-pid-lock` → `already-running` and `dead-pid-lock` → `ready`, with `pass: true`.

## Recipe 2: Run a multi-seed determinism sweep

Run the same scene across seeds `1` through `5` to catch hidden timing, ordering, or randomness bugs:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
for SEED in 1 2 3 4 5; do
  elanous --test="$TEST_ROOT" sim world run memory --seed "$SEED" || exit 1
done
```

**What to inspect**: Every seed exits `0` with identical pass counts and zero unexpected failures.

## Recipe 3: Check engine parity (`legacy` vs `graph`)

Verify that migrating a workflow onto the declarative graph runner preserves behavior identically:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world run supervisors --seed 1 --engine both
```

**What to inspect**: Both `legacy` and `graph` rows report `pass:pass` for every green scene with zero divergence.

## Recipe 4: Snapshot, mutate, and restore a world

Capture a clean baseline before running a destructive scene, then roll back cleanly:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world create-yaml docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test="$TEST_ROOT" sim world snapshot night-train baseline
elanous --test="$TEST_ROOT" sim world run night-train scenarios/ux-sim/night-train-dead-pid-lock.yaml
elanous --test="$TEST_ROOT" sim world restore night-train baseline
```

**What to inspect**: After `restore`, subsequent runs observe the exact baseline state again.

## Recipe 5: Fork a world to compare two policies

Test two competing retry or rate-limit policies from the exact same initial checkpoint:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world create-yaml docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test="$TEST_ROOT" sim world fork night-train policy-a
elanous --test="$TEST_ROOT" sim world fork night-train policy-b
elanous --test="$TEST_ROOT" sim world list
```

**What to inspect**: `policy-a` and `policy-b` evolve independently without cross-contaminating each other's evidence.

## Recipe 6: Focus on one scene during rapid iteration

Narrow a built-in suite to a single scene ID while debugging:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world run supervisors --seed 1 --only SUP-RELEASE-WINDOW-QUIET
```

**What to inspect**: Fast single-scene turnaround with full observation JSON and summary artifact path.

## Recipe 7: Inject a fault and assert fail-closed behavior

Attach a named fault from the [Chaos and fault library](simulation-chaos-library.md) inside your scene YAML and assert that the workflow halts safely instead of corrupting state:

```yaml
scene: release-gate-host-down
world: night-train
steps:
  - kind: inject
    fault: host-down
    target: worker-a
  - kind: observe
    expect:
      verdict: held-fail-closed
      corruptedArtifacts: 0
```

**What to inspect**: The scene passes only when the fault causes a clean hold or safe fallback with zero partial writes.

## Recipe 8: Record and replay model responses at zero token cost

Record live model calls once during development, then replay the cassette deterministically across CI runs with zero token spend:

```sh
# 1. Record once against a controlled test world
elanous --test="$TEST_ROOT" sim llm record --cassette fixtures/triage-cassette.json --scene scenes/triage.yaml

# 2. Replay deterministically (zero tokens, byte-identical output)
elanous --test="$TEST_ROOT" sim llm replay --cassette fixtures/triage-cassette.json --scene scenes/triage.yaml
```

**What to inspect**: Replay reports `tokens: 0` and warns immediately if prompt inputs drift from the recorded cassette.

## Recipe 9: Export structured evidence for audit and review

Archive the run summary and JSON output alongside the exact command and CLI version:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
mkdir -p artifacts/sim-evidence
elanous --version > artifacts/sim-evidence/version.txt
elanous --test="$TEST_ROOT" sim world run memory --seed 1 > artifacts/sim-evidence/memory-seed1.json
```

**What to inspect**: Reviewers can verify the CLI build, seed, observations, and `summaryPath` without re-guessing how the run was invoked.

## Recipe 10: Validate a declarative bundle before production rollout

Lint and simulate a YAML agent or workflow bundle inside an isolated world before enabling it on live hosts:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world validate docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test="$TEST_ROOT" sim world run graph --seed 1
```

**What to inspect**: Schema validation and graph suite expectations both exit `0` before any bundle change is promoted.

## Next steps

- [Running simulations in CI](simulation-ci.md)
- [Chaos and fault library](simulation-chaos-library.md)
- [Fidelity and determinism](simulation-fidelity.md)
