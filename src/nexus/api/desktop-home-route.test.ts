import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner';
import { desktopHomeBody, handleDesktopHome, isClosedChoice } from './desktop-home-route';
import type { WorkerRegistrySnapshot, WorkerRow } from '../worker-registry/types';

// DESKTOP-HOME-FIRST-SCREEN — synthetic state (decisions 2 closed + 1 open-ended · workers 3 · Elans 1 active) → the Home body.

const decision = (id: string, options: number, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Decide ${id}`,
  situation: `Situation of ${id}\nsecond line`,
  options: Array.from({ length: options }, (_, i) => ({ id: `o${i + 1}`, label: `Option ${i + 1}` })),
  ...extra,
});

const worker = (id: string, actualState: string, goal: string | null, command: string | null = null): WorkerRow => ({
  id, kind: 'claude', goal, command, host: 'mbp', parent: null, fanout: null, owner: null, budget: null, isolation: null,
  generation: 1, role: null, siblingsJson: null, childrenJson: null, costMs: null, latencyMs: null, risk: null,
  capabilitiesJson: null, desiredState: null, actualState: actualState as WorkerRow['actualState'], paneId: null, eventId: null,
  createdAt: '2026-12-03T13:00:00.000Z', updatedAt: `2026-12-03T13:${id.length}0:00.000Z`,
} as unknown as WorkerRow);

const snapshot = (workers: WorkerRow[]): WorkerRegistrySnapshot => ({ revision: 1, at: '2026-12-03T14:00:00.000Z', maxFreshnessMs: 1000, workers, hosts: [] });

test('only closed choices (2–3 options) become Needs-you cards; the rest is counted, not shown', async () => {
  expect(isClosedChoice(decision('a', 2))).toBe(true);
  expect(isClosedChoice(decision('b', 3))).toBe(true);
  expect(isClosedChoice(decision('c', 1))).toBe(false);
  expect(isClosedChoice(decision('d', 4))).toBe(false);
  const body = await desktopHomeBody({
    listOpenDecisions: async () => [
      decision('pick-db', 2, { recommendation: { option: 'o2', why: 'Fewer moving parts.' }, irreversible: true }),
      decision('ship', 3),
      decision('free-text', 0),
    ],
    now: () => new Date('2026-12-03T14:00:00.000Z'),
  });
  expect(body.at).toBe('2026-12-03T14:00:00.000Z');
  expect(body.needsYou).toMatchObject({ source: 'decisions', ok: true, total: 2, otherOpen: 1 });
  expect(body.needsYou.items.map((item) => [item.id, item.why, item.recommended, item.irreversible, item.options.length])).toEqual([
    ['pick-db', 'Fewer moving parts.', 'o2', true, 2],
    ['ship', 'Situation of ship', null, false, 3],
  ]);
});

test('Working now = working, needs-approval and stalled workers plus active Elans', async () => {
  const body = await desktopHomeBody({
    listOpenDecisions: async () => [],
    workerSnapshot: () => snapshot([
      worker('w1', 'working', 'Fix the login redirect'),
      worker('w22', 'needs-approval', null, 'bun test src/a.test.ts'),
      worker('w333', 'stalled', 'Rebuild the index'),
      worker('w4', 'done', 'Old work'),
      worker('w5', 'idle', 'Waiting'),
    ]),
    listElans: () => [
      { id: 'elan-site-1', template: 'site', state: 'active', goal: 'Keep the site green\nmore', lastTickAt: '2026-12-03T13:59:00.000Z', steps: 1 },
      { id: 'elan-site-2', template: 'site', state: 'dormant', goal: 'Sleeping', lastTickAt: '2026-12-03T10:00:00.000Z', steps: 4 },
    ],
  });
  expect(body.working.workers.items.map((item) => [item.title, item.step, item.needsYou])).toEqual([
    ['Fix the login redirect', 'working', false],
    ['bun test src/a.test.ts', 'needs-approval', true],
    ['Rebuild the index', 'stalled', false],
  ]);
  expect(body.working.elans.items.map((item) => [item.id, item.title, item.step, item.body])).toEqual([
    ['elan-site-1', 'Keep the site green', '1 organ', 'elan'],
  ]);
});

test('worker conversation identity is projected only for session-owned agents', async () => {
  const body = await desktopHomeBody({
    listOpenDecisions: async () => [],
    workerSnapshot: () => snapshot([
      { ...worker('a', 'working', 'Review'), kind: 'inline-agent', fanout: 'session-1', owner: 'session-1' },
      { ...worker('b', 'working', 'Capsule'), kind: 'inline-agent', fanout: 'cell-1', owner: 'capsule-1' },
    ]),
    listElans: () => [],
  });
  expect(body.working.workers.items.map((item) => item.sessionId)).toEqual(['session-1', null]);
});

test('a source that fails or is missing says so; Noticed names the cell that will bring it', async () => {
  const body = await desktopHomeBody({
    listOpenDecisions: async () => { throw new Error('ledger locked'); },
    listElans: () => { throw new Error('bad json'); },
  });
  expect(body.needsYou).toMatchObject({ ok: false, total: 0, error: 'ledger locked' });
  expect(body.working.workers).toMatchObject({ ok: false, error: 'worker registry is not running' });
  expect(body.working.elans).toMatchObject({ ok: false, error: 'bad json' });
  expect(body.noticed).toEqual({ source: null, cell: 'DESKTOP-NOTICED-CROSS-PROJECT', ok: true, items: [], total: 0 });
});

test('the route needs the owner and answers GET only', async () => {
  const deps = { listOpenDecisions: async () => [] };
  expect((await handleDesktopHome(new Request('http://x/v1/desktop/home'), { ...deps, authorize: () => false })).status).toBe(401);
  expect((await handleDesktopHome(new Request('http://x/v1/desktop/home', { method: 'POST' }), { ...deps, authorize: () => true })).status).toBe(405);
  const ok = await handleDesktopHome(new Request('http://x/v1/desktop/home'), { ...deps, authorize: () => true });
  expect(ok.status).toBe(200);
  expect(ok.headers.get('cache-control')).toBe('no-store');
});

test('Home route returns graph usage from a real persisted run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'home-kind-usage-'));
  try {
    const path = join(root, 'graph.yaml');
    writeFileSync(path, [
      'graph_id: home-kind',
      'version: 1',
      'entry_node: choose',
      'terminal_nodes: [done, failed]',
      'nodes:',
      '  - { node_id: choose, kind: agent, recipe: "cmd:choose", max_visits: 1, contract: { inputs: [], tools: none, outputs: [score] } }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: choose, to: done, when: "score >= 50" }',
      '  - { from: choose, to: failed }',
      '',
    ].join('\n'));
    writeFileSync(join(root, 'recipes.yaml'), 'choose:\n  command: choose\n');
    const run = await runGraph(path, { quiet: true, deps: { root, runBash: async () => ({ stdout: '{"score":74}', stderr: '', exitCode: 0 }) } });
    const response = await handleDesktopHome(new Request('http://x/v1/desktop/home'), { stateRoot: root, listOpenDecisions: async () => [], authorize: () => true });
    expect(response.status).toBe(200);
    const body = await response.json() as Awaited<ReturnType<typeof desktopHomeBody>>;
    expect(body.graphKindUsage?.runs).toEqual([{ graphId: run.graphId, runId: run.runId, kindUsage: run.kindUsage!, kindDistribution: run.kindDistribution }]);
    expect(body.graphKindUsage?.runs[0]?.kindDistribution?.counts).toEqual({ llm: 1, code: 0, decision: 0, verify: 1, human: 0 });
    expect(body.graphKindUsage?.runs[0]?.kindUsage.hiddenDecision).toEqual({ detected: true, branches: [{ from: 'choose', to: 'done' }] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('DESKTOP-ORGAN-WATCH-VIEW — organs at work join Working now with a Watch route', async () => {
  const body = await desktopHomeBody({
    listOpenDecisions: async () => [],
    listOrgans: () => [{ organ: 'kd-event-prep', title: 'Event prep organ', captain: 'Captain Elan', done: 3, total: 9, needsYou: true, lastAt: '2026-12-03T15:25:30.000Z' }],
  });
  expect(body.working.organs).toEqual({
    source: 'organ-events', ok: true, total: 1,
    items: [{ id: 'kd-event-prep', kind: 'organ', title: 'Event prep organ', step: '3/9', body: 'Captain Elan', since: '2026-12-03T15:25:30.000Z', needsYou: true, watch: '/work/?organ=kd-event-prep&view=canvas' }],
  });
  const none = await desktopHomeBody({ listOpenDecisions: async () => [] });
  expect(none.working.organs).toBeUndefined();
});

test('operational approvals are not decision cards even when they have two options', async () => {
  const body = await desktopHomeBody({ listOpenDecisions: async () => [
    { id: 'heal', title: 'Continue heal run?', options: [{ id: 'yes', label: 'Approve' }, { id: 'no', label: 'Decline' }] },
    { id: 'pick', title: 'Pick storage', options: [{ id: 'a', label: 'SQLite' }, { id: 'b', label: 'Postgres' }] },
  ] });
  expect(body.needsYou.items.map(item => item.id)).toEqual(['pick']);
  expect(body.needsYou.total).toBe(1);
});
