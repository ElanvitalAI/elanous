import type { LayoutNode, TerminalViewport } from './layout-api.js';
import type { ElsResult } from './core.js';

export interface ClientLayout {
  readonly size: TerminalViewport;
  readonly left: {
    readonly shown: boolean;
    readonly folded: boolean;
    readonly selected: string | null;
    readonly groups: readonly { readonly ws: string; readonly folded: boolean }[];
  };
  readonly selectedTab: string | null;
  readonly selectedPane: string | null;
  readonly focusedPane: string | null;
  readonly splits: LayoutNode | null;
  readonly right: {
    readonly shown: boolean;
    readonly hiddenBySize: boolean;
    readonly view: string | null;
    readonly width: number;
    readonly focus: boolean;
    readonly shellPane: string | null;
  };
  readonly overlays: readonly { readonly id: string; readonly kind: string; readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number }; readonly focused: boolean }[];
  readonly dialog: string | null;
  readonly tiles: {
    readonly level: string;
    readonly page: number;
    readonly pages: number;
    readonly focus: number;
    readonly visible: readonly (string | null)[];
  } | null;
}

export type SideCommand =
  | { readonly action: 'show' }
  | { readonly action: 'hide' }
  | { readonly action: 'view'; readonly view: 'shell' | 'files' | 'obsidian' }
  | { readonly action: 'width'; readonly width: string };

export function sideCommand(raw: unknown): SideCommand | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const command = raw as Partial<SideCommand>;
  if (command.action === 'show' || command.action === 'hide') return { action: command.action };
  if (command.action === 'view' && (command.view === 'shell' || command.view === 'files' || command.view === 'obsidian'))
    return { action: 'view', view: command.view };
  if (command.action === 'width' && typeof command.width === 'string' && /^[1-9]\d*%?$/.test(command.width)) {
    const amount = Number(command.width.replace(/%$/, ''));
    if (Number.isSafeInteger(amount) && (!command.width.endsWith('%') || amount <= 100))
      return { action: 'width', width: command.width };
  }
  return undefined;
}

export interface LayoutWatch {
  readonly report: (layout: ClientLayout) => void;
  readonly side: (command: SideCommand) => ElsResult;
}
