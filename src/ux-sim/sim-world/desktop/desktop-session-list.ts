import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { projectSessionRows } from '../../../../apps/pwa/src/lib/project-chat-list';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SESSION-LIST',
  title: 'Chats and live terminals appear together under their project',
  async run({ recorder }) { return runSessionListScene(recorder); },
}];
