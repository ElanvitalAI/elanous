import { consumeScale } from './machine-scale.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { SweepReport } from '../kit/host-readiness/live.js';
import { resourceFacts, type HostFact } from '../kit/resource-facts/index.js';
import { lifecycleHost, machinePlan, type MachineEvent } from './machine-lifecycle.js';
import { recoverMachines } from './machine-recovery.js';
import { windDown, windDownHost } from './wind-down.js';
import { observeMachine, windDownDoors } from './machine-live.js';
import { drainCutShort, liveDeps, loadFleet, type SpotDeps } from './spot-workers.js';
import { loadVmRosterPolicy } from './vm-roster.js';

const ASKS = 'ask before deleting it';
const errorText = (error: unknown): string => (error instanceof Error ? error.message.trim() : String(error ?? '').trim()) || 'failed without a reason';
type Context = { input?: { stage?: string; vars?: { stateRoot?: string; seatState?: string } } };
export async function machineTrigger(ctx: Context, dryRun: boolean, d: SpotDeps = liveDeps(ctx),
  hosts: () => readonly HostFact[] = () => resourceFacts({ ledgerPath: d.worldLedgerPath, fresh: true, allowFallback: false }).hosts,
  observe = observeMachine, idleHost?: string, doors = windDownDoors) {
  if (!dryRun && ctx.input?.stage !== 'live') throw Error('Expected live trigger');
  const root = ctx.input?.vars?.stateRoot ?? effectiveInstanceRoot();
  const plan: { host: string; reason: string; failures: number; action: string }[] = [], failed: string[] = [], reasons: string[] = [];
  const facts = new Map(hosts().map(h => [h.host, h]));
  const protectedHosts = loadVmRosterPolicy().protect;
  const pending = idleHost ? new Set<string>() : await recoverMachines(root, d, hosts, protectedHosts, dryRun, plan, failed, reasons);
  let leaving: string | null = null;
  try { if (!idleHost) leaving = await windDown(root, d, [...facts.values()], protectedHosts, doors(d), dryRun); }
  catch (error) { failed.push('wind-down'); reasons.push(`wind-down: ${errorText(error)}`); leaving = windDownHost(root); }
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
      if (pending.has(host) || host === leaving || !h || !(h.paid || worker) || !h.paidApproved || h.hq || (h.state && h.state !== 'active') || protectedHosts.includes(host)) continue;
      const at = Date.parse(event.measuredAt);
      if (d.now.getTime() - at > d.policy.launchWhen.maxFactAgeMin * 60_000 || at < Date.parse(h.registryHealthAt ?? '')) continue;
      const next = machinePlan(root, lifecycleHost(h, worker), event);
      if (!next) continue;
      const { buy, remove } = next.may, then = remove ? 'drain and retire' : 'ask before deleting the old one';
      const action = drainCutShort(worker) ? 'a hand-over was cut short: back to work, or ask' : next.reason === 'recover' ? 'restore and recheck readiness' : next.reason === 'repair' ? 'repair in place'
        : next.reason === 'keep' ? 'keep' : next.reason === 'idle' ? next.asks ? ASKS : 'drain and retire' : next.reason === 'succeeded' ? then
          : next.reason === 'disk' ? buy ? 'grow, and replace from the size threshold' : h.preemptible ? 'out of disk: nothing bought or deleted' : 'grow only'
            : buy ? 'provision, enroll, verify, ' + then : 'ask before buying a replacement';
      plan.push({ host, reason: next.reason, failures: next.failures, action });
      if (!dryRun) await observe(root, h, event, d);
    } catch (error) {
      failed.push(host);
      reasons.push(`${host}: ${errorText(error)}`);
    }
  }
  let scaleError: string | undefined;
  if (!idleHost && !dryRun) {
    try { await consumeScale(d); } catch (error) {
      failed.push('scale-out');
      scaleError = error instanceof Error && error.message.startsWith('Scale-out refused:')
        ? error.message : 'Scale-out failed';
      reasons.push(`scale-out: ${scaleError}`);
    }
  }
  const why = reasons.length ? reasons.join(' · ') : failed.length ? failed.join(', ') : undefined;
  const result = { outcome: failed.length ? 'fail' : 'ok', dryRun, plan, failed, ...(why ? { why } : {}), ...(scaleError ? { scaleError } : {}) };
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
  return result.plan.some(p => p.action === ASKS) ? 'asked' as const : 'retired' as const;
}

if (import.meta.main) {
  const path = process.env.ELANOUS_GRAPH_CONTEXT;
  const ctx = path ? JSON.parse(readFileSync(path, 'utf8')) : {};
  console.log(JSON.stringify(await machineTrigger(ctx, process.argv.includes('--dry-run'))));
}
