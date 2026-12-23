import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeskStore, liveRoom } from '../../../kit/gate-desk/live.js';
import { knobOf } from '../../../kit/resource-facts/cap-knobs.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { loadSpotPolicy, nodeLaunch, runSpotNode, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { gateRemoteHostCap, resolveGateRemoteSettings } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const T0 = Date.parse('2026-12-13T17:40:00Z');

function onboardSpot(universeRoot: string, ledgerPath: string, host: string, offerId: string, cpus: number, ramGiB: number, fixed = false) {
  const now = new Date(T0);
  const policy = loadSpotPolicy();
  const offer = policy.offers.find(o => o.id === offerId) ?? policy.offers[0]!;
  const root = join(universeRoot, 'seat', 'RES', 'graph-state');
  const seat = join(universeRoot, 'seat');
  mkdirSync(join(root, 'vm-autoscale'), { recursive: true });
  writeFileSync(join(root, 'vm-autoscale/candidates.json'), JSON.stringify({
    ts: now.toISOString(), candidates: [], pressure: { on: true, sustained: true, why: 'pregate queued 190 · host-room' },
  }));
  const deps: SpotDeps = {
    now, root, seatState: seat, worldLedgerPath: ledgerPath, fixed,
    policy: { ...policy, offers: [offer], fleet: { ...policy.fleet, minWorkers: 0 }, phases: { ...policy.phases, hq_on_cloud: { ...policy.phases.hq_on_cloud, minWorkers: 0 } } },
    runRateUsd: () => 0,
    ratesTsv: () => 'vm\tr8g.2xlarge\tap-northeast-2\tlinux\t0.56848\n',
    rosterSampleMin: () => 10,
    leases: () => [],
    jev: async (state) => ({ ok: true, probabilities: { [(state as { rule: { choice: string } }).rule.choice]: 0.9, keep: 0.1 }, threshold: 0.7, model: 'sim' }),
    incident: { raise: () => 'raised' },
    meter: () => {},
    facts: { register: () => {}, retire: () => {} },
    onboardSafety: { sourceTree: () => ({ id: 'source_tree_fresh', ok: true, remediated: false, detail: 'ok' }) },
    newHost: () => host,
    async spotAsync(step, h, o) { return this.spot(step, h, o); },
    spot: (step, h) => {
      const ok = (v: unknown) => ({ status: 0, stdout: `${JSON.stringify(v)}\n`, stderr: '' });
      switch (step) {
        case 'quota': return ok({ pool: 'sim', available: 100, units: 8 });
        case 'score': return ok({ score: 8 });
        case 'price': return ok({ usd: 0.2 });
        case 'launch': return ok({ instanceId: `i-${h}`, publicIp: '203.0.113.9', zone: 'z', type: offer.type, market: offer.market });
        case 'join': return ok({ tailnetIp: '100.64.0.9' });
        case 'version': return ok({ eln: '0.4.14-dev.0 261213_1740 7f9a255a9d0000000000000000000000000000ff' });
        case 'auth': return ok({ repo: 'ok' });
        case 'smoke': return ok({ task: 'SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=0' });
        default: return { status: 2, stdout: '', stderr: `unknown ${step}` };
      }
    },
    res: (step) => {
      if (step === 'detect') return { status: 0, stdout: `${JSON.stringify({ os: 'linux-ubuntu', cpus, ramGiB, ramBytes: ramGiB * 1024 ** 3, container: 'docker', wsl: false })}\n`, stderr: '' };
      if (step === 'sanitize') return { status: 0, stdout: 'ok\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
  };
  return { deps, offer };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-HOSTCAP-FROM-POLICY-PROOF',
  title: 'Onboarded spots write policy slots to the world ledger; gate-remote and desk read them without config literals',
  async run(ctx) {
    const ledgerDir = mkdtempSync('/tmp/spot-hostcap-');
    try {
    const ledgerPath = join(ledgerDir, 'resource-ledger.jsonl');
    const policy = loadSpotPolicy();
    const policyCap = policy.demand.slotsPerWorker;
    const spots = [
      { host: `spot-30g-${ctx.seed}`, offerId: 'aws-apne2-r8g-2xlarge', cpus: 8, ramGiB: 30, expectCap: policyCap },
      { host: `spot-61g-${ctx.seed}`, offerId: 'aws-apne2-r8g-2xlarge', cpus: 8, ramGiB: 61, expectCap: policyCap },
      { host: `spot-16g-${ctx.seed}`, offerId: 'aws-apne2-r8g-2xlarge', cpus: 4, ramGiB: 16, expectCap: 2 },
    ] as const;

    for (const s of spots) {
      const { deps, offer } = onboardSpot(ctx.universeRoot, ledgerPath, s.host, s.offerId, s.cpus, s.ramGiB);
      const factsOut = await runSpotNode('facts', deps);
      if (factsOut.outcome !== 'ok') return simWorldFailure(JSON.stringify(factsOut), `facts failed for ${s.host}`);
      const launched = await nodeLaunch(deps, offer);
      if (launched.outcome !== 'ok') return simWorldFailure(JSON.stringify(launched), `launch failed for ${s.host}`);
      const joined = await runSpotNode('join', deps);
      if (joined.outcome !== 'ok') return simWorldFailure(JSON.stringify(joined), `join failed for ${s.host}`);
      const onboarded = await runSpotNode('onboard', deps);
      if (onboarded.outcome !== 'ok') return simWorldFailure(JSON.stringify(onboarded), `onboard failed for ${s.host}`);
    }

    const fixedHost = `fixed-od-64g-${ctx.seed}`;
    const fixedSeed = writeHost({
      host: fixedHost, op: 'add', kind: 'vm', by: 'GUARDIAN', health: 'ready',
      capacity: { slots: 6 }, reason: 'approved fixed on-demand VM capacity',
    }, { ledgerPath, now: new Date(T0) });
    if (fixedSeed.result !== 'applied') return simWorldFailure(JSON.stringify(fixedSeed), `seed failed for ${fixedHost}`);
    {
      const { deps, offer } = onboardSpot(ctx.universeRoot, ledgerPath, fixedHost, 'aws-od-r8g-2xl-b', 8, 64, true);
      const factsOut = await runSpotNode('facts', deps);
      if (factsOut.outcome !== 'ok') return simWorldFailure(JSON.stringify(factsOut), `facts failed for ${fixedHost}`);
      const launched = await nodeLaunch(deps, offer);
      if (launched.outcome !== 'ok') return simWorldFailure(JSON.stringify(launched), `launch failed for ${fixedHost}`);
      const joined = await runSpotNode('join', deps);
      if (joined.outcome !== 'ok') return simWorldFailure(JSON.stringify(joined), `join failed for ${fixedHost}`);
      const onboarded = await runSpotNode('onboard', deps);
      if (onboarded.outcome !== 'ok') return simWorldFailure(JSON.stringify(onboarded), `onboard failed for ${fixedHost}`);
    }

    const facts = resourceFacts({ ledgerPath, now: new Date(T0), fresh: true }).hosts;
    const lookup = (host: string) => facts.find(f => f.host === host);
    const defaultSettings = resolveGateRemoteSettings(undefined, {} as NodeJS.ProcessEnv);

    const problems: Record<string, unknown>[] = [];
    for (const s of spots) {
      const fact = lookup(s.host);
      const ledgerSlots = knobOf(fact, 'slots');
      const gateCap = gateRemoteHostCap(defaultSettings, s.host, lookup);
      if (ledgerSlots !== s.expectCap || gateCap !== s.expectCap) {
        problems.push({ host: s.host, ramGiB: s.ramGiB, ledgerSlots, gateCap, expectCap: s.expectCap });
      }
    }
    const fixedFact = lookup(fixedHost);
    const fixedSlots = knobOf(fixedFact, 'slots');
    const fixedGateCap = gateRemoteHostCap(defaultSettings, fixedHost, lookup);
    if (fixedSlots !== 6 || fixedGateCap !== 6) {
      problems.push({ kind: 'fixed-vm-preserved', host: fixedHost, ledgerSlots: fixedSlots, gateCap: fixedGateCap, expectCap: 6 });
    }

    // C2: config hostCap is not clamped to 2, and config hostCaps stays an explicit override.
    const raisedDefault = resolveGateRemoteSettings({ hostCap: 3 }, {} as NodeJS.ProcessEnv);
    if (raisedDefault.hostCap !== 3) problems.push({ kind: 'hostCap-clamp', actual: raisedDefault.hostCap, expect: 3 });
    const overrideSettings = resolveGateRemoteSettings({ hostCaps: { [spots[0].host]: 5 } }, {} as NodeJS.ProcessEnv);
    const overrideCap = gateRemoteHostCap(overrideSettings, spots[0].host, lookup);
    if (overrideCap !== 5) problems.push({ kind: 'hostCaps-override', actual: overrideCap, expect: 5 });

    // E1 / U1: 12-13 8c/61G spot at load 0.2 gets slotCap 3 in the gate-desk room from the ledger slots knob.
    const store = liveDeskStore(ctx.universeRoot);
    const s61Fact = lookup(spots[1].host);
    const deskFacts = s61Fact ? [{ ...s61Fact, ncpu: 8, spotProfile: { tailnetIp: null, ramGiB: 61 }, preemptible: true, roles: ['gate'] as const, health: 'healthy' as const, loadAt: new Date(T0).toISOString(), guardian: { ...s61Fact.guardian, capacity: { ...(s61Fact.guardian?.capacity as Record<string, unknown> | undefined), cores: 8, memGb: 61 } } }] : [];
    const [room61] = liveRoom('cheap-check', T0, ctx.universeRoot, store, {}, {
      laneHosts: [{ host: spots[1].host, ncpu: 8, load1: 0.2, capacity: null, active: 0, ok: true, why: '' }],
      facts: deskFacts,
      settings: defaultSettings,
    });
    if ((room61?.slotCap ?? 0) !== policyCap) {
      problems.push({ kind: 'desk-room-61g', actual: room61?.slotCap ?? null, expect: policyCap });
    }

    ctx.recorder.event('spot-hostcap-proof', { problems });
    return problems.length ? simWorldFailure(JSON.stringify(problems), 'spot hostcap policy proof failed') : { ok: true };
    } finally { rmSync(ledgerDir, { recursive: true, force: true }); }
  },
}];
