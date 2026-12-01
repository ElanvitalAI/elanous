# Remote hosts and seats

ELS can inspect and attach to panes running on registered remote machines alongside local workspaces, and open dedicated seat tabs with explicit permission boundaries.

![ELS remote hosts and seats showing els status-board, remote pane reading, and security boundaries](/img/els/05-remote-hosts-seats.svg)

## Listing hosts and addressing panes

Every pane has an address that works consistently across local and registered remote hosts:

| Form | Example | Scope |
|---|---|---|
| Pane ID | `p1` | Local host |
| Workspace path | `my-app/sh/p1` | Local host |
| Host-qualified path | `build-box:ci/runner/p4` | Registered remote host |

List local panes and registered hosts, or render a compact status table:

```bash
els ls
els ls --ws my-app
els status-board
els read build-box:ci/runner/p4
els attach build-box:ci/runner/p4
```

- Hosts that do not answer within the discovery timeout are reported as **down** with their reason instead of blocking the entire list.
- To create a pane on a registered remote host, pass `--host`:

```bash
els new --host build-box --ws ci --title runner -- ./scripts/run-ci.sh
```

- Press **ctrl+b q** to detach from a remote pane without stopping its remote process.

## Configuring remote hosts (`els/hosts.json`)

Registered hosts live in `els/hosts.json` inside your Elanous state directory. Remote access requires the target host to be explicitly configured and reachable — ELS does not provision cloud servers automatically.

On a host that serves read-only federated status to your other machines, start the server with an explicit loopback or tailnet listener:

```bash
els serve --http 127.0.0.1:7700
```

- The HTTP read listener binds **only** to loopback or tailnet addresses and refuses public interfaces.
- Network reachability to the read listener is **not** an authentication boundary: anyone who can reach that listener can read exposed pane output. Keep it scoped to loopback or your private tailnet.

## Seats and control boundaries

Seat tabs associate a pane with a named role and live status metadata:

```bash
els seat <name>
els status <pane>
els status <pane> --json
```

- **Read vs. control** — Reading a pane (`els read`, `els ls`, `els status-board`) never grants permission to send input to it.
- **Controlled commands** — `els do <pane> <text>` routes input through the control door. Local and remote control are **default-deny**, governed by an explicit allow-list, audit log, and interactive confirmation prompts when applicable.
- **Explicit registration** — Registering a privileged seat (such as `els seat set <seat>`) requires an explicit action from the server owner's terminal. Run `els seat --help` for the exact flags available in your installed version.
