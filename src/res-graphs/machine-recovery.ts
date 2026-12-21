import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readinessCurrent } from '../kit/host-readiness/index.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { HOST_ROLES, type HostFact } from '../kit/resource-facts/types.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { executeMachine } from './machine-lifecycle.js';
import { expansionDoors, machineBusy } from './machine-live.js';
import { loadFleet, nodeRetire, retryMachineOnboarding, type SpotDeps } from './spot-workers.js';

// An autopsy before live owns the new instance, even when onboarding removed its facts.
// A fault draining the old host must never reclaim the replacement.
function outstanding(file: string) {
  const runs = new Map<string, { old: string; at: string; role?: string; attempted?: boolean }>();
  if (!existsSync(file)) return runs;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const { old, fresh, at, reason, step, outcome, fault } = JSON.parse(line);
    if (step === 'autopsy' && fresh && ['join', 'verify', 'live'].includes(fault))
      runs.set(fresh, { old, at, role: reason?.role });
    if (step === 'decide' && outcome === 'salvage' && runs.has(old)) runs.get(old)!.attempted = true;
    if ((step === 'live' && !fault) || (step === 'cleanup' && outcome === 'ok')) runs.delete(fresh || old);
  }
  return runs;
}

/** RECOVERY-SKIP-LIVE-HOST (12-21 05:28Z): a host whose enrollment once failed but that is now in service (active · registry
 *  ready · readiness ready) is enrolled — never a cleanup target. Three r7i spot bodies serving ta-launch as role:hand since 01:10Z
 *  were retired by a 4h-old verify fault (the verify door wanted the replaced aws4's gate/test roles). Pure. */
export function enrolledLive(f: HostFact | undefined): boolean {
  return !!f && !f.hq && (f.state ?? 'active') === 'active' && f.registryHealth === 'ready' && readinessCurrent(f)?.verdict === 'ready';
}

export async function recoverMachines(root: string, d: SpotDeps, hosts: () => readonly HostFact[], protect: readonly string[],
  dry: boolean, plan: { host: string; reason: string; failures: number; action: string }[], failed: string[]) {
  const dir = join(root, 'machine-lifecycle');
  const pending = new Set<string>();
  const file = join(dir, 'ledger.jsonl');
  for (const [host, run] of outstanding(file)) {
    const worker = loadFleet(d.root).workers.find(w => w.host === host && !w.endedAt);
    if (!worker || Date.parse(worker.launchedAt) > Date.parse(run.at)) continue;
    if (worker.transport === 'gateway' ? worker.state === 'ready' && !!worker.lastHeartbeat
      : enrolledLive(hosts().find(f => f.host === host))) {
      // Close the record (outstanding() drops a fault-free live row) so no later pass reads it as a failed enrollment.
      if (!dry) appendFileSync(file, JSON.stringify({ at: d.now.toISOString(), actor: 'GUARDIAN', old: run.old, fresh: host,
        reason: 'failed enrollment', step: 'live', outcome: 'enrolled', fault: '', error: '' }) + '\n');
      continue;
    }
    pending.add(host);
    pending.add(run.old);
    const age = d.now.getTime() - Date.parse(run.at);
    const expired = age >= opsNumber('machine-lifecycle.yaml#recovery_min', root) * 60_000;
    const repair = worker.market !== 'spot' && worker.tailnetIp && !run.attempted;
    const action = repair ? 'salvage' : 'cleanup';
    if (!repair && !expired && worker.market !== 'spot' && worker.tailnetIp) continue;
    plan.push({ host, reason: 'failed enrollment', failures: 1, action });
    if (dry) continue;
    let release, escalated = false;
    try {
      const facts = hosts(), current = facts.find(f => f.host === host);
      if (!worker.instanceId || !Number.isFinite(age) || !Number.isFinite(Date.parse(worker.launchedAt)) ||
          !/^[a-z0-9][a-z0-9.-]*$/i.test(host) || protect.includes(host) || current?.hq || worker.notice ||
          worker.quarantineRetiring || machineBusy(d, host)) throw Error('Recovery held');
      release = tryAdvisoryFileLock(join(dir, host + '.json.pending.lock'));
      if (!release) continue;
      const latest = outstanding(file).get(host);
      if (!latest || latest.at !== run.at || latest.attempted !== run.attempted) continue;
      const source = facts.find(f => f.host === run.old);
      const roles = source?.roles ?? HOST_ROLES.filter(r => r === run.role || worker.roles?.includes(r));
      const tags = (source?.tags ?? d.policy.onboard.registerTags).filter(t => !t.startsWith('cloud-name:'));
      const doors = expansionDoors(d, undefined, host, roles, [...tags], hosts);
      await executeMachine(root, host, 'failed enrollment', {
        ...doors,
        async repair() {
          if (!roles.length) throw Error('Missing enrollment roles');
          retryMachineOnboarding(d, worker);
          if (await doors.verify(host)) return 'ready';
          if (expired) return 'expired';
          throw Error('Repair failed, awaiting cleanup');
        },
        async cleanup() {
          const row = loadFleet(d.root).workers.find(w => w.host === host);
          if (!row || row.endedAt || row.instanceId !== worker.instanceId || machineBusy(d, host)) throw Error('Cleanup held');
          if (hosts().some(h => h.host === host && h.registryHealthRevision !== undefined)) {
            const retired = writeHost({ host, op: 'retire', by: 'loop:guardian', reason: 'Failed enrollment cleanup' },
              { ledgerPath: d.worldLedgerPath });
            if (!['applied', 'noop'].includes(retired.result)) throw Error(retired.why);
          }
          const result = await nodeRetire(d, host);
          if (result.outcome !== 'ok' || !Array.isArray(result.done) || !result.done.includes(host)) throw Error('Cleanup failed');
        },
        escalate(step) {
          escalated = true;
          d.askOp?.('machine:' + host, 'Failed enrollment of ' + host + ': ' + step);
        },
      }, () => action);
    } catch {
      failed.push(host);
      if (!escalated) d.askOp?.('machine:' + host, 'Check recovery for ' + host + ' in the lifecycle ledger');
    } finally { release?.(); }
  }
  return pending;
}
