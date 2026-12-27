// PROMISE-KEPT-M5-BODY-SUCCESS-RATE-WEIGHT — The code does what M5-BODY-SUCCESS-RATE-WEIGHT promised
// Verifies through the shipped entry (`runElanImplementTick`) and real tick:
// C1/U1: Repeated selections among three bodies with different recent success rates in a tier sample by weight and favor higher rates,
//        recording each selected body's success rate and selection weight on every lease/relet row.
// E1: Bodies without recent history remain distinct from 0% and 100% success and record explicit no-history status + weight on lease/relet rows.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadElanImplementPolicy, type CellView, type PrView } from '../../../kit/elan-implement/index.js';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PROMISE-KEPT-M5-BODY-SUCCESS-RATE-WEIGHT',
    title: 'The code does what M5-BODY-SUCCESS-RATE-WEIGHT promised',
    async run(ctx) {
      try {
        const base = loadElanImplementPolicy();
        const actor = base.actors[0]!;
        const epoch = new Date('2026-12-21T03:00:00Z');

        // 1. C1 / U1: Three bodies in one tier with distinct recent success rates (0.2, 0.5, 0.8) sampled repeatedly.
        {
          const root = join(ctx.universeRoot, 'weighted-three');
          const home = implementHome(root, actor);
          mkdirSync(home, { recursive: true });
          const history = [
            ...Array.from({ length: 1 }, () => ({ at: epoch.toISOString(), do: 'harvest', body: 'low' })),
            ...Array.from({ length: 4 }, () => ({ at: epoch.toISOString(), do: 'giveup', body: 'low' })),
            ...Array.from({ length: 2 }, () => ({ at: epoch.toISOString(), do: 'harvest', body: 'mid' })),
            ...Array.from({ length: 2 }, () => ({ at: epoch.toISOString(), do: 'giveup', body: 'mid' })),
            ...Array.from({ length: 4 }, () => ({ at: epoch.toISOString(), do: 'harvest', body: 'high' })),
            ...Array.from({ length: 1 }, () => ({ at: epoch.toISOString(), do: 'giveup', body: 'high' })),
          ];
          writeFileSync(join(home, 'ledger.jsonl'), history.map(r => JSON.stringify(r)).join('\n') + '\n');
          const bodies = ['low', 'mid', 'high'].map(id => ({ id, door: 'main-thread' as const, lineage: id, kinds: ['repair' as const], stallMin: 1 }));
          const policy = { ...base, bodies, order: { ...base.order, repair: [['low', 'mid', 'high']] }, perTickMax: 60, activeMax: 60 };
          const updatedAt = new Date(epoch.getTime() - (base.unpulledMin + 1) * 60_000).toISOString();
          const cells: CellView[] = Array.from({ length: 60 }, (_, idx) => ({ id: `${base.cellPrefix}${idx + 1}`, status: 'yellow', updatedAt }));
          const openPrs = new Map<number, PrView>(cells.map((_, idx) => [idx + 1, { number: idx + 1, head: 'a'.repeat(40), branch: `fixture-${idx + 1}` }]));
          let seq = 0;
          const port: BodyDoorPort = { async start() { seq++; return { run: `run-${seq}` }; }, async observe() { return { state: 'working' }; }, async stop() {} };
          const world: ElanImplementWorld = {
            now: () => epoch,
            board: () => ({ version: 'fixture', cells }),
            openPrs: () => openPrs,
            commitsSince: () => 0,
            weights: () => ({}),
            doors: { 'main-thread': port, 'harness-child': port, subagent: port },
          };
          const tick = await runElanImplementTick(root, actor, world, policy);
          assert.equal(tick.status, 'ok', tick.lines.join(' / '));
          const leaseRows = readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
            .map(l => JSON.parse(l) as Record<string, unknown>).filter(r => r.do === 'lease');
          assert.equal(leaseRows.length, 60);
          const expectedRates: Record<string, number> = { low: 0.2, mid: 0.5, high: 0.8 };
          const counts = { low: 0, mid: 0, high: 0 };
          for (const row of leaseRows) {
            const body = String(row.body);
            assert.ok(body === 'low' || body === 'mid' || body === 'high', `unexpected body ${body}`);
            counts[body]++;
            assert.equal(row.historyStatus, 'measured', `expected measured historyStatus on lease row: ${JSON.stringify(row)}`);
            assert.equal(row.successRate, expectedRates[body], `expected successRate ${expectedRates[body]} on lease row: ${JSON.stringify(row)}`);
            assert.equal(row.weight, expectedRates[body], `expected weight ${expectedRates[body]} on lease row: ${JSON.stringify(row)}`);
          }
          assert.ok(counts.low > 0 && counts.mid > 0 && counts.high > 0, `expected all 3 bodies sampled by weight, got ${JSON.stringify(counts)}`);
          assert.ok(counts.high > counts.mid && counts.mid > counts.low, `expected higher rate favored (high > mid > low), got ${JSON.stringify(counts)}`);
          ctx.recorder.event('promise-kept.weighted-three', counts);
        }

        // 2. E1 + relet row: No-history body distinct from 0% and 100%, and relet row records no-history status + weight.
        {
          const root = join(ctx.universeRoot, 'no-history-relet');
          const home = implementHome(root, actor);
          mkdirSync(home, { recursive: true });
          let now = epoch.getTime();
          const at = new Date(now).toISOString();
          writeFileSync(join(home, 'ledger.jsonl'), [
            { at, do: 'giveup', body: 'poor' },
            { at, do: 'harvest', body: 'rich' },
          ].map(r => JSON.stringify(r)).join('\n') + '\n');
          const bodies = [
            { id: 'starter', door: 'main-thread' as const, lineage: 'starter', kinds: ['repair' as const], stallMin: 1 },
            { id: 'poor', door: 'harness-child' as const, lineage: 'poor', kinds: ['repair' as const], stallMin: 1 },
            { id: 'unknown', door: 'harness-child' as const, lineage: 'unknown', kinds: ['repair' as const], stallMin: 1 },
          ];
          const policy = { ...base, bodies, order: { ...base.order, repair: [['starter'], ['poor', 'unknown']] }, successPrior: 0.5 };
          const cellId = `${base.cellPrefix}99`;
          const cell: CellView = { id: cellId, status: 'yellow', updatedAt: new Date(now - (base.unpulledMin + 1) * 60_000).toISOString() };
          let ended = false;
          let seq = 0;
          const port: BodyDoorPort = {
            async start() { seq++; return { run: `relet-run-${seq}` }; },
            async observe() { return { state: ended ? 'ended' : 'working' }; },
            async stop() {},
          };
          const world: ElanImplementWorld = {
            now: () => new Date(now),
            board: () => ({ version: 'fixture', cells: [cell] }),
            openPrs: () => new Map([[99, { number: 99, head: 'b'.repeat(40), branch: 'fixture-99' }]]),
            commitsSince: () => 0,
            weights: () => ({}),
            doors: { 'main-thread': port, 'harness-child': port, subagent: port },
          };
          const t1 = await runElanImplementTick(root, actor, world, policy);
          assert.equal(t1.status, 'ok', t1.lines.join(' / '));
          ended = true;
          now += 60_000;
          for (let i = 0; i < policy.stallTicks; i++) {
            const t2 = await runElanImplementTick(root, actor, world, policy);
            assert.equal(t2.status, 'ok', t2.lines.join(' / '));
          }
          const rows = readFileSync(join(home, 'ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean)
            .map(l => JSON.parse(l) as Record<string, unknown>);
          const starterLease = rows.find(r => r.do === 'lease' && r.cell === cellId && r.body === 'starter');
          assert.ok(starterLease, `expected starter lease row: ${JSON.stringify(rows)}`);
          assert.equal(starterLease.historyStatus, 'no-history');
          assert.equal(starterLease.successRate, null);
          assert.equal(starterLease.weight, 0.5);

          const reletRow = rows.find(r => r.do === 'relet' && r.cell === cellId && r.body === 'unknown');
          assert.ok(reletRow, `expected relet to unknown over 0% poor: ${JSON.stringify(rows)}`);
          assert.equal(reletRow.historyStatus, 'no-history');
          assert.equal(reletRow.successRate, null);
          assert.equal(reletRow.weight, 0.5);
          ctx.recorder.event('promise-kept.no-history-relet', { starterLease, reletRow });
        }

        ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
        return { ok: true };
      } catch (error) {
        if (error instanceof assert.AssertionError) return simWorldFailure(error.message);
        throw error;
      }
    },
  },
];
