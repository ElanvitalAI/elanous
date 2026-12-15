// LAND-TICK-FINISHER-BUDGET (12-10 13:5x–14:0x KST 실측): the land tick runs once per ~45 min — finisher phase 1 921 s of 2 198 s.
// Inside it the merged-repair-cell reconcile read prNow for every yellow LAND-REPAIR cell (254 on 0.4.11) one by one, and the live
// prNow costs 3–12 s (timed 7 PRs: 2.8 · 2.9 · 3.2 · 6.4 · 8.2 · 8.7 · 12.0 s) → ~25 min of the phase.
// Scene: 250 yellow LAND-REPAIR cells · 240 of their PRs are in this tick's open list · 6 merged off-list · 4 closed off-list ·
// every prNow costs 5 s of tick clock. Done-when: only the 10 off-list PRs are read (≤ 10 × 5 s) · the 6 merged cells close ·
// the open ones stay · last-tick phases carry reconcileMs / reconcileReads.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSmartMergeBacklog } from '../ux-sim/sim-world/supervisors/smart-merge-push-no-regate.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';

const sha = (n: number) => `b${String(n).padStart(39, '0')}`;
const pr = (n: number, state: PrInfo['state'] = 'OPEN'): PrInfo => ({ number: n, head: sha(n), base: 'main', draft: true, state, title: `#${n}`, author: 'HAND-1', files: [] });

describe('LAND-TICK-FINISHER-BUDGET', () => {
  test('the repair-cell reconcile answers listed PRs from the tick\'s own open list — prNow only for the rest', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-fin-budget-'));
    try {
      const orgPath = join(root, 'federation.yaml');
      writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const open = Array.from({ length: 240 }, (_, i) => pr(70000 + i));
      const merged = Array.from({ length: 6 }, (_, i) => 70500 + i);
      const closed = Array.from({ length: 4 }, (_, i) => 70600 + i);
      const cells = [...open.map(p => p.number), ...merged, ...closed].map(n => ({ id: `LAND-REPAIR-${n}`, status: 'yellow', evidence: '' }));
      let clockMs = 0;
      const reads: number[] = [];
      const done: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-10T05:00:00Z'), stateRoot: root, mode: 'live', synthetic: false, slots: 0, org: { path: orgPath },
        // drafts: the decide pass skips them at once — the scene measures the finisher-phase reconcile only
        listPrs: async () => open,
        prNow: async (n) => {
          reads.push(n); clockMs += 5_000;
          if (merged.includes(n)) return pr(n, 'MERGED');
          if (closed.includes(n)) return pr(n, 'CLOSED');
          return open.find(p => p.number === n) ?? null;
        },
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
        clock: () => clockMs,
        repairReconcile: {
          board: () => ({ version: '0.4.11', items: cells }),
          markDone: (_v, id) => { done.push(id); },
        },
      };
      const tick = await tickLand(deps);
      const recorded = JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')) as {
        phases: { finisherMs: number; reconcileReads: number; reconcileMs: number };
      };
      expect(tick.error).toBeUndefined();
      expect([...reads].sort((a, b) => a - b)).toEqual([...merged, ...closed]);
      expect(done.sort()).toEqual(merged.map(n => `LAND-REPAIR-${n}`));
      expect(tick.repairReconcile?.outcomes.filter(o => o.state === 'open').length).toBe(240);
      expect(recorded.phases.reconcileReads).toBe(10);
      expect(recorded.phases.finisherMs).toBeLessThanOrEqual(300_000);
      expect(typeof recorded.phases.reconcileMs).toBe('number');
      console.log('land-tick E4 250 PRs:', JSON.stringify(recorded.phases));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('caps off-list reads per tick and resumes at the next cell on the following tick', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-fin-budget-'));
    try {
      const orgPath = join(root, 'federation.yaml');
      writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const numbers = Array.from({ length: 45 }, (_, i) => 80000 + i);
      const cells = numbers.map(n => ({ id: `LAND-REPAIR-${n}`, status: 'yellow', evidence: '' }));
      const reads: number[] = [];
      const done: string[] = [];
      let clockMs = 0;
      let tickAt = Date.parse('2026-12-10T05:00:00Z');
      const deps: LandDeps = {
        now: () => new Date(tickAt), stateRoot: root, mode: 'live', synthetic: false, slots: 0, org: { path: orgPath },
        listPrs: async () => [],
        prNow: async n => { reads.push(n); clockMs += 5_000; return pr(n, 'MERGED'); },
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, clock: () => clockMs,
        repairReconcile: { board: () => ({ version: '0.4.11', items: cells.filter(item => !done.includes(item.id)) }), markDone: (_v, id) => { done.push(id); } },
      };
      const recordedTick = () => JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')) as {
        at: string; phases: { finisherMs: number; reconcileReads: number };
      };
      const first = await tickLand(deps);
      const firstRecord = recordedTick();
      expect(first.error).toBeUndefined();
      expect(reads).toEqual(numbers.slice(0, 20));
      expect(firstRecord.phases.reconcileReads).toBe(20);
      expect(firstRecord.phases.finisherMs).toBeLessThanOrEqual(300_000);
      expect(done).toEqual(numbers.slice(0, 20).map(n => `LAND-REPAIR-${n}`));
      reads.length = 0;
      tickAt += 10 * 60_000;
      const second = await tickLand(deps);
      const secondRecord = recordedTick();
      expect(second.error).toBeUndefined();
      expect(reads).toEqual(numbers.slice(20, 40));
      expect(secondRecord.phases.reconcileReads).toBe(20);
      expect(secondRecord.phases.finisherMs).toBeLessThanOrEqual(300_000);
      expect(Date.parse(secondRecord.at) - Date.parse(firstRecord.at)).toBeLessThanOrEqual(20 * 60_000);
      reads.length = 0;
      tickAt += 10 * 60_000;
      const third = await tickLand(deps);
      const thirdRecord = recordedTick();
      expect(third.error).toBeUndefined();
      expect(reads).toEqual(numbers.slice(40));
      expect(thirdRecord.phases.reconcileReads).toBe(5);
      expect(thirdRecord.phases.finisherMs).toBeLessThanOrEqual(300_000);
      expect(Date.parse(thirdRecord.at) - Date.parse(secondRecord.at)).toBeLessThanOrEqual(20 * 60_000);
      console.log('land-tick E4 consecutive ticks:', JSON.stringify([firstRecord, secondRecord, thirdRecord].map(r => ({ at: r.at, finisherMs: r.phases.finisherMs, reconcileReads: r.phases.reconcileReads }))));
      expect(done).toEqual(numbers.map(n => `LAND-REPAIR-${n}`));
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('rotates past an already removed cursor cell and remembers CLOSED responses', async () => {
    const root = mkdtempSync(join(tmpdir(), 'land-fin-budget-'));
    try {
      const orgPath = join(root, 'federation.yaml');
      writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const numbers = Array.from({ length: 45 }, (_, i) => 81000 + i);
      let cells = numbers.map(n => ({ id: `LAND-REPAIR-${n}`, status: 'yellow', evidence: '' }));
      const reads: number[] = [];
      let clockMs = 0;
      const deps: LandDeps = {
        now: () => new Date('2026-12-10T05:00:00Z'), stateRoot: root, mode: 'live', synthetic: true, slots: 0, org: { path: orgPath },
        listPrs: async () => [],
        prNow: async n => { reads.push(n); clockMs += 5_000; return pr(n, 'CLOSED'); },
        receipt: () => null, olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {}, clock: () => clockMs,
        repairReconcile: { board: () => ({ version: '0.4.11', items: cells }), markDone: () => {} },
      };
      await tickLand(deps);
      expect(reads).toEqual(numbers.slice(0, 20));
      // A different actor removes the last examined cell; the cursor must still advance.
      cells = cells.filter(cell => cell.id !== 'LAND-REPAIR-81019');
      reads.length = 0;
      await tickLand(deps);
      expect(reads).toEqual(numbers.slice(20, 40));
      reads.length = 0;
      await tickLand(deps);
      expect(reads).toEqual(numbers.slice(40));
      reads.length = 0;
      await tickLand(deps);
      expect(reads).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('smart-merge head takes a pregate slot next tick without changing FIFO or the cap for ordinary work', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-smart-merge-backlog-'));
  try {
    expect(await runSmartMergeBacklog(root, 1)).toEqual({
      pushedTick: 1, pushedJobs: 1, batches: [[100, 0, 1], [2, 3, 4]],
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
