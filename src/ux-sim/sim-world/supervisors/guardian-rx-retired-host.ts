import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadHomeostasisPolicy, runHomeostasisCycle, type CyclePorts } from '../../../kit/coord-homeostasis/live.js';
import { deepStrictEqual, equal } from 'node:assert/strict';
import { readQueue } from '../../../kit/homeostasis/ledger.js';
import { decide, type Facts } from '../../../land-graph/land-graph.js';
import { resRoot } from '../../../res-graphs/burst.js';
import { emptyFleet, loadSpotPolicy, nodeWatch, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { kitPorts, prescriptionQueue, runDutyPlaybook } from '../../../kit/homeostasis/live.js';
import { runPlaybook } from '../../../kit/homeostasis/playbook.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const retirement: SimWorldScenario = {
  id: 'GOAL-GUARDIAN-RX-RETIRED-HOST-PROOF',
  title: 'A registered retired spot host closes its placement hold while an unobserved host still escalates',
  async run(ctx) {
    const aws = await verifyAwsTermination(ctx);
    if (!aws.ok) return aws;
    const root = mkdtempSync(join(tmpdir(), 'sim-guardian-retired-host-'));
    try {
      const policy = loadHomeostasisPolicy();
      const start = new Date('2026-12-05T00:00:00Z');
      const overdue = new Date('2026-12-05T02:00:00Z');
      const retired = 'spot-retired';
      const missing = 'spot-missing';
      const resourceLedger = resourceLedgerPath(root);
      mkdirSync(dirname(resourceLedger), { recursive: true });
      const appendActor = (host: string, state: string, mode: 'owner' | 'discover', off: boolean) => {
        appendFileSync(resourceLedger, JSON.stringify({
          event: 'world-actor', at: overdue.toISOString(), by: 'GUARDIAN',
          actor: { id: `vm:${host}`, kind: 'vm', mode, host, registered: true, declaredState: off ? 'off' : 'live', meta: { registryState: state } },
        }) + '\n');
      };
      const mail: string[] = [];
      const cycle = (now: Date, hosts: string[]) => {
        const ports: Partial<CyclePorts> = {
          dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: 60, hosts: [], hostErrors: [], loops: [], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }),
          fleet: () => null,
          drill: async () => null,
          infra: () => ({ ok: true, at: now.toISOString(), rows: hosts.map(id => ({ kind: 'host', id, status: 'unreachable' })) }),
          post: key => { mail.push(key); return mail.length; },
        };
        return runHomeostasisCycle({ stateRoot: root, now, policy, ports });
      };
      const opened = await cycle(start, [retired, missing]);
      appendActor(retired, 'retired', 'owner', true);
      appendActor(missing, 'active', 'owner', true);
      appendActor(missing, 'retired', 'discover', true);

      const kit = kitPorts(root);
      const consumed: Array<{ host: unknown; executed: boolean }> = [];
      const guardianRows: Array<Record<string, unknown>> = [];
      const acting = runPlaybook('graphs/loop-agents/guardian/homeostasis/consume-prescriptions.yaml', 'K-GUARDIAN-DUTY-RX', {
        ...kit, now: () => overdue, hosts: () => [],
        reachable: () => { throw new Error('unexpected host probe'); },
        setHealth: () => { throw new Error('unexpected placement write'); },
        card: () => {}, brief: () => {}, row: row => guardianRows.push(row),
        consume: (row, result) => consumed.push({ host: row.host, executed: result.executed }),
      }, { by: 'GUARDIAN', owner: 'guardian', duty: 'consume-prescriptions', degraded: false, forbidArgv: [] });

      // Keep a stale reach failure for the retired host and omit the other host entirely.
      const result = await cycle(overdue, [retired]);
      const settled = result.diagnosis.prescriptions.map(r => [r.host, r.state, r.verifyWhy]);
      const desired = JSON.parse(readFileSync(join(root, dirname(policy.ledger), 'desired.json'), 'utf8')).rows.map((r: { host: string }) => r.host);
      const repeat = await cycle(overdue, [retired]);
      const observed = { opened: opened.diagnosis.prescriptions.length, settled, desired, consumed, actingFailed: acting.failed, escalationKeys: mail.filter(k => k.startsWith('homeostasis:escalate:')), repeatedTransitions: repeat.diagnosis.prescriptions.length };
      ctx.recorder.event('guardian.rx.retired-host', observed);
      const ok = observed.opened === 2
        && settled.length === 2
        && settled.some(([host, state, why]) => host === retired && state === 'resolved' && why === 'retired: host registry')
        && settled.some(([host, state]) => host === missing && state === 'escalated')
        && JSON.stringify(desired) === JSON.stringify([missing])
        && JSON.stringify(consumed) === JSON.stringify([{ host: missing, executed: false }])
        && acting.failed.length === 1
        && guardianRows.some(r => typeof r.detail === 'string' && r.detail.includes('skipped(retired: host registry)'))
        && observed.escalationKeys.length === 1 && observed.escalationKeys[0]?.includes(missing)
        && observed.repeatedTransitions === 0;
      return ok ? { ok: true } : { ok: false, reason: 'retired host prescription mismatch', diff: JSON.stringify(observed) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [retirement, {
  id: 'GOAL-LAND-REPAIR-46047-PROOF',
  title: 'Spot retirement repair needs a green receipt for the repaired head',
  async run(ctx) {
    const result = await retirement.run(ctx);
    if (!result.ok) return result;

    const head = 'a'.repeat(40);
    const oldHead = '3073b4b204137509927392d0fdfb33a5cd935713';
    const receipt = { dir: ctx.universeRoot, rawDir: ctx.universeRoot, head, host: 'fixture',
      focused: ['src/ux-sim/sim-world/supervisors/guardian-rx-retired-host.test.ts'] };
    const facts: Facts = {
      pr: { number: 46047, head, base: 'main', draft: false, state: 'OPEN', title: 'Resolve placement holds after spot termination',
        author: 'fixture', files: ['src/resource-ledger/host-registry.ts'] },
      receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 },
      hold: null, security: [], landedBefore: false,
    };
    const outcomes = {
      green: decide(facts).action,
      stale: decide({ ...facts, receipt: { ...receipt, head: oldHead }, olderReceiptHead: oldHead }).cls,
      red: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'rules', exit: 1 }] } } }).cls,
      conflict: decide({ ...facts, receipt: { ...receipt, red: { failed: [{ name: 'merge-main', exit: 1 }] } } }).cls,
    };
    ctx.recorder.event('land.repair.admission', outcomes);
    return outcomes.green === 'land' && outcomes.stale === 'stale-head'
      && outcomes.red === 'pregate-red' && outcomes.conflict === 'merge-conflict'
      ? { ok: true }
      : { ok: false, reason: 'Unexpected landing decision', diff: JSON.stringify(outcomes) };
  },
}];

async function verifyAwsTermination(ctx: Parameters<SimWorldScenario['run']>[0]): Promise<SimWorldScenarioOutcome> {
  const stateRoot = ctx.universeRoot;
  const seatState = join(stateRoot, 'seats');
  const previous = process.env.ELANOUS_SEAT_STATE;
  process.env.ELANOUS_SEAT_STATE = seatState;
  try {
    const now = new Date();
    const host = 'spot-aws-retirement-scene';
    const root = resRoot(seatState);
    const spotPolicy = loadSpotPolicy();
    const offer = spotPolicy.offers.find(offer => offer.provider === 'aws' && offer.market === 'spot')!;

    const worker: SpotWorker = {
      host, offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone, type: offer.type,
      instanceId: 'i-scene', publicIp: null, tailnetIp: null, hourlyUsd: 0,
      state: 'ready', launchedAt: now.toISOString(), stateAt: now.toISOString(),
    };
    saveFleet({ root, now }, { ...emptyFleet(), workers: [worker] });
    const policy = loadHomeostasisPolicy();
    const cycle = (visible: boolean) => runHomeostasisCycle({
      stateRoot, now: new Date(), policy,
      ports: {
        async dump() { return { at: '', dir: null, sinceMin: 0, hosts: [], hostErrors: [], loops: [], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }; },
        fleet: () => null,
        infra: () => ({ ok: true, at: new Date().toISOString(), rows: visible ? [{ kind: 'host', id: host, status: 'unreachable' }] : [] }),
        drill: async () => null,
        post: () => 1,
      },
    });
    const opened = (await cycle(true)).diagnosis.prescriptions.find(p => p.host === host);
    equal(opened?.state, 'open');
    equal(opened?.action, 'hold-out-of-placement');

    const watch = await nodeWatch({
      root, now: new Date(), policy: spotPolicy, worldLedgerPath: resourceLedgerPath(stateRoot),
      spotAsync: async (step: string) => step === 'cloud'
        ? { status: 0, stdout: JSON.stringify({ state: 'terminated', reason: 'Server.SpotInstanceTermination' }), stderr: '' }
        : { status: 1, stdout: '', stderr: '' },
      facts: { register() {}, retire() {} }, meter() {},
    } as unknown as Parameters<typeof nodeWatch>[0]); // partial SpotDeps stub: nodeWatch reads only these fields here
    deepStrictEqual(watch.gone, [host]);
    const liveHost = 'healthy-scene-host';
    const probed: string[] = [];
    const sweep = runDutyPlaybook('guardian', 'host-facts', 'GUARDIAN', false, stateRoot, {
      ...kitPorts(stateRoot),
      hosts: () => [host, liveHost].map(host => ({ host, hq: false, health: 'healthy', note: null })),
      reachable: host => { probed.push(host); return true; },
    }).result;
    const consumed = runDutyPlaybook('guardian', 'consume-prescriptions', 'GUARDIAN', false, stateRoot, {
      ...kitPorts(stateRoot), hosts: () => [],
    }).result;
    const closed = await cycle(false);
    const transition = closed.diagnosis.prescriptions.find(p => p.finding === opened!.finding);
    const measured = {
      state: transition?.state, why: transition?.verifyWhy,
      actingFailures: consumed?.failed ?? null,
      escalations: closed.mail.escalations, probed,
    };
    ctx.recorder.event('retired-placement-hold', measured);
    if (measured.state !== 'resolved' || measured.why !== 'retired: host registry'
      || measured.actingFailures?.length !== 0 || measured.escalations !== 0) {
      return { ok: false, diff: JSON.stringify(measured) };
    }
    deepStrictEqual(probed, [liveHost]);
    deepStrictEqual(sweep?.failed, []);
    equal(readQueue(prescriptionQueue()!, stateRoot, stateRoot, Date.now()).open.length, 0);
    equal((await cycle(false)).diagnosis.prescriptions.length, 0);
    return { ok: true };
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SEAT_STATE;
    else process.env.ELANOUS_SEAT_STATE = previous;
  }
}
