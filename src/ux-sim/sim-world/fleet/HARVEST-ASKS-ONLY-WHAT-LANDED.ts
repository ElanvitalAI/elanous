// HARVEST-ASKS-ONLY-WHAT-LANDED — the harvest looks whether the pull requests it once claimed have landed. Main knows that; GitHub is asked only for
// the head of one that did: once, or twice when it is another head. Real: the harvest node, the claim ledger and its numbers. Synthetic: main, GitHub and the clock.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { appendHarvestRow, harvestPaths, parseHarvestRoutePolicy, readHarvestRows } from '../../../kit/fleet-harvest-route/index.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HARVEST-ASKS-ONLY-WHAT-LANDED', START = Date.parse('2026-12-24T00:00:00Z'), head = (n: number) => String(n).padStart(40, 'a');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A harvest asks GitHub about a claimed pull request only after main has it, once or twice, and never about the ones that wait',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'), dir = join(root, 'loop-agents/fleet-conductor'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    const policy = parseHarvestRoutePolicy(Bun.YAML.parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/fleet-harvest-route.yaml'), 'utf8'))), paths = harvestPaths(root, policy);
    for (let pr = 1; pr <= 60; pr++) appendHarvestRow(paths, { at: new Date(START).toISOString(), event: 'claim', harvester: 'fleet', pr, head: head(pr), granted: true });
    // 1-5 landed as claimed, 6-10 landed after another push, the others are open. GitHub does not answer for number 5 in the first two rounds.
    const main = new Set(Array.from({ length: 10 }, (_, i) => i + 1)), asked: number[] = []; let minute = 0, silent = true;
    const round = (withMain = true) => { asked.length = 0; nodeHarvest({ dir, now: new Date(START + ++minute * 60_000), runId: 'sim', policy: loadFleetConductorPolicy(), harvestRoute: { paths, policy }, ports: {
      ...(withMain ? { mergedOnMain: (pr: number) => main.has(pr) } : {}), hosts: () => [], boards: () => [], boardList: () => [], mail: () => true, readBatch: () => null,
      prView: (pr: number) => { asked.push(pr); if (silent && pr === 5) return null; return { state: main.has(pr) ? 'MERGED' : 'OPEN', isDraft: true, head: pr > 5 && pr <= 10 ? head(900 + pr) : head(pr) }; },
    } as unknown as ConductorPorts } as ConductorDeps); return [...asked]; };
    const landed = () => readHarvestRows(paths).filter(r => r.event === 'landed').map(r => r.pr);
    // C1 ten questions for sixty claims, and the two answers are kept apart: another head is not a landing of what was claimed.
    const first = round(); assert.deepEqual(first, [...main]); assert.deepEqual(landed(), [1, 2, 3, 4]);
    // E1 the one without an answer is asked again, and once more those with another head; then none.
    const second = round(); silent = false; const third = round(), fourth = round();
    assert.deepEqual([second, third, fourth, landed()], [[5, 6, 7, 8, 9, 10], [5], [], [1, 2, 3, 4, 5]]);
    // C2 a claim that lands later is still seen.
    main.add(11); assert.deepEqual([round(), landed().at(-1)], [[11], 11]);
    // E2 without a main to read, GitHub is asked as before.
    assert.equal(round(false).length, 49);
    ctx.recorder.event('questions', { first: first.length, second, third, fourth, landed: landed() });
    return { ok: true };
  },
}];
