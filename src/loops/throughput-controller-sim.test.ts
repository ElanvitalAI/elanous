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
import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { judgeVerdictLedgerPath, readConflictBacklog, liveThroughputActuators, longestPhaseOf, probeCellLinkBoardScope, readCellLinkSweepRowsStrict, readJudgeVerdictLedger, throughputLedgerPath } from './throughput-controller-live.js';
import { classifyCellLinkBoardScope, decideThroughput, evaluateJudgeCandidateVerdicts, executeThroughput, renderThroughputBlock, type ThroughputSnapshot, type TpOpenPr, type TpRefusal } from './throughput-controller.js';
import * as checklist from '../release-loop/checklist.js';
import * as currentVersion from '../ops-dashboard/current-version.js';
import * as versionResolver from './op-next-action-live.js';
import * as greenTriage from '../release-loop/green-triage.js';
import * as desk from '../kit/gate-desk/index.js';
import * as deskLive from '../kit/gate-desk/live.js';
import { landOrder, type LedgerRow, type PrInfo } from '../land-graph/land-graph.js';

const liveRoot = mkdtempSync(join(tmpdir(), 'throughput-hold-'));
afterAll(() => rmSync(liveRoot, { recursive: true, force: true }));

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const NOW = '2026-11-26T14:30:00.000Z';
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
const HOT = ['src/els/attach-app.ts', 'src/els/server.ts', 'src/els/elements/index.ts'];

/** A calm world on target — each seed bends one part of it. */
function base(r: () => number): ThroughputSnapshot {
  return {
    now: NOW, version: '0.3.38', throughputCards: 100, targets: { landsPerH: 10, greensPerH: 10 },
    landsLastHour: int(r, 10, 13), graphLandsLastHour: int(r, 6, 9), greensLastHour: int(r, 10, 12), judgeReady: [], landsWithoutCell: int(r, 0, 3),
    land: { readyToLand: int(r, 0, 1), slots: 2, mode: 'live', lastTickAgeMin: int(r, 1, 8), avgTickMin: 6 },
    churn: [], openPrs: [], awaitingPregate: [], receipts: [{ pr: 40300, head: 'a'.repeat(40), host: 'minim5', at: ago(20), tscExit: 0 }],
    pregateHosts: ['msb1', 'minim5', 'mbp'], hands: { free: [], holdingIdle: [], working: 12 }, frozen: [], readyCells: 30,
  };
}

function seedWorld(seed: number): ThroughputSnapshot {
  const r = rng(seed * 7919);
  const w = base(r);
  switch (seed) {
    case 1: {
      const n = int(r, 6, 15);
      const prs: TpOpenPr[] = Array.from({ length: n }, (_, i) => ({ pr: 40280 + i, head: `${i}`.padEnd(40, 'c'), author: `TC-H-CX-${(i % 4) + 1}`, draft: false,
        files: [HOT[i % HOT.length]!, ...(r() < 0.5 ? [HOT[(i + 1) % HOT.length]!] : []), `src/els/elements/piece-${i}.ts`] }));
      const churn: TpRefusal[] = prs.flatMap((p, i) => Array.from({ length: i === 0 ? int(r, 2, 5) : int(r, 0, 1) }, () => ({ pr: p.pr, cls: r() < 0.6 ? 'stale-base-revert' : 'merge-conflict', at: ago(int(r, 5, 110)), files: p.files })));
      return { ...w, landsLastHour: int(r, 3, 7), graphLandsLastHour: int(r, 1, 4), churn, openPrs: prs, land: { ...w.land!, readyToLand: int(r, 1, 3) } };
    }
    case 2: {
      const pr = int(r, 40300, 40320);
      return { ...w, landsLastHour: int(r, 2, 6), receipts: [...w.receipts!, { pr, head: 'd'.repeat(40), host: 'minim5', at: ago(int(r, 5, 60)), tscExit: r() < 0.5 ? 134 : 137, author: 'TC-H-CC-2' }] };
    }
    case 3:
      return { ...w, landsLastHour: int(r, 1, 4), graphLandsLastHour: int(r, 1, 3), land: { ...w.land!, readyToLand: int(r, 0, 2) }, awaitingPregate: [{ pr: 40310, sinceMin: 4 }],
        hands: { free: Array.from({ length: int(r, 6, 18) }, (_, i) => `TC-H-POOL-${i + 1}`), holdingIdle: [], working: int(r, 0, 3) }, readyCells: int(r, 0, 3) };
    case 4: {
      const k = int(r, 5, 12);
      return { ...w, greensLastHour: int(r, 0, 1), judgeReady: Array.from({ length: k }, (_, i) => ({ cell: `CELL-${i + 1}`, prs: [40270 + i] })) };
    }
    case 5:
      return { ...w, landsLastHour: int(r, 0, 2), graphLandsLastHour: 0, land: { readyToLand: int(r, 3, 30), slots: 1, mode: 'live', lastTickAgeMin: int(r, 45, 400), avgTickMin: null } };
    default: return w;
  }
}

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
  const now = new Date('2026-11-27T00:00:00.000Z');
  const candidates = [
    { id: 'CELL-A', mergedPrs: [40301] }, { id: 'CELL-B', mergedPrs: [40302] },
    { id: 'CELL-C', mergedPrs: [40303] }, { id: 'CELL-D', mergedPrs: [40304] },
  ];
  const mockSnapshotInputs = () => {
    const checklistSpy = spyOn(checklist, 'listChecklist').mockReturnValue({ items: [] } as unknown as ReturnType<typeof checklist.listChecklist>);
    const versionSpy = spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({ version: '0.3.38', source: 'board', theme: null, rosterCount: null, schedule: null, published: false });
    const triageSpy = spyOn(greenTriage, 'triageGreen').mockReturnValue({ rows: { judge: candidates } } as ReturnType<typeof greenTriage.triageGreen>);
    return () => { checklistSpy.mockRestore(); versionSpy.mockRestore(); triageSpy.mockRestore(); };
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

  test('hot lane routes a shared GitHub author to COS for an OP branch', async () => {
    const world = seedWorld(1);
    const prs = world.openPrs!.map((p, i) => i === 0 ? { ...p, author: 'joosung80', headRefName: 'OP/foo' } : p);
    const verdict = decideThroughput({ ...world, openPrs: prs });
    expect(verdict.binding.kind).toBe('hot-file-churn');
    const action = verdict.lever.actions.find(a => a.key.startsWith(`merge-main:${prs[0]!.pr}:`))!;
    expect(action.to).toEqual(['COS']);
    const posted: string[] = [];
    await executeThroughput({ ...verdict, safety: [], lever: { ...verdict.lever, actions: [action] } },
      { card: to => { posted.push(to); return '1'; }, sentKeys: () => new Set(), record: () => {} }, 'live');
    expect(posted).toEqual(['COS']);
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

describe('PULSE-LEVER-RESPECTS-VERDICT — synthetic E4', () => {
  const e4Root = mkdtempSync(join(tmpdir(), 'pulse-verdict-e4-'));
  afterAll(() => rmSync(e4Root, { recursive: true, force: true }));
  const now = new Date('2026-12-01T02:30:00.000Z');

  function makeTriageRow(id: string, pr: number, head12: string, readiness: greenTriage.GreenTriageReadiness = 'verified-pass') {
    return {
      id,
      owner: 'TC',
      bucket: 'judge' as const,
      prs: [pr],
      mergedPrs: [pr],
      receipt: `PREGATE-GREEN/${pr}-${head12}-lanehost`,
      reason: `#${pr} merged · receipt PREGATE-GREEN/${pr}-${head12}-lanehost`,
      readiness,
      readinessDetail: readiness === 'verified-pass' ? 'same-head receipt + focused pass' : 'prior independent FAIL',
    };
  }

  function mockLiveTriage(rows: ReturnType<typeof makeTriageRow>[], version = '0.4.2') {
    const checklistSpy = spyOn(checklist, 'listChecklist').mockReturnValue({ items: [] } as unknown as ReturnType<typeof checklist.listChecklist>);
    const versionSpy = spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({
      version, source: 'plan', theme: null, rosterCount: null, schedule: null, published: false,
    });
    const triageSpy = spyOn(greenTriage, 'triageGreen').mockReturnValue({
      version,
      counts: { judge: rows.length, evidence: 0, supply: 0 },
      rows: { judge: rows, evidence: [], supply: [] },
      warnings: [],
    });
    return () => { checklistSpy.mockRestore(); versionSpy.mockRestore(); triageSpy.mockRestore(); };
  }

  test('excludes same-(version,cell,head) NOT_SIGNED from L-GREEN-BATCH, surfaces remaining items & repair owner, marks unknown/absent as 미확인, and preserves HOLD + #41059 readiness', async () => {
    const stateRoot = join(e4Root, 'mixed-state');
    const seatState = join(e4Root, 'mixed-seat');
    const judDir = join(seatState, 'JUD', 'evidence', '20261201');
    mkdirSync(judDir, { recursive: true });
    mkdirSync(join(stateRoot, 'hold-ledger'), { recursive: true });

    writeFileSync(join(stateRoot, 'hold-ledger', 'events.jsonl'), `${JSON.stringify({
      at: new Date(now.getTime() - 90 * 60_000).toISOString(), by: 'TC', op: 'add', id: 'hold-active', owner: 'TC',
      cells: ['CELL-HELD'], reason: 'active security hold', unlock: 'review pass', expiresAt: new Date(now.getTime() + 4 * 60 * 60_000).toISOString(),
    })}\n`);

    writeFileSync(join(judDir, 'green-batch-sim.json'), JSON.stringify({
      version: '0.4.2',
      judge: 'JUD',
      recorded_at: '2026-12-01T01:10:00.000Z',
      cells: [
        {
          id: 'CELL-NS-OWNER', pr: 42001, head: 'aaaa11111111aaaa11111111aaaa11111111aaaa',
          decision: 'NOT_SIGNED',
          remaining: ['focused exit 0 재실행', '원출력 결속'],
          repair_owner: 'SEAT-REPAIR-A',
        },
        {
          id: 'CELL-NS-UNKNOWN', pr: 42002, head: 'bbbb22222222bbbb22222222bbbb22222222bbbb',
          decision: 'NOT_SIGNED',
          remaining: ['독립 보안 처분 회수'],
          repair_owner: '미확정',
        },
        { id: 'CELL-SIGN-1', pr: 42003, head: 'cccc33333333cccc33333333cccc33333333cccc', decision: 'SIGNABLE', remaining: [] },
        { id: 'CELL-SIGN-2', pr: 42004, head: 'dddd44444444dddd44444444dddd44444444dddd', decision: 'PASS', remaining: [] },
        { id: 'CELL-SIGN-3', pr: 42005, head: 'eeee55555555eeee55555555eeee55555555eeee', decision: 'GREEN_READY', remaining: [] },
        { id: 'CELL-HELD', pr: 42006, head: 'ffff66666666ffff66666666ffff66666666ffff', decision: 'SIGNABLE', remaining: [] },
        { id: 'CELL-READINESS-FAIL', pr: 42007, head: '1234567890ab1234567890ab1234567890ab1234', decision: 'SIGNABLE', remaining: [] },
        { id: 'CELL-WRONG-VER', version: '0.4.1', pr: 42008, head: '9876543210fe9876543210fe9876543210fe9876', decision: 'SIGNABLE', remaining: [] },
      ],
    }, null, 2));

    const restore = mockLiveTriage([
      makeTriageRow('CELL-NS-OWNER', 42001, 'aaaa11111111'),
      makeTriageRow('CELL-NS-UNKNOWN', 42002, 'bbbb22222222'),
      makeTriageRow('CELL-SIGN-1', 42003, 'cccc33333333'),
      makeTriageRow('CELL-SIGN-2', 42004, 'dddd44444444'),
      makeTriageRow('CELL-SIGN-3', 42005, 'eeee55555555'),
      makeTriageRow('CELL-HELD', 42006, 'ffff66666666'),
      makeTriageRow('CELL-READINESS-FAIL', 42007, '1234567890ab', 'independent-fail'),
      makeTriageRow('CELL-NO-VERDICT', 42009, 'abcdef123456'),
      makeTriageRow('CELL-WRONG-VER', 42008, '9876543210fe'),
    ], '0.4.2');

    try {
      const { liveThroughputSnapshot } = await import('./throughput-controller-live.js');
      const liveSnap = await liveThroughputSnapshot({ stateRoot, seatState }, now);
      // Active HOLD excluded CELL-HELD before verdict evaluation
      expect(liveSnap.judgeReady?.map(c => c.cell)).not.toContain('CELL-HELD');

      const verdict = decideThroughput({
        ...base(rng(11)),
        now: now.toISOString(),
        version: '0.4.2',
        landsLastHour: 10,
        greensLastHour: 0,
        judgeReady: liveSnap.judgeReady,
        judgeVerdicts: liveSnap.judgeVerdicts,
      });

      expect(verdict.binding.kind).toBe('green-judge');
      expect(verdict.lever.id).toBe('L-GREEN-BATCH');
      expect(verdict.lever.owner).toBe('JUDGE-BUTLER');
      expect(verdict.judgeVerdictSummary?.ledgerStatus).toBe('loaded');
      expect(verdict.judgeVerdictSummary?.signable).toEqual(['CELL-SIGN-1', 'CELL-SIGN-2', 'CELL-SIGN-3']);

      // Immediate signing batch contains ONLY the 3 signable, non-held, readiness-verified cells
      expect(verdict.lever.actions).toHaveLength(1);
      const action = verdict.lever.actions[0]!;
      expect(action.to).toEqual(['JUDGE-BUTLER']);
      expect(action.key).toBe('jud-green-batch:CELL-SIGN-1,CELL-SIGN-2,CELL-SIGN-3');
      const signPart = action.body.split('|')[0]!;
      expect(signPart).toContain('CELL-SIGN-1(#42003)');
      expect(signPart).toContain('CELL-SIGN-2(#42004)');
      expect(signPart).toContain('CELL-SIGN-3(#42005)');
      expect(signPart).not.toContain('CELL-NS-OWNER');
      expect(signPart).not.toContain('CELL-NS-UNKNOWN');
      expect(signPart).not.toContain('CELL-NO-VERDICT');
      expect(signPart).not.toContain('CELL-WRONG-VER');
      expect(signPart).not.toContain('CELL-HELD');
      expect(signPart).not.toContain('CELL-READINESS-FAIL');

      // Excluded NOT_SIGNED items surface remaining work + confirmed repair owner (or 미확인 when unknown)
      expect(verdict.judgeVerdictSummary?.notSigned).toEqual([
        expect.objectContaining({
          cell: 'CELL-NS-OWNER', status: 'not-signed', repairOwner: 'SEAT-REPAIR-A', repairOwnerConfirmed: true,
          remaining: ['focused exit 0 재실행', '원출력 결속'],
        }),
        expect.objectContaining({
          cell: 'CELL-NS-UNKNOWN', status: 'not-signed', repairOwner: null, repairOwnerConfirmed: false,
          remaining: ['독립 보안 처분 회수'],
        }),
      ]);
      expect(verdict.lever.what).toContain('CELL-NS-OWNER[수리 주인: SEAT-REPAIR-A · 남은 항목: focused exit 0 재실행; 원출력 결속]');
      expect(verdict.lever.what).toContain('CELL-NS-UNKNOWN[수리 주인: 미확인 · 남은 항목: 독립 보안 처분 회수]');
      expect(action.body).toContain('SEAT-REPAIR-A');
      expect(action.body).toContain('focused exit 0 재실행');
      expect(action.body).toContain('CELL-NS-UNKNOWN[수리 주인: 미확인');

      // Absent verdict and wrong-version verdict are marked 미확인, never assumed signable
      expect(verdict.judgeVerdictSummary?.unverified.map(u => u.cell)).toEqual(['CELL-NO-VERDICT', 'CELL-WRONG-VER']);
      expect(verdict.unmeasured).toContain('judge-repair-owner-unknown');
      expect(verdict.unmeasured).toContain('judge-verdict-unverified(2)');

      const rendered = renderThroughputBlock(verdict);
      expect(rendered).toContain('지금 서명 제외 (NOT_SIGNED)');
      expect(rendered).toContain('SEAT-REPAIR-A');
      expect(rendered).toContain('판정 미확인 (서명 추정 금지)');
      expect(rendered).toContain('CELL-NO-VERDICT');
      expect(rendered).toContain('CELL-WRONG-VER');
    } finally {
      restore();
    }
  }, 30_000);

  test('verdict ledger absent or read failure marks all candidates 미확인 and never assumes signable', () => {
    const candidates = [
      { cell: 'CELL-A', prs: [42101], head: 'aaaa00001111' },
      { cell: 'CELL-B', prs: [42102], head: 'bbbb00002222' },
      { cell: 'CELL-C', prs: [42103], head: 'cccc00003333' },
      { cell: 'CELL-D', prs: [42104], head: 'dddd00004444' },
    ];

    // 1) Verdict ledger absent
    const absentRoots = { stateRoot: join(e4Root, 'absent-state'), seatState: join(e4Root, 'absent-seat') };
    const absentLedger = readJudgeVerdictLedger(absentRoots);
    expect(absentLedger.status).toBe('absent');
    const absentEval = evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates, ledger: absentLedger });
    const absentVerdict = decideThroughput({
      ...base(rng(12)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: candidates.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: absentEval,
    });
    expect(absentVerdict.judgeVerdictSummary?.signable).toEqual([]);
    expect(absentVerdict.judgeVerdictSummary?.unverified).toHaveLength(4);
    expect(absentVerdict.binding.kind).not.toBe('green-judge');
    expect(absentVerdict.lever.actions.some(a => a.do === 'jud-green-batch')).toBe(false);
    expect(absentVerdict.unmeasured).toContain('judge-verdicts(absent)');
    expect(renderThroughputBlock(absentVerdict)).toContain('판정 미확인 (서명 추정 금지)');

    // 2) Corrupt JSONL ledger read failure
    const badState = join(e4Root, 'bad-jsonl-state');
    const badSeat = join(e4Root, 'bad-jsonl-seat');
    const ledgerFile = judgeVerdictLedgerPath(badState);
    mkdirSync(join(badState, 'judge-verdicts'), { recursive: true });
    writeFileSync(ledgerFile, '{"version":"0.4.2","cell":"CELL-A","head":"aaaa00001111","decision":"SIGNABLE"}\n{BROKEN_JSON\n');
    const badLedger = readJudgeVerdictLedger({ stateRoot: badState, seatState: badSeat });
    expect(badLedger.status).toBe('read-error');
    const badEval = evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates, ledger: badLedger });
    const badVerdict = decideThroughput({
      ...base(rng(13)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: candidates.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: badEval,
    });
    expect(badVerdict.judgeVerdictSummary?.signable).toEqual([]);
    expect(badVerdict.judgeVerdictSummary?.unverified.every(u => u.reason.includes('원장 읽기 실패') && u.reason.includes('미확인'))).toBe(true);
    expect(badVerdict.binding.kind).not.toBe('green-judge');
    expect(badVerdict.unmeasured).toContain('judge-verdicts(read-error)');

    // 3) Malformed JSON file inside JUD/evidence/<YYYYMMDD>/ fails closed even if another file is valid
    const badJudState = join(e4Root, 'bad-jud-state');
    const badJudSeat = join(e4Root, 'bad-jud-seat');
    const badJudDay = join(badJudSeat, 'JUD', 'evidence', '20261201');
    mkdirSync(badJudDay, { recursive: true });
    writeFileSync(join(badJudDay, 'a-valid.json'), JSON.stringify({
      version: '0.4.2',
      cells: [{ id: 'CELL-A', head: 'aaaa00001111', decision: 'SIGNABLE', remaining: [] }],
    }));
    writeFileSync(join(badJudDay, 'b-corrupt.json'), '{ not valid json');
    expect(readJudgeVerdictLedger({ stateRoot: badJudState, seatState: badJudSeat }).status).toBe('read-error');
  });

  test('new HEAD and post-repair re-verdict re-evaluate under current verdict; all-NOT_SIGNED suppresses repeat L-GREEN-BATCH spam', () => {
    const stateRoot = join(e4Root, 'reval-state');
    const seatState = join(e4Root, 'reval-seat');
    mkdirSync(join(stateRoot, 'judge-verdicts'), { recursive: true });
    const ledgerFile = judgeVerdictLedgerPath(stateRoot);

    writeFileSync(ledgerFile, [
      // Post-repair re-verdict on same HEAD: older NOT_SIGNED superseded by newer SIGNABLE
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-REVERDICT', head: '111122223333', decision: 'NOT_SIGNED', remaining: ['회귀 수정'], repair_owner: 'SEAT-REPAIR-A' },
      { at: '2026-12-01T02:00:00.000Z', version: '0.4.2', cell: 'CELL-REVERDICT', head: '111122223333', decision: 'SIGNABLE', remaining: [] },
      // New HEAD with current SIGNABLE verdict: old HEAD NOT_SIGNED no longer blocks
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-NEW-HEAD-OK', head: '444455556666', decision: 'NOT_SIGNED', remaining: ['이전 HEAD 결손'], repair_owner: 'SEAT-REPAIR-B' },
      { at: '2026-12-01T02:05:00.000Z', version: '0.4.2', cell: 'CELL-NEW-HEAD-OK', head: '777788889999', decision: 'SIGNABLE', remaining: [] },
      // New HEAD without current verdict yet: old HEAD NOT_SIGNED ignored, new HEAD marked 미확인 (not signable)
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-NEW-HEAD-PENDING', head: 'aaaa11112222', decision: 'NOT_SIGNED', remaining: ['구 HEAD 결손'], repair_owner: 'SEAT-REPAIR-B' },
      // Baseline signable cell to reach JUDGE_READY_MIN=3 with the two re-evaluated cells
      { at: '2026-12-01T02:00:00.000Z', version: '0.4.2', cell: 'CELL-STEADY', head: 'bbbb33334444', decision: 'SIGNABLE', remaining: [] },
      // Still NOT_SIGNED after partial repair (updated remaining replaces older remaining)
      { at: '2026-12-01T01:00:00.000Z', version: '0.4.2', cell: 'CELL-STILL-NS', head: 'cccc55556666', decision: 'NOT_SIGNED', remaining: ['구 항목'], repair_owner: 'SEAT-REPAIR-A' },
      { at: '2026-12-01T02:10:00.000Z', version: '0.4.2', cell: 'CELL-STILL-NS', head: 'cccc55556666', decision: 'NOT_SIGNED', remaining: ['최신 남은 항목'], repair_owner: 'SEAT-REPAIR-B' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');

    const ledger = readJudgeVerdictLedger({ stateRoot, seatState });
    expect(ledger.status).toBe('loaded');

    const candidates = [
      { cell: 'CELL-REVERDICT', prs: [42201], head: '111122223333' },
      { cell: 'CELL-NEW-HEAD-OK', prs: [42202], head: '777788889999' },
      { cell: 'CELL-NEW-HEAD-PENDING', prs: [42203], head: 'dddd99990000' },
      { cell: 'CELL-STEADY', prs: [42204], head: 'bbbb33334444' },
      { cell: 'CELL-STILL-NS', prs: [42205], head: 'cccc55556666' },
    ];
    const evalState = evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates, ledger });
    const verdict = decideThroughput({
      ...base(rng(14)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: candidates.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: evalState,
    });

    expect(verdict.binding.kind).toBe('green-judge');
    expect(verdict.judgeVerdictSummary?.signable).toEqual(['CELL-REVERDICT', 'CELL-NEW-HEAD-OK', 'CELL-STEADY']);
    expect(verdict.judgeVerdictSummary?.unverified).toEqual([
      expect.objectContaining({ cell: 'CELL-NEW-HEAD-PENDING', status: 'unverified' }),
    ]);
    expect(verdict.judgeVerdictSummary?.unverified[0]!.reason).toContain('새 HEAD 현행 판정 부재');
    expect(verdict.judgeVerdictSummary?.notSigned).toEqual([
      expect.objectContaining({
        cell: 'CELL-STILL-NS',
        status: 'not-signed',
        remaining: ['최신 남은 항목'],
        repairOwner: 'SEAT-REPAIR-B',
        repairOwnerConfirmed: true,
      }),
    ]);

    // When all candidates are NOT_SIGNED, L-GREEN-BATCH does not fire (0 repeat sign requests) while remaining+owner stay visible
    const allNsOnly = [
      { cell: 'CELL-STILL-NS', prs: [42205], head: 'cccc55556666' },
      { cell: 'CELL-NEW-HEAD-PENDING', prs: [42203], head: 'aaaa11112222' },
    ];
    const allNsVerdict = decideThroughput({
      ...base(rng(15)),
      now: now.toISOString(),
      version: '0.4.2',
      greensLastHour: 0,
      judgeReady: allNsOnly.map(c => ({ cell: c.cell, prs: c.prs, readiness: 'verified-pass' as const })),
      judgeVerdicts: evaluateJudgeCandidateVerdicts({ version: '0.4.2', candidates: allNsOnly, ledger }),
    });
    expect(allNsVerdict.binding.kind).not.toBe('green-judge');
    expect(allNsVerdict.lever.actions.some(a => a.do === 'jud-green-batch')).toBe(false);
    const block = renderThroughputBlock(allNsVerdict);
    expect(block).toContain('지금 서명 제외 (NOT_SIGNED)');
    expect(block).toContain('CELL-STILL-NS[수리 주인: SEAT-REPAIR-B · 남은 항목: 최신 남은 항목]');
    expect(block).toContain('CELL-NEW-HEAD-PENDING[수리 주인: SEAT-REPAIR-B · 남은 항목: 구 HEAD 결손]');
  });
});

describe('THROUGHPUT-CELL-LINK-BOARD-SCOPE — synthetic E4', () => {
  const scopeRoot = mkdtempSync(join(tmpdir(), 'tp-cell-link-scope-'));
  afterAll(() => rmSync(scopeRoot, { recursive: true, force: true }));

  test('separates 4 scenes simultaneously (current-linked 1 · other-linked 1 · unattributed 1 · source-read-failed 1) and excludes other-board lands from current denominator', () => {
    const stateRoot = join(scopeRoot, 'four-scenes');
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(join(stateRoot, 'land-graph', 'cell-link.jsonl'), [
      { at: NOW, version: '0.4.2', pr: 43001, mergedAt: NOW, action: 'attach', cells: ['CURR-CELL-A'], basis: 'cell-ref' },
    ].map(r => JSON.stringify(r)).join('\n') + '\n');

    const sweep = readCellLinkSweepRowsStrict(stateRoot);
    expect(sweep.error).toBeUndefined();
    expect(sweep.rows).toHaveLength(1);

    const pendingSeen: number[][] = [];
    const scope = probeCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43001, 43002, 43003, 43004],
      currentBoardItems: [
        { id: 'CURR-CELL-A', evidence: '#43001' },
      ],
      otherBoards: [
        { version: '0.4.3', items: [{ id: 'NEXT-CELL-B', evidence: 'pr:43002' }] },
      ],
      sweepRows: sweep.rows,
      readMergedPrs: (pending) => {
        pendingSeen.push([...pending]);
        return {
          metas: [{ number: 43003, title: 'chore: unrelated cleanup', body: '', headRef: 'chore/cleanup' }],
          errors: [{ pr: 43004, source: 'gh', error: 'gh refused: cooldown' }],
        };
      },
    });

    // Only unmatched PRs (#43003, #43004) queried gh — locally resolved #43001/#43002 skipped gh
    expect(pendingSeen).toEqual([[43003, 43004]]);
    expect(scope.comparedBoards).toEqual(['0.4.2', '0.4.3']);
    expect(scope.missingBoards).toEqual([]);
    expect(scope.currentBoardLinked).toEqual([43001]);
    expect(scope.otherBoardLinked).toEqual([
      { pr: 43002, version: '0.4.3', cell: 'NEXT-CELL-B', basis: 'checklist-cite' },
    ]);
    expect(scope.unattributed).toEqual([43003]);
    expect(scope.sourceReadFailed).toEqual([
      { pr: 43004, source: 'gh', error: 'gh refused: cooldown' },
    ]);
    expect(scope.boardUnknown).toEqual([43004]);
    // Current denominator = currentBoardLinked(1) + unattributed(1) = 2 (excludes otherBoardLinked #43002 and sourceReadFailed #43004)
    expect(scope.currentBoardDenominator).toBe(2);
    expect(scope.currentBoardUnlinked).toBe(1);

    const verdict = decideThroughput({
      ...base(rng(21)),
      version: '0.4.2',
      landsLastHour: 4,
      greensLastHour: 0,
      landsWithoutCell: scope.currentBoardUnlinked,
      cellLinkScope: scope,
    });
    expect(verdict.cellLinkScope).toEqual(scope);
    expect(verdict.unmeasured).toContain('cell-link-source-read-failed(1)');
    expect(verdict.unmeasured).toContain('cell-link-board-unknown(1)');
    const block = renderThroughputBlock(verdict);
    expect(block).toContain('연결 판 범위(0.4.2 · 비교판 0.4.2,0.4.3): 현판연결 1 · 타판연결 1(분모 제외) · 미귀속 1 · 소스읽기실패 1 · 판불명 1 · 현판분모 2');
  });

  test('L-CELL-LINK denominator excludes other-board lands (eliminates false alarm while still firing on genuine current-board gap)', () => {
    // 10 lands total: 2 linked on 0.4.2 + 8 linked on 0.4.3 (via checklist, #40437 sweep ledger, and #40350 PR body/branch)
    const noFalseAlarmScope = probeCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43101, 43102, 43103, 43104, 43105, 43106, 43107, 43108, 43109, 43110],
      currentBoardItems: [
        { id: 'CURR-1', evidence: '#43101' },
        { id: 'CURR-2', evidence: 'pr:43102' },
      ],
      otherBoards: [
        {
          version: '0.4.3',
          items: [
            { id: 'NEXT-1', evidence: '#43103' },
            { id: 'NEXT-2', evidence: 'pull/43104' },
            { id: 'NEXT-3', evidence: 'PREGATE-GREEN/43105-abcdef123456' },
            { id: 'NEXT-4' },
            { id: 'NEXT-5' },
            { id: 'NEXT-6' },
            { id: 'NEXT-7' },
            { id: 'NEXT-8' },
          ],
        },
      ],
      sweepRows: [
        { pr: 43106, version: '0.4.3', action: 'attach', cells: ['NEXT-4'], basis: 'cell-ref' },
        { pr: 43107, version: '0.4.3', action: 'auto-cell', cells: ['NEXT-5'], basis: 'title' },
        { pr: 43108, version: '0.4.3', action: 'linked', cells: ['NEXT-6'] },
      ],
      localPrMeta: new Map([
        [43109, { number: 43109, title: 'feat: next board cell (#43109)', body: '칸: NEXT-7' }],
        [43110, { number: 43110, title: 'feat: branch matched (#43110)', body: '', headRef: 'hand/next-8' }],
      ]),
      readMergedPrs: () => {
        throw new Error('gh must not be called when all PRs resolve locally');
      },
    });
    expect(noFalseAlarmScope.currentBoardLinked).toEqual([43101, 43102]);
    expect(noFalseAlarmScope.otherBoardLinked).toHaveLength(8);
    expect(noFalseAlarmScope.unattributed).toEqual([]);
    expect(noFalseAlarmScope.currentBoardDenominator).toBe(2);
    expect(noFalseAlarmScope.currentBoardUnlinked).toBe(0);

    const noFalseAlarmVerdict = decideThroughput({
      ...base(rng(22)),
      version: '0.4.2',
      landsLastHour: 10,
      greensLastHour: 1,
      landsWithoutCell: noFalseAlarmScope.currentBoardUnlinked,
      cellLinkScope: noFalseAlarmScope,
    });
    expect(noFalseAlarmVerdict.active.map(a => a.kind)).not.toContain('green-linkage');
    expect(noFalseAlarmVerdict.binding.kind).not.toBe('green-linkage');

    // Genuine gap: 1 linked on 0.4.2 + 5 unattributed + 4 linked on 0.4.3 → current denominator is 6 (not 10), 5 unlinked fires L-CELL-LINK
    const realGapScope = classifyCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43201, 43202, 43203, 43204, 43205, 43206, 43207, 43208, 43209, 43210],
      currentBoardItems: [{ id: 'CURR-ONLY', evidence: '#43201' }],
      otherBoards: [
        { version: '0.4.3', items: [{ id: 'NEXT-A', evidence: '#43207 #43208 #43209 #43210' }] },
      ],
    });
    expect(realGapScope.currentBoardLinked).toEqual([43201]);
    expect(realGapScope.otherBoardLinked).toHaveLength(4);
    expect(realGapScope.unattributed).toEqual([43202, 43203, 43204, 43205, 43206]);
    expect(realGapScope.currentBoardDenominator).toBe(6);
    expect(realGapScope.currentBoardUnlinked).toBe(5);

    const realGapVerdict = decideThroughput({
      ...base(rng(23)),
      version: '0.4.2',
      landsLastHour: 10,
      greensLastHour: 1,
      landsWithoutCell: realGapScope.currentBoardUnlinked,
      cellLinkScope: realGapScope,
    });
    expect(realGapVerdict.binding.kind).toBe('green-linkage');
    expect(realGapVerdict.lever.id).toBe('L-CELL-LINK');
    expect(realGapVerdict.binding.signal).toContain('5 of 6 0.4.2 lands');
    expect(realGapVerdict.binding.signal).toContain('타판연결 4 분모 제외');
  });

  test('gh read refusal, missing other-board checklist, and corrupt cell-link.jsonl fail closed (never converted to 0 or linked)', () => {
    // 1) Global gh refusal on all unmatched PRs: never turned into 0 unlinked or linked
    const ghRefusedScope = probeCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43301, 43302],
      currentBoardItems: [{ id: 'CURR-A', evidence: '' }],
      otherBoards: [{ version: '0.4.3', items: [{ id: 'NEXT-A', evidence: '' }] }],
      readMergedPrs: () => ({ globalError: 'gh refused: budget' }),
    });
    expect(ghRefusedScope.currentBoardLinked).toEqual([]);
    expect(ghRefusedScope.otherBoardLinked).toEqual([]);
    expect(ghRefusedScope.unattributed).toEqual([]);
    expect(ghRefusedScope.sourceReadFailed).toEqual([
      { pr: 43301, source: 'gh', error: 'gh refused: budget' },
      { pr: 43302, source: 'gh', error: 'gh refused: budget' },
    ]);
    expect(ghRefusedScope.boardUnknown).toEqual([43301, 43302]);
    expect(ghRefusedScope.currentBoardDenominator).toBeNull();
    expect(ghRefusedScope.currentBoardUnlinked).toBeNull();

    const ghRefusedVerdict = decideThroughput({
      ...base(rng(24)),
      version: '0.4.2',
      landsLastHour: 2,
      greensLastHour: 0,
      landsWithoutCell: ghRefusedScope.currentBoardUnlinked,
      cellLinkScope: ghRefusedScope,
    });
    expect(ghRefusedVerdict.unmeasured).toContain('cell-link-source-read-failed(2)');
    expect(ghRefusedVerdict.unmeasured).toContain('cell-link-board-unknown(2)');
    expect(renderThroughputBlock(ghRefusedVerdict)).toContain('현판분모 ?');

    // 2) Missing other-board checklist puts unmatched PR in boardUnknown + missingBoards
    const missingBoardScope = classifyCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43310, 43311],
      currentBoardItems: [{ id: 'CURR-A', evidence: '#43310' }],
      otherBoards: [{ version: '0.4.3', items: null, readError: 'sqlite busy' }],
    });
    expect(missingBoardScope.missingBoards).toEqual([{ version: '0.4.3', error: 'sqlite busy' }]);
    expect(missingBoardScope.currentBoardLinked).toEqual([43310]);
    expect(missingBoardScope.unattributed).toEqual([]);
    expect(missingBoardScope.boardUnknown).toEqual([43311]);
    expect(missingBoardScope.sourceReadFailed).toEqual([{ source: 'checklist(0.4.3)', error: 'sqlite busy' }]);

    // 3) Corrupt cell-link.jsonl fails closed via readCellLinkSweepRowsStrict
    const corruptState = join(scopeRoot, 'corrupt-sweep');
    mkdirSync(join(corruptState, 'land-graph'), { recursive: true });
    writeFileSync(join(corruptState, 'land-graph', 'cell-link.jsonl'), '{BROKEN_JSON\n');
    const corruptSweep = readCellLinkSweepRowsStrict(corruptState);
    expect(corruptSweep.rows).toEqual([]);
    expect(corruptSweep.error).toContain('cell-link.jsonl');
    const corruptScope = classifyCellLinkBoardScope({
      currentVersion: '0.4.2',
      landedPrs: [43320],
      currentBoardItems: [{ id: 'CURR-A', evidence: '' }],
      sweepRows: corruptSweep.rows,
      sweepReadError: corruptSweep.error,
    });
    expect(corruptScope.currentBoardLinked).toEqual([]);
    expect(corruptScope.boardUnknown).toEqual([43320]);
    expect(corruptScope.currentBoardDenominator).toBeNull();
    expect(corruptScope.currentBoardUnlinked).toBeNull();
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
