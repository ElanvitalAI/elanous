# SimKit: verify a change in minutes

SimKit runs scenes in a simulated world to produce evidence about a change. Use it to create a scene, run it across seeds, and compare two versions or configurations.

## Run the example

From an Elanous checkout with Bun and dependencies installed, run the built-in task-hello world using the `eln` command (or `bun bin/elanous.mjs` in the checkout):

```bash
eln sim run simkit/task-hello --seeds 1..2
```

A run in this checkout produced:

```text
GREEN simkit:simkit/task-hello · 2 scene × 2 seed (both) · pass 4/4 · 16ms · calls=40 completed=12 costUsd=0.04 hints=4 isolated=8 tasks=12 timeMs=32000 · digest 0728d419124e
```

Timing and digest may differ. GREEN means all selected scene runs passed; the output also gives a path to a `simkit-receipt@1` JSON receipt with per-run results, metrics, isolation details and events. This run reported `sandbox: inline` and a `sandbox-unavailable` event: it ran without an OS network wall, so do not interpret GREEN as proof of network isolation.

## Compare two configurations

Run both variants on the same scenes and seeds. A and B may be Git refs or checkout directories; `.` uses the current checkout. Here only the environment differs:

```bash
eln sim ab simkit/task-hello --a . --b . --a-env ELANOUS_SIMKIT_HELLO_VARIANT=a --b-env ELANOUS_SIMKIT_HELLO_VARIANT=b
```

The example returns **B-BETTER**: both complete the tasks, but B uses fewer calls and costs less. Results and the decision are recorded in a `simkit-ab@1` JSON receipt whose path is printed by the command. The verdicts are:

- `b-better`: B performs better according to the comparison rules.
- `a-better`: A performs better according to the comparison rules.
- `tie`: no measured difference selects either side under those rules.
- `b-regressed`: B introduces a failure, lowers completion, or exceeds the cost limit at equal completion.

The comparison considers completion, hint-free runs, cost and time in rule order; it can also report an error if the comparison cannot be completed.

## Create a scene

Choose a world and a new scene ID:

```bash
eln sim new simkit/MY-SCENE
```

The command creates a scene module and registers the scene and its expectation. Implement `run()` and update the initial failing expectation when the scene is ready, then run `eln sim run simkit/MY-SCENE --seeds 1..2`.

To make scene measurements available to the comparison, record numeric metrics inside the scene:

```ts
ctx.recorder.event('simkit.metric', { tasks, completed, hints, costUsd, timeMs });
```

Define those values from the scene's observations. Numeric fields are summed; `timeMs` can represent the simulated clock rather than elapsed wall time.

## Isolation

Each run receives its own state directory, config directory and port block. Scene processes receive `ELANOUS_SIMKIT_PORT_BASE` and `ELANOUS_SIMKIT_PORT_COUNT` so they can choose ports within that block. This separation does not itself guarantee network isolation: check the receipt's sandbox mode and events, especially when an OS sandbox is unavailable.
