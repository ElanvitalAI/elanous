import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { runPrBookProof } from '../fleet/fleet-pr-book-out-of-the-turn.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Synthetic receipts exercise the landing decision; they are not HQ measurements.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-52672-REST-REMAINING',
  title: 'The existing PR book proof survives and landing requires a green receipt for the current head',
  async run({ universeRoot }) {
    const previous = await runPrBookProof(join(universeRoot, 'pr-book'));
    if (!previous.ok) return simWorldFailure('existing PR book proof failed', previous.reason);
    const head = 'b'.repeat(40), oldHead = 'a'.repeat(40);
    const pr: PrInfo = { number: 52672, head, title: 'PR book', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/kit/fleet-conductor/pr-book.ts'] };
    for (const kind of ['green', 'old', 'red'] as const) {
      const receipt: Receipt = { head: kind === 'old' ? oldHead : head, dir: universeRoot, rawDir: universeRoot, host: 'fixture', focused: ['src/kit/fleet-conductor/pr-book-out-of-the-turn.sim.test.ts'], ...(kind === 'red' ? { red: { failed: [{ name: 'changed-tsc', exit: 1 }] } } : {}) };
      const reads: string[] = [];
      const deps: LandDeps = {
        now: () => new Date('2026-12-25T00:00:00Z'), stateRoot: join(universeRoot, kind), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr,
        receipt: (number, wanted) => { reads.push(`${number}:${wanted}`); return number === pr.number && wanted === receipt.head ? receipt : null; },
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw new Error('unexpected land in dry run'); }, post: () => {}, record: () => {},
      };
      const result = await tickLand(deps);
      const decision = result.decisions.find(d => d.pr === 52672);
      if (!reads.includes(`52672:${head}`) || result.error || (kind === 'green' ? decision?.action !== 'land' : decision?.action === 'land'))
        return simWorldFailure(`${kind} receipt decision incorrect`, JSON.stringify({ reads, decision, error: result.error }));
    }
    return { ok: true };
  },
}];
