# Simulation concepts: worlds, scenarios and evidence

## World: the initial conditions

A world is a declared test environment. Its YAML can describe a seed, mock devices, clock, hosts, providers, GitHub state, seats and catalog events. The night-train example declares a fake clock and `EV-0042`. `validate` checks the declaration; `create-yaml` assembles the test world. Neither proves that a workflow ran.

The seed and clock describe controlled inputs; repeatability still depends on the runner and everything it exercises. A catalog event being declared does not mean that every runner supports executing it. Consult the matching installed version and its scenario examples rather than inferring behavior from a declaration alone.

## Scenario: the action and expectation

A scenario tells a compatible runner what to do and what to compare. In [the five-minute start](simulation-quickstart.md), an inject step maps `EV-0042` to a dead-PID-lock input, the runner observes release readiness, and expectations distinguish live and dead locks. Unsupported steps or observation keys are errors, not automatic coverage of other workflows.

There are different entry points: `eln --test sim run <scenario.yaml>` and `eln --test sim world run <world-id> <scenario.yaml>` are not interchangeable. The latter uses a previously created YAML world. Built-in world packs and other simulation features may have different interfaces; inspect the help for the version you actually have.

## Result: observation, not a promise

Preserve the executable version, world and scenario files, exact command, exit code and output. A created world is setup, and an attempted run is not a pass. Check the reported observations against the expectations and distinguish a failed expectation from a command or setup error.

**Fidelity** describes how closely a simulated device has been checked against a real one. A green scenario and `unmeasured` fidelity can coexist: passing an expectation is not proof of real-world equivalence. Likewise, a declared failure is not proof that the full production workflow recovered from it.

## Boundaries and cleanup

Use `--test` and a dedicated checkout or test universe. The documented world runner requires the macOS OS network sandbox; it blocks real network requests. Test isolation is not a license to use real credentials or another person's data. `destroy-yaml` removes a YAML world and its artifacts, so keep the evidence you need and only delete a world you own.

For the source reference and current constraints, see the repository's `내부 문서 `MANUAL-simulation-kit-2026-11-04`` and the installed `eln --test sim world --help`.
