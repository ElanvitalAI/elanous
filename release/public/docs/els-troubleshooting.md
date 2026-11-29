# Troubleshooting

- **No panes yet:** `els --list` says so; run `els new` from the desired directory, then `els` in a terminal.
- **Command not found:** check the [install guide](install.md), your PATH, and `elanous side --help`.
- **Host down:** inspect `els ls`; verify host registration, connectivity and the remote server. A down host is not proof that its panes were deleted.
- **Pane will not accept a control request:** use `els status <pane>` and check the control door and permissions; local `els do` is default-deny. Do not bypass access controls.
- **Widget unavailable or empty:** run `els widget ls`; check its host dependencies and data source. Set the Obsidian vault before expecting notes.
- **Layout or keys differ:** check `els --help` and the in-app shortcut popup, and compare the installed version with this guide. Tile and popup keys have context-specific behavior.
- **Voice unavailable:** verify host voice configuration and permissions; a listed shortcut alone does not establish a working microphone or transcription provider.

`els supervisor status` reports the user-agent supervisor status; it does not by itself repair a remote host. Avoid closing panes as a diagnostic shortcut: a pane may contain unsaved work.
