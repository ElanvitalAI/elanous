// DESKTOP-PROJECT-CHATS (대표 12-04 08:13) — the desktop Chats list, grouped by project (folder = project), finished on top of
// DESKTOP-MENU-TREE-V1's grouping (src/maturity/desktop-menu-tree.ts groupChatsByProject):
//   · the current project (the page's `?project=<id>`) is listed first and is always open;
//   · every other group folds and unfolds, remembered on this device;
//   · opening a chat of another project (or of «No project») switches the page to that project — the conversation is put
//     in that project's slot first, so the project's chat, its terminal split and New chat all follow it;
//   · New chat goes into the current project (the page's project); a project row's «+» starts one in that project.
// Pure rules — no React, no window. ChatConversationList renders them.

import { sessionSlotKey } from './daemon-session';
import type { ProjectTerminalRow } from './terminal-pane-tree';

/** localStorage key: the group keys this device keeps folded. */
export const CHAT_GROUPS_COLLAPSED_KEY = 'elanous.desktop.chats.collapsed';
/** Group key of «No project». A project's group key is its id. */
export const NO_PROJECT_GROUP_KEY = 'no-project';
/** The chat page inside the desktop window (static export under /app). */
export const CHAT_PAGE_PATH = '/app/chat/';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function chatGroupKey(projectId: string | null | undefined): string {
  return projectId ? projectId : NO_PROJECT_GROUP_KEY;
}

/** The project of a page address (`?project=<id>`); an explicit `?session=` names a conversation instead (no project). */
export function currentProjectFromSearch(search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.get('session')) return null;
  const id = params.get('project')?.trim();
  return id ? id : null;
}

/** Folded group keys; anything that does not read back (bad JSON, wrong shape) is «nothing folded». */
export function readCollapsedGroups(storage: StorageLike | null): ReadonlySet<string> {
  let text: string | null = null;
  try { text = storage?.getItem(CHAT_GROUPS_COLLAPSED_KEY) ?? null; } catch { text = null; }
  if (!text) return new Set();
  try {
    const raw: unknown = JSON.parse(text);
    return new Set(Array.isArray(raw) ? raw.filter((key): key is string => typeof key === 'string' && key !== '') : []);
  } catch { return new Set(); }
}

export function writeCollapsedGroups(storage: StorageLike | null, collapsed: ReadonlySet<string>): void {
  try { storage?.setItem(CHAT_GROUPS_COLLAPSED_KEY, JSON.stringify([...collapsed].sort())); } catch { /* the fold still applies; only the memory is lost */ }
}

export function toggleCollapsedGroup(collapsed: ReadonlySet<string>, key: string): ReadonlySet<string> {
  const next = new Set(collapsed);
  if (next.has(key)) next.delete(key); else next.add(key);
  return next;
}

/** A group shows its chats when it is the current project's, when a search is typed, or when it is not folded. */
export function chatGroupOpen(collapsed: ReadonlySet<string>, key: string, currentKey: string, query: string): boolean {
  return key === currentKey || query.trim() !== '' || !collapsed.has(key);
}

/** The current project's group first; the others keep their order (newest conversation first, then by name). */
export function currentProjectFirst<G extends { project: { id: string } | null }>(groups: readonly G[], currentProjectId: string | null): G[] {
  if (!currentProjectId) return [...groups];
  const current = groups.filter((group) => group.project?.id === currentProjectId);
  return [...current, ...groups.filter((group) => group.project?.id !== currentProjectId)];
}

/**
 * What opening `sessionId` in `targetProjectId` takes from a page on `currentProjectId`:
 * the same project (or «No project» on a plain chat page) → just switch the conversation;
 * another one → remember the conversation in the target's slot and load the target's chat page.
 */
export type ChatSwitch =
  | { readonly kind: 'switch'; readonly sessionId: string }
  | { readonly kind: 'load'; readonly url: string; readonly slotKey: string; readonly sessionId: string };

export function chatSwitchFor(currentProjectId: string | null, targetProjectId: string | null, sessionId: string): ChatSwitch {
  if ((currentProjectId ?? null) === (targetProjectId ?? null)) return { kind: 'switch', sessionId };
  return {
    kind: 'load',
    url: targetProjectId ? `${CHAT_PAGE_PATH}?project=${encodeURIComponent(targetProjectId)}` : CHAT_PAGE_PATH,
    slotKey: sessionSlotKey(targetProjectId),
    sessionId,
  };
}

export type ProjectSessionRow<S> =
  | { readonly kind: 'chat'; readonly session: S; readonly badge: 'eln'; readonly status: 'running' | 'idle' }
  | { readonly kind: 'terminal'; readonly terminal: ProjectTerminalRow };

export function projectSessionRows<S extends { id: string; lastTurnAt: string }>(
  chats: readonly S[],
  terminals: readonly ProjectTerminalRow[],
  runningChatIds: ReadonlySet<string>,
): ProjectSessionRow<S>[] {
  const rows: ProjectSessionRow<S>[] = [
    ...chats.map((session): ProjectSessionRow<S> => ({
      kind: 'chat',
      session,
      badge: 'eln',
      status: runningChatIds.has(session.id) ? 'running' : 'idle',
    })),
    ...terminals.map((terminal): ProjectSessionRow<S> => ({ kind: 'terminal', terminal })),
  ];
  const activityAt = (row: ProjectSessionRow<S>): number =>
    row.kind === 'chat' ? Date.parse(row.session.lastTurnAt) || 0 : row.terminal.lastOutputAt;
  return rows.sort((a, b) => activityAt(b) - activityAt(a));
}
