# Working with simulation worlds

A simulation **world** gives you an isolated state directory where you can run built-in scene suites or your own YAML scenes without touching production data, live credentials, or external services.

## Run a built-in scene suite

Create a fresh temporary directory and run a built-in suite with an explicit seed:

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
elanous --test="$TEST_ROOT" sim world run memory --seed 1
```

The command prints a JSON evidence summary containing `ok`, scene counts, and `summaryPath`. Read `ok` and the summary file before signing off. On the installed 0.4.3-dev.0 build checked on 2026-12-03, `sim world run memory --seed 1` in a fresh `--test` directory exited 1 with `ok: false`: 101 pass, 7 xfail, and 3 regression. A non-zero exit or `ok: false` is a failed suite, not a clean walkthrough. Tracked `xfail` scenes can also appear in a summary that otherwise looks successful, so the counts are the evidence.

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

## Test your own bundle without using production

When you have a bundle rather than a scene suite, start with the definition preflight and bundle simulator:

```bash
elanous def check-bundle path/to/bundle
elanous def simulate-bundle path/to/bundle
```

The simulator places supported bundle units into a newly created temporary simulation universe. It does not start a runtime or run a judge. Use a declarative world and scene when you need to exercise scenario behavior, and keep the state root isolated with `--test` as shown above. A green scene or successful bundle installation only supports the result it reports; it does not validate live credentials, network services, or production deployment.

If you need a simulated judge, the separate command `elanous def simulate-judge <path> --response <text>` uses a deterministic synthetic transport. It is judge-only, not a runtime bootstrap; supply a representative synthetic response and inspect the JSON result.
