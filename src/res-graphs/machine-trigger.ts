import { consumeScale } from './machine-scale.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { SweepReport } from '../kit/host-readiness/live.js';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { lifecycleHost, machinePlan, type MachineEvent } from './machine-lifecycle.js';
import { recoverMachines } from './machine-recovery.js';
import { observeMachine } from './machine-live.js';
import { liveDeps, loadFleet, type SpotDeps } from './spot-workers.js';
import { loadVmRosterPolicy } from './vm-roster.js';

type Context = { input?: { stage?: string; vars?: { stateRoot?: string; seatState?: string } } };
export async function machineTrigger(ctx: Context, dryRun: boolean, d: SpotDeps = liveDeps(ctx),
  hosts: () => readonly HostFact[] = () => resourceFacts({ ledgerPath: d.worldLedgerPath, fresh: true }).hosts,
  observe = observeMachine, idleHost?: string) {
  if (!dryRun && ctx.input?.stage !== 'live') throw Error('Expected live trigger');
  const root = ctx.input?.vars?.stateRoot ?? effectiveInstanceRoot();
  const plan: { host: string; reason: string; failures: number; action: string }[] = [], failed: string[] = [];
  const facts = new Map(hosts().map(h => [h.host, h]));
  const protectedHosts = loadVmRosterPolicy().protect;
  const pending = idleHost ? new Set<string>() : await recoverMachines(root, d, hosts, protectedHosts, dryRun, plan, failed);
  // Only the spot guard can authorize an idle retirement (floor, demand, leases and placement).
  const report: SweepReport | null = idleHost ? null : JSON.parse(readFileSync(join(root, 'host-readiness/last.json'), 'utf8'));
  const latest = new Map<string, MachineEvent>();
  if (idleHost) latest.set(idleHost, { measuredAt: d.now.toISOString(), outcome: 'idle' });
  for (const row of report ? report.results : []) {
    if (!['ready', 'not-ready', 'unreachable'].includes(row.outcome)) throw Error('Invalid readiness verdict');
    const at = Date.parse(row.measuredAt);
    if (!Number.isFinite(at) || at > d.now.getTime() || at <= Date.parse(latest.get(row.host)?.measuredAt ?? '')) continue;
    latest.set(row.host, row);
  }
  const fleet = new Map(loadFleet(d.root).workers.filter(w => !w.endedAt).map(w => [w.host, w]));
  for (const [host, event] of latest) {
    try {
      const h = facts.get(host);
      const worker = fleet.get(host);
      if (pending.has(host) || !h || !(h.paid || worker) || !h.paidApproved || h.hq || (h.state && h.state !== 'active') || protectedHosts.includes(host)) continue;
      const at = Date.parse(event.measuredAt);
      if (d.now.getTime() - at > d.policy.launchWhen.maxFactAgeMin * 60_000 || at < Date.parse(h.registryHealthAt ?? '')) continue;
      const next = machinePlan(root, lifecycleHost(h, worker), event);
      if (!next) continue;
      const action = next.reason === 'recover' ? 'restore and recheck readiness' : next.reason === 'repair' ? 'repair in place'
        : next.reason === 'keep' ? 'keep' : next.reason === 'idle' || next.reason === 'succeeded' ? 'drain and retire' : next.reason === 'disk' ? 'grow, and replace from the size threshold' : 'provision, enroll, verify, drain and retire';
      plan.push({ host, reason: next.reason, failures: next.failures, action });
      if (!dryRun) await observe(root, h, event, d);
    } catch { failed.push(host); }
  }
  if (!idleHost && !dryRun) {
    try { await consumeScale(d); } catch { failed.push('scale-out'); }
  }
  const result = { outcome: failed.length ? 'fail' : 'ok', dryRun, plan, failed };
  if (!idleHost && !dryRun && !failed.length) {
    mkdirSync(join(root, 'machine-lifecycle'), { recursive: true });
    writeFileSync(join(root, 'machine-lifecycle/sweep-last.jsonl'), JSON.stringify(result) + '\n');
  }
  return result;
}

export async function retireIdle(host: string, stateRoot: string, seatState: string) {
  const ctx = { input: { stage: 'live', vars: { stateRoot, seatState } } };
  const result = await machineTrigger(ctx, false, liveDeps(ctx), undefined, observeMachine, host);
  if (result.outcome !== 'ok' || !result.plan.length) throw Error('Idle retirement held for ' + host);
}

if (import.meta.main) {
  const path = process.env.ELANOUS_GRAPH_CONTEXT;
  const ctx = path ? JSON.parse(readFileSync(path, 'utf8')) : {};
  console.log(JSON.stringify(await machineTrigger(ctx, process.argv.includes('--dry-run'))));
}
