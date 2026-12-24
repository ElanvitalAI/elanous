import { AssertionError } from 'node:assert';
import { join, resolve } from 'node:path';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { readFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { observeMachine } from '../../../res-graphs/machine-live.js';
import { emptyFleet, failureHolds, loadFleet, saveFleet, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';

async function runCase(root: string, working: boolean) {
  let depth = 3;
  const ledger = join(root, 'world.jsonl');
  const w = spotWorld(root, { worldLedgerPath: ledger, stageSlots: () => ({ stages: { test: { queueDepth: depth, localRoom: 0 } } }) as StageSlots });
  const db = openTriggerRegistry(root);
  const repo = resolve(import.meta.dir, '../../../..');
  const graphId = 'guardian-spot-workers' as const;
  const trigger = readTriggerDecl(join(repo, 'graphs/triggers/guardian-spot-workers.yaml'), repo);
  if (trigger.graphId !== graphId) throw Error('Wrong trigger declaration');
  registerTrigger(db, trigger, { now: w.now, packageRoot: repo });
  try {
    const paths: string[][] = [];
    const base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot' && o.provider === 'gcp')!;
    const host = base.newHost!(offer), started = w.now.toISOString();
    w.cloud[host] = { state: 'running' }; w.registry[host] = {}; w.load[host] = 4;
    const fact = { host, paid: true, paidApproved: true, preemptible: true, hq: false, roles: ['test'], health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'ledger', registryHealth: 'ready' } as unknown as HostFact;
    writeHost({ host, op: 'add', kind: 'vm', by: 'loop:guardian', reason: 'sim', health: 'ready' }, { ledgerPath: ledger });
    saveFleet(base, { ...emptyFleet(), workers: [{ host, stage: 'test', offerId: offer.id, provider: offer.provider, region: offer.region, market: offer.market, zone: offer.zone, type: offer.type, instanceId: host, state: 'ready', launchedAt: started, stateAt: started, roles: ['test'], hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: '100.0.0.9' }] });
    const plans: unknown[] = [];
    const ttl = base.policy.fleet.firstWork!.ttlMin;
    for (let minute = 0; minute <= ttl; minute += 5, w.tick(5)) {
      if (minute >= ttl) depth = 0;
      const d = w.deps(); d.worldHosts = () => [host]; d.placedBatches = () => ({}); d.deskJobs = () => working ? [{ status: 'running', host } as never] : []; d.deskRunning = () => working ? { [host]: 1 } : {};
      d.lifecycleIdle = async name => {
        const observe: typeof observeMachine = (r, h, e, deps) => observeMachine(r, h, e, deps, {
          network: async () => ({ lookup: async () => ({ id: 'd', name, addresses: ['100.0.0.9'] }), remove: async () => {}, rename: async () => {} }),
          hosts: () => [fact], run: async () => '{}', inventory: async () => ({ providers: [], hosts: [] }),
        } as never);
        const result = await machineTrigger({ input: { stage: 'live', vars: { stateRoot: root, seatState: d.seatState } } }, false, d, () => [fact], observe, name);
        plans.push(result);
        if (result.outcome !== 'ok' || !result.plan.length) throw Error('Idle lifecycle held');
        return result.plan.some(p => p.action === 'ask before deleting it') ? 'asked' : 'retired';
      };
      requestFire(db, trigger.graphId, w.now, 'isolated work observation');
      await tickTriggers(db, { now: () => w.now, vars: { stateRoot: root, seatState: d.seatState }, postCard: async () => 'sim', scheduleAction: async () => {},
        runGraph: async (decl, _input, runId) => { if (decl.graphId !== trigger.graphId) throw Error('Wrong trigger'); paths.push(await w.walk(graphId, d)); return { status: 'done', runId }; },
      }, { only: trigger.graphId });
    }
    const row = loadFleet(base.root).workers.find(x => x.host === host)!;
    const at = new Date(Date.parse(started) + ttl * 60_000);
    const hold = (time: Date) => [...failureHolds(loadFleet(base.root), base.policy, time)];
    const ledgerFile = join(root, 'machine-lifecycle/ledger.jsonl');
    return { state: row.state, failureAt: row.failureAt ?? null, failureWhy: row.failureWhy ?? null, terminated: w.calls.filter(c => c === `terminate:${host}`).length,
      plans, paths, steps: existsSync(ledgerFile) ? readFileSync(ledgerFile, 'utf8').trim().split('\n').map(s => JSON.parse(s)) : [],
      before: hold(new Date(at.getTime() + (base.policy.scaleUp.failureBackoffMin * 60_000) - 1)), atEnd: hold(new Date(at.getTime() + base.policy.scaleUp.failureBackoffMin * 60_000)), at: at.toISOString(), backoff: base.policy.scaleUp.failureBackoffMin };
  } finally { db.close(); w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-BACKOFF-THROUGH-THE-LIFECYCLE', title: 'A failed first work is remembered through the real machine lifecycle',
  async run(ctx) {
    // Capsule TMPDIR and universeRoot can be inside the production state tree,
    // where the test-to-production ledger guard correctly refuses writes.
    const scratch = mkdtempSync('/tmp/spot-lifecycle-');
    try {
    const c = await runCase(join(scratch, 'c'), false);
    const e = await runCase(join(scratch, 'e'), true);
    const u = await runCase(join(scratch, 'u'), false);
    const failures: string[] = [];
    const check = (part: string, name: string, actual: unknown, expected: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
    const idle = (part: string, x: typeof c) => {
      check(part, 'the worker return and recorded failure differ', [x.terminated, x.failureAt, x.failureWhy], [1, x.at, 'no first work']);
      check(part, 'the global pause immediately before expiry differs', x.before, [['*', `failed launch backoff (${x.backoff}분) · no first work`]]);
      check(part, 'the pause at expiry differs', x.atEnd, []);
      check(part, 'the shipped trigger did not run the retirement path', x.paths.some(p => p.includes('retire')), true);
      check(part, 'the actual lifecycle termination step differs', x.steps.some((s: any) => s.step === 'terminate'), true);
      check(part, 'the machine trigger plan differs', x.plans.map((p: any) => [p.outcome, p.plan.map((q: any) => [q.reason, q.action])]), [['ok', [['idle', 'drain and retire']]]]);
    };
    idle('C1', c);
    check('E1', 'a worker with work must remain and leave no failure', [e.terminated, e.failureAt, e.failureWhy, e.plans.length, e.state], [0, null, null, 0, 'ready']);
    idle('U1', u);
    ctx.recorder.event('spot-backoff-lifecycle', { c, e, u });
    if (failures.length) throw new AssertionError({ message: failures.join('\u2028') });
    return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
