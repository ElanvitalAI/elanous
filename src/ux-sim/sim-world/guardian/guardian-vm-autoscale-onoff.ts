// Done when: a system-owned VM at load/core 0.025 stops after 30 idle minutes, not before.
// Done when: sustained host-room queue pressure starts stopped sim-resume and verifies it running.
// Done when: a keep-on refusal and a stop-guard lane denial leave their VMs running.
// Done when: the YAML budget prevents a start when projected spend exceeds the monthly cap.
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeps as liveAutoscaleDeps, loadVmAutoscalePolicy, runAutoscaleNode } from '../../../res-graphs/vm-autoscale.js';
import { healing } from '../../../res-graphs/supply-value.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { AutoscaleDeps, AutoscaleFacts, HostLoad } from '../../../res-graphs/vm-autoscale.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Vm = { state: 'running' | 'stopped'; load: number; keepOn?: boolean; guardDeny?: boolean;
  market?: 'spot' | 'fixed'; evidence?: 'missing' | 'expired'; noMajorReason?: boolean };
type Graph = { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; recipe?: string; max_visits: number }[]; edges: { from: string; map: Record<string, string> }[] };
const graph = readGraphFile('graphs/triggers/guardian-vm-autoscale.yaml') as Graph;
const write = (path: string, value: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); };

function world(ctx: SimWorldScenarioContext, name: string, vms: Record<string, Vm>, pressure = false, spend = 0) {
  const dir = join(ctx.universeRoot, name), root = join(dir, 'root'), stateRoot = join(dir, 'state'), seatState = join(dir, 'seat');
  let now = new Date('2026-12-15T00:00:00Z');
  const meter = Object.entries(vms).filter(([, v]) => v.state === 'running').map(([host]) => JSON.stringify({ ts: '2026-12-14T20:00:00+09:00', host, action: 'start', result: 'confirmed', source: 'res-graph' }));
  const actions: string[] = [];
  write(join(seatState, 'OP/cloud-rates.tsv'), 'vm\tr7i.4xlarge\taws\tlinux\t1.28\n');
  if (spend) write(join(root, 'vm-roster/samples.jsonl'), JSON.stringify({ ts: now.toISOString(), hourlyUsd: spend * 6 }) + '\n');
  const deps: AutoscaleDeps = {
    root, stateRoot, seatState, now, policy: loadVmAutoscalePolicy(), rosterSampleMin: () => 10,
    meterLedger: () => meter.join('\n'), leases: () => [],
    hostFacts: () => Object.entries(vms).map(([host, v]): HostLoad => ({ host, ncpu: 16, load1: v.state === 'running' ? v.load : null, loadAt: v.state === 'running' ? now.toISOString() : null, hq: false, healthy: true, gate: true,
        ...(v.evidence !== 'missing' ? { justification: { workKind: 'land', spotUnfitReason: 'non-resumable writer', ...(v.noMajorReason ? {} : { majorReason: 'local repair' }), reviewDate: v.evidence === 'expired' ? '2026-12-01' : '2026-12-16' } } : {}),
        preemptible: v.market === 'spot', startable: v.market !== 'spot' })),
    jev: async () => ({ ok: false, reason: 'simulated-unavailable', threshold: 0.7 }),
    incident: { raise: () => 'raised' },
    actuate: (step, target) => {
      ctx.recorder.event('guardian.actuator', { world: name, step, target });
      if (step === 'map') return { status: 0, stdout: Object.keys(vms).map(h => `${h}\taws\telanous-${h}\tap-northeast-2\tr7i.4xlarge\tlinux\t-`).join('\n') + '\n', stderr: '' };
      const vm = vms[target];
      if (step === 'stop-guard') return vm?.guardDeny ? { status: 3, stdout: `VM_STOP_GUARD result=deny host=${target} lanes=tsc`, stderr: '' } : { status: 0, stdout: `VM_STOP_GUARD result=allow host=${target}`, stderr: '' };
      if (step === 'state') return { status: 0, stdout: `${target} aws elanous-${target} i-0abc r7i.4xlarge ${vm?.state ?? 'unknown'} $1.28/h\n`, stderr: '' };
      if (step === 'start' || step === 'stop') {
        actions.push(`${step}:${target}`);
        if (step === 'stop' && vm?.keepOn) return { status: 3, stdout: '', stderr: `keep-on=true: ${target} stop refused` };
        if (!vm) return { status: 1, stdout: '', stderr: 'unknown VM' };
        vm.state = step === 'start' ? 'running' : 'stopped';
        if (step === 'start') meter.push(JSON.stringify({ ts: now.toISOString(), host: target, action: 'start', result: 'confirmed', source: 'res-graph' }));
        return { status: 0, stdout: `${target} ${step} confirmed state=${vm.state}`, stderr: '' };
      }
      return { status: 2, stdout: '', stderr: `unknown step ${step}` };
    },
  };
  // Replay the original budget even when the operational ledger changes.
  deps.policy.budget.monthlyKrw = 3000000;
  async function tick() {
    deps.now = now;
    write(join(root, 'vm-roster/snapshot.json'), { ts: now.toISOString(), vms: Object.entries(vms).filter(([, v]) => v.state === 'running').map(([host]) => ({ host, name: `elanous-${host}`, provider: 'aws', status: 'running', type: 'r7i.4xlarge', inMap: true, protect: false, hourlyUsd: 1.28, signal: '' }) as AutoscaleFacts['vms'][number]) });
    write(join(stateRoot, 'loop-agents/guardian/stage-slots.json'), { at: now.toISOString(), stages: { land: { localRoom: 0, queueDepth: pressure ? 1 : 0, kpi: { waitPerSlot: pressure ? 5 : 0 }, blocked: pressure ? 'host-room' : null } } });
    let node = graph.entry_node; const path: string[] = []; const visits: Record<string, number> = {}; const outcomes: Record<string, string> = {};
    while (!graph.terminal_nodes.includes(node)) {
      const spec = graph.nodes.find(n => n.node_id === node);
      if (!spec?.recipe || (visits[node] = (visits[node] ?? 0) + 1) > spec.max_visits) throw new Error(`invalid graph node ${node}`);
      path.push(node);
      const result = await runAutoscaleNode(spec.recipe.slice('cmd:res-autoscale-'.length), deps, path);
      outcomes[node] = result.outcome;
      const next = graph.edges.find(e => e.from === node)?.map[result.outcome];
      if (!next) throw new Error(`no edge from ${node} on ${result.outcome}`);
      node = next;
    }
    now = new Date(now.getTime() + 600_000);
    return outcomes;
  }
  async function windows(n: number) { let result: Record<string, string> = {}; for (let i = 0; i < n; i++) result = await tick(); return result; }
  const read = (file: string) => JSON.parse(readFileSync(join(root, 'vm-autoscale', file), 'utf8'));
  const put = (file: string, value: unknown) => write(join(root, file), value);
  const putState = (file: string, value: unknown) => write(join(stateRoot, file), value);
  return { deps, vms, actions, tick, windows, read, put, putState };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-VM-AUTOSCALE-ONOFF', title: 'Guardian scales idle and busy VMs safely under budget policy',
  async run(ctx) {
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.step(name); ctx.recorder.event('guardian.check', { name, actual, expected });
      return JSON.stringify(actual) === JSON.stringify(expected) ? null : { ok: false as const, diff: `${name}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`, reason: name };
    };
    const idle = world(ctx, 'idle', { 'sim-idle': { state: 'running', load: 0.4 } });
    await idle.windows(3); const before = [...idle.actions]; const idleResult = await idle.tick();
    const a = check('idle-stop', [before, idle.actions, idle.vms['sim-idle']?.state, idleResult.verify], [[], ['stop:sim-idle'], 'stopped', 'ok']); if (a) return a;
    const busy = world(ctx, 'pressure', { 'sim-idle': { state: 'running', load: 9 }, 'sim-resume': { state: 'stopped', load: 0.4 } }, true);
    await busy.tick(); const early = [...busy.actions]; const startResult = await busy.tick();
    const b = check('pressure-start', [early, busy.actions, busy.vms['sim-resume']?.state, startResult.verify], [[], ['start:sim-resume'], 'running', 'ok']); if (b) return b;
    const keep = world(ctx, 'keep', { 'sim-idle': { state: 'running', load: 0.4, keepOn: true } });
    await keep.windows(4); await keep.windows(6);
    const guard = world(ctx, 'guard', { 'sim-idle': { state: 'running', load: 0.4, guardDeny: true } });
    await guard.windows(4);
    const c = check('stop-protections', [keep.actions, keep.vms['sim-idle']?.state, guard.actions, guard.vms['sim-idle']?.state], [['stop:sim-idle'], 'running', [], 'running']); if (c) return c;
    const missingEvidence = world(ctx, 'missing-evidence-under-pressure', { 'sim-idle': { state: 'running', load: 0.4, evidence: 'missing' } }, true);
    const expiredEvidence = world(ctx, 'expired-evidence-under-pressure', { 'sim-idle': { state: 'running', load: 0.4, evidence: 'expired' } }, true);
    await missingEvidence.windows(5); await expiredEvidence.windows(5);
    const e = check('pending-work-protects-without-current-evidence', [missingEvidence.actions, missingEvidence.vms['sim-idle']?.state, expiredEvidence.actions, expiredEvidence.vms['sim-idle']?.state], [[], 'running', [], 'running']); if (e) return e;
    const spotOnly = world(ctx, 'spot-only', { 'sim-spot': { state: 'running', load: 9, market: 'spot' }, 'sim-fixed': { state: 'stopped', load: 0.4, noMajorReason: true } }, true);
    await spotOnly.windows(2);
    const spotStart = spotOnly.read('candidates.json').candidates.find((x: { action: string }) => x.action === 'start');
    const f = check('spot-capacity-does-not-require-additional-fixed-major-reason', [spotOnly.actions, spotOnly.vms['sim-fixed']?.state, spotStart?.deny], [['start:sim-fixed'], 'running', undefined]); if (f) return f;
    const fixedPresent = world(ctx, 'fixed-present', { 'sim-running': { state: 'running', load: 9, market: 'fixed' }, 'sim-fixed': { state: 'stopped', load: 0.4, noMajorReason: true } }, true);
    await fixedPresent.windows(2);
    const fixedStart = fixedPresent.read('candidates.json').candidates.find((x: { action: string }) => x.action === 'start');
    const g = check('existing-fixed-capacity-requires-additional-major-reason', [fixedPresent.actions, fixedPresent.vms['sim-fixed']?.state, fixedStart?.deny], [[], 'stopped', 'Fixed VM needs local deficit, current spot-unfit evidence and a major reason for additional capacity']); if (g) return g;
    const budget = world(ctx, 'budget', { 'sim-idle': { state: 'running', load: 9 }, 'sim-resume': { state: 'stopped', load: 0.4 } }, true, 2140);
    await budget.windows(2);
    const candidate = budget.read('candidates.json').candidates.find((x: { host: string }) => x.host === 'sim-resume');
    const d = check('budget-cap', [budget.actions, budget.vms['sim-resume']?.state, candidate?.deny], [[], 'stopped', 'budget: $2145 > $2143 (월 3000000원)']); if (d) return d;
    // At 00:10 UTC, 398 h 50 min remain in the KST month. Both VMs cost $1.28/h.
    const month = world(ctx, 'month', structuredClone(budget.vms), true, 1600);
    await month.windows(2);
    const start = month.read('candidates.json').candidates.find((x: { action: string }) => x.action === 'start');
    const m = check('month-cap', [month.actions, start?.deny], [[], 'budget: $2621 > $2143 (월 3000000원)']); if (m) return m;
    // A spot that began last month and ran into this one: $1,600 of this month's samples are its own, and the fleet ledger does not count them.
    const carried = world(ctx, 'carried-spot', structuredClone(budget.vms), true);
    const pastSpot = { host: 'spot-sim-old', state: 'terminated', market: 'spot', launchedAt: '2026-11-28T00:00:00Z', endedAt: '2026-12-10T00:00:00Z', hourlyUsd: 5, costUsd: 1700 };
    carried.put('spot-workers/fleet.json', { workers: [pastSpot], preemptions: [] });
    carried.put('vm-roster/samples.jsonl', JSON.stringify({ ts: '2026-12-10T00:00:00Z', hourlyUsd: 1600 * 6, guardianHost: 'spot-sim-old' }) + '\n');
    await carried.windows(2);
    const old = carried.read('candidates.json').candidates.find((x: { action: string }) => x.action === 'start');
    const n = check('spot-of-last-month-counts', [carried.actions, old?.deny], [[], 'budget: $2621 > $2143 (월 3000000원)']); if (n) return n;
    // Running cross-month fleet VM: nodeAct itself must refuse a pre-existing start decision when this-month samples push spend over cap.
    const crossAct = world(ctx, 'carried-running-act', structuredClone(budget.vms), true);
    const liveCrossSpot = { host: 'spot-sim-cross', offerId: 'o1', provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: '2a',
      type: 'c7g.2xlarge', instanceId: 'i-cross', publicIp: null, tailnetIp: null, hourlyUsd: 0.5, state: 'joined',
      launchedAt: '2026-11-28T00:00:00Z', stateAt: '2026-11-28T00:05:00Z' };
    crossAct.put('spot-workers/fleet.json', { workers: [liveCrossSpot], preemptions: [], lastLaunchAt: '2026-11-28T00:00:00Z' });
    crossAct.put('vm-roster/samples.jsonl', `${JSON.stringify({ ts: '2026-12-14T15:00:00Z', guardianHost: 'spot-sim-cross', hourlyUsd: 2140 * 6 })}\n`);
    crossAct.put('vm-roster/snapshot.json', {
      ts: crossAct.deps.now.toISOString(),
      vms: [{ host: 'sim-idle', name: 'elanous-sim-idle', provider: 'aws', status: 'running', type: 'r7i.4xlarge', inMap: true, protect: false, hourlyUsd: 1.28, signal: '' }],
    });
    crossAct.putState('loop-agents/guardian/stage-slots.json', {
      at: crossAct.deps.now.toISOString(),
      stages: { land: { localRoom: 0, queueDepth: 1, kpi: { waitPerSlot: 5 }, blocked: 'host-room' } },
    });
    crossAct.put('vm-autoscale/decision.json', {
      ts: crossAct.deps.now.toISOString(), choice: 'start', host: 'sim-resume', confidence: 0.9,
      decidedBy: 'rule-fallback', why: 'pre-existing start decision',
    });
    const actDenied = await runAutoscaleNode('act', crossAct.deps, ['act']);
    const p = check('cross-month-running-fleet-nodeAct-refuses', [
      crossAct.actions, crossAct.vms['sim-resume']?.state, actDenied.outcome, actDenied.why,
    ], [[], 'stopped', 'fail', 'Fixed start no longer eligible']); if (p) return p;
    // Real liveDeps.restartBridge: existing VMs without a fleet bridge row still restart, while bridge-backed VMs require an active HEAL bridge.
    const liveBridge = world(ctx, 'live-bridge', {
      'sim-idle': { state: 'running', load: 9 }, 'sim-bridged': { state: 'stopped', load: 0.4 },
    }, true);
    const live = liveAutoscaleDeps({ input: { vars: { stateRoot: liveBridge.deps.stateRoot, seatState: liveBridge.deps.seatState } } });
    const ledgerPath = resourceLedgerPath(liveBridge.deps.stateRoot);
    writeHost({ op: 'add', host: 'recovering', by: 'GUARDIAN', health: 'sanitizing', reason: 'Synthetic HEAL', addTags: ['role:gate'] }, { ledgerPath });
    for (const h of ['minim5', 'msb1', 'minih']) writeHost({ op: 'add', host: h, by: 'GUARDIAN', health: 'degraded', reason: 'Synthetic unavailable', addTags: ['role:gate'] }, { ledgerPath });
    for (const h of ['aws1', 'aws2', 'gcp1']) writeHost({ op: 'add', host: h, by: 'GUARDIAN', health: 'retired', reason: 'Synthetic unused', addTags: [] }, { ledgerPath });
    const eta = new Date(Date.now() + 7_200_000), expiry = new Date(Date.now() + 8_100_000);
    const bridge = { host: 'recovering', role: 'gate', eta: eta.toISOString(), expiry: expiry.toISOString() };
    write(join(live.root, 'spot-workers/fleet.json'), {
      workers: [{ host: 'sim-bridged', offerId: 'o1', provider: 'aws', market: 'on-demand', region: 'ap-northeast-2', zone: '2a',
        type: 'r7i.4xlarge', instanceId: 'i-bridge', publicIp: null, tailnetIp: null, hourlyUsd: 1.28, state: 'ready',
        launchedAt: '2026-12-14T20:00:00Z', stateAt: '2026-12-14T20:05:00Z', fixed: true, bridge }],
      preemptions: [],
    });
    liveBridge.put('vm-autoscale/clock.json', { pressureSince: new Date(+liveBridge.deps.now - 1_200_000).toISOString(), idleSince: {}, lastAction: {} });
    liveBridge.put('vm-roster/snapshot.json', {
      ts: liveBridge.deps.now.toISOString(),
      vms: [{ host: 'sim-idle', name: 'elanous-sim-idle', provider: 'aws', status: 'running', type: 'r7i.4xlarge', inMap: true, protect: false, hourlyUsd: 1.28, signal: '' }],
    });
    liveBridge.putState('loop-agents/guardian/stage-slots.json', {
      at: liveBridge.deps.now.toISOString(),
      stages: { land: { localRoom: 0, queueDepth: 1, kpi: { waitPerSlot: 5 }, blocked: 'host-room' } },
    });
    liveBridge.put('vm-autoscale/decision.json', {
      ts: liveBridge.deps.now.toISOString(), choice: 'start', host: 'sim-bridged', confidence: 0.9,
      decidedBy: 'rule-fallback', why: 'bridge restart check',
    });
    const existingAllowed = live.restartBridge!('sim-resume');
    const missingHeal = await runAutoscaleNode('act', { ...liveBridge.deps, restartBridge: live.restartBridge }, ['act']);
    healing(liveBridge.deps.stateRoot, 'recovering', 'capability-restore', eta);
    const activeHeal = await runAutoscaleNode('act', { ...liveBridge.deps, restartBridge: live.restartBridge }, ['act']);
    const q = check('live-restart-bridge-judgment', [
      existingAllowed.allowed, missingHeal.outcome, missingHeal.why, activeHeal.outcome, liveBridge.vms['sim-bridged']?.state,
    ], [true, 'fail', 'Missing active HEAL bridge', 'ok', 'running']); if (q) return q;
    return { ok: true };
  },
}];
