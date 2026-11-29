# Install and first run

Install Elanous using the [installation guide](install.md), then open a terminal in your project directory. Check `els --help` and run:

```sh
els new
els
```

`els new` opens a shell pane in the current directory and defaults the workspace to the folder name. Bare `els` opens the interactive view in a terminal; `els --list` prints lines instead. If the `els` executable is not on your path, try `elanous side --help` and consult the install guide.

Use `els ls` to inspect workspaces, tabs and panes as JSON. Detaching the view is different from closing a pane; consult [keyboard shortcuts](els-shortcuts.md) before closing anything. This guide documents the checked-out CLI; availability may differ in older releases.
