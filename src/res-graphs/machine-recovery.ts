import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { readinessCurrent } from '../kit/host-readiness/index.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { HOST_ROLES, type HostFact } from '../kit/resource-facts/types.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { tryAdvisoryFileLock } from '../storage/advisory-file-lock.js';
import { executeMachine } from './machine-lifecycle.js';
import { expansionDoors, machineBusy } from './machine-live.js';
import { loadFleet, nodeRetire, retryMachineOnboarding, type SpotDeps } from './spot-workers.js';
import { outstandingRecovery, recoveryRetirementHold } from './recovery-pending.js';

/** RECOVERY-SKIP-LIVE-HOST (12-21 05:28Z): a host whose enrollment once failed but that is now in service (active · registry
 *  ready · readiness ready) is enrolled — never a cleanup target. Three r7i spot bodies serving ta-launch as role:hand since 01:10Z
 *  were retired by a 4h-old verify fault (the verify door wanted the replaced aws4's gate/test roles). Pure. */
export function enrolledLive(f: HostFact | undefined): boolean {
  return !!f && !f.hq && (f.state ?? 'active') === 'active' && f.registryHealth === 'ready' && readinessCurrent(f)?.verdict === 'ready';
}

export async function recoverMachines(root: string, d: SpotDeps, hosts: () => readonly HostFact[], protect: readonly string[],
  dry: boolean, plan: { host: string; reason: string; failures: number; action: string }[], failed: string[], reasons?: string[]) {
  const dir = join(root, 'machine-lifecycle');
  const pending = new Set<string>();
  const file = join(dir, 'ledger.jsonl');
  const runs = outstandingRecovery(root);
  for (const [host, run] of runs) {
    const row = loadFleet(d.root).workers.find(w => w.host === host);
    // The machine of this row has ended: nothing is left to recover. Its end may be older than the row, because the lifecycle writes the failure after
    // the clean-up (12-21: ended 07:18, written 07:32). An older row of the same name whose launch came later is another machine.
    if (row?.endedAt && row.instanceId && Date.parse(row.launchedAt) <= Date.parse(run.at)) {
      if (row.tailnetDeletePending) pending.add(host).add(run.old);   // its name in the network still goes; the retirement does that by itself
      else if (!dry) appendFileSync(file, JSON.stringify({ at: d.now.toISOString(), actor: 'GUARDIAN', old: run.old, fresh: host, step: 'cleanup', outcome: 'ok', fault: '', error: '' }) + '\n');
      continue;
    }
    const worker = row?.endedAt ? undefined : row;
    if (!worker || !Number.isFinite(Date.parse(worker.launchedAt)) || !Number.isFinite(Date.parse(run.at)) || Date.parse(worker.launchedAt) > Date.parse(run.at)) {
      pending.add(host);
      pending.add(run.old);
      if (!dry) d.askOp?.('machine:' + host, 'Cannot match failed enrollment for ' + host + ' to its fleet row; check the instance and lifecycle ledger.');
      continue;
    }
    if (worker.transport === 'gateway' ? worker.state === 'ready' && !!worker.lastHeartbeat
      // It served after this row was written: it is enrolled, whatever it is short of today (12-31: a full disk made a server that worked for eight
      // days a «failed enrollment» again, to be set up anew over the folders its work uses).
      : enrolledLive(hosts().find(f => f.host === host)) || worker.state === 'ready' && Date.parse(worker.readyAt ?? '') > Date.parse(run.at)) {
      // Close the record (outstanding() drops a fault-free live row) so no later pass reads it as a failed enrollment.
      if (!dry) appendFileSync(file, JSON.stringify({ at: d.now.toISOString(), actor: 'GUARDIAN', old: run.old, fresh: host,
        reason: 'failed enrollment', step: 'live', outcome: 'enrolled', fault: '', error: '' }) + '\n');
      continue;
    }
    pending.add(host);
    pending.add(run.old);
    const age = d.now.getTime() - Date.parse(run.at);
    const minutes = (key: string) => opsNumber('machine-lifecycle.yaml#' + key, root) * 60_000; // not-policy: minutes in ms
    // ENROLLMENT-TRIED-AGAIN: a fixed machine that joined is bought and reachable, and work may already be sent to it by hand. It is checked
    // again, at growing intervals, until it serves (12-23: one missed ledger lock left one «onboarding» for hours). Never deleted from here.
    const joined = worker.market !== 'spot' && !!worker.tailnetIp;
    if (!joined && recoveryRetirementHold(root, runs, worker, d.now, true)) continue;
    // Work is running on it: checking it again now would reset the folders that work uses.
    if (joined && machineBusy(d, host)) continue;
    const wait = Math.min(minutes('recovery_wait_max_min'), minutes('recovery_min') * 2 ** Math.max(0, run.tries - 1));
    if (joined && run.triedAt && d.now.getTime() - Date.parse(run.triedAt) < wait) continue;
    const action = joined ? 'salvage' : 'cleanup';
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
      const latest = outstandingRecovery(root).get(host);
      if (!latest || latest.at !== run.at || latest.tries !== run.tries) continue;
      if (joined) appendFileSync(file, JSON.stringify({ at: d.now.toISOString(), actor: 'GUARDIAN', old: run.old, fresh: host,
        reason: 'failed enrollment', step: 'retry', outcome: 'started', fault: '', error: '' }) + '\n');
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
          throw Error('Still not ready, checked again later');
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
          if (!joined) d.askOp?.('machine:' + host, 'Failed enrollment of ' + host + ': ' + step);
        },
      }, () => action);
    } catch (error) {
      failed.push(host);
      const message = error instanceof Error ? error.message.trim() : String(error ?? '').trim();
      reasons?.push(`${host}: ${message || 'failed without a reason'}`);
      const tries = run.tries + 1;
      if (joined && escalated && tries >= opsNumber('machine-lifecycle.yaml#recovery_ask_after', root)) {
        const why = loadFleet(d.root).workers.find(w => w.host === host)?.why ?? worker.why ?? 'no reason recorded';
        d.askOp?.('machine:' + host + ':not-ready', `${host} is paid for and still not ready after ${tries} checks: ${why}. It is checked again. Deleting it is a person's decision.`);
      }
      if (!escalated) d.askOp?.('machine:' + host, 'Check recovery for ' + host + ' in the lifecycle ledger');
    } finally { release?.(); }
  }
  return pending;
}
