import { expect, test } from 'bun:test';
import { groupChatsByProject, isOperationalSession, isProgramBrief } from './desktop-menu-tree';
import { tree } from './desktop-menu-tree.fixture';

// DESKTOP-MENU-TREE-V1 chats: operational sessions and project grouping.
// Expectations are written out here, not read back from the policy (rule 11).

test('hand, seat and pinned-worker sessions are operational; a person\'s conversation is not', () => {
  expect(isOperationalSession(tree, { id: 'elanous-burst-128/OP-7f3a' })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'seat-RES-ELN boot' })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', preview: '  You are seat-TC. Read the board first.\nnext line' })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', preview: 'Pinned codex worker for HAND-3' })).toBe(true);
  // Real titles from `elanous session list` (mbp · 12-03).
  for (const title of [
    '⇢ elanous-burst-128/OP · 연결 점검: 정확히 \'ok\' 한 단어만 답하세요',
    '[notice · seat-mail · 9 msg · from OP · #79,#184',
    '[archive] [notice · seat-mail · 9 msg · from OP',
    '너는 손 자리 HAND-34 이다(mbp · 12-02 새 손).',
    '[우편 깨움] DSP → HAND-10 #284773',
    '[archive] [retro] OP — scheduled self-retro',
    '[archive] ⇢ RUN-DOCTOR · run',
    '[retro] DIRECTOR — scheduled self-retro (every 120 minutes).',
    '[retro] HAND-T1 — scheduled self-retro (every 120 minutes).',
    'Goal: 동네 빵집 홈페이지 만들어 줘 Your part (p1 · code): 동네 빵집 홈페이지 제작', // a class PC, 12-24
  ]) expect(isOperationalSession(tree, { id: 'a1b2', title })).toBe(true);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'Goal: run 10 km in May' })).toBe(false);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'Plan the Busan trip', preview: 'seat-numbers for the train?' })).toBe(false);
  expect(isOperationalSession(tree, { id: 'a1b2', title: '안녕하세요. 너는 누구인가요?' })).toBe(false);
  expect(isOperationalSession(tree, { id: 'a1b2', title: 'notice board ideas [notice · draft]' })).toBe(false);
  expect(isOperationalSession(tree, { id: 'a1b2', title: '[archive]s of the city' })).toBe(false);
  // Only the first line of a preview counts.
  expect(isOperationalSession(tree, { id: 'a1b2', preview: 'hello\nYou are seat-TC' })).toBe(false);
});

test('the brief of a program is known only in a conversation of the terminal', () => {
  const title = 'You are the verifier. Read the folder.';
  expect(isProgramBrief(tree, { source: 'cli', title })).toBe(true);
  for (const other of ['You are the verifier. Read-only: check it.', 'Repository task. Work only in this folder.', 'big1-again-9eef — Read a card', 'Reply with exactly: ok']) expect(isProgramBrief(tree, { source: 'cli', title: other })).toBe(true);
  expect(isProgramBrief(tree, { source: 'pwa', title })).toBe(false);
  expect(isProgramBrief(tree, { source: 'cli', title: 'Summarize the sales of May' })).toBe(false);
});

test('Chat groups by project (newest first), then No project; Apps only under a project that deploys an app', () => {
  const projects = [
    { id: 'p-site', name: 'Website', relations: [{ type: 'deploysTo', target: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e' }] },
    { id: 'p-notes', name: 'Notes' },
    { id: 'p-empty', name: 'Archive' },
  ];
  const sessions = [
    { id: 's1', projectId: 'p-notes', lastTurnAt: '2026-12-03T10:00:00Z' },
    { id: 's2', lastTurnAt: '2026-12-03T12:00:00Z' },
    { id: 's3', projectId: 'p-site', lastTurnAt: '2026-12-03T11:00:00Z' },
    { id: 's4', projectId: 'p-gone', lastTurnAt: '2026-12-03T09:00:00Z' },
    { id: 's5', projectId: 'p-site', lastTurnAt: '2026-12-02T09:00:00Z' },
  ];
  const groups = groupChatsByProject(tree, sessions, projects, { advanced: false });
  expect(groups.map((group) => [group.label, group.sessions.map((s) => s.id), group.apps?.label ?? null])).toEqual([
    ['Website', ['s3', 's5'], 'Apps'],
    ['Notes', ['s1'], null],
    ['Archive', [], null],
    ['No project', ['s2', 's4'], null],
  ]);
  expect(groups[0]?.apps?.route).toBe('/apps');
  // No loose conversation → no «No project» group.
  expect(groupChatsByProject(tree, [sessions[0]!], projects, { advanced: false }).map((group) => group.label)).toEqual(['Notes', 'Archive', 'Website']);
});
