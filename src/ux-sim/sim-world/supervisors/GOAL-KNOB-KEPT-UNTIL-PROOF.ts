// KNOB-KEPT-UNTIL · synthetic server facts only: the real capacity rubric on the reading of 12-23.
// S: 12-23 msb1's disk was slow, so its load line was lowered to 0.6 until 17:00 to give it less new work.
// C: 17 minutes later the capacity rubric saw a server with free RAM and little work, and wrote 1.0 back.
// Q: does a value asked for until a moment stay until then, with no server left at it for good and no other server left out?
import assert from 'node:assert/strict';
import { keptUntil } from '../../../kit/resource-facts/cap-knobs.js';
import { loadCapacityPolicy } from '../../../kit/resource-facts/capacity.js';
import { capacityRubric, loadCapacityRubricPolicy, runCapacityRubric, type RubricInput } from '../../../res-graphs/capacity-rubric.js';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-KNOB-KEPT-UNTIL-PROOF', title: 'A server value asked for until a moment stays until then, and the rule judges the server again after it',
  async run(ctx) {
    try {
      const at = Date.parse('2026-12-23T03:52:00Z'), minutes = (n: number) => new Date(at + n * 60_000), until = minutes(248); // not-policy: 12:52 to 17:00 KST
      const server = (host: string, capacity: Record<string, number>) => ({ host, ncpu: 32, load1: 31, loadAt: minutes(0).toISOString(), memAvailGb: 300, health: 'healthy', hq: false, guardian: { capacity } }); // not-policy: fixture
      const input = (keep?: number): RubricInput => ({ trainLines: '', landLines: '', capacity: loadCapacityPolicy(), tscFloorGb: 25, spots: [], // not-policy: fixture
        facts: [server('slow-disk', { load_line: 0.6, ...(keep === undefined ? {} : { keep_until: keep }) }), server('other', { load_line: 0.6 })] });
      const run = (name: string, now: Date, keep?: number) => {
        const writes: string[] = [];
        runCapacityRubric({ stateRoot: join(ctx.universeRoot, name, 'state'), root: join(ctx.universeRoot, name, 'root'), now, policy: loadCapacityRubricPolicy(), input: () => input(keep),
          writeKnobs: host => { writes.push(host); return { result: 'applied', why: 'sim' }; } });
        return writes.sort();
      };
      const keep = until.getTime() / 1000;
      // C1 the run 17 minutes later leaves the server alone and says so; the other server, asked for nothing, is still put right
      assert.deepEqual(run('kept', minutes(17), keep), ['other']);
      const said = capacityRubric(input(keep), loadCapacityRubricPolicy(), minutes(17)).readings.find(r => r.rule === 'stranded_capacity')!;
      assert.ok(said.why.includes(`slow-disk kept until ${until.toISOString()}`), said.why);
      ctx.recorder.event('knob.kept', { why: said.why });
      // E1 at the moment itself the rule holds again, so no server stays low because somebody forgot it
      assert.deepEqual(run('over', until, keep), ['other', 'slow-disk']);
      // E2 without a moment the value is judged at once, as before
      assert.deepEqual(run('plain', minutes(17)), ['other', 'slow-disk']);
      // E3 a moment that cannot be read keeps nothing
      for (const bad of [Number.NaN, 0, -1]) assert.equal(keptUntil({ guardian: { capacity: { keep_until: bad } } }, minutes(0)), null);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'src/res-graphs/capacity-rubric.ts'); }
  },
}];
