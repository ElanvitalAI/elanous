// Done when: YAML RAM weights reserve 16 GB, a 125 GB host admits one 27 GB pregate and nine 9 GB land checks, not ten.
// Done when: land runner, land graph, pregate and fleet holders contend through one host ledger; an overflow waits then is refused.
// Done when: a saturated host is skipped for a second host; if both are saturated the remote runner returns no-free-slot.
// This exercises the shared product ledger with simulated launcher holders, not the individual launchers' production wiring.
import { join } from 'node:path';
import { acquireSlot, releaseSlot, type SlotKind, type SlotPorts } from '../../../kit/tsc-radius/index.js';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { loadLandChecksPolicy, runRemoteCheck, type RemoteIo } from '../../../land-graph/land-checks-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TSC-HOST-SLOT-CAP',
  title: 'Host RAM-derived TSC slots are shared and overflow waits or routes',
  async run(ctx) {
    const policy = loadTscRadiusPolicy();
    const slots = { ...policy.slots, dir: join(ctx.universeRoot, 'host-a') };
    const logs: string[] = [];
    let now = 1_000_000;
    const file = fileSlotPorts(slots, line => logs.push(line));
    const ports: SlotPorts = { ...file, now: () => now, alive: () => true,
      memory: () => ({ totalGb: 125, availableGb: 125 }), sleep: ms => { now += ms; } };
    const get = (kind: SlotKind, owner: string, wait = 0) => acquireSlot(kind, { pid: process.pid, owner }, ports, slots, wait);
    const gate = get('gate-full', 'pregate');
    const owners = ['land-runner', 'land-graph', 'fleet', 'land-runner', 'land-graph', 'fleet', 'land-runner', 'land-graph', 'fleet'];
    const lands = owners.map(owner => get('land-full', owner));
    const entries = file.read();
    ctx.recorder.event('shared-ledger', { entries: entries.map(e => ({ owner: e.owner, kind: e.kind, gb: e.gb })) });
    if (!gate.ok || lands.some(r => !r.ok) || entries.length !== 10 || entries[0]?.gb !== 27 || entries.slice(1).some(e => e.gb !== 9) || entries.reduce((n, e) => n + e.gb, 0) !== 108 || slots.memReserveGb !== 16) {
      return { ok: false, reason: 'RAM-derived mixed workload capacity differs', diff: `expected 10 holders, 108 GB used, 16 GB reserve; observed ${JSON.stringify({ entries, reserve: slots.memReserveGb })}` };
    }
    const overflow = get('land-full', 'fleet-overflow', 10);
    ctx.recorder.event('overflow', { overflow, logs });
    if (overflow.ok || overflow.waitedMs !== 10000 || !overflow.why.startsWith('no-free-slot: ledger full:') || file.read().length !== 10 || !logs.some(l => l.includes('TSC_SLOT waiting'))) {
      return { ok: false, reason: 'shared ledger does not wait and refuse overflow', diff: `expected refused after 10000ms with 10 holders; observed ${JSON.stringify(overflow)}` };
    }
    if (gate.ok) releaseSlot(gate.entry, ports, slots);
    const afterRelease = get('land-full', 'fleet-after-release');
    if (!afterRelease.ok || file.read().length !== 10) return { ok: false, reason: 'released capacity is not reusable', diff: JSON.stringify(afterRelease) };

    const probes: Record<string, string> = { a: '131072000\n22020096\n7\n0', b: '67108864\n52428800\n0\n0' };
    const calls: string[] = [];
    const io: RemoteIo = {
      createBundle: () => join(ctx.universeRoot, 'fake.bundle'), copy: () => true, removeLocal: () => {}, now: () => now,
      probe: host => ({ status: 0, stdout: probes[host] ?? '' }),
      ssh: host => { calls.push(host); return { status: 0, stdout: 'TSC_PREFLIGHT result=passed\n', stderr: '' }; },
    };
    const input = { pr: '123', head: 'a'.repeat(40), main: 'b'.repeat(40), tree: ctx.universeRoot, hosts: ['a', 'b'] };
    const remotePolicy = loadLandChecksPolicy();
    const routed = runRemoteCheck('tsc', input, io, remotePolicy);
    probes.b = '67108864\n10485760\n3\n0';
    const full = runRemoteCheck('tsc', input, io, remotePolicy);
    ctx.recorder.event('remote-routing', { routed, full, calls });
    if (routed.host !== 'b' || routed.status !== 'passed' || calls.join(',') !== 'b' || full.rc !== 2 || full.line !== 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot') {
      return { ok: false, reason: 'remote runner does not route or defer full hosts', diff: JSON.stringify({ routed, full, calls }) };
    }
    return { ok: true };
  },
}];
