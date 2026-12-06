# Troubleshooting

Use these checks when ELS behaves unexpectedly. For general environment or provider issues, see the [main troubleshooting guide](troubleshooting.md) and run `elanous doctor`.

![ELS troubleshooting diagnostics running els supervisor status, els --list, els ls, els widget ls, and elanous doctor](/img/els/07-troubleshooting.svg)

## Common issues

### `els` command is not found

- Open a new terminal window so your updated `PATH` loads, and verify with `elanous --version` and `elanous doctor`.
- While checking your `PATH`, you can use the equivalent subcommand directly:

```bash
elanous side --help
```

- See the [installation guide](install.md) if `elanous` itself is missing.

### `els --list` says there are no panes yet

- Create a pane in your project directory first, then attach:

```bash
els new
els --list
els
```

### Server is not answering or background service stopped

- Check whether the background supervisor is installed and the `els` server is responding:

```bash
els supervisor status
els supervisor on
```

- Run `elanous doctor` to verify runtime and state-directory permissions.

### Nested `els` warning inside an existing pane

- Opening `els` inside a terminal pane that is already managed by `els` is blocked by default to avoid double-prefix key confusion.
- Use **ctrl+b c** to open a sibling shell tab, **ctrl+b t** for tile view, or **ctrl+b \`** for the popup terminal instead.

### `els new` ignores `--ws`, `--cwd`, or `--title`

- All `els new` options must appear **before `--`**. Everything after `--` is passed to the command running inside the pane:

```bash
els new --ws api --title tests -- npm test
```

- If the inner command legitimately uses `--ws`, `--cwd`, or `--title`, pass `--raw` before `--`.

### A remote host appears as `down`

- Run `els ls` to inspect the host's reachability status and reason.
- Confirm the host is configured in `els/hosts.json`, reachable over loopback or your tailnet, and running `els serve --http <address:port>`.
- See [Remote hosts and seats](els-remote.md) for listener address constraints.

### A widget shows `unavailable`

- Run `els widget ls` to see the exact readiness reason for each widget.
- For `obsidian`, confirm `obsidian.vault` is configured.
- For `fed-board`, confirm the host-specific board script is installed on that machine.

### The right side panel does not appear

- The panel stays hidden when the terminal cannot keep the main pane at 60 columns, even if you asked to show it.
- Widen the terminal window. The panel returns when there is room.
- **ctrl+b e** shows or collapses the panel once the window is wide enough.
- **ctrl+b >** narrows a panel that is already showing. It does not reveal a panel hidden by a narrow window.

### A shortcut behaves differently than expected

- Press **ctrl+b ?** inside ELS to view the context-ordered [keyboard shortcuts](els-shortcuts.md) popup.
- Tile view uses plain keys without `ctrl+b` (`hjkl`, arrows, `Enter`, `Esc`).
- While focused on the popup terminal, **ctrl+b q** and **ctrl+b Esc** hide the popup while keeping its shell running, whereas **ctrl+b x** closes it and **ctrl+b m** promotes it into a tab.
