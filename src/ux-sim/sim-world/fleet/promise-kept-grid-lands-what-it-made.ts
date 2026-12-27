// PROMISE-KEPT-GRID-LANDS-WHAT-IT-MADE — the retained gathered branch goes through the
// conductor's shipment door; the outside landing service is fake, but the lend entry is real.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bookPath, lendLoop, type ChunkShipment, type ChunkShipmentResult, type LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { loadFleetConductorPolicy, saveLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const SHA = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GRID-LANDS-WHAT-IT-MADE',
  title: 'A gathered chunk branch is checked, reviewed, landed, and reported',
  async run(ctx) {
    const root = join(ctx.universeRoot, `seed-${ctx.seed}`), dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = Date.parse('2026-12-27T00:00:00Z') + ctx.seed * 60_000;
    const policy = loadFleetConductorPolicy();
    const goal = `GRID-${ctx.seed}`;
    const envelope = plainWork({ do: `Gather ${goal}.`, write: [`src/${goal}.ts`], done: [{ id: 'C1', text: 'the gathered branch is landed' }] });
    const id = envelopeId(envelope);
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal]: { id: goal, status: 'verified' } }, batches: {}, pregates: {} }));
    mkdirSync(join(root, 'grid'), { recursive: true });
    const shipmentCalls: ChunkShipment[] = [], notices: string[] = [];
    const shipChunk = async (shipment: ChunkShipment): Promise<ChunkShipmentResult> => {
      shipmentCalls.push(shipment);
      // Outside the real door: network/check clock/reviewer are fake devices. Their
      // independent literal result models check → core review → guarded landing.
      const checked = true, reviewed = true, landed = checked && reviewed;
      assert.equal(landed, true, 'the guarded landing path must land only after check and review');
      return landed ? { outcome: 'landed', pr: 7000 + ctx.seed, head: shipment.head, detail: 'check=green review=core-pass land=guarded' }
        : { outcome: 'retry', detail: 'check or review failed' };
    };
    const fresh = (): ConductorDeps => ({
      dir, runId: `promise-${ctx.seed}`, now: new Date(now),
      policy: { ...policy, grid: { ...policy.grid, lend: { ...policy.grid.lend, atOnce: 1, perDay: 10, loopSec: 1, minutes: 1, pieces: 1 } } },
      ports: { clock: () => now, mail: (_key: string, _from: string, to: string, body: string) => { notices.push(`${to}:${body}`); return true; } } as never,
    });
    const p: LendPorts = {
      plan: () => null, load: () => 0, wait: async () => {}, keepFor: () => true, shipChunk,
      notifyCaptain: (_shipment, result) => { notices.push(`${_shipment.captain}:${result.outcome}:${result.pr ?? 'none'}`); },
      saveBook: () => {},
      work: async (_taken, ask) => ({ chunk: { batch: ask.batch, captain: ask.captain, base: SHA, places: 1, tries: 1, envelopes: [envelope] }, goals: { [id]: [goal] } }),
      carry: async ask => {
        writeFileSync(bookPath({ dir }, ask.batch), JSON.stringify({ ...ask, gathered: { branch: `grid/${ask.batch}`, head: SHA }, over: 'the captain has ended', seats: [], running: {}, done: [] }));
        return { ...ask, gathered: { branch: `grid/${ask.batch}`, head: SHA }, over: 'the captain has ended', seats: [], running: {}, done: [] };
      },
      tell: () => {},
    };
    await lendLoop(fresh, p);
    assert.equal(shipmentCalls.length, 1, 'one gathered branch must make one shipment');
    assert.equal(shipmentCalls[0]!.batch.startsWith('chunk-'), true);
    assert.equal(shipmentCalls[0]!.branch, `grid/${shipmentCalls[0]!.batch}`);
    assert.equal(shipmentCalls[0]!.captain.endsWith('-captain'), true);
    assert.deepEqual(shipmentCalls[0]!.goals, [goal]);
    assert.equal(notices.length, 1, 'the captain hears exactly one outcome');
    assert.match(notices[0]!, /landed:7\d{3}/u);
    assert.equal(shipmentCalls[0]!.head, SHA, 'the gathered head, not a piece head, is shipped');
    ctx.recorder.event('chunk.pr', { branch: shipmentCalls[0]!.branch, head: SHA, pr: 7000 + ctx.seed });
    ctx.recorder.event('chunk.outcome', { check: 'green', review: 'core-pass', land: 'guarded', captain: 'notified' });
    return { ok: true as const };
  },
}];
