import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { pickHost, writeHostFacts, type ProbeDeps } from '../../../guardian-agent/hosts.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { probeLeaseHosts } from '../../../kit/resource-facts/availability-pulse.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import { onboardHost } from '../../../res-graphs/onboard-door.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export async function scene(root: string, seed = 1) {
  const ledgerPath = resourceLedgerPath(root);
  const policyFile = join(root, 'policy.json');
  writeFileSync(policyFile, '{"hosts":{}}');
  const host = 'vm-' + seed;
  const now = new Date();
  const epoch = Math.floor(now.getTime() / 1000);
  const added = writeHost({ op: 'add', host, kind: 'vm', by: 'GUARDIAN', reason: 'new capacity',
    addTags: ['role:gate', 'billing:fixed'], health: 'onboarding' }, { ledgerPath, now });
  if (added.result !== 'applied') throw new Error(added.why);
  const health = (health: 'reserved' | 'healthy') => recordWorldEvents([{
    event: 'world-actor', at: now.toISOString(), by: 'GUARDIAN',
    actor: { id: 'vm:' + host, host, mode: 'owner', kind: 'vm', meta: { paidApproved: true, health } },
  }], ledgerPath);
  health('reserved');
  const fact = () => resourceFacts({ ledgerPath, policyFile, fresh: true }).hosts.find(h => h.host === host)!;
  const held = fact();
  const probes = probeLeaseHosts([held, { ...held, host: host + '-spot', tags: ['billing:spot'] },
    { ...held, host: host + '-retired', state: 'retired' }, { ...held, host: host + '-service', roles: [] },
    { ...held, host: host + '-off', paidApproved: false }], {
    tailnetPresence: () => 'online',
    ssh: (() => ({ status: 0, pid: 1, signal: null, output: [], stderr: Buffer.alloc(0),
      stdout: Buffer.from('8\n0.1\n16777216\n209715200\n') })) as unknown as ProbeDeps['ssh'],
  });
  if (probes.length !== 1 || probes[0]?.host !== host || !probes[0].reachable || pickHost(probes, { allowPaid: true }).host)
    throw new Error('Expected a probe only for the reserved fixed VM');
  writeHostFacts(probes, now, ledgerPath);
  const calls: string[] = [];
  const onboard = (target?: string) => onboardHost(root, target, { requester: 'sim', reason: 'new capacity' }, {
    policyFile, registryLedgerPath: ledgerPath, now: () => now,
    actuate: (step, name) => {
      calls.push(name);
      return { status: 0, stderr: '', stdout: step === 'detect'
        ? JSON.stringify({ os: 'linux', cpus: 8, ramGiB: 16, container: 'none' }) : 'ok' };
    },
  });
  const sweep = (native: string) => sweepStep(root, {
    hosts: [fact()], now: () => now, tipEpoch: epoch,
    ssh: async () => ({ status: 0, startMs: now.getTime(), endMs: now.getTime(), stderr: '', stdout: [
      'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
      'repo=/work', 'modules=/work', 'native=' + native, 'pty_spawn=ok', 'pty_spawn=' + native, 'disk_free_kb=209715200', 'root_free_kb=209715200', 'mem_total_kb=33554432',
      'epoch=' + epoch, 'head_epoch=' + epoch,
    ].join('\n') }),
    writeRows: rows => liveWriteRows(rows, ledgerPath, now),
  });
  await sweep('ok');
  const measured = fact();
  if (measured.health !== 'reserved' || measured.ncpu !== 8 || measured.readiness?.verdict !== 'ready'
    || eligibility(measured, 'pregate').ok || (await onboard(host)).outcome !== 'incident' || (await onboard()).outcome !== 'incident')
    throw new Error('Probe must record readiness without clearing the hold: ' + JSON.stringify(measured));
  // Registry transition invalidates the old measurement. A separate reservation remains in force.
  writeHost({ op: 'set', host, by: 'GUARDIAN', reason: 'boot complete', health: 'ready' }, { ledgerPath, now });
  await sweep('ok');
  if ((await onboard(host)).outcome !== 'incident' || fact().health !== 'reserved') throw new Error('Ready bypassed reservation');
  health('healthy');
  await sweep('missing');
  if ((await onboard()).outcome !== 'incident' || calls.length) throw new Error('Failed readiness admitted work');
  await sweep('ok');
  const result = await onboard();
  if (result.outcome !== 'registered' || result.host !== host || !calls.length || calls.some(h => h !== host))
    throw new Error('Ready ledger VM was not enrolled: ' + JSON.stringify(result));
  return { probed: probes.length, verdict: measured.readiness.verdict, enrolled: result.host };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FIXED-VM-ONBOARD-HOSTLIST-LITERAL-PROOF',
  title: 'Guardian measures reserved fixed capacity and onboarding waits for release and readiness',
  async run(ctx) {
    ctx.recorder.event('fixed-vm.onboard', await scene(ctx.universeRoot, ctx.seed));
    return { ok: true };
  },
}];
