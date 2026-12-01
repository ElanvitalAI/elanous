# Fidelity and determinism

A passing simulation is only as trustworthy as its **determinism** and **device fidelity**. Elanous Sim separates these two dimensions explicitly in every **evidence** receipt so teams never mistake a clean mock for proven production parity.

## Device fidelity verdicts

Every simulated device declared in a world (clocks, locks, hosts, repositories, model endpoints) reports its own fidelity verdict alongside the scene result:

| Verdict | Meaning | Appropriate Claim |
|---|---|---|
| `measured` | Mock behavior was checked against real device recordings with zero mismatches | Logic and device contract both verified within recorded tolerance |
| `unmeasured` | Synthetic mock with no live calibration recordings yet | Workflow logic verified under declared assumptions only |
| `drifted` | Live recordings diverged from the simulated device's modeled behavior | Mock needs re-calibration before trusting results for live rollout |

Example evidence fragment from [the five-minute start](simulation-quickstart.md):

```json
{
  "pass": true,
  "verdict": "green",
  "devices": ["fake-clock"],
  "fidelity": [
    {
      "deviceId": "fake-clock",
      "verdict": "unmeasured",
      "failedRecordingIds": []
    }
  ]
}
```

Notice that `pass: true` and `fidelity: "unmeasured"` appear side by side by design: Elanous Sim never hides mock assumptions behind a green badge.

## Determinism across seeds and engines

To prevent flaky tests and engine drift, verify two invariants before marking a scene stable:

1. **Multi-seed determinism**: run the scene across multiple explicit seeds (`--seed 1` through `--seed 5`) and verify identical verdicts and structured outcomes.
2. **Engine parity**: run with `--engine both` so the `legacy` and `graph` execution engines produce matching verdicts on the exact same world and seed.

```sh
TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/elanous-sim.XXXXXX")
for SEED in 1 2 3 4 5; do
  elanous --test="$TEST_ROOT" sim world run supervisors --seed "$SEED" --engine both || exit 1
done
```

## Recording and replaying model calls

For scenes involving language models, combine deterministic worlds with recorded LLM cassettes:

- Record one live run in a controlled test environment.
- Replay that cassette in CI with **zero token spend** and byte-identical responses.
- Treat prompt-hash mismatch warnings as a signal to review prompt changes and refresh the recording deliberately.

## The verification ladder

Use Elanous Sim as part of a clear progression rather than a single silver bullet:

1. **Isolated world (`unmeasured` mocks)**: fast millisecond feedback on logic, fault handling, and invariants.
2. **Calibrated world (`measured` fidelity)**: simulated devices verified against real recordings, catching contract drift early.
3. **Staging / canary verification**: final live check against real endpoints before broad rollout.

## Next steps

- [Simulation: a five-minute start](simulation-quickstart.md)
- [Core concepts: worlds, scenes, and evidence](simulation-concepts.md)
- [Running simulations in CI](simulation-ci.md)
