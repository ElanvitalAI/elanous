# Layout tour

ELS combines a persistent workspace shell with composable views: a collapsible **side list**, **tabs**, a live **tile grid**, a **right side panel** (Shell, Files, and Obsidian notes), a **popup terminal**, a **file browser**, an **Obsidian notes viewer**, and a **voice/command bar**. Every key mentioned below comes from the generated [keyboard shortcuts](els-shortcuts.md) table.

![ELS layout tour showing side list, tabs, tile grid, right side panel, popup terminal, file browser, Obsidian notes, and voice command bar](/img/els/03-layout-tour.svg)

## Side list

The side list organizes workspaces and their tabs along the left edge.

- Toggle visibility inside ELS with **ctrl+b b** or **ctrl+b s**, or launch with `els --side` / `els --no-side` (the choice is remembered across sessions).
- Group or sort the agent list with **ctrl+b g**.
- Fold or unfold the selected group with **ctrl+b Space** (or **Enter**), and expand or collapse every group with **ctrl+b +** / **ctrl+b -**.
- Filter down to working tabs only with **ctrl+b A**.
- Page the side list without leaving your pane using **ctrl+b PgUp**, **ctrl+b PgDn**, **ctrl+b Home**, and **ctrl+b End**.

## Right side panel

The right side panel stays beside the active tab. It has three views: **Shell**, **Files**, and **Obsidian notes**.

- Show or collapse it with **ctrl+b e**.
- Cycle to the next view with **ctrl+b E**.
- Open a view directly: **ctrl+b T** (Shell), **ctrl+b F** (Files), or **ctrl+b O** (Obsidian notes).
- Widen with **ctrl+b <** and narrow with **ctrl+b >**. Repeat either key, or drag the border.
- Go to the active tab's folder with **ctrl+b .**.
- Send the selection or the last output into the Elanous chat with **ctrl+b y**. Send the whole shell screen with **ctrl+b Y**.
- Approve a held line with **ctrl+b v**, or reject it with **ctrl+b d**.

The panel hides when the terminal cannot keep the main pane at 60 columns, whatever you asked. Widen the window to bring it back. **ctrl+b >** only narrows a panel that is already showing.

## Tabs and workspaces

Each tab hosts a pane whose underlying process stays separate from the screen view.

- Move between tabs with **ctrl+b j / l / n** (next), **ctrl+b k / h / p** (previous), or jump directly with **ctrl+b 1…9**.
- Open a new shell tab with **ctrl+b c** or a new Elanous chat tab with **ctrl+b a**.
- Rename a tab (**ctrl+b ,**), move it to another workspace (**ctrl+b m**), or close it (**ctrl+b x**).
- Switch, create, or close workspaces with **ctrl+b w**, **ctrl+b N**, and **ctrl+b D**, or from the CLI:

```bash
els workspace list
els workspace create --label backend --cwd ./backend
els tab list
els tab move <tab> --workspace backend
```

## Tile view

Tile mode renders multiple live panes at once in a read-only grid so you can watch several terminals or agents side by side:

```bash
els tile
els tile --grid 2x2
els tile --all
els tile --spaces
els tile --active
els attach --tile
```

- Press **ctrl+b t** inside ELS to switch between a zoomed pane and the live tile grid.
- On the tile grid, plain keys work without the `ctrl+b` prefix: **←↑↓→** or **hjkl** move between tiles, **Enter** zooms into the focused pane, **[ / ]** page through tiles, and **Esc** zooms out one level (`workspace → spaces → all`).

## Popup terminal

Need a quick shell without leaving your current tab?

- Press **ctrl+b \`** (backtick) or run `els term` to toggle the floating popup terminal.
- While focused on the popup terminal:
  - **ctrl+b q** or **ctrl+b Esc** hides the popup while its shell keeps running.
  - **ctrl+b m** promotes the popup terminal into a regular workspace tab.
  - **ctrl+b x** closes the popup terminal.
- Because it runs a real shell, commands you run inside the popup terminal can modify files just like any shell tab.

## File browser

Inspect directories and preview files alongside your work:

```bash
els overlay open files
els files ./src
```

- Inside ELS, press **ctrl+b f** to open the file browser as an overlay. The same browser is also a view in the right side panel (**ctrl+b F**).
- Navigate with `j`/`k`, open folders or preview files with `Enter` (using `$PAGER` in full-pane mode), go up with Backspace, and close with `q`. The browser is read-only for navigation and preview.

## Obsidian notes

Browse markdown notes from your configured `obsidian.vault`:

```bash
els overlay open obsidian
els obsidian
els obsidian --file ./README.md
```

- Inside ELS, press **ctrl+b o** to open the Obsidian viewer as an overlay. The same viewer is also a view in the right side panel (**ctrl+b O**).
- Browse notes and read rendered markdown previews; use `n` when you explicitly want to create a new note in the configured vault. Because `n` writes a new note, treat the viewer as read-only for browsing with an explicit note-creation action.

## Voice, side chat, memo pad, and workbench

ELS also includes overlay tools for quick direction and note-taking:

- **Voice & command bar (**`ctrl+b :`**)** — Tell ELS what to do in plain language. The shortcut is always bound; voice transcription requires a configured voice capability on your host and is not guaranteed on installations without voice setup.
- **Side chat (**`ctrl+b /`**)** — Open a quick chat overlay without switching away from your active pane.
- **Memo pad (**`ctrl+b M`**)** — Scratchpad overlay for notes during a session.
- **Focus & geometry** — Press **ctrl+b Tab** to cycle keyboard focus between open popups and the underlying tab, and **ctrl+b r** to move or resize the focused popup.

## Choosing element frames and the workbench preset

Overlay elements (`obsidian`, `files`, `term`, `sidechat`, `memo`, `shortcuts`) can appear as a **popup**, **tile**, or **tab**:

```bash
els overlay ls
els overlay close files
els element open files --as tile
els element frame files popup
els element workbench
```

- The default frame adapts to your terminal width.
- `els element workbench` arranges Obsidian, files, terminal, and side chat in a 2×2 tile grid alongside your main pane.
