# Simulation worlds

A simulation world lets you exercise scenarios against isolated test state instead of your everyday Elanous data. A passing simulation is useful feedback, not proof that production integrations or a deployed site work.

## Run a built-in scenario pack

On macOS or Linux, create a fresh test directory and run the built-in memory pack with a fixed seed:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world run memory --seed 1
```

The command prints JSON including `ok`, counts and `summaryPath`. Read the summary before interpreting a run: counts may include expected failures (`xfail`), and the event list can report missing metadata. Keep the directory if you need to inspect its artifacts. A zero exit code for one pack does not validate your own agent or every pack.

Built-in packs also include `ta`, `graph`, `supervisors` and `all`. The seed is required for these reserved IDs. `elanous sim world run --help` lists engine, filtering and replay options. Only use a replay ID from a recorded run and follow the installed command's help.

## Explore isolated worlds

```sh
elanous --test="$TEST_ROOT" sim world --help
elanous --test="$TEST_ROOT" sim world list
```

The world commands can create a workspace, run a YAML scenario in it, and snapshot, restore or fork supported worlds. A named world run needs a scenario file; built-in pack IDs work differently and take `--seed`. Validate a declarative world with `sim world validate <world-yaml>` before `create-yaml <world-yaml>`. Restoring replaces that world's saved state; destruction removes a world and its contents, so inspect the target and retain any evidence you need first.

For bundle checks in a temporary simulation, see [YAML definitions](yaml-definitions.md). For an agent-specific walkthrough, see [Build a loop agent](build-a-loop-agent.md).
