'use client';

// DESKTOP-PANE-SPLIT (대표 12-03 «herdr 처럼 오른쪽 클릭 split 수평/수직 · 창 경계를 끌면 사이즈 조절 — els 와 데스크톱에») — the
// terminal page's right-click split and drag-to-resize. The pure part is pane-split-state.ts (els's own model); this file is
// the React glue: the per-tab trees, the menu (native in the desktop app, drawn here in a browser) and the drag handles.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import { debugLog } from '@/lib/debug';
import paneSplitPolicyPack from '../../../../../graphs/policies/els-pane-split.yaml';
import layoutModesPack from '../../../../../graphs/policies/els-layout-modes.yaml';
import { getTerminalHistoryView } from './terminal-input-registry';
import type { LayoutModesTable } from '../../../../../src/els/layout-modes-core';
import {
  applyPaneMenuAction,
  desktopLayoutMode,
  parseDesktopLayoutModes,
  dragDividerPx,
  equalize,
  hasNativePaneMenu,
  isDoubleClick,
  leavePaneMenuRequest,
  loadSplitTrees,
  newSplitTerminalId,
  paneMenuContextFor,
  paneMenuItems,
  parseDesktopPaneSplitPolicy,
  parsePaneMenuPick,
  saveSplitTree,
  type DesktopPaneSplitPolicy,
  type DividerRect,
  type PaneMenuAction,
  type SplitGeometry,
  type SplitTree,
} from './pane-split-state';
import { PANE_MENU_EVENT } from '../../../../../src/els/pane-menu-bridge';
import type { PaneMenuContext } from '../../../../../src/els/pane-menu-items';

let policyCache: { policy: DesktopPaneSplitPolicy | null; modes?: LayoutModesTable; error?: string } | undefined;
/** The policy pack, read once. A malformed pack keeps the split off and says why (no guessed numbers). */
export function desktopPaneSplitPolicy(): { policy: DesktopPaneSplitPolicy | null; modes?: LayoutModesTable; error?: string } {
  if (!policyCache) {
    try { policyCache = { policy: parseDesktopPaneSplitPolicy(paneSplitPolicyPack), modes: parseDesktopLayoutModes(layoutModesPack) }; } catch (error) {
      policyCache = { policy: null, error: error instanceof Error ? error.message : String(error) };
      debugLog('webterm.split.policy-error', { reason: policyCache.error });
    }
  }
  return policyCache;
}

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

interface OpenMenu { readonly tab: string; readonly pane: string; readonly context: PaneMenuContext; readonly x: number; readonly y: number }

export interface PaneSplitControl {
  readonly policy: DesktopPaneSplitPolicy;
  treeFor(tab: string): SplitTree | undefined;
  /** Folder a freshly split shell starts in (undefined = the daemon's default: the session's project folder). */
  cwdFor(pane: string): string | undefined;
  setTree(tab: string, tree: SplitTree | undefined, persist?: boolean): void;
  canSplit(tab: string, pane: string, side: 'right' | 'down', area: { w: number; h: number }): boolean;
  splitPane(tab: string, pane: string, side: 'right' | 'down', area: { w: number; h: number }): void;
  /** Right-click on `pane` of tab `tab` inside an area of w × h px. */
  onPaneContextMenu(tab: string, pane: string, event: React.MouseEvent, area: { w: number; h: number }): void;
}

export function usePaneSplits({ destroyShell, workdirOf }: {
  destroyShell: (terminalId: string) => void;
  workdirOf: (terminalId: string) => string | undefined;
}): { control: PaneSplitControl | null; menu: React.ReactElement | null } {
  const { policy, modes } = desktopPaneSplitPolicy();
  const [trees, setTrees] = useState<Record<string, SplitTree>>({});
  const treesRef = useRef(trees);
  treesRef.current = trees;
  // Read after mount (static export: no window during prerender).
  useEffect(() => { setTrees(loadSplitTrees(storage())); }, []);
  const cwdsRef = useRef(new Map<string, string>());
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const pendingNativeRef = useRef<{ token: string; tab: string; pane: string; context: PaneMenuContext } | null>(null);
  const destroyRef = useRef(destroyShell);
  destroyRef.current = destroyShell;
  const workdirRef = useRef(workdirOf);
  workdirRef.current = workdirOf;

  const setTree = useCallback((tab: string, tree: SplitTree | undefined, persist = true): void => {
    setTrees((current) => persist ? saveSplitTree(storage(), current, tab, tree) : (() => {
      const next = { ...current };
      if (tree) next[tab] = tree; else delete next[tab];
      return next;
    })());
  }, []);

  const runPick = useCallback((tab: string, pane: string, action: PaneMenuAction, context: PaneMenuContext): void => {
    const id = newSplitTerminalId(Date.now(), Math.random());
    const outcome = applyPaneMenuAction(treesRef.current[tab], tab, pane, action, context, id);
    if (outcome.spawn) {
      const cwd = workdirRef.current(pane) ?? cwdsRef.current.get(pane);
      if (cwd) cwdsRef.current.set(outcome.spawn, cwd);
    }
    if (outcome.tree !== treesRef.current[tab]) setTree(tab, outcome.tree);
    if (outcome.destroy) destroyRef.current(outcome.destroy);
    debugLog('webterm.split.pick', { tab, pane, action, spawn: outcome.spawn ?? null, destroy: outcome.destroy ?? null });
  }, [setTree]);

  // The desktop app's native menu answers with a page event (src/els/pane-menu-bridge.ts).
  useEffect(() => {
    const onPick = (event: Event): void => {
      const pick = parsePaneMenuPick((event as CustomEvent).detail);
      const pending = pendingNativeRef.current;
      if (!pick || !pending || pick.token !== pending.token || pick.pane !== pending.pane) return;
      pendingNativeRef.current = null;
      runPick(pending.tab, pending.pane, pick.action, pending.context);
    };
    window.addEventListener(PANE_MENU_EVENT, onPick);
    return () => window.removeEventListener(PANE_MENU_EVENT, onPick);
  }, [runPick]);

  useEffect(() => {
    if (!menu) return;
    const close = (event: Event): void => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      setMenu(null);
    };
    window.addEventListener('keydown', close);
    window.addEventListener('pointerdown', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('keydown', close);
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  const control = useMemo<PaneSplitControl | null>(() => policy && modes ? {
    policy,
    treeFor: (tab) => trees[tab],
    cwdFor: (pane) => cwdsRef.current.get(pane),
    setTree,
    canSplit: (tab, pane, side, area) => {
      const context = paneMenuContextFor(treesRef.current[tab], tab, pane, area.w, area.h, policy);
      return side === 'right' ? context.canSplitRight : context.canSplitDown;
    },
    splitPane: (tab, pane, side, area) => {
      const context = paneMenuContextFor(treesRef.current[tab], tab, pane, area.w, area.h, policy);
      runPick(tab, pane, side === 'right' ? 'split-right' : 'split-down', context);
    },
    onPaneContextMenu: (tab, pane, event, area) => {
      // This handler is mounted only in the unobscured tab view; size limits are in pixels below,
      // not els terminal columns. Mouse ownership comes from the live terminal, not a copied rule.
      let mode;
      try {
        mode = desktopLayoutMode(modes, {
          view: 'tab', popup_focused: false,
          pane_mouse: (getTerminalHistoryView(pane)?.modes.mouseTrackingMode ?? 'none') !== 'none',
          on_split_shell: pane !== tab, narrow: false,
        });
      } catch (error) {
        debugLog('webterm.split.policy-error', { reason: String(error) });
        return;
      }
      if (event.defaultPrevented || mode.rightClick !== 'menu') return;
      const context = paneMenuContextFor(trees[tab], tab, pane, area.w, area.h, policy, mode.split.enabled);
      const win = window as unknown as Record<string, unknown>;
      if (hasNativePaneMenu(win)) {
        const token = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        pendingNativeRef.current = { token, tab, pane, context };
        leavePaneMenuRequest(win, { token, pane, ...context });
        return;   // let the event through: Electron's context-menu event pops the native menu
      }
      event.preventDefault();
      setMenu({ tab, pane, context, x: event.clientX, y: event.clientY });
    },
  } : null, [policy, modes, setTree, trees, runPick]);

  const menuElement = menu ? (
    <div
      role="menu"
      aria-label="Pane menu"
      className="fixed z-50 min-w-48 rounded border border-zinc-700 bg-zinc-900 py-1 text-xs text-zinc-100 shadow-lg"
      style={{ left: menu.x, top: menu.y }}
      data-elanous-pane-menu={menu.pane}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {paneMenuItems(menu.context).map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          disabled={!item.enabled}
          className="flex w-full items-center justify-between gap-4 px-3 py-1 text-left enabled:hover:bg-zinc-700 disabled:opacity-40"
          onClick={() => { setMenu(null); runPick(menu.tab, menu.pane, item.action, menu.context); }}
        >
          <span>{item.label}</span>
          {item.hint && <span className="text-zinc-500">{item.hint}</span>}
        </button>
      ))}
    </div>
  ) : null;

  return { control, menu: menuElement };
}

/** The grab strips over a split's dividers: drag to resize (each side keeps its minimum) · double click to equalize. */
export function SplitDividers({ tab, tree, geometry, inset, control }: {
  tab: string;
  tree: SplitTree;
  geometry: SplitGeometry;
  /** Where the split area starts inside the positioned container (its padding), px. */
  inset: number;
  control: PaneSplitControl;
}): React.ReactElement {
  const { policy } = control;
  const lastPressRef = useRef<{ split: string; at: number } | null>(null);
  const dragRef = useRef<{ divider: DividerRect; origin: number; tree: SplitTree } | null>(null);
  const half = Math.floor(policy.handlePx / 2);

  const onPointerDown = (divider: DividerRect) => (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    const now = Date.now();
    if (isDoubleClick(lastPressRef.current, divider.split, now, policy)) {
      lastPressRef.current = null;
      control.setTree(tab, equalize(tree, divider.split));
      return;
    }
    lastPressRef.current = { split: divider.split, at: now };
    // The area's top-left in client px: this strip sits at the divider's cell, so subtract that.
    const rect = event.currentTarget.getBoundingClientRect();
    const origin = divider.orient === 'v' ? rect.left + half - divider.x : rect.top + half - divider.y;
    dragRef.current = { divider, origin, tree };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (!drag) return;
    const pointer = (drag.divider.orient === 'v' ? event.clientX : event.clientY) - drag.origin;
    drag.tree = dragDividerPx(drag.tree, drag.divider, pointer, policy);
    control.setTree(tab, drag.tree, false);
  };
  const onPointerUp = (): void => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    control.setTree(tab, drag.tree);   // remember the size once, at the end of the drag
  };

  return (
    <>
      {geometry.dividers.map((divider) => (
        <div
          key={`${divider.split}:${divider.index}`}
          role="separator"
          aria-orientation={divider.orient === 'v' ? 'vertical' : 'horizontal'}
          aria-label="Resize panes (double click to equalize)"
          data-split-divider={`${divider.split}:${divider.index}`}
          className={`absolute z-10 ${divider.orient === 'v' ? 'cursor-col-resize' : 'cursor-row-resize'} hover:bg-emerald-600/40`}
          style={divider.orient === 'v'
            ? { left: inset + divider.x - half, top: inset + divider.y, width: policy.handlePx, height: divider.len }
            : { left: inset + divider.x, top: inset + divider.y - half, width: divider.len, height: policy.handlePx }}
          onPointerDown={onPointerDown(divider)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute bg-zinc-600"
            style={divider.orient === 'v' ? { left: half, top: 0, width: 1, height: '100%' } : { top: half, left: 0, height: 1, width: '100%' }}
          />
        </div>
      ))}
    </>
  );
}
