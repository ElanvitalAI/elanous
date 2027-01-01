import assert from 'node:assert/strict';
import { judgeFleet } from '../../../kit/gate-desk/judge-fleet.js';
import { collect, finish, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { prFactsJobParams } from '../../../kit/pr-facts/envelope.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

// The external room is synthetic; admission and capacity are the live desk entry point.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-VIA-FLEET-BODY-PROOF',
  title: 'Judge fleet accepts registered workers but never unregistered or HQ bodies',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const root = ctx.universeRoot, now = Date.now();
    const env = { RESOURCE_FACTS_LEDGER: resourceLedgerPath(root), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const previous = Object.entries(env).map(([k]) => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      const worker = 'sim-judge-worker', unknown = 'sim-unknown', headquarters = 'sim-hq';
      for (const host of [worker, headquarters]) assert.equal(writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'synthetic admission', addTags: ['role:hand'] }, { ledgerPath: env.RESOURCE_FACTS_LEDGER, now: new Date(now - 1) }).result, 'applied');
      resetResourceFactsCache();
      const fleet = judgeFleet(root, now, lane => lane === 'hand-placement' ? [
        { host: worker, free: 1 }, { host: unknown, free: 1 }, { host: headquarters, free: 1, hq: true },
      ] : [], new Set([worker, headquarters]));
      assert.ok(fleet.cap > 0, 'policy must allow judge bodies');
      assert.deepEqual(fleet.bodies.map(body => body.host), [worker]);
      assert.ok((fleet.bodies[0]?.slotCap ?? 0) > 0);
      writeHostFacts([{ host: worker, reachable: true, ncpu: 16, load1: 1, memAvailGb: 32, diskFreeMb: 60000 }], new Date(now), env.RESOURCE_FACTS_LEDGER);
      resetResourceFactsCache();
      const store = liveDeskStore(root), kinds = loadJobKinds(), head = 'a'.repeat(40), by = 'JUDGE-BUTLER';
      const params = prFactsJobParams({ pr: 1, head, old: null, main: head, build: head, policyHash: 'b'.repeat(64) });
      const job = submit(store, kinds, { by, kind: 'pr-facts', params }, now).job;
      const report = liveDispatch(root, now, { room: lane => lane === 'hand-placement' ? [{ host: worker, free: 1 }] : [], launch: () => process.pid });
      assert.equal(report.launched[0]?.host, worker, JSON.stringify(report));
      assert.equal(store.read(job.key)?.judgeBody, true);
      assert.equal(finish(store, job.key, job.attempt, { rc: 0 }, now)?.status, 'done');
      assert.equal(collect(store, by).some(item => item.key === job.key), true);
      ctx.recorder.event('judge.fleet.admission', { registered: worker, rejected: [unknown, headquarters], cap: fleet.cap, job: job.key });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? (error.stack ?? error.message).replace(/\s+/g, ' ') : String(error)); }
    finally {
      for (const [k, value] of previous) { if (value === undefined) delete process.env[k]; else process.env[k] = value; }
      resetResourceFactsCache();
    }
  },
}];
