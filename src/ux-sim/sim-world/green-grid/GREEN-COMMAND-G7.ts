import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { makeGreenChunk } from '../../../kit/grid/green-chunk.js';
import { runGreenCommand } from '../../../kit/grid/green-command.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { lockedHash, type LockedCell } from '../../../kit/grid/green-measure.js';
import { liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { world } from '../fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { hq } from './green-command-scenes.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-COMMAND-G7', title: 'A full brain does not stop the door and work resumes by itself', async run(ctx) {
  const root = join(ctx.universeRoot, 'brain'), old = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root;
  try {
    const q = world(ctx.universeRoot, 'brain', piece => piece === 0 ? { settled: 'agreed' } : null), door = hq(join(ctx.universeRoot, 'door'), { a: 'red', 'CELL-0': 'red', 'CELL-1': 'red' });
    const rules = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/green-command.yaml'), 'utf8')) as { hq_load: number; hour_usd: number; day_usd: number; share: number; door_concurrency: number; door_attempts: number; door_min: number; door_cells: number; steps: Record<string, { chunks: number; cells: number; sample: number }> };
    const steps = Object.entries(rules.steps).map(([step, s]) => ({ step: Number(step), chunks: s.chunks, cells: s.cells, hqLoad: rules.hq_load })), names = ['CELL-0', 'CELL-1'];
    const locked = names.map(cell => { const c: LockedCell = { cell, rows: [['C1', `${cell} is fixed`]], parts: [{ row: 'C1', part: 'it is fixed', kind: 'promise', event: 'it happens', expect: 'it holds' }], written_by: 'a', second_reader: 'b', at: 'now', sha256: '' }; c.sha256 = lockedHash(c); return c; });
    const make = (cells: readonly string[], batch: string, captain: string, places: number, busy: readonly string[]) => makeGreenChunk({ repo: door.repo, stateRoot: door.stampRoot, base: door.main, batch, captain, places, names: cells, busy, locked, evidenceOf: () => 'landed #1001' });
    const live = liveLend(q.d); Object.assign(q.p, { plan: live.plan,
      work: async (taken: ReadonlySet<string>, o: { batch: string; captain: string; places: number; plan?: { cells: readonly string[] } }) => {
        if (!o.plan) return 'no planned chunk'; const made = make(o.plan.cells, o.batch, o.captain, o.places, [...taken]);
        return { chunk: made.chunk, goals: Object.fromEntries(made.chunk.envelopes.map(e => [envelopeId(e), e.measurement!.locked.map(c => c.cell)])) };
      } });
    const ended = door.chunk('brainless', ['a']), cell = (name: string, branch: 'find-lines' | 'stale-stamp') => ({ cell: name, branch, why: 'needs work', organ: 'product', parts: 1, proven: 0 });
    const round = (brainRoom: boolean) => { door.w.now = q.w.now; return runGreenCommand({ root, now: () => q.w.now, state: () => ({ at: q.w.now, main: door.main, yellow: 3, cells: [cell('a', 'stale-stamp'), ...names.map(n => cell(n, 'find-lines'))], tookMs: 0, unavailable: [] }), ended: () => [ended], doors: door.ports,
      doorPolicy: { doors: rules.door_concurrency, attempts: rules.door_attempts, doorMs: rules.door_min * 60_000, cells: rules.door_cells }, history: { step: 1, changedAt: 0, outcomes: [], lowered: [], lost: [] }, policy: { sample: rules.steps['1']!.sample, share: rules.share, stepMax: steps.length }, steps, width: 1,
      taken: { running: q.rows().filter(r => !r.end).map(r => Object.keys(r.goals)), measuring: [], make: cells => { const made = make(cells, 'probe', 'probe-captain', q.w.lend.places, []); return { cells: made.chunk.envelopes.flatMap(e => e.measurement?.locked.map(c => c.cell) ?? []), omitted: made.omitted }; } },
      startFacts: branch => ({ stepMax: steps.length, valuesError: null, ledgerError: null, hourSpent: 0, daySpent: 0, runningCost: 0, nextCost: 0, hourLimit: rules.hour_usd, dayLimit: rules.day_usd, hqLoad: 0, maxLoad: rules.hq_load, brainRoom, branch, falseAtFloor: false, cause: null }) }); };
    for (let hour = 0; hour < 3; hour++) { const result = await round(false); assert.equal(result.plan.chunks.length, 0, 'brain work waits'); await q.loop(); assert.equal(q.rows().length, 0, 'no brain chunk starts'); q.w.now += 60 * 60_000; }
    assert.equal(door.stamps().length, 1, 'the independent door stamps while the brain is full');
    const resumed = await round(true); assert.ok(resumed.plan.chunks.length > 0, `a chunk is planned after recovery: ${JSON.stringify(resumed.plan)}`); await q.loop(); assert.ok(q.rows().length > 0, 'the next loop starts it without intervention');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'brain recovery did not continue', diff: saw(error) }; }
  finally { if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old; }
} }];
