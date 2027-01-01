import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostObservation, liveHostHealthTick, recordHostObservations, selfProbe, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-ONE-PATH-LOST-NOT-DOWN',
  title: 'Cloud and gateway evidence prevents a false host outage',
  async run(ctx) {
    const now = new Date(), root = ctx.universeRoot, ledgerPath = join(root, 'hosts.jsonl');
    const policy = loadHostObservationPolicy();
    const hosts = ['cloud-vm', 'gateway-vm', 'dark-vm', 'unknown-vm'];
    for (const host of hosts) {
      const added = writeHost({ op: 'add', host, kind: 'vm', by: 'GUARDIAN', reason: 'simulation', health: 'ready' }, { ledgerPath, now });
      if (added.result !== 'applied') return simWorldFailure('failed to register simulation host');
      recordHostObservations([20, 10, 5].map(m => hostObservation({ host, signal: 'ssh', ok: false, rc: 255,
        source: 'simulation', detail: 'class=timeout', at: new Date(+now - m * 60000).toISOString() })), ledgerPath);
    }
    const dir = join(root, 'host-registry', 'reconcile'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'last.json'), JSON.stringify({ at: now.toISOString(), measured: ['aws'], unavailable: [], matches: [
      { host: 'cloud-vm', provider: 'aws', state: 'running' },
      { host: 'dark-vm', provider: 'aws', state: 'stopped' },
    ] }));
    const probe = (host: string) => selfProbe(host, policy, now, { tailnet: () => 'offline', lanIp: () => '192.168.1.9',
      ssh: (() => ({ status: 255, stderr: 'Connection timed out' })) as never });
    const report = liveHostHealthTick(now, { ledgerPath, stateRoot: root, leases: [], probe,
      gateway: host => host === 'gateway-vm' ? 'reachable' : 'absent' });
    const checks = {
      cloud: report.held.some(x => x.host === 'cloud-vm' && x.why === 'one path lost: cloud=running gateway=unknown'),
      gateway: report.held.some(x => x.host === 'gateway-vm' && x.why === 'one path lost: cloud=unknown gateway=reachable'),
      unknown: report.held.some(x => x.host === 'unknown-vm' && x.why === 'host down unconfirmed: cloud=unknown gateway=absent'),
      dark: report.applied.some(x => x.host === 'dark-vm' && x.to === 'down'),
      noFalseDown: !report.applied.some(x => ['cloud-vm', 'gateway-vm', 'unknown-vm'].includes(x.host)),
    };
    ctx.recorder.event('host-paths', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
    return failed.length ? simWorldFailure('host paths: ' + failed.join(', '), JSON.stringify(report)) : { ok: true };
  },
}];
