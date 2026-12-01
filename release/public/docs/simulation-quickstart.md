# Simulation: a five-minute start

Use **Elanous Sim** to exercise an agent scene inside an isolated **world** rather than against live services. This walkthrough checks how a release readiness check handles live and stale process locks and produces structured **evidence**.

## Prerequisites

- An installed `elanous` (or `eln`) CLI with the `sim world` commands. Check `elanous --version` and `elanous --test sim world --help`; available subcommands can vary by version.
- A checkout of the Elanous repository containing `docs/examples/simulation-kit/worlds/night-train-world.yaml` and `scenarios/ux-sim/night-train-dead-pid-lock.yaml`. Run the commands below from that checkout root.
- macOS with the OS network sandbox available: the declarative world runner blocks outbound network requests. Always run with `--test` against a dedicated isolated test root (for example an `elanoustest` state directory) and never against production state.

The `night-train` world ID must not already hold data you want to keep. Creating a world initializes isolated state; creation alone is setup, not proof that a scene passed.

## Step 1: Validate, create, and run

```sh
elanous --test sim world validate docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test sim world create-yaml docs/examples/simulation-kit/worlds/night-train-world.yaml
elanous --test sim world run night-train scenarios/ux-sim/night-train-dead-pid-lock.yaml
```

Stop immediately if any command exits non-zero:

1. `validate` parses and validates the world YAML without writing state.
2. `create-yaml` provisions the isolated `night-train` world and registers its simulated clock and event catalog.
3. `run` executes the scene, injecting a live PID lock and a stale (dead) PID lock, and compares observations against expectations.

### Actual installed command output

On macOS, an installed `elanous` build produces JSON evidence on stdout (exit `0`):

```json
{"pass":true,"observations":[{"event":"live-pid-lock","verdict":"already-running"},{"event":"dead-pid-lock","verdict":"ready"}],"devices":["fake-clock"],"verdict":"green","fidelity":[{"deviceId":"fake-clock","verdict":"unmeasured","failedRecordingIds":[]}]}
```

Read every field carefully:

- `pass: true` and `verdict: "green"` confirm that the scene's expectations matched the observed verdicts.
- `fidelity` explicitly reports `unmeasured` for `fake-clock`: passing a scene proves the logic under the simulated clock, not that the fake clock has been calibrated against real hardware. See [Fidelity and determinism](simulation-fidelity.md).

## Step 2: Clean up your isolated world

When you have preserved the evidence you need, remove **only** the world you created:

```sh
elanous --test sim world destroy-yaml night-train
```

`destroy-yaml` deletes that world's state directory and temporary artifacts. Never run it against a shared or unfamiliar world ID.

## Next steps

- [Core concepts: worlds, scenes, and evidence](simulation-concepts.md)
- [Working with simulation worlds](simulation-worlds.md)
- [Simulation cookbook (10 recipes)](simulation-cookbook.md)
- [Running simulations in CI](simulation-ci.md)
- [Chaos and fault library](simulation-chaos-library.md)
- [Fidelity and determinism](simulation-fidelity.md)
