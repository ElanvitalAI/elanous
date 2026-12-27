// DSP-TICK-READS-ONCE — DSP tick reads each ledger at most once across children while recheck reads fresh WIP.
// C1: At most one full-ledger read per tick across DSP observe/act/recheck/supply children (land-graph/ledger.jsonl,
//     fed-state/facts.jsonl, resource-ledger/events.jsonl).
// E1: Recheck right before an action (`fresh = true`) still sees newly claimed cells and newly landed PRs.
// U1: Synthetic 12-23 HQ-shaped multi-thousand-row ledgers with multiple hands in one DSP tick.
import { spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { recordFact } from '../../../fed-state/ledger.js';
import { measureHandPool } from '../../../kit/hand-pool-scale/live.js';
import { HAND_POOL_SOURCE } from '../../../kit/hand-pool-scale/index.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { liveDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { addItem, swapOwnerIf } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { writeSchedule } from '../../../release-loop/feature-store.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { resetRoomViewMemory } from '../../../resource-ledger/room-view.js';
import { readWorldHostBrains } from '../../../resource-ledger/world-summary.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AT = '2026-12-23T06:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DSP-TICK-READS-ONCE',
    title: 'DSP tick reads each ledger at most once across children while recheck reads fresh WIP',
    async run(ctx) {
      const nowMs = Date.parse(AT);
      const tick = new Date(nowMs);
      const universe = join(ctx.universeRoot, `dsp-reads-${Math.floor(ctx.random() * 1e9)}`);
      mkdirSync(universe, { recursive: true });

      const landDir = join(universe, 'land-graph');
      const landLedgerPath = join(landDir, 'ledger.jsonl');
      const fedDir = join(universe, 'fed-state');
      const factsPath = join(fedDir, 'facts.jsonl');
      mkdirSync(landDir, { recursive: true });
      mkdirSync(fedDir, { recursive: true });

      // U1: 12-23 HQ-shaped synthetic ledgers (thousands of noise rows + active rows)
      ctx.recorder.step('seed-12-23-hq-ledgers');
      const landNoise = Array.from({ length: 1500 }, (_, i) =>
        JSON.stringify({ at: AT, event: 'decision', pr: 10000 + i, head: 'a'.repeat(40), action: 'hold', why: 'noise' }),
      );
      landNoise.push(JSON.stringify({ at: AT, event: 'landed', pr: 990011, head: 'b'.repeat(40), doneAt: AT }));
      writeFileSync(landLedgerPath, `${landNoise.join('\n')}\n`);

      const priorTs = new Date(nowMs - 36 * 3_600_000).toISOString();
      const recentTs = new Date(nowMs - 10 * 60_000).toISOString();
      const mailNoise = Array.from({ length: 1500 }, (_, i) =>
        JSON.stringify({ ts: priorTs, type: 'mail', seat: `HAND-${i % 10}`, state: 'sent', ref: `msg:${i}` }),
      );
      writeFileSync(factsPath, `${mailNoise.join('\n')}\n`);
      recordFact({ ts: priorTs, type: 'hand', state: 'opened', source: HAND_POOL_SOURCE, seat: 'HAND-01', provider: 'openai-codex', model: 'gpt-5' }, factsPath);
      recordFact({ ts: recentTs, type: 'work', state: 'claimed', seat: 'HAND-02', cell: 'CELL-R1' }, factsPath);

      const resLedgerPath = resourceLedgerPath(universe);
      mkdirSync(dirname(resLedgerPath), { recursive: true });
      const schema = loadHostTagSchema();
      const hostWrite = writeHost({
        op: 'add',
        host: 'hq-sim',
        by: schema.guardianWriters[0]!,
        reason: ctx.scenarioId,
        addTags: ['brain:codex'],
      }, { now: tick, ledgerPath: resLedgerPath, schema });
      if (hostWrite.result !== 'applied') return simWorldFailure('fixture-host-write', hostWrite.why);
      const hbNoise = Array.from({ length: 400 }, (_, i) =>
        JSON.stringify({ event: 'world-sweep', at: AT, by: 'loop:guardian', scope: `sim-${i % 5}`, ok: true, appeared: [], gone: [], beats: {}, counts: {} }),
      );
      appendFileSync(resLedgerPath, `${hbNoise.join('\n')}\n`);

      const prevConfig = getElanousConfigDirOverride();
      setElanousConfigDir(universe, 'programmatic');
      const fullReadCounts = { land: 0, facts: 0, resOpen: 0 };
      const realReadFileSync = fs.readFileSync;
      const realOpenSync = fs.openSync;
      const readSpy = spyOn(fs, 'readFileSync').mockImplementation(((pathArg: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => {
        const p = String(pathArg);
        if (p === landLedgerPath) fullReadCounts.land += 1;
        if (p === factsPath) fullReadCounts.facts += 1;
        return (realReadFileSync as (...a: unknown[]) => unknown)(pathArg, ...rest) as ReturnType<typeof fs.readFileSync>;
      }) as typeof fs.readFileSync);
      const openSpy = spyOn(fs, 'openSync').mockImplementation(((pathArg: Parameters<typeof fs.openSync>[0], ...rest: unknown[]) => {
        if (String(pathArg) === resLedgerPath) fullReadCounts.resOpen += 1;
        return (realOpenSync as (...a: unknown[]) => unknown)(pathArg, ...rest) as ReturnType<typeof fs.openSync>;
      }) as typeof fs.openSync);

      try {
        const board = '9.9.1';
        writeSchedule(board, { cutAt: new Date(nowMs + 6 * 3_600_000).toISOString() }, 'SIM', universe);
        setBoard({ to: board, by: 'OP', cause: 'sim DSP-TICK-READS-ONCE', ledgerRoot: universe });
        for (const id of ['CELL-A', 'CELL-B', 'CELL-PR-1', 'CELL-PR-2']) {
          addItem(board, { id, title: `${id} ready`, priority: 'P1', doneCriterion: `${id} test passes` });
        }
        // Assign CELL-PR-1 with an open PR that is already landed in land-graph/ledger.jsonl (990011)
        // and CELL-PR-2 with an open PR not yet landed (990022) so isPrMerged/landedPrSet is exercised.
        const prRows: Record<string, unknown>[] = [
          { number: 990011, headRefOid: 'a'.repeat(40), headRefName: 'hand-1/cell-pr-1', title: 'CELL-PR-1', body: '작성: HAND-01\n칸: CELL-PR-1', isDraft: false, updatedAt: AT },
          { number: 990022, headRefOid: 'c'.repeat(40), headRefName: 'hand-2/cell-pr-2', title: 'CELL-PR-2', body: '작성: HAND-02\n칸: CELL-PR-2', isDraft: true, updatedAt: AT },
        ];
        const slowReads = { receipts: 0, lanes: 0 };
        const io = {
          readOpenPrs: () => prRows.map(r => ({ ...r })),
          receipts: () => { slowReads.receipts += 1; return []; },
          verdicts: () => [],
          lanes: () => { slowReads.lanes += 1; return undefined; },
          active: () => null,
        };
        const deps = liveDeps(universe, undefined, { workNextContext: (ms) => liveWorkNextContext(ms, io) });

        // C1 part 1: DSP observe + act across multiple hands must not do >1 full read of land-graph/ledger.jsonl
        ctx.recorder.step('dsp-observe-and-recheck-land-ledger');
        const seats = ['HAND-01', 'HAND-02', 'HAND-03', 'HAND-04', 'HAND-05'];
        for (const seat of seats) {
          deps.dispatchBlock!(seat, tick, false);
        }
        const block1 = deps.dispatchBlock!('HAND-01', tick, true);
        const block2 = deps.dispatchBlock!('HAND-02', tick, true);
        if (block1 !== null) return simWorldFailure('landed-pr-still-blocked', `HAND-01 PR #990011 is landed in ledger, expected null, got ${block1}`);
        if (!block2 || !/open PR #990022/u.test(block2)) return simWorldFailure('open-pr-not-blocked', `HAND-02 PR #990022 is open, expected WIP block, got ${String(block2)}`);

        // E1: right before an action, another actor claims CELL-A for HAND-03 and lands PR #990022 in land-graph;
        // recheck (fresh = true) must see both changes immediately while slow facts stay cached.
        ctx.recorder.step('recheck-sees-fresh-claim-and-landed-pr');
        const claimed = swapOwnerIf(board, 'CELL-A', { expectedOwner: null, to: 'HAND-03', actor: 'HAND-03', reason: 'sim: claimed before recheck' });
        if (claimed.outcome !== 'swapped') return simWorldFailure('fixture-claim-failed', claimed.outcome);
        appendFileSync(landLedgerPath, `${JSON.stringify({ at: AT, event: 'landed', pr: 990022, head: 'c'.repeat(40), doneAt: AT })}\n`);
        const fresh3 = deps.dispatchBlock!('HAND-03', tick, true);
        const fresh2 = deps.dispatchBlock!('HAND-02', tick, true);
        if (!fresh3 || !/WIP 1 — continue your own cell CELL-A/u.test(fresh3)) {
          return simWorldFailure('recheck-missed-claim', `recheck for HAND-03 did not see fresh claim CELL-A: ${String(fresh3)}`);
        }
        if (fresh2 !== null) {
          return simWorldFailure('recheck-missed-landed-pr', `recheck for HAND-02 did not see newly landed PR #990022: ${String(fresh2)}`);
        }
        if (slowReads.lanes > 1 || slowReads.receipts > 2) {
          return simWorldFailure('recheck-reread-slow-facts', `slow facts re-read: lanes=${slowReads.lanes}, receipts=${slowReads.receipts}`);
        }
        if (fullReadCounts.land > 0) {
          return simWorldFailure('land-ledger-full-read-repeated', `land-graph/ledger.jsonl readFileSync full-read count=${fullReadCounts.land} (expected 0 via incremental index)`);
        }

        // C1 part 2: measureHandPool (spawn-hand child) must not slurp full fed-state/facts.jsonl
        ctx.recorder.step('hand-pool-scale-no-full-facts-read');
        const poolTick = await measureHandPool({
          now: nowMs,
          ledger: factsPath,
          stateRoot: universe,
          implCap: 4,
          pool: [
            { seat: 'HAND-01', home: 'TC', state: 'working', model: 'gpt-5', since: nowMs - 36 * 3_600_000 },
            { seat: 'HAND-02', home: 'TC', state: 'idle', model: 'gpt-5', since: nowMs - 60_000 },
          ],
        });
        if (fullReadCounts.facts > 0) {
          return simWorldFailure('facts-ledger-full-read', `fed-state/facts.jsonl readFileSync full-read count=${fullReadCounts.facts} (expected 0 via only/windowed read)`);
        }
        if (poolTick.facts.length === 0) {
          return simWorldFailure('hand-pool-facts-empty', 'measureHandPool returned 0 facts');
        }

        // C1 part 3: resource-ledger readWorldHostBrains across observe + recheck reads full ledger at most once
        ctx.recorder.step('resource-ledger-reads-once');
        resetRoomViewMemory();
        const brains1 = readWorldHostBrains(tick, resLedgerPath);
        const opensAfterFirst = fullReadCounts.resOpen;
        const brains2 = readWorldHostBrains(tick, resLedgerPath);
        const opensAfterSecond = fullReadCounts.resOpen;
        if (!brains1['hq-sim']?.includes('codex') || !brains2['hq-sim']?.includes('codex')) {
          return simWorldFailure('host-brains-missing', JSON.stringify({ brains1, brains2 }));
        }
        if (opensAfterFirst > 1 || opensAfterSecond > opensAfterFirst) {
          return simWorldFailure('resource-ledger-full-read-repeated', `resource ledger opened ${opensAfterFirst}x then ${opensAfterSecond}x`);
        }

        ctx.recorder.event('simkit.metric', {
          landFullReads: fullReadCounts.land,
          factsFullReads: fullReadCounts.facts,
          resourceLedgerOpens: opensAfterSecond,
          slowLanesReads: slowReads.lanes,
          slowReceiptsReads: slowReads.receipts,
        });
        return { ok: true };
      } finally {
        openSpy.mockRestore();
        readSpy.mockRestore();
        resetElanousConfigDir();
        if (prevConfig) setElanousConfigDir(prevConfig, 'programmatic');
      }
    },
  },
];
