# Build a loop agent

This walks through a real, small loop that ships in the repository: **every morning, list open draft pull requests older than three days.** Files: `graphs/examples/stale-draft-digest/`.

## 1. The graph

```yaml
# graphs/examples/stale-draft-digest/stale-draft-digest.yaml
graph_id: stale-draft-digest
version: 1
loop:
  title: Stale draft PR digest
  trigger: { cron: "0 9 * * *" }
entry_node: collect
terminal_nodes: [done, failed]
nodes:
  - { node_id: collect, kind: agent, recipe: 'cmd:collect', max_visits: 1 }
  - { node_id: report,  kind: agent, recipe: 'cmd:report',  max_visits: 1 }
  - { node_id: done,    kind: gate,  max_visits: 1 }
  - { node_id: failed,  kind: gate,  max_visits: 1 }
edges:
  - { from: collect, on: outcome, map: { ok: report, none: done, fail: failed, error: failed } }
  - { from: report,  on: outcome, map: { ok: done, fail: failed, error: failed } }
```

- **Nodes** are steps. `kind` says what sort of step it is (`agent` does work, `gate` checks or ends, `judge` decides, `hitl` waits for a person).
- **Edges** go by outcome. Here `collect` goes to `report` when it found something (`ok`) and straight to `done` when there was nothing (`none`).
- `max_visits` caps how often a step may run in one round, so a loop that goes back to fix something cannot spin forever.

## 2. The recipes — what each step runs

```yaml
# graphs/examples/stale-draft-digest/recipes.yaml
collect:
  command: "bun graphs/examples/stale-draft-digest/digest.ts collect"
  timeout_ms: 60000
report:
  command: "bun graphs/examples/stale-draft-digest/digest.ts report"
  timeout_ms: 30000
```

A recipe is a shell command. If the **last line it prints is a JSON object**, that object is the step's output, and its `outcome` field picks the edge. A later step reads earlier outputs from the file named in `ELANOUS_GRAPH_CONTEXT` (`{ input, outputs }`) — see `digest.ts`.

## 3. Try it

Run these commands from the source checkout root. The dry run only previews the route. A real round runs the recipe commands, which query GitHub using `gh` and its current authentication; review the recipes and your `gh` account before running it.

```bash
elanous graph run graphs/examples/stale-draft-digest/stale-draft-digest.yaml --dry-run            # path only
elanous graph run graphs/examples/stale-draft-digest/stale-draft-digest.yaml --input '{"days":3}'  # one real round
```

Every round is saved under the state folder (`graph-runs/stale-draft-digest/`), and every step start and end is logged, so the round shows up in the web app's Live and Trace views.

## 4. Put it on a trigger

The graph's own `loop.trigger` (here `cron: "0 9 * * *"`) is the schedule:

```bash
elanous loop start stale-draft-digest          # preview the crontab change
elanous loop start stale-draft-digest --yes    # apply it
elanous loop stop stale-draft-digest --yes     # remove it again
```

## Inspect a YAML agent definition

Save this small definition as `schema-probe/agent.yaml`, with `schema-probe/soul.md` containing one line such as `probe`. It uses only keys the installed linter accepts. It does not install or start an agent.

```yaml
apiVersion: elanous/loop-agent@3
authority: supervisor
manifest:
  name: schema-probe
  version: 0.0.1
  description: "A definition that the installed linter accepts. It does not start an agent."
  requires:
    executor: loop-agent@3
    kits: [kpi]
    node_kinds: [gate]
    facts: []
  provides:
    agent: schema-probe
    kpis: [probe_ok]
    nodes: []
identity:
  id: schema-probe
  address: SCHEMA-PROBE
  rank: worker
  soul: soul.md
supervisor:
  duty: escalation-parent
goal: "Show a definition that passes lint"
policies:
  heartbeat_every_min: 60
kpis:
  - { name: probe_ok, at_least: 1, unit: "count" }
done_when:
  - "lint exits 0"
never_auto: []
wake:
  trigger:
    cron: "0 * * * *"
body:
  entry_node: done
  terminal_nodes: [done]
  nodes:
    - { node_id: done, kind: gate }
soul:
  purpose: "probe"
  values: ["do not ship"]
  do_not: ["start"]
  voice: "one line"
  serves: ["docs-check"]
```

```bash
elanous def schema agent
elanous def lint schema-probe/agent.yaml
elanous def show schema-probe/agent.yaml
```

`schema agent` describes root keys only, not the complete nested schema. On the installed 0.4.8-dev.0 build checked on 2026-12-07, `def schema agent` exited 0 and `def lint` on this definition printed `OK` and exited 0. The same build still rejects `graphs/loop-agents/memory-steward/agent.yaml` (unknown keys `rights`, `space`, `memory_steward`, and `card`), so do not use that file as the example. A failed lint is not a usable definition. For a supported bundle, `elanous def check-bundle <path>` checks it without installing or starting it; `elanous def install <path> --simulation` installs only into a newly created temporary simulation universe. This does not install or start a production agent. The checkout no longer contains `graphs/loop-agents/land-steward/agent.yaml`.

## Package the loop as a plugin

The graph above is the loop. To let someone else install it, package it as a plugin. The manifest is `plugin.yaml`. A `loopAgent` pointer in that file names the loop's `agent.yaml` v3 definition. That definition declares the schedule, policies and measures. An audit plugin uses those measures to watch a fleet you configure. In the agent file the measures are listed under `kpis`. They are numbers for that installation, not a guarantee about another one.

Review the manifest, then install or remove it:

```bash
elanous plugin add <plugin>@<market>
elanous plugin remove <name>
```

`plugin add` installs by name. `plugin remove` retires that install. See [Plugins](plugins.md) and [Build a plugin](build-a-plugin.md).

## 5. Going further

- **Decide, don't just run** — a `judge` step can send a round back (for example "the report is empty → collect again") within `max_visits`.
- **Ask a person** — a `hitl` step with a recipe `approval: "<question>"` stops the round until someone approves.
- **Your own step kinds and sharing** — a plugin can add step kinds (`nodes`) and ship whole loops; see [Build a plugin](build-a-plugin.md). Package the loop in a plugin and others install it by name: `elanous plugin add <plugin>@<market>`.
