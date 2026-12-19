import { join } from 'node:path';
import { runHostDoctor, type HostDoctorRemote } from '../../../fleet/host-doctor.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { loadHostHealPolicy } from '../../../kit/host-liveness/host-heal-act.js';
import type { SimWorldScenario } from '../types.js';

const RECONNECT = loadHostHealPolicy().reconnect.darwin!; // host_doctor_tailnet_route.reconnect.darwin (one source)

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUARDIAN-HOST-DOWN-NO-HEAL',
  title: 'Online Tailscale with a LAN route triggers an audited reconnect',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'host-doctor-events.jsonl');
    const calls: string[] = [];
    let iface = 'en0';
    const remote: HostDoctorRemote = (_host, command) => {
      calls.push(command);
      if (command === 'uname -s') return { status: 0, stdout: 'Darwin', stderr: '' };
      if (command === 'tailscale status --json') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', Peer: { p: { TailscaleIPs: ['100.64.1.2'] } } }), stderr: '' };
      if (command === 'route -n get 100.64.1.2') return { status: 0, stdout: `interface: ${iface}`, stderr: '' };
      if (command === RECONNECT) {
        iface = 'utun7';
        return { status: 0, stdout: '', stderr: '' };
      }
      if (command.includes('tailscale status >/dev/null')) return { status: 0, stdout: 'online', stderr: '' };
      return { status: 0, stdout: command === 'echo ok' ? 'ok' : '', stderr: '' };
    };
    const options = { host: 'host-a', ledgerPath, remote, by: 'loop:guardian', now: () => new Date('2026-12-13T14:09:00Z') };
    ctx.recorder.step('Reach the host over LAN while its tailnet peer route uses en0');
    const before = await runHostDoctor(options);
    const route = before.checks.find(check => check.id === 'tailnet.route');
    ctx.recorder.step('Reconnect and recheck the route');
    const after = await runHostDoctor({ ...options, fix: true });
    const repaired = after.checks.find(check => check.id === 'tailnet.route');
    const ledger = readResourceLedger(ledgerPath);
    const checks = {
      sshSucceeded: before.checks.some(check => check.id === 'ssh.batch' && check.status === 'pass'),
      online: before.checks.some(check => check.id === 'tailnet.online' && check.status === 'pass'),
      routeFailed: route?.status === 'fail' && route.observed === 'en0',
      reconnect: calls.filter(command => command === RECONNECT).length === 1,
      rechecked: repaired?.status === 'pass' && repaired.observed === 'utun7',
      audited: ledger.length === 1 && ledger[0]?.event === 'world-host-cognition' && ledger[0].host === 'host-a' && ledger[0].by === 'loop:guardian' && ledger[0].result === 'acted',
    };
    ctx.recorder.event('guardian.host-route', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([key]) => key);
    return failed.length ? { ok: false, diff: failed.join(', ') } : { ok: true };
  },
}];
