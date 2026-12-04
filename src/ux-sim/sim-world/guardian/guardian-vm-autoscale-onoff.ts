// Done when: a system-owned VM at load/core 0.025 stops after 30 idle minutes, not before.
// Done when: sustained host-room queue pressure starts stopped sim-resume and verifies it running.
// Done when: a keep-on refusal and a stop-guard lane denial leave their VMs running.
// Done when: the YAML budget prevents a start when projected spend exceeds the monthly cap.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadVmAutoscalePolicy, runAutoscaleNode } from '../../../res-graphs/vm-autoscale.js';
import type { AutoscaleDeps, AutoscaleFacts, HostLoad } from '../../../res-graphs/vm-autoscale.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

type Vm = { state: 'running' | 'stopped'; load: number; keepOn?: boolean; guardDeny?: boolean };
type Graph = { entry_node: string; terminal_nodes: string[]; nodes: { node_id: string; recipe?: string; max_visits: number }[]; edges: { from: string; map: Record<string, string> }[] };
const graph = parse(readFileSync('graphs/triggers/guardian-vm-autoscale.yaml', 'utf8')) as Graph;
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
    hostFacts: () => Object.entries(vms).map(([host, v]): HostLoad => ({ host, ncpu: 16, load1: v.state === 'running' ? v.load : null, loadAt: v.state === 'running' ? now.toISOString() : null, hq: false, healthy: true, gate: true, startable: true })),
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
  async function tick() {
    deps.now = now;
    write(join(root, 'vm-roster/snapshot.json'), { ts: now.toISOString(), vms: Object.entries(vms).filter(([, v]) => v.state === 'running').map(([host]) => ({ host, name: `elanous-${host}`, provider: 'aws', status: 'running', type: 'r7i.4xlarge', inMap: true, protect: false, hourlyUsd: 1.28, signal: '' }) as AutoscaleFacts['vms'][number]) });
    write(join(stateRoot, 'loop-agents/guardian/stage-slots.json'), { at: now.toISOString(), stages: { land: { kpi: { waitPerSlot: pressure ? 5 : 0 }, blocked: pressure ? 'host-room' : null } } });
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
  return { vms, actions, tick, windows, read };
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
    const budget = world(ctx, 'budget', { 'sim-idle': { state: 'running', load: 9 }, 'sim-resume': { state: 'stopped', load: 0.4 } }, true, 2140);
    await budget.windows(2);
    const candidate = budget.read('candidates.json').candidates.find((x: { host: string }) => x.host === 'sim-resume');
    const d = check('budget-cap', [budget.actions, budget.vms['sim-resume']?.state, candidate?.deny], [[], 'stopped', 'budget: $2145 > $2143 (월 3000000원)']); if (d) return d;
    return { ok: true };
  },
}];
