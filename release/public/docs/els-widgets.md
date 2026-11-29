# Widgets and boards

Widgets open as tabs in a workspace. Inspect availability before adding one:

```sh
els widget ls
els widget add release-board
```

The registry includes `burst-board`, `fed-board`, `invest-board`, `release-board`, `obsidian`, and `files`. Boards are read-only views; a ready listing is a local launch check, not a guarantee that every upstream data source is healthy. `fed-board` needs its host-specific script. Obsidian requires a configured vault; files and Obsidian are viewers, with a separate new-note action in the latter. Use `els widget add --help` for workspace selection. Operational changes remain behind their own control and confirmation gates.
