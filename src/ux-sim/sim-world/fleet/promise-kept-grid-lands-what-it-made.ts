// PROMISE-KEPT-GRID-LANDS-WHAT-IT-MADE — the retained gathered branch goes through the
// conductor's shipped settlement door.  The outside shipment service is fake: its
// check/review/landing result is the network boundary, while lendLoop and settle are real.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bookPath, lendLoop, type ChunkShipment, type ChunkShipmentResult, type LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { loadFleetConductorPolicy, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from './grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const SHA = 'a'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-GRID-LANDS-WHAT-IT-MADE',
  title: 'A gathered chunk lands or returns to its captain on the same branch',
  async run(ctx) {
    const policy = loadFleetConductorPolicy();
    const runCase = async (name: string, refuseFirst: boolean) => {
      const root = join(ctx.universeRoot, `seed-${ctx.seed}-${name}`), dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = Date.parse('2026-12-27T00:00:00Z') + ctx.seed * 60_000;
      const goal = name === 'accepted' ? `GRID-${ctx.seed}` : `GRID-REFUSED-${ctx.seed}`;
      const envelope = plainWork({ do: `Gather ${goal}.`, write: [`src/${goal}.ts`], done: [{ id: 'C1', text: 'the gathered branch is landed' }] });
      const id = envelopeId(envelope), ledger = join(dir, 'ledger.json');
      writeFileSync(ledger, JSON.stringify({ goals: { [goal]: { id: goal, status: 'verified' } }, batches: {}, pregates: {} }));
      const shipments: ChunkShipment[] = [], notices: string[] = [];
      let attempts = 0;
      const shipChunk = async (shipment: ChunkShipment): Promise<ChunkShipmentResult> => {
        shipments.push(shipment); attempts++;
        assert.equal(shipment.branch, `grid/${shipment.batch}`, 'the guarded path must retain the captain branch');
        assert.equal(shipment.head, SHA, 'the guarded path must ship the gathered head');
        if (refuseFirst && attempts === 1) return { outcome: 'retry', pr: 7000 + ctx.seed, head: SHA, detail: 'cheap-check red: core finding needs repair' };
        // Network/check clock/reviewer/landing are outside this scene.  The real
        // product has already reached this port from settle through lendLoop.
        return { outcome: 'landed', pr: 7000 + ctx.seed, head: SHA, detail: 'check=green review=core-pass land=guarded' };
      };
      const fresh = (): ConductorDeps => ({
        dir, runId: `promise-${ctx.seed}-${name}`, now: new Date(now),
        policy: { ...policy, grid: { ...policy.grid, lend: { ...policy.grid.lend, atOnce: 1, perDay: 10, loopSec: 1, minutes: 1, pieces: 1 } } },
        ports: { clock: () => now, mail: (_key: string, _from: string, to: string, body: string) => { notices.push(`${to}:${body}`); return true; } } as never,
      });
      const p: LendPorts = {
        plan: () => null, load: () => 0, wait: async () => {}, keepFor: () => true, shipChunk,
        notifyCaptain: (shipment, result) => { notices.push(`${shipment.captain}:${result.outcome}:${result.pr ?? 'none'}:${result.detail}`); },
        saveBook: (batch, book) => writeFileSync(bookPath({ dir }, batch), JSON.stringify(book)),
        work: async (_taken, ask) => ({ chunk: { batch: ask.batch, captain: ask.captain, base: SHA, places: 1, tries: 1, envelopes: [envelope] }, goals: { [id]: [goal] } }),
        carry: async ask => {
          const file = bookPath({ dir }, ask.batch);
          const old = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : ask as unknown as Record<string, unknown>;
          const book = { ...old, ...ask, gathered: { branch: `grid/${ask.batch}`, head: SHA }, seats: [], running: {}, done: [] };
          writeFileSync(file, JSON.stringify(book));
          // carryChunk returns an ended captain book to its shipped caller.  The
          // persisted book is deliberately separate: settle clears only its old
          // terminal marker when shipment is refused.
          return { ...book, over: 'the captain has ended' } as never;
        },
        tell: () => {},
      };
      const call = () => lendLoop(fresh, p);
      if (refuseFirst) {
        await assert.rejects(call, /was not landed: cheap-check red/u);
        assert.equal(attempts, 1);
        const first = JSON.parse(readFileSync(bookPath({ dir }, shipments[0]!.batch), 'utf8'));
        // The book is found by the actual batch name, not a prewritten answer.
        assert.equal(first.over, undefined, `expected a live captain book after refusal; observed over=${String(first.over)}`);
        assert.deepEqual(first.gathered, { branch: shipments[0]!.branch, head: SHA });
        await call();
        assert.equal(attempts, 2);
        assert.equal(shipments[1]!.branch, shipments[0]!.branch, 'repair must stay on the same branch');
        assert.equal(shipments[1]!.head, shipments[0]!.head, 'repair must start from the same gathered head');
        assert.equal(notices.length, 2, 'the captain hears refusal and landing');
        assert.match(notices[0]!, /needs repair/u);
        assert.match(notices[1]!, /landed/u);
        return { batch: shipments[0]!.batch, goal, branch: shipments[0]!.branch };
      }
      await call();
      assert.equal(shipments.length, 1, 'one gathered branch must make one shipment');
      assert.equal(notices.length, 1, 'the captain hears exactly one outcome');
      assert.match(notices[0]!, /landed:7\d{3}/u);
      return { batch: shipments[0]!.batch, goal, branch: shipments[0]!.branch };
    };

    const accepted = await runCase('accepted', false);
    const refused = await runCase('refused', true);
    assert.equal(accepted.goal, `GRID-${ctx.seed}`);
    assert.equal(refused.goal, `GRID-REFUSED-${ctx.seed}`);
    ctx.recorder.event('chunk.pr', { branch: accepted.branch, head: SHA, pr: 7000 + ctx.seed });
    ctx.recorder.event('chunk.outcome', { check: 'green', review: 'core-pass', land: 'guarded', captain: 'notified' });
    ctx.recorder.event('chunk.retry', { branch: refused.branch, sameBranch: true, captain: 'notified' });
    return { ok: true as const };
  },
}];
