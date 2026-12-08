# YAML definitions

Elanous uses YAML definitions to describe supported units such as agents and bundles. Inspect and validate a definition before attempting to use it; valid syntax alone does not mean that a runtime has started or that external integrations have been tested.

## Inspect an agent definition

Save the definition shown in [Build a loop agent](build-a-loop-agent.md) as `schema-probe/agent.yaml`, next to a `schema-probe/soul.md` that contains one line such as `probe`. Then run:

```sh
elanous def schema agent
elanous def lint schema-probe/agent.yaml
elanous def show schema-probe/agent.yaml
```

`schema` shows the API version and supported root keys for the selected kind; `lint` validates the file and `show` displays the parsed definition as JSON. If you have only an installed CLI, use the path to your own YAML file. Run `elanous def --help` to see the commands available in your installed version.

On the installed 0.4.8-dev.0 build checked on 2026-12-07, `def schema agent` exited 0 and `def lint` on this definition printed `OK` and exited 0. The same build's `def lint` still exits 1 for `graphs/loop-agents/memory-steward/agent.yaml`, reporting unknown keys `rights`, `space`, `memory_steward`, and `card`. Read that as a failed validation, not as proof that the file is usable. The checkout no longer contains the older `graphs/loop-agents/land-steward/agent.yaml` path.

## Check a bundle before simulation

Given a bundle directory containing `manifest.yaml`:

```sh
elanous def check-bundle path/to/bundle
elanous def simulate-bundle path/to/bundle
```

Replace `path/to/bundle` with your own directory. `check-bundle` preflights supported definitions without installing or starting them. `simulate-bundle` installs supported units into a new temporary simulation universe; it does not start a runtime. `elanous def install --simulation path/to/bundle` is another simulation-only route. Production installation through `def install` is not available. Read the result and errors rather than assuming a successful command means a live agent is running.

To test scenarios with explicitly isolated state, see [Simulation worlds](simulation-worlds.md). For a complete agent example, see [Build a loop agent](build-a-loop-agent.md).

## A user-first review sequence

Treat a definition as a proposed set of behavior and authority, not just a YAML file that parses. Run the checks in this order and read each result before moving on:

```bash
elanous def schema agent
elanous def lint path/to/agent.yaml
elanous def show path/to/agent.yaml
elanous def diff path/to/previous-agent.yaml path/to/agent.yaml
```

`schema agent` reports the supported agent API version and root keys. `lint` checks the definition; `show` lets you inspect the parsed result; `diff` highlights changed fields between two definitions. None of these starts the agent. Review permissions, undo behavior, limits, holds, and any changed policy values with the people responsible for the target system.

For a bundle directory with `manifest.yaml`, preflight it before simulation:

```bash
elanous def check-bundle path/to/bundle
elanous def simulate-bundle path/to/bundle
```

`check-bundle` does not install or start definitions. `simulate-bundle` installs supported units into a newly created temporary simulation universe, but does not start a runtime or run a judge. Production installation through `elanous def install` is unavailable; its `--simulation` option is simulation-only. For a runnable isolated scene test, use the separate [simulation-world workflow](simulation-worlds.md).
