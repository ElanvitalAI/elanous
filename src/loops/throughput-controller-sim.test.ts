/**
 * SIM — THROUGHPUT-CONTROLLER (CEO 11-26 23:4x «착지 10 · 초록 10 · 중간 최적화»). Five seeded worlds rebuild the
 * shapes of 11-26 with varied counts, files and ages (seed → mulberry32):
 *   1 hot-file churn   ~15 els PRs on attach-app.ts · server.ts · elements/index.ts bounce on merge conflicts
 *   2 tsc OOM          a receipt whose tsc step exit is 134/137 (no verdict) while lands are short
 *   3 ready drought    land graph live, little in the pipeline, idle hands, few ready cells
 *   4 judge backlog    lands ≈ target, greens 0–1, green-triage (a) holds 5–12 signable cells
 *   5 land dead        launchd python3.9 crash: PRs ready, the graph lands 0, its last tick long ago
 * Expected decisions are literals written from the doc's lever table (not derived from the controller's LEVERS).
 */
import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { _setCliBinSearchForTesting } from '../storage/cli-bin.js';
import { readConflictBacklog, liveThroughputActuators, longestPhaseOf, throughputLedgerPath } from './throughput-controller-live.js';
import { decideThroughput, executeThroughput, renderThroughputBlock, type ThroughputSnapshot } from './throughput-controller.js';
import * as checklist from '../release-loop/checklist.js';
import * as currentVersion from '../ops-dashboard/current-version.js';
import * as greenTriage from '../release-loop/green-triage.js';
import * as desk from '../kit/gate-desk/index.js';
import * as deskLive from '../kit/gate-desk/live.js';
import { landOrder, type LedgerRow, type PrInfo } from '../land-graph/land-graph.js';
import { NOW, ago, base, rng, seedWorld, HOT } from '../../test/fixtures/throughput-controller-sim-fixtures.js';

const liveRoot = mkdtempSync(join(tmpdir(), 'throughput-hold-'));
afterAll(() => rmSync(liveRoot, { recursive: true, force: true }));

test('pregate route retains the full PR head for a future launcher', () => {
  const head = 'a'.repeat(40);
  const snapshot = { ...base(rng(1)), landsLastHour: 0, awaitingPregate: [{ pr: 123, sinceMin: 90 }, { pr: 124, sinceMin: 90 }, { pr: 125, sinceMin: 90 }],
    openPrs: [{ pr: 123, head, author: 'shared-account', files: [], draft: false }] };
  const action = decideThroughput(snapshot).lever.actions.find(a => a.do === 'pregate-route');
  expect(action?.pr).toBe(123);
  expect(action?.head).toBe(head);
});

test('unseated routing persists and deduplicates a queued job across actuator instances', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tp-desk-restart-'));
  const head = 'e'.repeat(40);
  const snapshot = { ...base(rng(1)), landsLastHour: 0,
    awaitingPregate: [123, 124, 125].map(pr => ({ pr, sinceMin: 90 })),
    openPrs: [{ pr: 123, head, author: 'shared-account', files: [], draft: false, body: '', headRefName: 'topic' }] };
  const action = decideThroughput(snapshot).lever.actions.find(a => a.do === 'pregate-route')!;
  const dispatch = spyOn(deskLive, 'liveDispatch').mockReturnValue({ launched: [] } as never);
  try {
    const roots = { stateRoot: root, seatState: join(root, 'seats') };
    expect(await liveThroughputActuators(roots, Date.parse(NOW)).routeUnseated!(action)).toMatchObject({ launched: false });
    expect(await liveThroughputActuators(roots, Date.parse(NOW) + 1000).routeUnseated!(action)).toMatchObject({ launched: false });
    const jobs = deskLive.liveDeskStore(root).list();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: 'pregate-light', by: 'GUARDIAN', status: 'queued', params: { pr: '123', head } });
  } finally { dispatch.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

test('live unseated routing submits the full head and recognises only its own dispatch', async () => {
  const head = 'f'.repeat(40);
  const snapshot = { ...base(rng(1)), landsLastHour: 0,
    awaitingPregate: [123, 124, 125].map(pr => ({ pr, sinceMin: 90 })),
    openPrs: [{ pr: 123, head, author: 'shared-account', files: [], draft: false, body: '', headRefName: 'topic' }] };
  const action = decideThroughput(snapshot).lever.actions.find(a => a.do === 'pregate-route')!;
  const root = mkdtempSync(join(tmpdir(), 'tp-desk-'));
  const kinds = spyOn(deskLive, 'loadJobKinds').mockReturnValue({} as never);
  const store = spyOn(desk, 'fileDeskStore').mockReturnValue({} as never);
  const submit = spyOn(desk, 'submit').mockReturnValue({ ok: true, job: { key: 'our-job', status: 'queued', attempt: 0 } } as never);
  const dispatch = spyOn(deskLive, 'liveDispatch').mockReturnValue({ launched: [{ key: 'other-job', host: 'remote' }] } as never);
  try {
    const actuator = liveThroughputActuators({ stateRoot: root, seatState: join(root, 'seats') }, Date.parse(NOW));
    const pending = await actuator.routeUnseated!(action);
    expect(pending).toMatchObject({ launched: false });
    expect(submit.mock.calls[0]?.[2]).toMatchObject({ kind: 'pregate-light', by: 'GUARDIAN', params: { pr: '123', head } });
    dispatch.mockReturnValue({ launched: [{ key: 'our-job', host: 'remote' }] } as never);
    const launched = await actuator.routeUnseated!(action);
    expect(launched).toMatchObject({ launched: true, evidence: expect.stringContaining('our-job on remote') });
    submit.mockReturnValue({ job: { key: 'our-job', status: 'done', attempt: 1, result: { rc: 1 } } } as never);
    await expect(actuator.routeUnseated!(action)).rejects.toThrow('done: rc 1');
  } finally {
    kinds.mockRestore(); store.mockRestore(); submit.mockRestore(); dispatch.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('unseated pregate routing retries despite an earlier card and reports desk errors', async () => {
  const head = 'b'.repeat(40);
  const snapshot = { ...base(rng(1)), landsLastHour: 0,
    awaitingPregate: [123, 124, 125].map(pr => ({ pr, sinceMin: 90 })),
    openPrs: [{ pr: 123, head, author: 'shared-account', files: [], draft: false, body: 'details', headRefName: 'topic' }] };
  const verdict = decideThroughput(snapshot);
  const action = verdict.lever.actions.find(a => a.do === 'pregate-route')!;
  expect(action.writerBody).toBe('details');
  expect(action.writerBranch).toBe('topic');
  const records: Record<string, unknown>[] = [];
  let calls = 0;
  const actuators = {
    sentKeys: () => new Set([action.key]),
    card: () => { throw new Error('unexpected mail'); },
    record: (row: Record<string, unknown>) => { records.push(row); },
    routeUnseated: () => { calls++; return { launched: false, evidence: 'GUARDIAN gate-desk job queued' }; },
  };
  const result = await executeThroughput(verdict, actuators, 'live');
  expect(calls).toBe(1);
  expect(result.find(r => r.key === action.key)).toMatchObject({ status: 'would', evidence: 'GUARDIAN gate-desk job queued' });
  expect(records.some(r => String(r.desk).includes('queued'))).toBe(true);
  const recipients: string[] = [];
  const seated = await executeThroughput(verdict, { ...actuators, sentKeys: () => new Set<string>(), card: (to: string) => { recipients.push(to); return 'mail-1'; }, routeUnseated: () => ({ seat: 'HAND-T1' }) }, 'live');
  expect(recipients).toContain('HAND-T1');
  expect(recipients).not.toContain('shared-account');
  expect(seated.find(r => r.key === action.key)?.evidence).toContain('HAND-T1');
  const launched = await executeThroughput(verdict, { ...actuators, routeUnseated: () => ({ launched: true, evidence: 'GUARDIAN gate-desk launched job on host; receipt pending' }) }, 'live');
  expect(launched.find(r => r.key === action.key)).toMatchObject({ status: 'did', evidence: 'GUARDIAN gate-desk launched job on host; receipt pending' });
  const failed = await executeThroughput(verdict, { ...actuators, routeUnseated: () => { throw new Error('desk unavailable'); } }, 'live');
  expect(failed.find(r => r.key === action.key)).toMatchObject({ status: 'failed', evidence: 'desk unavailable' });
});

describe('throughput controller — HOLD-aware live snapshot', () => {
  const originalPath = process.env.PATH;
  afterEach(() => {
    _setCliBinSearchForTesting(null);
    if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
  });
  const now = new Date('2026-11-27T00:00:00.000Z');
  const candidates = [
    { id: 'CELL-A', mergedPrs: [40301] }, { id: 'CELL-B', mergedPrs: [40302] },
    { id: 'CELL-C', mergedPrs: [40303] }, { id: 'CELL-D', mergedPrs: [40304] },
  ];
  const mockSnapshotInputs = () => {
    // Both direct PATH lookup and the CLI resolver must use the same isolated fake.
    const bin = join(liveRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    const fakeGh = join(bin, 'gh');
    writeFileSync(fakeGh, '#!/bin/sh\nprintf "[]\\n"\n');
    chmodSync(fakeGh, 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ''}`;
    _setCliBinSearchForTesting(name => name === 'gh' ? [fakeGh] : []);
    const checklistSpy = spyOn(checklist, 'listChecklist').mockReturnValue({ items: [] } as unknown as ReturnType<typeof checklist.listChecklist>);
    const versionSpy = spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({ version: '0.3.38', source: 'board', theme: null, rosterCount: null, schedule: null, published: false });
    const triageSpy = spyOn(greenTriage, 'triageGreen').mockReturnValue({ rows: { judge: candidates } } as ReturnType<typeof greenTriage.triageGreen>);
    return () => { checklistSpy.mockRestore(); versionSpy.mockRestore(); triageSpy.mockRestore(); _setCliBinSearchForTesting(null); };
  };

  test('throughput follows changes to the isolated current board', async () => {
    const { throughputChecklistVersion } = await import('./throughput-controller-live.js');
    const root = join(liveRoot, 'board-version');
    const release = join(root, 'release');
    mkdirSync(release, { recursive: true });
    const setBoard = (current: string) => writeFileSync(join(release, 'current-board.json'), JSON.stringify({ current, previous: null, flippedAt: '2026-01-01T00:00:00Z', by: 'test', cause: 'test', seq: 1 }));
    setBoard('0.3.38');
    expect(await throughputChecklistVersion(root, root)).toBe('0.3.38');
    setBoard('0.3.39');
    expect(await throughputChecklistVersion(root, root)).toBe('0.3.39');
  });

  test('THROUGHPUT-VETO-AWARE: liveThroughputSnapshot excludes actively held names and preserves uncovered candidates', async () => {
    const restoreSnapshotInputs = mockSnapshotInputs();
    const stateRoot = join(liveRoot, 'active');
    const eventsPath = join(stateRoot, 'hold-ledger', 'events.jsonl');
    mkdirSync(join(stateRoot, 'hold-ledger'), { recursive: true });
    const add = (id: string, cell: string, expiresAt: string) => ({ at: now.toISOString(), by: 'TC', op: 'add', id, owner: 'TC', cells: [cell], reason: 'test', unlock: 'done', expiresAt });
    writeFileSync(eventsPath, [
      add('active-a', 'CELL-A', '2026-11-27T01:00:00.000Z'),
      add('wildcard', '*', '2026-11-27T01:00:00.000Z'),
      add('expired-c', 'CELL-C', '2026-11-26T23:00:00.000Z'),
      add('lifted-d', 'CELL-D', '2026-11-27T01:00:00.000Z'),
      { at: now.toISOString(), by: 'TC', op: 'lift', id: 'lifted-d', reason: 'resolved' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    try {
      const { liveThroughputSnapshot } = await import('./throughput-controller-live.js');
      const snapshot = await liveThroughputSnapshot({ stateRoot, seatState: join(stateRoot, 'seat-state') }, now);
      expect(snapshot.judgeReady).toEqual([
        { cell: 'CELL-B', prs: [40302] }, { cell: 'CELL-C', prs: [40303] }, { cell: 'CELL-D', prs: [40304] },
      ]);
    } finally { restoreSnapshotInputs(); }
  }, 30_000);

  test('THROUGHPUT-VETO-AWARE: a HOLD ledger read failure preserves candidates and marks holds unmeasured', async () => {
    const restoreSnapshotInputs = mockSnapshotInputs();
    const stateRoot = join(liveRoot, 'unreadable');
    mkdirSync(join(stateRoot, 'hold-ledger', 'events.jsonl'), { recursive: true });
    try {
      const { liveThroughputSnapshot } = await import('./throughput-controller-live.js');
      const snapshot = await liveThroughputSnapshot({ stateRoot, seatState: join(stateRoot, 'seat-state') }, now);
      expect(snapshot.judgeReady).toEqual(candidates.map(row => ({ cell: row.id, prs: row.mergedPrs })));
      expect(snapshot.unmeasured).toContain('holds');
      expect(snapshot.unmeasured).toContain('land.graph.slots');
    } finally { restoreSnapshotInputs(); }
  }, 30_000);

  test('a missing HOLD ledger is a measured empty ledger', async () => {
    const restoreSnapshotInputs = mockSnapshotInputs();
    const stateRoot = join(liveRoot, 'missing');
    try {
      const { liveThroughputSnapshot } = await import('./throughput-controller-live.js');
      const snapshot = await liveThroughputSnapshot({ stateRoot, seatState: join(stateRoot, 'seat-state') }, now);
      expect(snapshot.judgeReady).toEqual(candidates.map(row => ({ cell: row.id, prs: row.mergedPrs })));
      expect(snapshot.unmeasured).not.toContain('holds');
    } finally { restoreSnapshotInputs(); }
  }, 30_000);
});

describe('throughput controller — seeded 11-26 worlds', () => {
  test('a calm world on target pulls no lever', () => {
    const v = decideThroughput(base(rng(1)));
    expect(v.binding.kind).toBe('on-target');
    expect(v.lever.actions).toEqual([]);
  });

  test('hot lane routes a shared GitHub author to COS for an OP branch', async () => { // Historical name; policy #52567 now routes to RUN-DOCTOR.
    const world = seedWorld(1);
    const prs = world.openPrs!.map((p, i) => i === 0 ? { ...p, author: 'joosung80', headRefName: 'OP/foo' } : p);
    const verdict = decideThroughput({ ...world, openPrs: prs });
    expect(verdict.binding.kind).toBe('hot-file-churn');
    const action = verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${prs[0]!.pr}:`))!;
    expect(action.to).toEqual(['RUN-DOCTOR']);
    const posted: string[] = [];
    await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions: [action] } },
      { card: to => { posted.push(to); return '1'; }, sentKeys: () => new Set(), record: () => {} }, 'live');
    expect(posted).toEqual(['RUN-DOCTOR']);
  });

  test('hot lane routes a shared GitHub author to the repair owner for an OP branch', async () => {
    const world = seedWorld(1);
    const prs = world.openPrs!.map((p, i) => i === 0 ? { ...p, author: 'joosung80', headRefName: 'OP/foo' } : p);
    const verdict = decideThroughput({ ...world, openPrs: prs });
    expect(verdict.binding.kind).toBe('hot-file-churn');
    const action = verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${prs[0]!.pr}:`))!;
    expect(action.to).toEqual(['RUN-DOCTOR']);
    const posted: string[] = [];
    await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions: [action] } },
      { card: to => { posted.push(to); return '1'; }, sentKeys: () => new Set(), record: () => {} }, 'live');
    expect(posted).toEqual(['RUN-DOCTOR']);
  });

  test('hot lane routes unknown GitHub authors to OP and honors an explicit writer seat', () => {
    const world = seedWorld(1);
    const prs = world.openPrs!.map((p, i) => i === 0 ? { ...p, author: 'joosung80', headRefName: 'unknown/foo' } :
      i === 1 ? { ...p, author: 'joosung80', headRefName: 'OP/foo', body: '작성: HAND-27' } : p);
    const verdict = decideThroughput({ ...world, openPrs: prs });
    expect(verdict.binding.kind).toBe('hot-file-churn');
    // TC #342340: the old GitHub-author fallback conflicts with the seat-only recipient contract.
    expect(verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${prs[0]!.pr}:`))!.to).toEqual(['OP']);
    expect(verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${prs[1]!.pr}:`))!.to).toEqual(['HAND-27']);
  });

  test('seed 1 hot-file churn → hot lane lever: merge-main request to every open non-draft PR in the lane, deduped by head', async () => {
    const v = decideThroughput(seedWorld(1));
    expect(v.chain).toBe('land');
    expect(v.binding.kind).toBe('hot-file-churn');
    expect(v.lever.id).toBe('L-HOT-LANE');
    expect(v.hotFiles.map(h => h.file)).toContain('src/els/attach-app.ts');
    expect(v.lever.actions.length).toBeGreaterThan(0);
    expect(v.lever.actions.length).toBeLessThanOrEqual(8);
    for (const a of v.lever.actions) { expect(a.do).toBe('merge-main-request'); expect(a.body).toContain('Merge origin/main'); }
    const posted: string[] = [];
    const sent = new Set([v.lever.actions[0]!.key]);
    const did = await executeThroughput(v, { card: (to) => { posted.push(to); return String(posted.length); }, sentKeys: () => sent, record: () => {} }, 'live');
    expect(did[0]!.status).toBe('skip');
    expect(did.filter(d => d.status === 'did').length).toBe(v.lever.actions.length - 1);
  });

  test('conflict backlog wins over ready drought at 20 blocked PR heads with zero ready PRs', () => {
    const w = base(rng(20));
    const blocked: ThroughputSnapshot = { ...w, landsLastHour: 0, graphLandsLastHour: 0, greensLastHour: 0, readyCells: 0,
      land: { ...w.land!, readyToLand: 0, conflictBacklog: 20 }, churn: [] };
    const v = decideThroughput(blocked);
    expect(v.binding.kind).toBe('conflict-backlog');
    expect(v.lever.id).toBe('L-REPAIR');
    expect(v.lever.owner).toBe('TC');
    const pulse = renderThroughputBlock(v);
    expect(pulse.split('\n').slice(1, 3).join(' ')).toContain('conflict-backlog');
    expect(pulse).toContain('L-REPAIR (TC)');

    expect(decideThroughput({ ...blocked, land: { ...blocked.land!, conflictBacklog: 19 } }).binding.kind).toBe('ready-drought');
    expect(decideThroughput({ ...blocked, land: { ...blocked.land!, readyToLand: 1 } }).binding.kind).not.toBe('conflict-backlog');
  });

  test('seed 2 tsc OOM → the receipt gets a re-run card on another host even when tsc-blind is not the binding constraint', async () => {
    const v = decideThroughput(seedWorld(2));
    expect(v.active.map(a => a.kind)).toContain('pregate-blind');
    expect(v.safety).toHaveLength(1);
    expect(v.safety[0]!.body).toContain('--host msb1');
    expect(v.safety[0]!.to).toEqual(['TC-H-CC-2', 'OP']);
    const did = await executeThroughput(v, null, 'manual');
    expect(did.map(d => d.status)).toEqual(['would']);
  });

  test('seed 3 ready drought → supply lever for OP (pipeline < target, idle hands, few ready cells)', () => {
    const v = decideThroughput(seedWorld(3));
    expect(v.binding.kind).toBe('ready-drought');
    expect(v.lever.actor).toBe('op');
    expect(v.lever.id).toBe('L-SUPPLY');
    expect(v.lever.owner).toBe('BRD');   // 대표 11-30 — the ready supply is the 판·피처 서브 조율자's lever (was BOARD)
  });

  test('THROUGHPUT-READY-DROUGHT-COUNTS-CONFLICT-BACKLOG: 20 conflicts and no ready PRs bind on repair', () => {
    const w = seedWorld(3);
    const verdict = decideThroughput({
      ...w, readyCells: 0, awaitingPregate: [],
      land: { ...w.land!, readyToLand: 0, conflictBacklog: 20 },
    });
    expect(renderThroughputBlock(verdict).split('\n')[1]).toContain('conflict-backlog → L-REPAIR (TC)');
  });

  test('seed 4 judge backlog → green chain first: one JUD batch card listing the signable cells', () => {
    const v = decideThroughput(seedWorld(4));
    expect(v.chain).toBe('green');
    expect(v.binding.kind).toBe('green-judge');
    expect(v.lever.actions).toHaveLength(1);
    expect(v.lever.actions[0]!.to).toEqual(['JUDGE-BUTLER']);
    expect(v.lever.actions[0]!.body).toContain('CELL-1(#40270)');
    expect(v.lever.actions[0]!.kind).toBeUndefined(); // judges unmeasured → the info batch (rides the digest)
  });

  test('IDLE-WITH-WORK-WAKE-ELS: judge backlog ⊕ judges idle → the green batch is a request (opens a turn) under its own key; busy judges keep info', async () => {
    const w = seedWorld(4);
    const idle = decideThroughput({ ...w, judgesIdle: ['JUDGE-A', 'JUDGE-B'] });
    const info = decideThroughput({ ...w, judgesIdle: [] });
    expect(idle.lever.actions[0]!.kind).toBe('request');
    expect(info.lever.actions[0]!.kind).toBeUndefined();
    expect(idle.lever.actions[0]!.key).toBe(`${info.lever.actions[0]!.key}:request`);
    const kinds: Array<string | undefined> = [];
    const did = await executeThroughput({ ...idle, throughputCards: 8 }, { card: (_to, _body, kind) => { kinds.push(kind); return String(kinds.length); },
      sentKeys: () => new Set([info.lever.actions[0]!.key]), record: () => {} }, 'live');
    expect(kinds).toEqual(['request']); // the same batch already sent as info is asked once as a request
    expect(did.find(d => d.key.endsWith(':request'))!.evidence).toContain('[request]');
  });

  test('seed 5 land dead → land tick lever, ahead of the slot ceiling', () => {
    const v = decideThroughput(seedWorld(5));
    expect(v.binding.kind).toBe('land-dead');
    expect(v.lever.commands[0]).toBe('eln land graph tick --json');
    expect(v.active.map(a => a.kind)).not.toContain('land-slots'); // tick capacity is unmeasured
  });

  test('LAND-TICK-CEILING: the board shows ceiling · tick spacing · longest phase', () => {
    const b = base(rng(9));
    const w: ThroughputSnapshot = { ...b, land: { readyToLand: 12, slots: 6, mode: 'live', lastTickAgeMin: 1, avgTickMin: 10, longestPhase: { name: 'land', min: 6.5 } } };
    expect(renderThroughputBlock(decideThroughput(w))).toContain('착지 천장 36/h · 틱 간격 10분 · 가장 긴 단계 land 6.5분');
    expect(longestPhaseOf({ longest: 'land', decideMs: 40_000, landMs: 390_000, finisherMs: 1, postMs: 1 })).toEqual({ name: 'land', min: 6.5 });
    expect(longestPhaseOf(undefined)).toBe(null);
  });
  test('an unmeasured probe is «?», never a reason to act', () => {
    const w = { ...base(rng(9)), landsLastHour: null, greensLastHour: null, churn: null, receipts: null };
    const v = decideThroughput(w);
    expect(v.binding.kind).toBe('on-target');
    expect(v.unmeasured).toEqual(expect.arrayContaining(['churn', 'receipts']));
    expect(renderThroughputBlock(v)).toContain('착지 ?/10');
  });
});

describe('THROUGHPUT-LEVER-MEMORY', () => {
  const root = mkdtempSync(join(tmpdir(), 'tp-ledger-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  test('six-hour sentKeys excludes a seven-hour-old send', () => {
    const stateRoot = join(root, 'first-send');
    const ledger = throughputLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'loops'), { recursive: true });
    const key = 'merge-main:40280:head00000000';
    const early = new Date(Date.parse(NOW) - 7 * 60 * 60_000).toISOString();
    const late = new Date(Date.parse(NOW) - 30 * 60_000).toISOString();
    appendFileSync(ledger, [
      { at: late, key: 'merge-main:40283:head33333333', mail: ['later'] },
      { at: late, key: 'pregate-route:40281:head11111111', mail: ['other'] },
      { at: late, key: 'merge-main:40282:head22222222', outcome: 'no-effect-skip' },
      { at: early, key, mail: ['first'] },
    ].map(row => JSON.stringify(row)).join('\n') + '\n');
    expect(liveThroughputActuators({ stateRoot, seatState: join(root, 'first-send-seat') }, Date.parse(NOW)).sentKeys()).not.toContain(key);
  });

  test('a stale ledger key skips sending and records no-effect-skip', async () => {
    const stateRoot = join(root, 'state');
    const ledger = throughputLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'loops'), { recursive: true });
    const verdict = decideThroughput(seedWorld(1));
    const oldAction = verdict.lever.actions[0]!;
    const staleAt = new Date(Date.parse(NOW) - 7 * 60 * 60_000).toISOString();
    appendFileSync(ledger, `${JSON.stringify({ at: staleAt, key: oldAction.key, do: oldAction.do, to: oldAction.to, mail: ['old-mail'] })}\n`);
    appendFileSync(ledger, JSON.stringify({ at: staleAt, key: 'merge-main:40299:skip-only', outcome: 'no-effect-skip' }) + String.fromCharCode(10));
    const live = liveThroughputActuators({ stateRoot, seatState: join(root, 'seat') }, Date.parse(NOW));
    const posted: string[] = [];
    const staleVerdict = { ...verdict, safety: [], lever: { ...verdict.lever, actions: [oldAction] } };
    const did = await executeThroughput(staleVerdict, { ...live, card: async () => { posted.push(oldAction.key); return 'unexpected-mail'; } }, 'live');
    expect(posted).toEqual([]);
    expect(did).toEqual([{ key: oldAction.key, status: 'skip', evidence: 'no effect after 6 h' }]);
    const rows = readFileSync(ledger, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line) as { key: string; outcome?: string });
    expect(rows.filter(row => row.key === oldAction.key && row.outcome === 'no-effect-skip')).toEqual([{ key: oldAction.key, outcome: 'no-effect-skip' }]);
    expect(live.sentKeys()).not.toContain(oldAction.key);
    expect(live.staleKeys?.()).toContain(oldAction.key);
    expect(live.staleKeys?.()).not.toContain('merge-main:40299:skip-only');
  });

  test('a changed PR head receives a new merge-main card immediately', async () => {
    const original = seedWorld(1);
    const originalAction = decideThroughput(original).lever.actions.find(action => action.key.startsWith('merge-main:40280:'))!;
    const stateRoot = join(root, 'changed-head');
    const ledger = throughputLedgerPath(stateRoot);
    mkdirSync(join(stateRoot, 'loops'), { recursive: true });
    const previousSend = { at: ago(30), key: originalAction.key, do: originalAction.do, to: originalAction.to, mail: ['previous-head-mail'] };
    appendFileSync(ledger, `${JSON.stringify(previousSend)}\n`);
    const changedSnapshot = { ...original, openPrs: original.openPrs!.map((pr, index) => index === 0 ? { ...pr, head: 'f'.repeat(40) } : pr) };
    const changedVerdict = decideThroughput(changedSnapshot);
    const changedAction = changedVerdict.lever.actions.find(action => action.key.startsWith('merge-main:40280:'))!;
    const changedOnlyVerdict = { ...changedVerdict, safety: [], lever: { ...changedVerdict.lever, actions: [changedAction] } };
    const live = liveThroughputActuators({ stateRoot, seatState: join(root, 'changed-head-seat') }, Date.parse(NOW));
    const posted: string[] = [];
    const changedDid = await executeThroughput(changedOnlyVerdict, { ...live, card: async () => { posted.push(changedAction.key); return 'changed-head-mail'; } }, 'live');
    const rows = readFileSync(ledger, 'utf8').trim().split(String.fromCharCode(10)).map(line => JSON.parse(line) as { key: string; mail?: string[] });
    expect(originalAction.key).not.toBe(changedAction.key);
    expect(changedAction.key).toContain('f'.repeat(12));
    expect(changedDid).toHaveLength(1);
    expect(changedDid[0]).toMatchObject({ key: changedAction.key, status: 'did' });
    expect(posted).toEqual([changedAction.key]);
    expect(rows).toContainEqual(previousSend);
    expect(rows).toContainEqual(expect.objectContaining({ key: changedAction.key, mail: ['changed-head-mail'] }));
  });
});

describe('land order — churn victims first', () => {
  const pr = (n: number, head: string, files: string[]): PrInfo => ({ number: n, head, base: 'main', draft: false, state: 'OPEN', title: `t${n}`, author: 'a', files });
  const row = (prN: number, head: string, at: string, cls: LedgerRow['cls']): LedgerRow => ({ at, pr: prN, head, mode: 'live', event: 'refused', cls });
  test('a PR refused for churn on an older head lands before lane-mates; one refused on its current head does not jump', () => {
    const prs = [pr(40281, 'h1', ['src/els/attach-app.ts']), pr(40285, 'new5', ['src/els/attach-app.ts']), pr(40290, 'h9', ['src/x.ts'])];
    const rows = [row(40285, 'old5', ago(30), 'stale-base-revert'), row(40285, 'old4', ago(60), 'merge-conflict'), row(40290, 'h9', ago(10), 'merge-conflict')];
    expect(landOrder(prs, rows, Date.parse(NOW)).map(p => p.number)).toEqual([40285, 40281, 40290]);
  });
  test('refusals older than 2 h and other classes do not reorder (input order kept · never the PR number)', () => {
    const prs = [pr(2, 'b', ['f']), pr(1, 'a', ['f'])];
    expect(landOrder(prs, [row(2, 'old', ago(200), 'stale-base-revert'), row(2, 'old', ago(10), 'tsc')], Date.parse(NOW)).map(p => p.number)).toEqual([2, 1]);
  });
});

test('current-head conflict backlog takes priority over ready drought', () => {
  const root = mkdtempSync(join(tmpdir(), 'tp-conflicts-'));
  try {
    const dir = join(root, 'land-graph'); mkdirSync(dir, { recursive: true });
    const heads = new Map(Array.from({ length: 21 }, (_, i) => [i + 1, `head-${i}`]));
    const rows = [...heads].map(([pr, head]) => ({ pr, head, event: 'decision', action: 'skip', cls: 'merge-conflict' }));
    rows.push({ pr: 21, head: 'head-20', event: 'decision', action: 'wait', cls: 'no-receipt' });
    rows.push({ pr: 99, head: 'old', event: 'decision', action: 'skip', cls: 'merge-conflict' });
    writeFileSync(join(dir, 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
    const count = readConflictBacklog(root, heads);
    expect(count).toBe(20);
    const w = base(rng(42));
    const v = decideThroughput({ ...w, landsLastHour: 0, greensLastHour: 0, readyCells: 0, land: { ...w.land!, readyToLand: 0, conflictBacklog: count } });
    expect(v.binding.kind).toBe('conflict-backlog');
    expect(v.lever.id).toBe('L-REPAIR');
    expect(v.lever.owner).toBe('TC');
    expect(renderThroughputBlock(v)).toContain('conflict-backlog');
    writeFileSync(join(dir, 'ledger.jsonl'), '{broken');
    expect(readConflictBacklog(root, heads)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// PULSE-PREGATE-WAIT-RED-RECEIPT-2 (12-08): after the fix, a waiting PR whose current head has a measured RED
// receipt (tsc exit 1) is excluded from the pregate-wait waiting list — a RED head is a repair
// (pregate-red → fix the failing tests), not «awaiting a receipt». Sub-cell 1's reproduction snapshot
// (main 2b6a1eb737a, PR #44394) is replayed against the fixed decideThroughput.
test('PULSE-PREGATE-WAIT-RED-RECEIPT-2: a same-head RED row is a repair, not pregate-wait (after the fix)', () => {
  const r = rng(9);
  const redHead = 'f'.repeat(40);
  const snapshot = { ...base(r), landsLastHour: 0,
    awaitingPregate: [123, 124, 125].map(pr => ({ pr, sinceMin: 90 })),
    openPrs: [{ pr: 123, head: redHead, author: 'shared-account', files: [], draft: false }],
    receipts: [{ pr: 123, head: redHead, host: 'msb1', at: ago(10), tscExit: 1 }] } as unknown as ThroughputSnapshot;
  const verdict = decideThroughput(snapshot);
  // After the fix: #123 (same-head RED) is filtered out of the waiting list and tracked as repair, so only 2 remain
  // (< PREGATE_WAIT_N) and the binding is no longer pregate-wait.
  expect(verdict.binding.kind).not.toBe('pregate-wait');
  expect(verdict.measured.redRepairPrs).toEqual([123]);
  expect(renderThroughputBlock(verdict)).toContain('수리 분류 (current-head RED): #123');
  // Control: without a RED receipt on the head the same waiting list still binds pregate-wait.
  const control = { ...snapshot, receipts: [{ pr: 123, head: '0'.repeat(40), host: 'msb1', at: ago(10), tscExit: 1 }] } as unknown as ThroughputSnapshot;
  const controlVerdict = decideThroughput(control);
  expect(controlVerdict.binding.kind).toBe('pregate-wait');
  expect(controlVerdict.measured.redRepairPrs).toBeUndefined();
});

test('PULSE-PREGATE-WAIT-RED-RECEIPT-2: tsc exit 2 and PREGATE-RED measured failure route to repair while blind exits stay pregate-blind and newer green clears red', () => {
  const r = rng(10);
  const headA = 'a'.repeat(40);
  const headB = 'b'.repeat(40);
  const headC = 'c'.repeat(40);
  const headD = 'd'.repeat(40);
  const headE = 'e'.repeat(40);
  const snapshot: ThroughputSnapshot = {
    ...base(r),
    landsLastHour: 0,
    awaitingPregate: [
      { pr: 201, sinceMin: 90 },
      { pr: 202, sinceMin: 90 },
      { pr: 203, sinceMin: 90 },
      { pr: 204, sinceMin: 90 },
      { pr: 205, sinceMin: 90 },
    ],
    openPrs: [
      { pr: 201, head: headA, author: 'HAND-01', files: [], draft: false },
      { pr: 202, head: headB, author: 'HAND-02', files: [], draft: false },
      { pr: 203, head: headC, author: 'HAND-03', files: [], draft: false },
      { pr: 204, head: headD, author: 'HAND-04', files: [], draft: false },
      { pr: 205, head: headE, author: 'HAND-05', files: [], draft: false },
    ],
    receipts: [
      { pr: 201, head: headA, host: 'msb1', at: ago(10), tscExit: 2 },
      { pr: 202, head: headB, host: 'msb1', at: ago(10), tscExit: 0, red: true },
      { pr: 203, head: headC, host: 'msb1', at: ago(10), tscExit: 137 },
      { pr: 204, head: headD, host: 'msb1', at: ago(25), tscExit: 1, red: true },
      { pr: 204, head: headD, host: 'minim5', at: ago(5), tscExit: 0 },
    ],
  };
  const v = decideThroughput(snapshot);
  // 201 (tscExit=2) & 202 (PREGATE-RED tscExit=0) are classified as repair;
  // 203 (blind 137) is NOT dropped as repair (fires pregate-blind safety re-run and stays ahead in LAND_ORDER);
  // 204's newer GREEN supersedes the older RED.
  expect(v.measured.redRepairPrs).toEqual([201, 202]);
  expect(v.binding.kind).toBe('pregate-blind');
  expect(v.safety.map(a => a.pr ?? Number(a.key.split(':')[1]))).toContain(203);

  // Without the blind receipt, [203, 204, 205] bind pregate-wait while 201 & 202 still stay in redRepairPrs and out of routes.
  const cleanWait = decideThroughput({
    ...snapshot,
    receipts: snapshot.receipts!.filter(rec => rec.pr !== 203),
  });
  expect(cleanWait.measured.redRepairPrs).toEqual([201, 202]);
  expect(cleanWait.binding.kind).toBe('pregate-wait');
  const routePrs = cleanWait.lever.actions.filter(a => a.do === 'pregate-route').map(a => a.pr).sort((a, b) => (a ?? 0) - (b ?? 0));
  expect(routePrs).toEqual([203, 204, 205]);
});
