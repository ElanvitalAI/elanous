import { deepStrictEqual, match } from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-AUTO-CONVENE',
  title: 'Review KPI breaches wake the registered review loop while the land ledger is quiet',
  async run({ universeRoot }) {
    const repo = resolve(import.meta.dir, '../../../..');
    const root = join(universeRoot, 'review-convene');
    const home = join(root, 'loop-agents', 'review-loop');
    mkdirSync(home, { recursive: true });
    const decl = readTriggerDecl('graphs/triggers/review-loop-agent.yaml', repo);
    const db = openTriggerRegistry(root);
    const start = Date.parse('2026-12-12T00:00:00Z');
    let now = new Date(start);
    const runs: string[] = [];
    const probes = { ...defaultConditionProbes(), now: () => now };
    const tick = async (minute: number, expected: Array<'predicate' | 'max-wait'> = []) => {
      now = new Date(start + minute * 60_000);
      const events = await tickTriggers(db, {
        now: () => now, probes, vars: { stateRoot: root, seatState: root },
        memoPolicy: null,
        runGraph: async (row, input, runId) => {
          runs.push(`${row.graphId} ${input.reason}`);
          return { status: 'done', runId };
        },
        postCard: async () => { throw new Error('unexpected card'); },
        scheduleAction: async () => { throw new Error('unexpected legacy action'); },
      }, { only: decl.graphId });
      deepStrictEqual(events.filter(event => event.event === 'fired').map(event => event.cause), expected, `minute ${minute}`);
    };
    const ratio = (successRatio: unknown) => writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ successRatio }));
    try {
      registerTrigger(db, decl, { now });
      ratio(0.8);
      await tick(0, ['predicate']); // Existing initial state edge.
      ratio(null);
      await tick(1); // Unmeasured does not create a KPI edge.
      ratio(0.79);
      await tick(2, ['predicate']);
      match(runs.at(-1)!, /^review-loop-agent condition: .*review_capsule_success_ratio: 0.79 below 0.8/u);
      ratio(0.65);
      await tick(4); // A changed value within the same breach is deduped.
      await tick(7, ['max-wait']); // The regular heartbeat still runs.
      ratio(0.8);
      await tick(9, ['predicate']); // The compound key drops the recovered episode.
      ratio(0.7);
      await tick(10); // New breach is pending during cooldown.
      await tick(11, ['predicate']);
      match(runs.at(-1)!, /review_capsule_success_ratio: 0.7 below 0.8/u);

      writeFileSync(join(home, 'review-loop.json'), JSON.stringify({ kpi: { review_waiting: 1 } }));
      await tick(13, ['predicate']);
      match(runs.at(-1)!, /review_waiting: 1 above 0/u);

      const signal = join(home, 'wake.signal');
      writeFileSync(signal, '');
      utimesSync(signal, now, now);
      await tick(15, ['predicate']);
      match(runs.at(-1)!, /wake\.signal@/u);
      mkdirSync(join(root, 'land-graph'));
      writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '{}\n');
      await tick(17, ['predicate']);
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      db.close();
    }
  },
}];
