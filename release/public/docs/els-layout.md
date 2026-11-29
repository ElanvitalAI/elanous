# Layout and elements

The side list organizes workspaces and their tabs; `els --side` opens it shown and `els --no-side` opens it hidden. These preferences are remembered. A tab holds a pane, whose running program remains distinct from the view. `els tile` shows a workspace as a grid; `els attach --tile` also opens a grid. The [shortcut table](els-shortcuts.md) lists navigation by context.

Elements can be popup, tile or tab. For example:

```sh
els overlay open files
els overlay open obsidian
els term
els element workbench
```

`els overlay ls` lists open layers and `els overlay close files` closes the files layer. `els element open <kind> --as <frame>` and `els element frame <kind-or-id> <frame>` select or change a frame; `els element --help` describes the available operations. The default element frame depends on terminal width. The workbench arranges Obsidian, files, terminal and sidechat alongside the existing view.

The files browser is for navigation and preview; the Obsidian viewer reads the configured `obsidian.vault` and provides a new-note action, so do not assume every operation is read-only. Popup terminal runs a shell and commands can change files. The voice shortcut exists in the key table; voice input also depends on the host's configured voice capability and is not a promise of transcription on every installation.
