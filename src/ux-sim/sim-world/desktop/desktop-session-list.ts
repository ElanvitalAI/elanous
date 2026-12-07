import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { projectSessionRows } from '../../../../apps/pwa/src/lib/project-chat-list';
import { SessionsService } from '../../../../apps/pwa/src/lib/sessions-service';
import type { ProjectTerminalRow } from '../../../../apps/pwa/src/lib/terminal-pane-tree';
import { groupChatsByProject, isOperationalSession, parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types';

const DESKTOP_MENU_TREE = parseDesktopMenuTree(parse(readFileSync(
  new URL('../../../../graphs/policies/desktop-menu-tree.yaml', import.meta.url), 'utf8',
)));

export function runSessionListScene(recorder: Pick<SimWorldScenarioContext['recorder'], 'event'>): SimWorldScenarioOutcome {
  const chats = [
    { id: 'chat-alpha', projectId: 'alpha', lastTurnAt: '2026-12-06T11:00:00Z' },
    { id: 'chat-beta', projectId: 'beta', lastTurnAt: '2026-12-06T13:00:00Z' },
    { id: 'chat-loose', lastTurnAt: '2026-12-06T12:00:00Z' },
    { id: 'seat-OP', projectId: 'alpha', title: 'self-implement: internal', lastTurnAt: '2026-12-06T14:00:00Z' },
  ];
  const projects = [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }];
  const terminals: Record<string, ProjectTerminalRow[]> = {
    alpha: [{ paneId: 'pane-a', terminalId: 'pty-a', launcher: 'codex', badge: 'codex', label: 'Codex', status: 'running', lastOutputAt: Date.parse('2026-12-06T15:00:00Z') }],
    beta: [{ paneId: 'pane-b', terminalId: 'pty-b', launcher: 'claude', badge: 'claude', label: 'Claude Code', status: 'idle', lastOutputAt: Date.parse('2026-12-06T10:00:00Z') }],
  };
  recorder.event('desktop.session-list.snapshot', { chats, terminals });
  const groups = groupChatsByProject(DESKTOP_MENU_TREE, chats.filter((chat) => !isOperationalSession(DESKTOP_MENU_TREE, chat)), projects, { advanced: false });
  const rows = groups.map((group) => [group.label, projectSessionRows(group.sessions, terminals[group.project?.id ?? ''] ?? [], new Set(['chat-beta']))
    .map((row) => row.kind === 'chat' ? [row.session.id, row.badge, row.status] : [row.terminal.terminalId, row.terminal.badge, row.terminal.status])]);
  const expected = [
    ['Beta', [['chat-beta', 'eln', 'running'], ['pty-b', 'claude', 'idle']]],
    ['Alpha', [['pty-a', 'codex', 'running'], ['chat-alpha', 'eln', 'idle']]],
    ['No project', [['chat-loose', 'eln', 'idle']]],
  ];
  recorder.event('desktop.session-list.rows', { rows });
  return JSON.stringify(rows) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify(rows) };
}

// Done when a failed read reports an error and a successful retry clears it even when the list stays empty.
export async function runSessionListReadRecoveryScene(recorder: Pick<SimWorldScenarioContext['recorder'], 'event'>): Promise<SimWorldScenarioOutcome> {
  let unavailable = true;
  let reads = 0;
  class SyntheticSessionStore extends DaemonClient {
    override async fetchResponse(path: string): Promise<Response> {
      if (path !== '/v1/sessions/store') throw new Error(`Unexpected request: ${path}`);
      reads += 1;
      recorder.event('desktop.session-list.read', { path, unavailable });
      if (unavailable) return Response.json({ ok: false, error: 'Synthetic session store failure' }, { status: 503 });
      return Response.json({ ok: true, sessions: [], total: 0 });
    }
  }
  const service = new SessionsService(new SyntheticSessionStore({ baseUrl: '', token: '', provider: '' }));
  const states: Array<{ error: boolean; count: number }> = [];
  const unsubscribe = service.subscribe(() => {
    const state = { error: service.hasListError(), count: service.list().length };
    states.push(state);
    recorder.event('desktop.session-list.state', state);
  });
  try {
    await service.forceRefresh();
    unavailable = false;
    await service.forceRefresh();
    return reads === 2 && states.length === 2 && states[0]?.error && !states[1]?.error
      && states.every(state => state.count === 0)
      ? { ok: true }
      : { ok: false, diff: JSON.stringify({ reads, states }) };
  } finally {
    unsubscribe();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SESSION-LIST',
  title: 'Chats and live terminals appear together under their project',
  async run({ recorder }) { return runSessionListScene(recorder); },
}, {
  id: 'DESKTOP-SESSION-LIST-READ-RECOVERY',
  title: 'A failed desktop session list read recovers to a confirmed empty list on retry',
  async run({ recorder }) { return runSessionListReadRecoveryScene(recorder); },
}];
