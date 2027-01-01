import { expect, test } from 'bun:test';
import { handleDesktopOverview, handleDesktopOverviewInput, handleDesktopOverviewPane, loadDesktopOverviewPolicy, overviewPane, type DesktopPaneSource } from './desktop-overview-route.js';

import { DESKTOP_PANE_PROMOTION_PATH, type DesktopPanePromotion } from '../../desktop-overview/pane-promotion.js';

test('promotion registers exactly the selected panes under one Captain', async () => {
  const request: DesktopPanePromotion = { terminalIds: ['split-a', 'split-b', 'split-c'] };
  const panes = [...request.terminalIds, 'split-d'].map((terminalId) => ({
    terminalId, cwd: null, alive: true, lastOutputAt: NOW, lines: [terminalId],
  }));
  const deps = {
    authorize: () => true, policy: () => policy, listPanes: () => panes, paneEvents: noEvents,
    promotePanes: (terminalIds: readonly string[]) => ({ id: 'organ-a', title: 'Promoted panes', captain: 'Captain', terminalIds }),
  };
  const response = await handleDesktopOverview(new Request(new URL(DESKTOP_PANE_PROMOTION_PATH, 'http://device'), {
    method: 'POST', body: JSON.stringify(request),
  }), deps);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ id: 'organ-a', title: 'Promoted panes', captain: 'Captain', terminalIds: request.terminalIds });
  expect(panes.map((pane) => pane.lines)).toEqual([['split-a'], ['split-b'], ['split-c'], ['split-d']]);
});

const policy = loadDesktopOverviewPolicy();
const NOW = 1_000_000;
const noEvents = () => ({ event: null, children: [] });

test('GET lists desktop panes only, judged by events first and the screen otherwise; Elans come with it', async () => {
  const panes: DesktopPaneSource[] = [
    { terminalId: 'split-eln', cwd: '/w/a', alive: true, lastOutputAt: NOW - 1000, lines: ['❯ '] },
    { terminalId: 'split-claude', cwd: '/w/a', alive: true, lastOutputAt: NOW - 1000, lines: ['Edit src/a.ts', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No'] },
    { terminalId: 'split-loop', cwd: '/w/b', alive: true, lastOutputAt: NOW - 1000, lines: Array.from({ length: 12 }, () => 'Error: connect ECONNREFUSED 127.0.0.1:5432 retrying') },
    { terminalId: 'split-gone', cwd: '/w/b', alive: false, lastOutputAt: NOW - 9000, lines: ['$ exit'] },
    { terminalId: 'tab-main', cwd: '/w/b', alive: true, lastOutputAt: NOW, lines: ['$ '] },
  ];
  const res = await handleDesktopOverview(new Request('http://x/v1/desktop/overview'), {
    authorize: () => true, policy: () => policy, listPanes: () => panes, now: () => NOW,
    paneEvents: (id) => id === 'split-eln' ? { event: { state: 'waiting-input', code: 'WAITING_APPROVAL', message: 'Run bun test?', at: NOW - 500 }, children: [] } : noEvents(),
    listElans: () => [{ id: 'e1', template: 'site', state: 'active', goal: 'Keep the site green\nmore', lastTickAt: '2026-12-04T00:00:00Z', steps: 2 }, { id: 'e2', template: 'x', state: 'stopped', goal: 'old', lastTickAt: '', steps: 0 }],
  });
  expect(res.status).toBe(200);
  const body = await res.json() as { panes: Array<{ terminalId: string; state: string; source: string; runtime: string | null }>; elans: { ok: boolean; items: Array<{ title: string }> } };
  expect(body.panes.map((p) => [p.terminalId, p.state, p.source, p.runtime])).toEqual([
    ['split-eln', 'needs-approval', 'events', 'eln'],
    ['split-claude', 'needs-approval', 'screen', null],
    ['split-loop', 'error-loop', 'screen', null],
    ['split-gone', 'done', 'screen', null],
  ]);
  expect(body.elans).toEqual({ ok: true, items: [{ id: 'e1', title: 'Keep the site green', steps: 2, lastTickAt: '2026-12-04T00:00:00Z' }] } as never);
});

test('GET refuses without the owner and for other methods', async () => {
  const deps = { authorize: () => false, policy: () => policy, listPanes: () => [], paneEvents: noEvents };
  expect((await handleDesktopOverview(new Request('http://x/v1/desktop/overview'), deps)).status).toBe(401);
  expect((await handleDesktopOverview(new Request('http://x/v1/desktop/overview', { method: 'POST' }), { ...deps, authorize: () => true })).status).toBe(405);
});

test('POST input writes a reply with Enter; approve goes only to an Elanous pane; unknown panes are 404', async () => {
  const writes: Array<[string, string]> = [];
  const deps = {
    authorize: () => true,
    paneEvents: (id: string) => ({ event: id === 'split-eln' ? { state: 'waiting-input', at: 1 } : null }),
    writePane: async (id: string, bytes: string) => { writes.push([id, bytes]); return id !== 'split-missing'; },
  };
  const post = (body: unknown) => handleDesktopOverviewInput(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), deps);
  expect((await post({ terminalId: 'split-eln', kind: 'approve' })).status).toBe(200);
  expect((await post({ terminalId: 'split-cc', kind: 'reply', text: 'use sqlite' })).status).toBe(200);
  expect((await post({ terminalId: 'split-cc', kind: 'approve' })).status).toBe(400);
  expect((await post({ terminalId: 'tab-1', kind: 'reply', text: 'x' })).status).toBe(400);
  expect((await post({ terminalId: 'split-missing', kind: 'reply', text: 'x' })).status).toBe(404);
  expect(writes).toEqual([['split-eln', 'y'], ['split-cc', 'use sqlite\r'], ['split-missing', 'x\r']]);
});

test('POST pane opens a policy launcher in the project folder; the command never comes from the request', async () => {
  const spawned: Array<{ cwd: string; command: string }> = [];
  const deps = {
    authorize: () => true, policy: () => policy,
    projectFolder: async (id: string) => id === 'p1' ? '/home/u/plain-folder' : null,
    defaultFolder: () => '/home/u',
    spawnPane: async (opts: { cwd: string; command: string }) => { spawned.push(opts); return 'split-new'; },
  };
  const post = (body: unknown) => handleDesktopOverviewPane(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), deps);
  expect(await (await post({ launcher: 'eln', projectId: 'p1', command: 'rm -rf /' })).json()).toEqual({ terminalId: 'split-new', launcher: 'eln', cwd: '/home/u/plain-folder' });
  expect((await post({ launcher: 'shell' })).status).toBe(200);
  expect((await post({ launcher: 'bash -c x' })).status).toBe(400);
  expect((await post({ launcher: 'codex', projectId: 'nope' })).status).toBe(404);
  expect(spawned).toEqual([{ cwd: '/home/u/plain-folder', command: 'eln' }, { cwd: '/home/u', command: '' }]);
});

test('DESKTOP-FIRST-SCREEN: Resume continues the CLI\'s last session · a first prompt goes in shell-quoted · a CLI without either just starts', async () => {
  const spawned: Array<{ cwd: string; command: string }> = [];
  const deps = {
    authorize: () => true, policy: () => policy, projectFolder: async () => '/w/a', defaultFolder: () => '/home/u',
    spawnPane: async (o: { cwd: string; command: string }) => { spawned.push(o); return 'split-x'; },
  };
  const post = (body: unknown) => handleDesktopOverviewPane(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), deps);
  await post({ launcher: 'claude', projectId: 'p1', resume: true });
  await post({ launcher: 'codex', projectId: 'p1', resume: true });
  await post({ launcher: 'claude', prompt: "fix the login bug; it's $(urgent)\nnow" });
  await post({ launcher: 'eln', resume: true, prompt: 'hello' });
  await post({ launcher: 'shell', resume: true });
  expect(spawned.map((s) => s.command)).toEqual([
    'claude --continue',
    'codex resume --last',
    "claude 'fix the login bug; it'\\''s $(urgent) now'",
    'eln',
    '',
  ]);
});

test('a question at the top of a tall empty window is read whole: the update of Codex is not called an approval', () => {
  const lines = ['  Update available · 0.173.0 → 0.180.0', '', '› 1. Update now (runs `brew upgrade --cask codex`)', '  2. Skip', '  3. Skip until next version', '', '  enter continue · esc skip', ...Array.from({ length: 40 }, () => '   ')];
  expect(overviewPane({ terminalId: 'split-a', cwd: '/w', alive: true, lastOutputAt: NOW, lines }, noEvents(), policy, NOW).state).toBe('asks-update');
});
