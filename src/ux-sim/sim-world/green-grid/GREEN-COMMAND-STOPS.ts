import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runGreenCommand } from '../../../kit/grid/green-command.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import type { CarryBook } from '../../../kit/grid/carry.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { greenLendFresh, liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { lendSeats, returnSeats } from '../../../kit/fleet-conductor/seat-lease.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { world } from '../fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-STOPS', title: 'A width change controls starts while chunks keep running', async run(ctx) {
  const q = world(ctx.universeRoot, 'command-stops', piece => piece === 0 ? { settled: 'agreed' } : null, { policy: { loopSec: 900, atOnce: 1 } }); q.w.silent = true;
  const root = join(ctx.universeRoot, 'command-stops');
  const cells = Array.from({ length: 80 }, (_, i) => ({ cell: `CELL-${String(i).padStart(2, '0')}`, branch: 'find-lines' as const, why: 'not measured', organ: 'test', parts: 1, proven: 0 }));
  const rules = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/green-command.yaml'), 'utf8')) as { hq_load: number; hour_usd: number; day_usd: number; share: number; door_concurrency: number; door_attempts: number; door_min: number; door_cells: number; steps: Record<string, { chunks: number; cells: number; sample: number; captain_share: number; all_share: number }> };
  const steps = Object.entries(rules.steps).map(([n, s]) => ({ step: Number(n), chunks: s.chunks, cells: s.cells, hqLoad: rules.hq_load, captainShare: s.captain_share, allShare: s.all_share })), wide = steps.find(s => s.step === 3)!;
  const facts = () => ({ stepMax: steps.length, valuesError: null, ledgerError: null, hourSpent: 0, daySpent: 0, runningCost: 0, nextCost: 0, hourLimit: rules.hour_usd, dayLimit: rules.day_usd, hqLoad: 0, maxLoad: rules.hq_load, brainRoom: true, branch: 'find-lines' as const, falseAtFloor: false, cause: null });
  const plan = async (width: number) => { const written = await setOpsValue({ key: 'green-command.yaml#width', value: width, by: 'OP', why: 'synthetic scene' }, { stateRoot: root, now: new Date(q.w.now) }); assert.ok(written.ok, written.error); return runGreenCommand({ root, now: () => q.w.now, state: () => { const done = new Set(q.rows().filter(r => !!r.end).flatMap(r => Object.keys(r.goals))), left = cells.filter(c => !done.has(c.cell)); return { at: q.w.now, main: 'main', yellow: left.length, cells: left, tookMs: 0, unavailable: [] }; }, ended: () => [],
    doors: { dir: join(root, 'doors'), now: () => q.w.now, hosts: () => [], start: () => {}, answer: () => 'gone', store: () => {} }, doorPolicy: { doors: rules.door_concurrency, attempts: rules.door_attempts, doorMs: rules.door_min * 60_000, cells: rules.door_cells },
    history: { step: 3, changedAt: q.w.now, outcomes: [], lowered: [], lost: [] }, policy: { sample: rules.steps['3']!.sample, share: rules.share, stepMax: steps.length }, steps, width,
    taken: { running: q.rows().filter(r => !r.end).map(r => Object.keys(r.goals)), measuring: [], make: names => ({ cells: names, omitted: [] }) }, startFacts: facts }); };
  const live = liveLend(q.d);
  const starts: string[] = [], shares: unknown[] = [], waits: Array<() => void> = [], carry = q.p.carry;
  Object.assign(q.p, {
    plan: live.plan,
    work: async (_taken: ReadonlySet<string>, o: { batch: string; captain: string; places: number; plan?: { cells: readonly string[] } }) => {
      if (!o.plan?.cells.length) return 'no planned chunk';
      const e = envelope({ do: `Chunk ${o.batch}` });
      return { chunk: { batch: o.batch, captain: o.captain, base: 'a'.repeat(40), places: o.places, tries: 1, envelopes: [e] }, goals: { [envelopeId(e)]: o.plan.cells } };
    },
    wait: () => new Promise<void>(resolve => { waits.push(resolve); }),
    carry: async (...args: Parameters<typeof carry>) => { starts.push(args[0].batch); shares.push(args[0].shares); return carry(...args); },
  });
  const flush = async () => { for (let i = 0; i < 200; i++) await new Promise<void>(resolve => { setImmediate(resolve); }); };
  const tick = async () => { q.w.now += 60_000; for (const resolve of waits.splice(0)) resolve(); await flush(); };
  const drain = async (run: Promise<unknown>, label: string) => { let done = false; void run.finally(() => { done = true; }); for (let i = 0; !done && i < 50; i++) await tick(); assert.ok(done, `${label}: the running window ends; waits=${waits.length}; starts=${starts.length}; active=${q.rows().filter(r => !r.end).length}`); await run; };
  let active: Promise<unknown> | undefined;
  try {
    await plan(1); active = q.loop(); await flush(); assert.equal(starts.length, 1, 'the first planned chunk starts');
    await plan(0); await tick(); assert.equal(starts.length, 1, 'stop prevents another start within one minute');
    q.w.silent = false; await drain(active, 'stopped'); assert.equal(q.rows().filter(r => !!r.end).length, 1, 'the running chunk ends');
    q.next(); q.w.silent = true; await plan(1); active = q.loop(); await flush(); assert.equal(starts.length, 2, 'the next planned chunk starts');
    const widened = await plan(3); await tick(); assert.equal(starts.length, 4, 'two more start after the wider plan'); assert.deepEqual(shares.slice(2), [{ captainShare: wide.captainShare, allShare: wide.allShare }, { captainShare: wide.captainShare, allShare: wide.allShare }]);
    const activeCells = q.rows().filter(r => !r.end).flatMap(r => Object.keys(r.goals)); assert.equal(new Set(activeCells).size, activeCells.length, 'no cell is in two chunks');
    const fresh = greenLendFresh(q.d, live.plan!); fresh(); q.w.silent = false;
    for (let i = 0; i < 15 && q.rows().filter(r => !!r.end).length < 2; i++) await tick();
    assert.ok(q.rows().filter(r => !!r.end).length >= 2, 'a widened chunk ends'); assert.equal(starts.length, 4, 'an unchanged plan does not start the same cells again');
    await plan(0); await drain(active, 'widened');
    const held: { captain: string; seats: Awaited<ReturnType<typeof lendSeats>>['seats'] }[] = [];
    for (const captain of ['a', 'b', 'c']) held.push({ captain, seats: (await lendSeats(fresh(), captain, { batch: `test-${captain}`, want: 8, until: q.w.now + 60_000 })).seats });
    assert.equal(Object.values(readLedger(q.d()).lent ?? {}).reduce((n, s) => n + s.places, 0), Math.floor(q.w.hosts.length * 8 * wide.allShare), 'the actual seat ledger enforces the wider total share');
    for (const h of held) await returnSeats(fresh(), h.captain, h.seats);
    const count = q.rows().length; q.w.now += opsNumber('green-command.yaml#plan_min', root) * 60_000 + 1;
    assert.match(String(live.plan!()), /old or unreadable/u); assert.match(String((await q.loop()).waits), /old or unreadable/u); assert.equal(q.rows().length, count, 'an old plan starts no chunk');
    const again = world(ctx.universeRoot, 'plan-replay', () => null, { policy: { loopSec: q.w.lend.loopSec } }), replayRoot = join(ctx.universeRoot, 'plan-replay');
    const replayPlan = { ...widened.plan, at: again.w.now, chunks: widened.plan.chunks.slice(0, 1) };
    Object.assign(again.p, {
      plan: () => ({ plan: replayPlan, atOnce: 1 }),
      work: async (_taken: ReadonlySet<string>, o: { batch: string; captain: string; places: number; plan?: { cells: readonly string[] } }) => {
        if (!o.plan) return 'no planned chunk'; const e = envelope({ do: `Chunk ${o.batch}` });
        return { chunk: { batch: o.batch, captain: o.captain, base: 'a'.repeat(40), places: o.places, tries: 1, envelopes: [e] }, goals: { [envelopeId(e)]: o.plan.cells } };
      },
      wait: () => new Promise<void>(resolve => { setImmediate(() => { again.w.now += 60_000; resolve(); }); }),
      carry: async (ask: { batch: string }) => { const book = JSON.parse(readFileSync(join(replayRoot, 'loop-agents/grid', `${ask.batch}.json`), 'utf8')) as CarryBook; book.rows = [{ envelope: envelopeId(book.chunk.envelopes[0]!), settled: 'agreed' }]; book.over = 'finished'; return book; },
    });
    await again.loop(); assert.equal(again.rows().length, 1, 'the same plan cannot lend a finished chunk twice');
    const duplicate = world(ctx.universeRoot, 'duplicate-plan', () => null, { policy: { loopSec: q.w.lend.loopSec } }), duplicateRoot = join(ctx.universeRoot, 'duplicate-plan');
    Object.assign(duplicate.p, {
      plan: () => ({ plan: replayPlan, atOnce: 1 }),
      work: async (_taken: ReadonlySet<string>, o: { batch: string; captain: string; places: number }) => {
        const a = envelope({ do: 'First' }), b = envelope({ do: 'Second' }), cell = replayPlan.chunks[0]!.cells[0]!;
        return { chunk: { batch: o.batch, captain: o.captain, base: 'a'.repeat(40), places: o.places, tries: 1, envelopes: [a, b] }, goals: { [envelopeId(a)]: [cell], [envelopeId(b)]: [cell] } };
      },
      wait: () => new Promise<void>(resolve => { setImmediate(() => { duplicate.w.now += 60_000; resolve(); }); }),
      carry: async (ask: { batch: string }) => { const book = JSON.parse(readFileSync(join(duplicateRoot, 'loop-agents/grid', `${ask.batch}.json`), 'utf8')) as CarryBook; book.over = 'finished'; return book; },
    });
    const refused = await duplicate.loop(); assert.match(String(refused.stopped ?? refused.waits), /does not match the plan/u); assert.equal(duplicate.rows().length, 0, 'a cell cannot be in two envelopes');
    return { ok: true };
  } catch (error) {
    q.w.silent = false; let diff = saw(error);
    if (active) { try { await plan(0); await drain(active, 'cleanup'); } catch (cleanup) { diff += `; cleanup: ${saw(cleanup)}`; } }
    return { ok: false, reason: 'width did not control the running loop', diff };
  }
} }];
