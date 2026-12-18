import { runHostDoctor, type HostDoctorOptions } from '../../fleet/host-doctor.js';

// Run in the detached world-door child. The doctor owns LAN fallback, reconnect limits and audit.
// Unrelated setup checks can fail even after transport recovers. Verify the original Guardian probe.
export async function reviveHost(host: string, deps: Pick<HostDoctorOptions, 'remote' | 'ledgerPath' | 'now'> & {
  probe: (host: string) => { reachable: boolean; why?: string };
}) {
  if (!/^[a-z0-9][a-z0-9.-]*$/iu.test(host) || host === 'local') {
    return { ok: false, line: 'Invalid remote host', failed: ['host-revive'] };
  }
  const { probe, ...doctor } = deps;
  const report = await runHostDoctor({ ...doctor, host, fix: true, by: 'GUARDIAN' });
  const result = probe(host);
  const route = report.checks.find(c => c.id === 'tailnet.route');
  return result.reachable
    ? { ok: true, line: `${host} answered the load probe`, failed: [] }
    : { ok: false, line: `${host} still unreachable: ${result.why ?? 'probe failed'} · ${route?.fix ?? route?.status ?? 'route unknown'}`, failed: ['host-revive'] };
}
