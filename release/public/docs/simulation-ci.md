# Running Elanous Sim in CI

Integrate Elanous Sim into continuous integration so every pull request produces a verifiable **scene** table and blocks merges automatically on regressions.

## Recommended CI workflow

Run simulations inside a fresh temporary `--test` directory on every pull request so jobs are isolated, deterministic, and leave zero residual state on build runners:

```yaml
name: Elanous Sim Check
on:
  pull_request:

jobs:
  sim-check:
    runs-on: macos-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run deterministic simulation suites
        run: |
          TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim-ci.XXXXXX")
          trap 'rm -rf "$TEST_ROOT"' EXIT
          for SEED in 1 2 3; do
            elanous --test="$TEST_ROOT" sim world run supervisors --seed "$SEED" --engine both
          done
```

## Reading the PR scene table

Every CI run compares observed scene results against the repository's checked-in expectation baseline (`expect` entries):

| Scene | Engine | Seed | Expected | Actual | Gate Verdict |
|---|---|---|---|---|---|
| `night-train-dead-pid-lock` | `graph` | `1` | `green` | `pass` | **PASS** |
| `supervisor-quota-fallback` | `both` | `1..3` | `green` | `pass` | **PASS** |
| `supervisor-host-failover` | `both` | `1..3` | `green` | `fail` | **BLOCK MERGE** |
| `known-open-gap` | `graph` | `1` | `xfail` | `fail` | Tracked `xfail` |

### Merge-blocking rules

1. **Green regression (`expected: green`, `actual: fail`)**: exits non-zero and blocks the pull request immediately.
2. **Engine mismatch (`legacy` passes, `graph` fails — or vice versa)**: treated as a regression and blocks merge.
3. **Unexpected pass (`expected: xfail`, `actual: pass`)**: prompts the author to promote the expectation baseline from `xfail` to `green` so future regressions are caught.
4. **Setup or schema error**: fails closed with non-zero exit code—never reported as a pass.

## Managing expectations cleanly

- Add new scenes in dedicated per-feature expectation files rather than editing a single global manifest, avoiding merge conflicts across parallel pull requests.
- Never downgrade a `green` scene back to `xfail` without an explicit reviewer approval and linked issue explaining the root cause.
- Attach the JSON evidence receipt (command, CLI version, seed, observations, fidelity status) as a CI build artifact so failures can be inspected without re-running.

## Next steps

- [Chaos and fault library](simulation-chaos-library.md)
- [Fidelity and determinism](simulation-fidelity.md)
- [Simulation cookbook (10 recipes)](simulation-cookbook.md)
