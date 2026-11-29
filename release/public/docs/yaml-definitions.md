# YAML definitions

Elanous uses YAML definitions to describe supported units such as agents and bundles. Inspect and validate a definition before attempting to use it; valid syntax alone does not mean that a runtime has started or that external integrations have been tested.

## Inspect an agent definition

From an Elanous source checkout, use the included land-steward example:

```sh
elanous def schema agent
elanous def lint graphs/loop-agents/land-steward/agent.yaml
elanous def show graphs/loop-agents/land-steward/agent.yaml
```

`schema` shows the API version and supported root keys for the selected kind; `lint` validates the file and `show` displays the parsed definition as JSON. These paths are source-checkout examples; if you have only an installed CLI, use the path to your own YAML file instead. Run `elanous def --help` to see the commands available in your installed version.

## Check a bundle before simulation

Given a bundle directory containing `manifest.yaml`:

```sh
elanous def check-bundle path/to/bundle
elanous def simulate-bundle path/to/bundle
```

Replace `path/to/bundle` with your own directory. `check-bundle` preflights supported definitions without installing or starting them. `simulate-bundle` installs supported units into a new temporary simulation universe; it does not start a runtime. `elanous def install --simulation path/to/bundle` is another simulation-only route. Production installation through `def install` is not available. Read the result and errors rather than assuming a successful command means a live agent is running.

To test scenarios with explicitly isolated state, see [Simulation worlds](simulation-worlds.md). For a complete agent example, see [Build a loop agent](build-a-loop-agent.md).
