# Widgets and boards

Widgets open read-only operational boards and viewers as regular workspace tabs titled `▦ <name>`. Because they launch through `els new`, widget tabs are journaled and reappear after an `els` server restart.

![ELS widgets and read-only boards showing els widget ls and an active release-board tab](/img/els/06-widgets-boards.svg)

## Inspect availability and add a widget

Check which widgets are ready on your machine before adding one to a workspace:

```bash
els widget ls
els widget add release-board
els widget add files --ws my-app
```

- When `--ws` is omitted, `els widget add` opens the widget in the current `els` workspace (or a workspace named after your current directory).
- Run `els widget add --help` for full option details.

## Built-in widget registry

| Widget | Aliases | What it shows | Requirements / notes |
|---|---|---|---|
| `burst-board` | `burst`, `burst-board-live` | Live planner, burst state, and status view | Read-only board |
| `fed-board` | `federation`, `federation-board`, `fed` | Release, bulletin, spaces, and hosts summary | Requires its host-specific script; shown as `unavailable` when absent |
| `invest-board` | `invest` | Replay of the latest pinned research run | Read-only replay |
| `release-board` | `release` | Current release graph and status | Read-only board |
| `obsidian` | `obsidian-viewer`, `vault` | Note list and markdown preview of your configured `obsidian.vault` | Read-only browsing plus explicit `n` new-note action |
| `files` | `file-browser`, `browser` | Folder list and file preview rooted at the pane's working directory | Read-only navigation and preview |

## Read-only guarantee

- Board widgets **never start, stop, or mutate services** automatically.
- A `ready` listing in `els widget ls` confirms that the local launch command is present — it does not guarantee that every upstream data source or remote host is currently online.
- Any operational action remains behind its own explicit control and confirmation gates.
