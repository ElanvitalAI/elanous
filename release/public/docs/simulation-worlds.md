# Working with simulation worlds

A simulation **world** gives you an isolated state directory where you can run built-in scene suites or your own YAML scenes without touching production data, live credentials, or external services.

## Run a built-in scene suite

Create a fresh temporary directory and run a built-in suite with an explicit seed:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world run memory --seed 1
```

The command prints a JSON evidence summary containing `ok`, scene counts (`pass`, `fail`, `xfail`), and `summaryPath`. Always inspect the summary file before signing off: a zero exit code can still include tracked `xfail` scenes.

Built-in suites include:

| Suite ID | Focus |
|---|---|
| `memory` | Memory persistence, conflict resolution, and scoped retrieval |
| `ta` | Task-agent execution, tool guards, and workspace boundaries |
| `graph` | Declarative workflow graph scheduling, retries, and rollbacks |
| `supervisors` | Loop agents, policy enforcement, failover, and recovery |
| `all` | Full cross-suite verification |

Reserved suite IDs require `--seed <n>` so runs remain reproducible. Use `--only <scene-id>` to narrow execution to a single scene and `--engine both` to verify parity between the `legacy` and `graph` runners.

## Inspect and manage declarative worlds

```sh
elanous --test="$TEST_ROOT" sim world --help
elanous --test="$TEST_ROOT" sim world list
```

Declarative YAML worlds follow a four-step lifecycle:

1. **Validate**: `elanous --test="$TEST_ROOT" sim world validate <world.yaml>`
2. **Create**: `elanous --test="$TEST_ROOT" sim world create-yaml <world.yaml>`
3. **Run**: `elanous --test="$TEST_ROOT" sim world run <world-id> <scene.yaml>`
4. **Destroy**: `elanous --test="$TEST_ROOT" sim world destroy-yaml <world-id>`

Worlds also support **snapshot**, **restore**, and **fork** operations so you can branch from a known checkpoint and test multiple recovery strategies without repeating setup. Restoring replaces the target world's current state; destroying removes it permanently, so export any evidence files first.

## Related guides

- [Simulation cookbook (10 recipes)](simulation-cookbook.md)
- [Chaos and fault library](simulation-chaos-library.md)
- YAML definitions — inspect definitions with `elanous def schema|lint|show` (`elanous def --help`)
- [Build a loop agent](build-a-loop-agent.md)
