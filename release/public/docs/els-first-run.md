# Install and first run

Elanous Side (`els`) ships with Elanous — there is no separate package to install. Start with the [installation guide](install.md) for supported platforms, then open a new terminal in your project directory.

![Fresh install walkthrough running elanous --version, elanous doctor, els new, and els --list](/img/els/02-first-run.svg)

## Verify your installation

Run these checks in a fresh terminal after installation:

```bash
elanous --version
elanous doctor
els --help
```

If `els` is not yet on your `PATH`, open a new shell session or use the equivalent subcommand:

```bash
elanous side --help
```

## Create your first workspace and pane

From any project directory, create a shell pane and inspect it before attaching:

```bash
els new
els --list
els
```

What each step does:

- `els new` creates a shell pane in your current folder and names the workspace after that folder (unless you pass `--ws`).
- `els --list` prints active panes as plain text without entering full-screen mode.
- `els` opens the interactive screen attached to your workspace.

To inspect workspaces, tabs, and panes as structured JSON (including configured remote hosts), run:

```bash
els ls
```

## Common `els new` options

Options for `els new` **must appear before `--`**. Everything after `--` is executed as the pane command:

```bash
els new --ws api --cwd ./services/api --title dev-server -- npm run dev
```

| Flag | Default | Purpose |
|---|---|---|
| `--ws <name>` | Current directory name | Workspace name (created automatically if it does not exist) |
| `--cwd <folder>` | Current working directory | Working directory restored across restarts |
| `--title <title>` | Command name | Tab and pane label |
| `--host <name>` | Local host | Open the pane on a registered host from `els/hosts.json` |
| `--raw` | Off | Skip the option-placement check when the inner command itself accepts `--ws`, `--cwd`, or `--title` |

## Leaving without stopping your work

- Press **ctrl+b q** to detach from ELS — your shells and agents keep running in the background.
- Press **ctrl+b ?** inside ELS to open the [keyboard shortcuts](els-shortcuts.md) popup.
- Next, take the [layout tour](els-layout.md) to explore tiles, overlays, and the popup terminal.
