import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, saveLedger, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { harvestOutcomes } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { parseBatchOut } from '../../../kit/fleet-conductor/index.js';
import { readRunTable } from '../../../kit/run-table/index.js';
import { walkStep } from '../../../kit/run-table/walks.js';
import { runBodyWrap } from '../../../worker/body-wrap.js';
import type { SimWorldScenario } from '../types.js';

const NOW = new Date('2026-12-23T12:30:00.000Z');

/** The real graph over a step that refuses `words` `times` times. The line is what a body puts in front of its answer. */
async function walk(at: string, words: string, times: number): Promise<string> {
  const trail: string[] = []; let n = 0;
  await runBodyWrap({ acts: ['body', 'continue', 'retry'], record: r => trail.push(walkStep(r)), step: async name => name === at && n++ < times ? words : null, repair: async () => null });
  return `body-wrap: ${trail.join(' → ')}\nstarted-from=abc\nI did it.`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WALKS-IN-THE-LEDGER',
  title: 'What a body did on its graph stays in the ledger: where it was sent back, whether it went on, its PR and the seconds',
  async run({ universeRoot, recorder }) {
    try {
      const dir = join(universeRoot, 'loop-agents', 'fleet-conductor'), deps = { dir, now: NOW } as ConductorDeps, policy = loadFleetConductorPolicy();
      mkdirSync(dir, { recursive: true }); mkdirSync(join(universeRoot, 'land-graph'), { recursive: true });
      const replies: Record<string, string | undefined> = {
        'WENT-ON': await walk('push', "src/a.ts(3,4): error TS2322: Type 'string'", 1),
        'STAYED': await walk('push', 'remote hung up → unexpectedly\nsecond line', 9),
        'NO-GRAPH': 'I did it without the graph.',
      };
      const l = readLedger(deps);
      for (const [id, reply] of Object.entries(replies)) {
        l.goals[id] = { id, kind: 'implement', status: 'done', version: '0.4.25', world: 'ops', priority: 'P0', title: id, done: 'd', route: 'goal', why: '', attempts: 1, at: '2026-12-23T11:00:00.000Z', triedHosts: [] } as unknown as (typeof l.goals)[string];
        const batch = { id: `b-${id}`, goals: [id], host: 'big-1', at: '2026-12-23T12:00:00.000Z', finishedAt: id === 'NO-GRAPH' ? '2026-12-23T12:01:00.000Z' : '2026-12-23T12:20:00.000Z', state: 'harvested', resourceBody: 'subagent', brain: { model: 'model-a' }, ...(id === 'WENT-ON' ? { produced: { [id]: 'pr:501' } } : {}) } as unknown as (typeof l.batches)[string];
        // what the server hands back, read by the harvest itself
        const out = parseBatchOut(JSON.stringify({ envelopes: [{ id, state: id === 'STAYED' ? 'failed' : 'done', summary: 'the work', reply, measurement: { driver: 'subagent', minutes: 11.5 } }] }))!;
        batch.outcomes = harvestOutcomes(batch, l.goals, out.envelopes, policy, NOW);
        l.batches[batch.id] = batch;
      }
      saveLedger(deps, l);
      const landedFile = join(universeRoot, 'land-graph', 'main-merged-index.json');
      writeFileSync(landedFile, JSON.stringify({ v: 1, tip: 'a', oldestPr: 400, merges: { 501: { sha: 'b', committedAt: '2026-12-23T12:25:00Z' } } }));
      const page = readRunTable(universeRoot, NOW).walks!;
      recorder.event('walks', { ...page });
      const row = (id: string) => page.rows.find(r => r.goal === id)!;
      assert.deepEqual(page.ended, { subagent: { all: 3, walked: 2 } });
      assert.deepEqual([row('WENT-ON').back, row('WENT-ON').repairs, row('WENT-ON').pr, row('WENT-ON').landed, row('WENT-ON').minutes, row('WENT-ON').last, row('WENT-ON').brain],
        [[{ step: 'push', code: 'type-error', said: null, fixed: true }], 1, 501, true, 11.5, 'pr ok', 'model-a']);
      // the same reason until the limit: it never went on, and the words nobody has a rule for are kept
      assert.deepEqual([row('STAYED').back.map(b => b.fixed), row('STAYED').back[0]!.said, row('STAYED').pr, row('STAYED').last], [[false, false, false], 'remote hung up   unexpectedly', null, 'decide limit']);
      assert.deepEqual(page.rates, [{ reason: 'push/push-other', times: 3, fixed: 0, said: ['remote hung up   unexpectedly'] }, { reason: 'push/type-error', times: 1, fixed: 1, said: [] }]);
      // a record of landed work that cannot be read is «not known», never «did not land»
      writeFileSync(landedFile, 'half a fi');
      assert.equal(readRunTable(universeRoot, NOW).walks!.rows.find(r => r.goal === 'WENT-ON')!.landed, null);
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'the page does not say what the bodies did on their graph', diff: String(e).replace(/\s+/g, ' ').slice(0, 1500) }; }
  },
}];
