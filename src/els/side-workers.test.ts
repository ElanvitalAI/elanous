// ELS-SIDE-WORKER-GROUPS (대표 12-03 13:5x): worker-registry rows that are not panes here fold under one line per parent in their own
// section after the tabs, carry their real body word (never «pane-agent»), and a finished row leaves the side list after the
// policy grace (the registry record stays). Expected strings below are literals — not built from the product's helpers.

import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { parsePaneRows } from './attach-view.js';
import { createCapsuleSpectatorManager } from './capsule-spectator.js';
import { createElsCore, type ElsPty } from './core.js';
import { finishedPastGrace, loadLoopAgentBodies, loadSideWorkersPolicy, workerGroupSummary, workerKindLabel } from './side-workers.js';
import { emptyJournal } from './space.js';
import { isSideWorkerRow, layoutSpaceList } from './space-tabs-view.js';

const stripAnsi = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

const base = { goal: null, owner: null, paneId: null, eventId: null, capabilitiesJson: null } as const;

describe('ELS-SIDE-WORKER-GROUPS · real kind labels', () => {
  const bodies = new Map<string, 'loop agent' | 'elan'>([['DSP', 'elan'], ['BRD', 'loop agent'], ['JUDGE-BUTLER', 'loop agent']]);

  test('a leased scale-out capsule is «capsule», never «pane-agent»', () => {
    expect(workerKindLabel({ ...base, id: 'AGENT-INBOX@abc123', kind: 'pane-agent', goal: 'e4-run:AGENT-INBOX@abc123', eventId: 'lease:AGENT-INBOX@abc123', owner: 'cap-1' }, bodies)).toBe('capsule');
  });
  test('an els pane row reads loop agent / elan by address, a ↻ loop tab reads loop agent, any other pane a hand', () => {
    expect(workerKindLabel({ ...base, id: 'worker-p7', kind: 'pane-agent', goal: 'DSP' }, bodies)).toBe('elan');
    expect(workerKindLabel({ ...base, id: 'worker-p8', kind: 'pane-agent', goal: 'BRD' }, bodies)).toBe('loop agent');
    expect(workerKindLabel({ ...base, id: 'worker-p9', kind: 'pane-agent', goal: '↻ GATE-DESK' }, bodies)).toBe('loop agent');
    expect(workerKindLabel({ ...base, id: 'worker-p10', kind: 'pane-agent', goal: 'TC-H-1', owner: 'TC-H-1' }, bodies)).toBe('hand');
  });
  test('pod · mission · harness child · fleet driver · elan row · fallback', () => {
    expect(workerKindLabel({ ...base, id: 'pod-pane-1', kind: 'cli', goal: 'pod:run-42' }, bodies)).toBe('pod');
    expect(workerKindLabel({ ...base, id: 'run-77', kind: 'pane-agent', paneId: 'mission-feat-x' }, bodies)).toBe('mission');
    expect(workerKindLabel({ ...base, id: 'rl:graph:run-1', kind: 'pane-agent', paneId: 'rl:graph:run-1', goal: 'ship it' }, bodies)).toBe('harness child');
    expect(workerKindLabel({ ...base, id: 'fleet-1', kind: 'pane-agent', capabilitiesJson: '{"fleet":{"driver":"child-harness","ref":"x"}}' }, bodies)).toBe('harness child');
    expect(workerKindLabel({ ...base, id: 'elan:guardian', kind: 'elan' }, bodies)).toBe('elan');
    expect(workerKindLabel({ ...base, id: 'w-plain', kind: 'pane-agent', eventId: 'spawn:w-plain' }, bodies)).toBe('agent');
    expect(workerKindLabel({ ...base, id: 'w-sub', kind: 'inline-agent' }, bodies)).toBe('subagent');
  });

  test('loop agent bodies come from graphs/loop-agents/*/agent.yaml (identity.id · identity.address · elan block = elan)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'side-workers-agents-'));
    try {
      mkdirSync(join(dir, 'dsp')); mkdirSync(join(dir, 'brd')); mkdirSync(join(dir, '_shared'));
      writeFileSync(join(dir, 'dsp', 'agent.yaml'), 'identity:\n  id: dsp\n  address: DSP\nelan:\n  organs: [self-check]\n');
      writeFileSync(join(dir, 'brd', 'agent.yaml'), 'identity:\n  id: brd\n  address: BRD\n');
      writeFileSync(join(dir, '_shared', 'agent.yaml'), 'identity:\n  id: shared\n  address: SHARED\n');
      const read = loadLoopAgentBodies(dir);
      expect(read.get('DSP')).toBe('elan');
      expect(read.get('BRD')).toBe('loop agent');
      expect(read.has('SHARED')).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('the repo roster knows JUDGE-BUTLER and REVIEW-LOOP', () => {
    const read = loadLoopAgentBodies();
    expect(read.has('JUDGE-BUTLER')).toBe(true);
    expect(read.has('REVIEW-LOOP')).toBe(true);
  });
});

describe('ELS-SIDE-WORKER-GROUPS · summary and grace', () => {
  test('one kind and fanout → «8 e4-run capsules (2 running)»; mixed → workers; child → children', () => {
    const e4 = Array.from({ length: 8 }, (_, at) => ({ state: at < 2 ? 'working' : 'idle', kindLabel: 'capsule', fanout: 'e4-run' }));
    expect(workerGroupSummary(e4)).toBe('8 e4-run capsules (2 running)');
    expect(workerGroupSummary([{ state: 'done', kindLabel: 'capsule' }, { state: 'idle', kindLabel: 'mission' }, { state: 'idle', kindLabel: 'pod' }])).toBe('3 workers');
    expect(workerGroupSummary([{ state: 'idle', kindLabel: 'harness child' }])).toBe('1 harness child');
    expect(workerGroupSummary([{ state: 'idle', kindLabel: 'harness child' }, { state: 'idle', kindLabel: 'harness child' }])).toBe('2 harness children');
  });

  test('grace: only done/failed rows past the period leave; the repo policy says 5 minutes; a YAML value overrides', () => {
    expect(finishedPastGrace('done', 1_000, 1_000 + 299_999, 300_000)).toBe(false);
    expect(finishedPastGrace('failed', 1_000, 1_000 + 300_000, 300_000)).toBe(true);
    expect(finishedPastGrace('working', 0, 10_000_000, 300_000)).toBe(false);
    expect(loadSideWorkersPolicy().finishedGraceMs).toBe(300000);
    const dir = mkdtempSync(join(tmpdir(), 'side-workers-policy-'));
    try {
      writeFileSync(join(dir, 'p.yaml'), 'version: 1\nfinished_grace_minutes: 2\n');
      expect(loadSideWorkersPolicy(join(dir, 'p.yaml')).finishedGraceMs).toBe(120000);
      writeFileSync(join(dir, 'bad.yaml'), 'finished_grace_minutes: soon\n');
      expect(loadSideWorkersPolicy(join(dir, 'bad.yaml')).finishedGraceMs).toBe(300000);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('server rows: leased capsules carry kindLabel capsule · group = parent · fanout; a finished row leaves after grace, the registry keeps it', () => {
    const nowRef = { ms: Date.parse('2026-12-03T05:00:00.000Z') };
    let stored = emptyJournal();
    const core = createElsCore({
      load: () => stored, save: (next) => { stored = next; }, now: () => nowRef.ms,
      spawn: (_c, _w, title) => ({ id: `pty-${title}`, isAlive: () => true, write: () => {}, renderScreen: async () => '', onExit: () => {}, kill: () => {}, lastOutputAt: () => nowRef.ms }) as ElsPty,
      mailBadges: () => new Map(),
    });
    core.start();
    const store = new WorkerRegistryStore(':memory:', () => new Date(nowRef.ms));
    const mgr = createCapsuleSpectatorManager({ core, store, now: () => nowRef.ms, sideWorkersPolicy: { finishedGraceMs: 300_000 }, loopAgentBodies: new Map() });
    try {
      core.newPane({ ws: 'OP', cwd: '/tmp', command: ['sh'], title: 'OP', ownerSeat: 'OP', seatIdentity: 'OP' });
      for (const cell of ['A', 'B', 'C']) {
        store.registerWorker({ id: `${cell}@h1`, kind: 'pane-agent', goal: `e4-run:${cell}@h1`, parent: 'JUDGE-BUTLER', fanout: 'e4-run', owner: `cap-${cell}`, eventId: `lease:${cell}@h1` });
      }
      store.setActualState('C@h1', 'done');
      const first = mgr.sidebarRows(nowRef.ms);
      expect(first.map((row) => row.workerId).sort()).toEqual(['A@h1', 'B@h1', 'C@h1']);
      for (const row of first) {
        expect(row.kindLabel).toBe('capsule');
        expect(row.group).toBe('JUDGE-BUTLER');
        expect(row.fanout).toBe('e4-run');
      }
      nowRef.ms += 300_000;
      const later = mgr.sidebarRows(nowRef.ms);
      expect(later.map((row) => row.workerId).sort()).toEqual(['A@h1', 'B@h1']);
      expect(store.getWorker('C@h1')?.actualState).toBe('done');
    } finally { mgr.dispose(); store.close(); }
  });
});

describe('ELS-SIDE-WORKER-GROUPS · side list', () => {
  const capsule = (id: string, group: string, fanout: string, state: string) => ({
    workerId: id, kind: 'pane-agent', kindLabel: 'capsule', title: `${fanout}:${id}`, state, elapsedLabel: '41s',
    wsId: 'w1', workspace: 'OP', group, fanout, headless: true, hasResult: false,
  });
  const listing = JSON.stringify({
    workspaces: [{ id: 'w1', name: 'OP', role: 'coordinator' }],
    tabs: [],
    panes: [
      { pane: 'p1', address: 'w1/t1/p1', workspace: 'OP', title: 'OP', seat: 'OP', activityState: 'working' },
      { pane: 'p2', address: 'w1/t2/p2', workspace: 'OP', title: 'TC', seat: 'TC', activityState: 'idle' },
    ],
    capsules: [
      ...Array.from({ length: 8 }, (_, at) => capsule(`CELL-${at}@h`, 'JUDGE-BUTLER', 'e4-run', at < 2 ? 'working' : 'idle')),
      ...Array.from({ length: 7 }, (_, at) => capsule(`PR${at}@h`, 'REVIEW-LOOP', 'security-review', 'idle')),
    ],
  });

  test('folded: one line per parent after the tabs; tabs keep their rows and count; no «pane-agent» anywhere', () => {
    const rows = parsePaneRows(listing);
    expect(rows.filter(isSideWorkerRow).length).toBe(15);
    const layout = layoutSpaceList(rows, 'p1', 60, 40);
    const lines = layout.lines.map(stripAnsi);
    const judge = lines.findIndex((line) => line.includes('› JUDGE-BUTLER ▸ 8 e4-run capsules (2 running)'));
    const review = lines.findIndex((line) => line.includes('› REVIEW-LOOP ▸ 7 security-review capsules'));
    const tc = lines.findIndex((line) => / TC\b/.test(line) && !line.includes('▸'));
    expect(judge).toBeGreaterThan(-1);
    expect(review).toBeGreaterThan(judge);
    expect(tc).toBeGreaterThan(-1);
    expect(tc).toBeLessThan(judge);
    expect(lines.some((line) => line.includes('All · 2'))).toBe(true);
    expect(lines.some((line) => line.includes('pane-agent'))).toBe(false);
    expect(lines.some((line) => line.includes('CELL-3@h'))).toBe(false);
    expect(layout.groupHeads?.map((head) => head.ws)).toEqual(expect.arrayContaining(['workers:JUDGE-BUTLER', 'workers:REVIEW-LOOP']));
  });

  test('opened group lists its members with the real kind; the other group stays folded', () => {
    const rows = parsePaneRows(listing);
    const lines = layoutSpaceList(rows, 'p1', 60, 60, undefined, 0, [], undefined, 'grouped', undefined, undefined, new Map([['workers:JUDGE-BUTLER', false]])).lines.map(stripAnsi);
    expect(lines.some((line) => line.includes('⌄ JUDGE-BUTLER ▸ 8 e4-run capsules (2 running)'))).toBe(true);
    expect(lines.some((line) => line.includes('CELL-3@h') && line.includes('41s'))).toBe(true);
    expect(lines.some((line) => line.trim() === 'capsule')).toBe(false);
    expect(lines.some((line) => line.includes('PR3@h'))).toBe(false);
  });

  test('a mixed group names «workers» on its line and each member its own kind; a narrow list keeps «(n running)» whole', () => {
    const mixed = JSON.stringify({ workspaces: [{ id: 'w1', name: 'OP', role: 'coordinator' }], tabs: [], panes: [
      { pane: 'p1', address: 'w1/t1/p1', workspace: 'OP', title: 'OP', seat: 'OP', activityState: 'working' }], capsules: [
      { workerId: 'm1', kind: 'pane-agent', kindLabel: 'mission', title: 'ship-docs', state: 'working', wsId: 'w1', workspace: 'OP', group: 'elan:guardian' },
      { workerId: 'h1', kind: 'pane-agent', kindLabel: 'harness child', title: 'fix-lint', state: 'idle', wsId: 'w1', workspace: 'OP', group: 'elan:guardian' },
    ] });
    const rows = parsePaneRows(mixed);
    const open = layoutSpaceList(rows, 'p1', 60, 30, undefined, 0, [], undefined, 'grouped', undefined, undefined, new Map([['workers:elan:guardian', false]])).lines.map(stripAnsi);
    expect(open.some((line) => line.includes('⌄ ELAN:GUARDIAN ▸ 2 workers (1 running)'))).toBe(true);
    expect(open.some((line) => line.trim() === 'mission')).toBe(true);
    expect(open.some((line) => line.trim() === 'harness child')).toBe(true);
    const narrow = layoutSpaceList(parsePaneRows(listing), 'p1', 28, 30).lines.map(stripAnsi);
    expect(narrow.some((line) => line.includes('JUDGE-BUTLER') && line.trimEnd().endsWith('(2 running)'))).toBe(true);
  });

  test('a capsule row without a group (older server, or parent is a pane here) is not a side worker row', () => {
    const rows = parsePaneRows(JSON.stringify({ workspaces: [{ id: 'w1', name: 'OP' }], tabs: [], panes: [], capsules: [{ workerId: 'x1', kind: 'pane-agent', title: 'x', state: 'working', wsId: 'w1', workspace: 'OP' }] }));
    expect(rows.length).toBe(1);
    expect(isSideWorkerRow(rows[0]!)).toBe(false);
  });
});
