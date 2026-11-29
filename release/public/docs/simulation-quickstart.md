# Simulation: a five-minute start

Use a simulation to exercise a supported scenario in a test world rather than against live services. This walkthrough checks how release readiness handles live and stale process locks.

## Prerequisites

- An installed `eln` with the `sim world` commands. Check `eln --version` and `eln --test sim world --help`; availability can differ by version.
- A checkout of the Elanous repository containing `docs/examples/simulation-kit/worlds/night-train-world.yaml` and `scenarios/ux-sim/night-train-dead-pid-lock.yaml`. Run the following from that checkout's root. The examples are repository files; do not assume they are included with the installed executable. Use a checkout matching the installed version.
- macOS with the OS network sandbox available: the documented world runner blocks real network requests. Use an isolated test checkout and `--test`; do not point the test universe at production data.

The `night-train` world ID must not already contain work you want to keep. Creation writes test-world state; a successful creation is not yet a successful scenario.

## Validate, create, run

```sh
eln --test sim world validate docs/examples/simulation-kit/worlds/night-train-world.yaml
eln --test sim world create-yaml docs/examples/simulation-kit/worlds/night-train-world.yaml
eln --test sim world run night-train scenarios/ux-sim/night-train-dead-pid-lock.yaml
```

Stop if a command fails. The first validates the declaration; the second creates the world; the third actually checks the scenario. The declaration maps catalog event `EV-0042` to the stale-lock input. The scenario checks that a live PID lock is `already-running`, and a dead PID lock is `ready`.

On macOS, an installed `eln` reporting `0.3.40-dev.0 261129_1007 f90554e7ea9e7ae3cfa7d73e0b511f976e91e910` produced this actual third-command output (exit 0):

```json
{"pass":true,"observations":[{"event":"live-pid-lock","verdict":"already-running"},{"event":"dead-pid-lock","verdict":"ready"}],"devices":["fake-clock"],"verdict":"green","fidelity":[{"deviceId":"fake-clock","verdict":"unmeasured","failedRecordingIds":[]}]}
```

`pass: true` is the scenario result, not proof that the fake clock matches a real clock: its fidelity is explicitly `unmeasured`. Results, paths and diagnostic messages can vary by installation. Record the version, commands, exit codes and actual output you see.

## When finished

To remove **only the test world you created**, including its artifacts, use `eln --test sim world destroy-yaml night-train`. This deletes that world's contents: retain any evidence you need first. Never use it on another person's world.

Next: [Worlds, scenarios and evidence](simulation-concepts.md).
