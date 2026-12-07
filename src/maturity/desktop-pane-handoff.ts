export const DESKTOP_PANE_FRAME_CHARS = 64_000; // not-policy: desktop pane event wire line size, including newline

/** A message accepted into a desktop pane's Overview inbox. */
export interface DesktopPaneHandoff {
  readonly from: string;
  readonly to: string;
  readonly message: string;
}

export interface DesktopPaneHandoffFrame extends DesktopPaneHandoff {
  readonly op: 'desktop-pane-handoff';
}

export type DesktopPaneInbox =
  | { readonly ok: true; readonly items: readonly DesktopPaneHandoff[] }
  | { readonly ok: false; readonly items: readonly []; readonly error: 'inbox-unreadable' };

export type DesktopPaneHandoffResult =
  | { readonly ok: true; readonly from: string; readonly to: string }
  | { readonly ok: false; readonly error: string };
