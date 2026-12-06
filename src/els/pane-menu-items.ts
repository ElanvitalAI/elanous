// ELS-RIGHTCLICK-SPLIT — the pane right-click menu's items: ONE list for els (pane-menu.ts draws it in the terminal) and the
// desktop app (apps/desktop/src/pane-context-menu.ts builds its native menu from it). No imports: the desktop main process
// bundles this file. User-facing text is English.

export type PaneMenuAction = 'split-right' | 'split-down' | 'close' | 'rename' | 'side-shell' | 'move-tab';

export interface PaneMenuItem {
  readonly action: PaneMenuAction;
  readonly label: string;
  /** The keyboard way to the same thing, shown dimmed on the right (empty = none). */
  readonly hint: string;
  readonly enabled: boolean;
}

export interface PaneMenuContext {
  /** Room for a split each way (pane-split canSplit). */
  readonly canSplitRight: boolean;
  readonly canSplitDown: boolean;
  /** The tab's own pane can be renamed (a local tab); a split-off shell has no name of its own. */
  readonly canRename: boolean;
  /** Closing the tab's own pane goes through the usual «close?» confirm; a remote tab cannot be closed from here. */
  readonly canClose: boolean;
  /** ELS-LAYOUT-MODES: els only — the right side tab's shell, a separate slot from the split (absent = no such item: desktop). */
  readonly canSideShell?: boolean;
}

export function paneMenuItems(context: PaneMenuContext): PaneMenuItem[] {
  return [
    { action: 'split-right', label: 'Split right (vertical)', hint: '', enabled: context.canSplitRight },
    { action: 'split-down', label: 'Split down (horizontal)', hint: '', enabled: context.canSplitDown },
    { action: 'close', label: 'Close pane', hint: 'ctrl+b x', enabled: context.canClose },
    // ELS-LAYOUT-MODES: a person who right-clicks for «the shell on the right» finds the side tab by name — not «Split right».
    ...(context.canSideShell !== undefined ? [{ action: 'side-shell' as const, label: 'Side tab: shell', hint: 'ctrl+b T', enabled: context.canSideShell }] : []),
    ...(context.canRename ? [{ action: 'rename' as const, label: 'Rename tab', hint: 'ctrl+b ,', enabled: true }] : []),
  ];
}

/** ELS-TAB-CONTEXT-MENU (대표 12-06 15:4x): what a tab (the top row or the side list) can do, for the right-click menu on it. */
export interface TabMenuContext {
  /** A local tab closes through the same close door as ctrl+b x; a remote tab is closed on its own host. */
  readonly canClose: boolean;
  /** A local tab with a tab id can be renamed (ctrl+b ,). */
  readonly canRename: boolean;
  /** A local tab can be moved to another space (ctrl+b m). */
  readonly canMove: boolean;
}

/** The tab's right-click menu: each item is an existing door (its keyboard way shown on the right). No «Duplicate» — els has no
 *  door that copies a tab. */
export function tabMenuItems(context: TabMenuContext): PaneMenuItem[] {
  return [
    { action: 'close', label: 'Close tab', hint: 'ctrl+b x', enabled: context.canClose },
    { action: 'rename', label: 'Rename tab', hint: 'ctrl+b ,', enabled: context.canRename },
    { action: 'move-tab', label: 'Move to space', hint: 'ctrl+b m', enabled: context.canMove },
  ];
}
