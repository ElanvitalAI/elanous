# Core concepts: worlds, scenes, and evidence

Elanous Sim is built around three core abstractions—**worlds**, **scenes**, and **evidence**—plus **fidelity** to keep simulated claims honest.

## World: isolated initial conditions

A **world** is a self-contained test environment. A world declaration (YAML) defines:

- **Seed and clock**: deterministic randomness and controllable time so retries, timeouts, and cooldown windows execute in milliseconds instead of hours.
- **Simulated devices and resources**: mock hosts, providers, repositories, queues, and workspaces.
- **Catalog events**: named event hooks (such as stale lock detection or host outage triggers) that scenes can inject on demand.

Running `elanous --test sim world validate <world.yaml>` verifies the declaration schema without side effects. Running `elanous --test sim world create-yaml <world.yaml>` materializes the world on disk under your isolated `--test` root. Creating a world proves only that setup succeeded—not that any workflow works.

## Scene: actions, faults, and expectations

A **scene** describes what happens inside a world and what must be observed for the run to pass:

1. **Inject**: trigger an event or fault (for example, a dead process lock, an expired credential, or a host outage).
2. **Execute**: run the agent, workflow graph, or supervisor under test against the world.
3. **Observe**: capture structured outputs, state transitions, and audit rows.
4. **Expect**: compare every observation against independent literal expectations.

Two CLI entry points exist and serve different scopes:

- `elanous --test sim world run <world-id> <scene.yaml>` runs a YAML scene inside a world you created with `create-yaml`.
- `elanous --test sim world run <suite> --seed <n>` runs a built-in scene suite (`memory`, `ta`, `graph`, `supervisors`, or `all`) with an explicit seed.

Check `elanous --test sim world run --help` for the exact flags supported by your installed version.

## Evidence: verifiable receipts, never assumptions

Every simulation run emits structured **evidence**:

- Command arguments, CLI version, seed, and execution engine (`legacy` or `graph`).
- Every observation alongside its expected verdict (`pass`, `fail`, or `xfail`).
- Device fidelity status and paths to saved summary artifacts.

Always distinguish **setup errors** (non-zero exit before the scene runs), **expectation failures** (a real regression), and **expected failures** (`xfail`, tracked as known open work). Preserve the exact command, exit code, and JSON receipt when attaching simulation evidence to a pull request or release checklist.

## Fidelity: honesty about mocks

**Fidelity** measures how closely each simulated device has been calibrated against real-world recordings:

- `measured`: verified against live device recordings within tolerance.
- `unmeasured`: synthetic mock only; useful for logic and regression coverage, not proof of live integration.
- `drifted`: live behavior diverged from the recorded mock contract and needs re-calibration.

A scene can report `verdict: "green"` while a device reports `fidelity: "unmeasured"`. Treat both fields together—see [Fidelity and determinism](simulation-fidelity.md).

## Isolation boundaries and cleanup

- Always pass `--test` (or `--test=<isolated-dir>`) so simulation state never touches your everyday Elanous configuration or credentials.
- On macOS, the declarative world runner runs inside the OS network sandbox and blocks real outbound network calls.
- Remove temporary worlds with `elanous --test sim world destroy-yaml <world-id>` once you have archived your evidence.

Continue to [Working with simulation worlds](simulation-worlds.md) or jump straight to the [10-recipe cookbook](simulation-cookbook.md).
