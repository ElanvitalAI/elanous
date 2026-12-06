# ELS overview

**Elanous Side (`els`)** is the terminal workspace screen for shells, coding agents, and read-only operational views. It organizes terminal panes into tabs and workspaces on one screen — locally and across registered remote hosts — with a **right side panel** (Shell, Files, and Obsidian notes) beside the active tab.

![ELS overview screen with side list, workspace tabs, active shell pane, and status footer](/img/els/01-overview.svg)

## How ELS is structured

- **Server & journal** — A single background `els` server owns pane PTYs and writes workspace metadata to its journal. Attaching gives you a live terminal view of those panes without tying their lifetime to your terminal window.
- **Workspaces** — Group related project tabs (for example, one workspace per repository or team task).
- **Tabs & panes** — Each tab holds a pane running a shell, an Elanous chat session, a viewer (`files` or `obsidian`), or a read-only board widget.
- **Right side panel** — Shell, Files, and Obsidian notes beside the active tab. Show or collapse it with **ctrl+b e**. The [layout tour](els-layout.md) lists the view, width, folder, and attach keys.
- **Detach vs. close** — Leaving the screen with **ctrl+b q** detaches while every process keeps running in the background. Closing a tab (**ctrl+b x**) or quitting a workspace (**ctrl+b Q**) stops the running pane(s). Always check the [keyboard shortcuts](els-shortcuts.md) before closing active work.

## Command entry points

`els` and `elanous side` are the same command surface:

```bash
els --help
elanous side --help
els --list
```

- Run bare `els` in an interactive terminal to open the full screen.
- Run `els --list` (or pipe `els` to another command) to print panes as plain lines.
- Inside ELS, press **ctrl+b ?** at any time to open the live shortcuts popup.

## Where to go next

1. [Install & first run](els-first-run.md) — Verify a fresh Elanous installation and open your first workspace.
2. [Layout tour](els-layout.md) — Side list, tabs, tile grid, right side panel, popup terminal, file browser, Obsidian viewer, and voice command bar.
3. [Keyboard shortcuts](els-shortcuts.md) — Full key reference generated directly from the live key-binding table.
4. [Remote hosts & seats](els-remote.md) — Inspect and attach across registered hosts, seat tabs, and control boundaries.
5. [Widgets & boards](els-widgets.md) — Open read-only status boards and viewers as workspace tabs.
6. [Troubleshooting](els-troubleshooting.md) — Diagnose PATH issues, unreachable hosts, unavailable widgets, and key contexts.
