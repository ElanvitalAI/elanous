import { afterEach, expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { _setCliBinSearchForTesting } from '../storage/cli-bin.js';
import * as checklist from '../release-loop/checklist.js';
import * as currentVersion from '../ops-dashboard/current-version.js';
import * as greenTriage from '../release-loop/green-triage.js';
import { liveThroughputSnapshot } from './throughput-controller-live.js';

test('LAND-REPAIR-40408-EDGE: old or unverified GREEN receipts do not establish readiness', () => {
  const receiptPath = 'PREGATE-GREEN/40408-bbbbbbbbbbbb-host';
  expect(greenTriage.assessGreenTriageReadiness({ evidence: '', receiptPath, probe: {
    state: 'parsed', expectedHead: 'b'.repeat(40), receiptHead: 'a'.repeat(40), focusedExit: 0,
  } }).readiness).toBe('head-mismatch');
  expect(greenTriage.assessGreenTriageReadiness({ evidence: '', receiptPath, probe: { state: 'path-only' } }).readiness).toBe('unverified');
});

test('LAND-REPAIR-40408-EDGE: a GREEN lane without merged-PR evidence remains supply', () => {
  const items = [{ id: 'LAND-REPAIR-40408', status: 'yellow', evidence: '#40408' }] as unknown as Parameters<typeof greenTriage.triageGreen>[1];
  const result = greenTriage.triageGreen('0.3.38', items, {
    merged: new Map(), greenLanes: ['40408-598280f6b664-host'],
  });
  expect(result.rows.judge).toEqual([]);
  expect(result.rows.supply.map(row => row.id)).toEqual(['LAND-REPAIR-40408']);
});

const now = new Date('2026-11-27T00:00:00.000Z');
const candidates = [{ id: 'CELL-A', mergedPrs: [40301] }, { id: 'CELL-B', mergedPrs: [40302] }];

const originalPath = process.env.PATH;
afterEach(() => {
  _setCliBinSearchForTesting(null);
  if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
});

// The snapshot has unrelated live GH probes; keep them offline rather than relying on host state.
function isolateGh(root: string): () => void {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const gh = join(bin, 'gh');
  writeFileSync(gh, '#!/bin/sh\nexit 1\n');
  chmodSync(gh, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previous ?? ''}`;
  _setCliBinSearchForTesting(name => name === 'gh' ? [gh] : []);
  return () => {
    _setCliBinSearchForTesting(null);
    if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous;
  };
}

test('LAND-REPAIR-40408: live snapshot preserves HOLD filtering and fail-open behavior', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-40408-'));
  const restoreGh = isolateGh(root);
  const spies = [
    spyOn(checklist, 'listChecklist').mockReturnValue({ items: [] } as unknown as ReturnType<typeof checklist.listChecklist>),
    spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({ version: '0.3.38', source: 'board', theme: null, rosterCount: null, schedule: null, published: false }),
    spyOn(greenTriage, 'triageGreen').mockReturnValue({ rows: { judge: candidates } } as ReturnType<typeof greenTriage.triageGreen>),
  ];
  try {
    const stateRoot = join(root, 'active');
    mkdirSync(join(stateRoot, 'hold-ledger'), { recursive: true });
    writeFileSync(join(stateRoot, 'hold-ledger', 'events.jsonl'), JSON.stringify({ at: now.toISOString(), by: 'TC', op: 'add', id: 'hold-a', owner: 'TC', cells: ['CELL-A'], reason: 'test', unlock: 'done', expiresAt: '2026-11-27T01:00:00.000Z' }) + '\n');
    const active = await liveThroughputSnapshot({ stateRoot, seatState: join(root, 'seat') }, now);
    expect(active.judgeReady).toEqual([{ cell: 'CELL-B', prs: [40302] }]);
    expect(active.unmeasured ?? []).not.toContain('holds');

    const unreadable = join(root, 'unreadable');
    mkdirSync(join(unreadable, 'hold-ledger', 'events.jsonl'), { recursive: true });
    const failed = await liveThroughputSnapshot({ stateRoot: unreadable, seatState: join(root, 'seat') }, now);
    expect(failed.judgeReady).toEqual([{ cell: 'CELL-A', prs: [40301] }, { cell: 'CELL-B', prs: [40302] }]);
    expect(failed.unmeasured).toContain('holds');
  } finally {
    for (const spy of spies) spy.mockRestore();
    restoreGh();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('LAND-REPAIR-40408-EDGE: live snapshot does not apply an old-head verdict or infer a missing verdict', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-verdict-'));
  const restoreGh = isolateGh(root);
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat');
  const spies = [
    spyOn(checklist, 'listChecklist').mockReturnValue({ items: [] } as unknown as ReturnType<typeof checklist.listChecklist>),
    spyOn(currentVersion, 'resolveCurrentVersion').mockReturnValue({ version: '0.3.38', source: 'board', theme: null, rosterCount: null, schedule: null, published: false }),
    spyOn(greenTriage, 'triageGreen').mockReturnValue({ rows: { judge: [
      { id: 'OLD', mergedPrs: [40408], head: 'b'.repeat(40) },
      { id: 'MISSING', mergedPrs: [40409], head: 'c'.repeat(40) },
    ] } } as unknown as ReturnType<typeof greenTriage.triageGreen>),
  ];
  try {
    mkdirSync(join(stateRoot, 'judge-verdicts'), { recursive: true });
    writeFileSync(join(stateRoot, 'judge-verdicts', 'ledger.jsonl'), JSON.stringify({ version: '0.3.38', cell: 'OLD', head: 'a'.repeat(40), decision: 'SIGNABLE' }) + '\n');
    const snapshot = await liveThroughputSnapshot({ stateRoot, seatState }, now);
    expect(snapshot.judgeVerdicts?.ledgerStatus).toBe('loaded');
    expect(snapshot.judgeVerdicts?.evaluated.map(row => [row.cell, row.status])).toEqual([['OLD', 'unverified'], ['MISSING', 'unverified']]);
    expect(snapshot.judgeVerdicts?.evaluated[0]?.reason).toContain('이전 HEAD 판정 비적용');
  } finally {
    for (const spy of spies) spy.mockRestore();
    restoreGh();
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
