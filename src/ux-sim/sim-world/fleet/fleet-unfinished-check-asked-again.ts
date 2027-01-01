// FLEET-UNFINISHED-CHECK-ASKED-AGAIN — A fleet check that did not finish is asked again once, and a draft that clashes with main gets its repair goal
// Drives nodePregate, nodeWrite, nodeVerify, and nodePlace against fake ports in ctx.universeRoot.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodePlace,
  nodePregate,
  nodeVerify,
  nodeWrite,
  readLedger,
  type ConductorDeps,
  type PregateRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FLEET-UNFINISHED-CHECK-ASKED-AGAIN',
    title: 'A fleet check that did not finish is asked again once, and a draft that clashes with main gets its repair goal',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-30T12:00:00Z');

      const H1 = '1'.repeat(40);
      const H2 = '2'.repeat(40);
      const H3Old = '3'.repeat(40);
      const H3New = '4'.repeat(40);
      const H4 = '5'.repeat(40);
      const H5 = '6'.repeat(40);

      const evidenceMap = new Map<number, { path: string; lastLine: string; receipt: string; focused: string }>();
      const setRedReceipt = (pr: number, head: string, failure: string, steps: Array<{ name: string; exit: number }>, focused = '') => {
        const path = `/worker/pregate/${pr}/${head.slice(0, 8)}/receipt.json`;
        const receipt = JSON.stringify({
          pr,
          head,
          status: 'RED',
          failure,
          steps,
          rawSha256: { 'focused.raw': sha256(focused) },
        });
        evidenceMap.set(pr, {
          path,
          lastLine: JSON.stringify({ status: 'RED', head, receipt: path, receiptSha256: sha256(receipt) }),
          receipt,
          focused,
        });
      };

      // #64230: FOCUSED_RESULT_INCOMPLETE on gate-a, then again on gate-b
      setRedReceipt(64230, H1, 'FOCUSED_RESULT_INCOMPLETE', [
        { name: 'merge-main', exit: 0 },
        { name: 'focused', exit: 1 },
      ]);
      // #64231: FOCUSED_RESULT_INCOMPLETE at H3Old, but head moves to H3New before retry
      setRedReceipt(64231, H3Old, 'FOCUSED_RESULT_INCOMPLETE', [
        { name: 'merge-main', exit: 0 },
        { name: 'focused', exit: 1 },
      ]);
      // #64194 & #64195: MAIN_MERGE_CONFLICT
      setRedReceipt(64194, H2, 'MAIN_MERGE_CONFLICT (main 위 재적층 필요 — cherry-pick 재배치 후 재실행)', [
        { name: 'merge-main', exit: 1 },
      ]);
      setRedReceipt(64195, H4, 'MAIN_MERGE_CONFLICT (main 위 재적층 필요 — cherry-pick 재배치 후 재실행)', [
        { name: 'merge-main', exit: 1 },
      ]);
      // #64232: normal code failure (FOCUSED_NEW_FAILURE) must still become a repair goal immediately
      setRedReceipt(
        64232,
        H5,
        'FOCUSED_NEW_FAILURE',
        [{ name: 'frozen-install', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 0 }],
        'src/foo.test.ts:\n(fail) broken invariant [1.20ms]\nerror: expect(1).toBe(2)\n\n 0 pass\n 1 fail\n',
      );

      const pregates: Record<string, PregateRow> = {
        '64230': { pr: 64230, head: H1, state: 'running', cell: null, world: null, version: '0.4.34', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() },
        '64231': { pr: 64231, head: H3Old, state: 'running', cell: null, world: null, version: '0.4.34', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() },
        '64194': { pr: 64194, head: H2, state: 'running', cell: null, world: null, version: '0.4.34', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() },
        '64195': { pr: 64195, head: H4, state: 'running', cell: null, world: null, version: '0.4.34', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() },
        '64232': { pr: 64232, head: H5, state: 'running', cell: null, world: null, version: '0.4.34', host: 'gate-a', tried: ['gate-a'], requeues: 0, at: now.toISOString(), startedAt: now.toISOString() },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates }));

      const starts: Array<[number, string]> = [];
      const launches: string[][] = [];
      const heads: Record<number, string> = {
        64230: H1,
        64231: H3New, // E1: head moved before unfinished check was retried
        64194: H2,
        64195: H4,
        64232: H5,
      };
      const branches: Record<number, string> = {
        64230: 'fleet/draft-64230',
        64231: 'fleet/draft-64231',
        64194: 'fleet/draft-64194',
        64195: 'fleet/draft-64195',
        64232: 'fleet/draft-64232',
      };

      const basePolicy = loadFleetConductorPolicy();
      const policy = {
        ...basePolicy,
        placement: {
          ...basePolicy.placement,
          clashRepairsMax: 1,
        },
      };

      const makeDeps = (stepNow: Date): ConductorDeps => ({
        dir,
        now: stepNow,
        runId: `sim-${stepNow.toISOString()}`,
        policy,
        deferLaunch: false,
        ports: {
          hosts: (purpose) => (purpose === policy.pregate.purpose ? ['gate-a', 'gate-b'] : ['worker-1', 'worker-2']),
          pregateFacts: () => ({ cpus: 8, load1: 0.5, ramFreeMb: 16384 }),
          batchHost: (hostname) => ({ hostname, totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0.5 }),
          pregatePoll: (pr) => {
            const entry = evidenceMap.get(pr);
            return entry ? { rc: 1, lastLine: entry.lastLine } : null;
          },
          pregateRedEvidence: (pr, _host, path) => {
            const entry = evidenceMap.get(pr);
            return entry && entry.path === path ? { receipt: entry.receipt, focused: entry.focused } : null;
          },
          pregateStart: (pr, host) => {
            starts.push([pr, host]);
            return { ok: true, detail: 'started' };
          },
          prView: (pr) => ({ state: 'OPEN', isDraft: true, head: heads[pr]!, branch: branches[pr]! }),
          openPrs: () => [
            { number: 64194, state: 'OPEN', isDraft: true, head: H2, branch: branches[64194], files: [{ path: 'src/a.ts' }] },
            { number: 64195, state: 'OPEN', isDraft: true, head: H4, branch: branches[64195], files: [{ path: 'src/b.ts' }] },
          ],
          boards: () => ['0.4.34'],
          boardList: () => [],
          boardSet: () => false,
          throughput: () => ({ lands: 0, target: 0 }),
          brain: async () => null,
          accountPin: () => ({ account: 'acct-1', why: 'sim' }),
          launch: (_host, _batch, goals) => {
            launches.push(goals.map(g => g.id));
            return { ok: true, batchId: `batch-${launches.length}`, detail: 'ok' };
          },
          readBatch: () => null,
          prReady: () => false,
          mail: () => true,
        },
      });

      const readEvents = (): Array<Record<string, unknown>> =>
        readFileSync(join(dir, 'events.jsonl'), 'utf8')
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(line => JSON.parse(line) as Record<string, unknown>);

      // Tick 1: first unfinished run on #64230, head-moved #64231, clashes #64194 & #64195, code-red #64232
      nodePregate(makeDeps(new Date('2026-12-30T12:01:00Z')));
      const afterTick1 = readLedger(makeDeps(now));
      const events1 = readEvents();

      // C1: #64230 asked again once on gate-b, NOT counted as a red of the PR
      assert.equal(afterTick1.goals['LAND-REPAIR-64230'], undefined, 'C1: first unfinished run must not create a repair goal');
      assert.equal(afterTick1.pregates['64230']?.state, 'running', 'C1: #64230 must be running again on another server');
      assert.equal(afterTick1.pregates['64230']?.host, 'gate-b', 'C1: #64230 must be placed on another server (gate-b)');
      const asked1 = events1.filter(e => e.kind === 'pregate-asked-again' && e.pr === 64230);
      assert.equal(asked1.length, 1, 'C1: pregate-asked-again must be logged once');
      assert.equal(asked1[0]?.reason, 'FOCUSED_RESULT_INCOMPLETE', 'C1: pregate-asked-again must carry the reason');

      // E1: #64231 head moved before retry -> old head not asked again, new head checked
      assert.equal(events1.filter(e => e.kind === 'pregate-asked-again' && e.pr === 64231).length, 0, 'E1: moved head must not log pregate-asked-again for old head');
      assert.equal(events1.filter(e => e.kind === 'pregate-red-head-moved' && e.pr === 64231).length, 1, 'E1: moved head must log pregate-red-head-moved');
      assert.equal(afterTick1.pregates['64231']?.head, H3New, 'E1: #64231 must track the new head');

      // Normal code failure #64232 still becomes a repair goal immediately
      assert.ok(afterTick1.goals['LAND-REPAIR-64232'], 'No-regression: FOCUSED_NEW_FAILURE must create a repair goal on first run');
      assert.equal(events1.filter(e => e.kind === 'pregate-asked-again' && e.pr === 64232).length, 0, 'No-regression: FOCUSED_NEW_FAILURE must not be asked again');

      // C3 (part 1): MAIN_MERGE_CONFLICT creates repair goals for #64194 and #64195
      assert.ok(afterTick1.goals['LAND-REPAIR-64194'], 'C3: MAIN_MERGE_CONFLICT must create LAND-REPAIR-64194');
      assert.ok(afterTick1.goals['LAND-REPAIR-64195'], 'C3: MAIN_MERGE_CONFLICT must create LAND-REPAIR-64195');

      // Tick 2: #64230 finishes with FOCUSED_RESULT_INCOMPLETE a second time on gate-b (same head H1)
      nodePregate(makeDeps(new Date('2026-12-30T12:02:00Z')));
      const afterTick2 = readLedger(makeDeps(now));
      const events2 = readEvents();

      // C2: second unfinished run gives the draft a repair goal naming the unfinished check, and does NOT ask again
      assert.equal(events2.filter(e => e.kind === 'pregate-asked-again' && e.pr === 64230).length, 1, 'C2: second unfinished run must not ask again');
      const repair64230 = afterTick2.goals['LAND-REPAIR-64230'];
      assert.ok(repair64230, 'C2: second unfinished run must create LAND-REPAIR-64230');
      assert.match(`${repair64230.title} ${repair64230.why}`, /FOCUSED_RESULT_INCOMPLETE/, 'C2: repair goal must name FOCUSED_RESULT_INCOMPLETE');

      // C3 (part 2): run write -> verify -> place and verify clash-repair path respects placement.clash_repairs_max (1)
      const dPlace = makeDeps(new Date('2026-12-30T12:03:00Z'));
      await nodeWrite(dPlace);
      nodeVerify(dPlace);
      nodePlace(dPlace);

      const afterPlace = readLedger(dPlace);
      const eventsAfterPlace = readEvents();
      const clashEvent = eventsAfterPlace.find(e => e.kind === 'clash-repairs');
      assert.ok(clashEvent, 'C3: MAIN_MERGE_CONFLICT repairs must go through the clash-repairs path');
      assert.deepEqual(clashEvent.go, ['LAND-REPAIR-64195'], 'C3: newest clash repair must be placed within clash_repairs_max=1');
      assert.equal(clashEvent.later, 1, 'C3: excess clash repair must be deferred by clash_repairs_max=1');
      assert.equal(afterPlace.goals['LAND-REPAIR-64194']?.wait?.code, 'clash-cap', 'C3: deferred clash repair must have wait.code=clash-cap');

      ctx.recorder.event('fleet.unfinished-check-asked-again', {
        c1AskedOnce: asked1.length,
        c1Host: afterTick1.pregates['64230']?.host,
        c2RepairGoal: repair64230?.id,
        c3ClashGo: clashEvent.go,
        c3ClashWait: afterPlace.goals['LAND-REPAIR-64194']?.wait?.code,
        e1NewHead: afterTick1.pregates['64231']?.head,
        starts,
      });

      return { ok: true };
    },
  },
];
