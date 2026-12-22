// HEAL-LOOP-BODY: intake -> existing readiness recipes -> fresh capability row.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { failures, failureHandoff, isHealFailure, recordHealResult } from '../kit/failure-inbox/index.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { capabilityView } from '../kit/host-readiness/capability.js';
import { liveReadinessGate, loadReadinessPolicy } from '../kit/host-readiness/index.js';
import { liveApply } from '../kit/host-readiness/normalize.js';
import { liveRoleCtx, liveSsh, liveWriteRows, originTipEpoch, sweepReadiness, type SweepDeps } from '../kit/host-readiness/live.js';
import { openMsgStore } from '../msg/msg-store.js';
import { appendOnce } from '../msg/append-once.js';

export async function healTick(root: string, deps: SweepDeps, facts = () => deps.hosts) {
  const dir = join(root, 'loop-agents/heal'); mkdirSync(dir, { recursive: true });
  let p;
  try {
    p = parse(withOpsValuesText('heal-loop.yaml', readFileSync(join(policiesDir(), 'heal-loop.yaml'), 'utf8')));
    if (![p?.intake_max, p?.kpi_window_min].every(Number.isFinite)) throw Error('intake_max and kpi_window_min must be finite numbers');
  } catch (e) {
    const row = { at: deps.now().toISOString(), outcome: 'error', processed: 0, resolved: 0,
      error: `HEAL policy heal-loop.yaml unavailable or invalid: ${e instanceof Error ? e.message : String(e)}` };
    appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify(row) + '\n');
    writeFileSync(join(dir, 'last-tick.json'), JSON.stringify(row) + '\n');
    return row;
  }
  const window = Math.max(1, Math.min(10080, p.kpi_window_min)) * 60000;
  const cap = Math.max(1, Math.min(64, Math.floor(p.intake_max)));
  const unlock = acquireLockSync(join(dir, '.tick.lock'), { maxTries: 1, breakDeadHolder: true });
  try {
    const now = +deps.now();
    const queue = failures(root).filter(r => r.closed === undefined && !failureHandoff(r) && isHealFailure(r))
      .sort((a, b) => (a.quick ?? a.submitted) - (b.quick ?? b.submitted)).slice(0, cap);
    const hosts = deps.hosts.filter(h => queue.some(r => r.ref === h.host));
    const report = await sweepReadiness({ ...deps, hosts: hosts.map(h => ({ ...h, readiness: undefined })), inboxRoot: root });
    mkdirSync(join(root, 'msg'), { recursive: true });
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    const resolved: number[] = [];
    try {
      for (const row of queue) {
        const result = report.results.find(r => r.host === row.ref);
        // Base readiness is not enough: role gaps, failed recipes and refused writes keep the intake open.
        const ready = result?.outcome === 'ready' && !result.failed.length &&
          !result.checks.some(c => !c.ok && (c.required || hosts.find(h => h.host === result.host)?.roles.some(role => deps.policy.roleChecks?.[role]?.includes(c.id)))) &&
          (row.kind !== 'brain-login' || result.brainAuth === 'ok') && !result.actions?.some(a => a.endsWith(':failed')) &&
          report.changed.includes(result.host);
        let detail = result ? JSON.stringify({ actions: result.actions ?? [], failed: result.failed, why: result.why }) : 'No eligible world host for intake reference';
        const candidateProof = ready ? `host ready ${result.host} ${result.measuredAt}` : undefined;
        // A repeat arriving during repair invalidates this attempt. Only the inbox can accept a restore.
        const restored = recordHealResult(root, row.id, +deps.now(), candidateProof, detail, row.count, row.observationRevision ?? 0);
        const proof = restored ? candidateProof : undefined;
        if (ready && !restored) detail = 'Inbox changed during repair; restore not accepted. ' + detail;
        const action = { at: deps.now().toISOString(), by: 'HEAL', failure: row.id, host: row.ref,
          kind: row.kind, actions: result?.actions ?? [], ready: restored, proof, detail };
        appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify(action) + '\n');
        if (restored) resolved.push(Math.max(0, (+deps.now() - row.submitted) / 60000));
        else appendOnce(mail, 'heal-handoff:' + row.id, () => ({ from: 'HEAL', to: 'GUARDIAN', intent: 'request',
          refs: ['failure:' + row.id], body: `Capability restore remains open: ${row.id}. ${detail}` }));
      }
      // Only acknowledge intake mail whose durable action row was written; unrelated mail remains visible.
      for (const message of mail.list('HEAL', 0, cap)) if (queue.some(r => message.refs?.some(ref => ref.startsWith('failure:' + r.id + ':'))))
        mail.ackMessage('HEAL', message.id);
    } finally { mail.close(); }
    const bundles = new Map([...(liveReadinessGate().contract?.bundles?.keys() ?? [])].map(b => [b, 0]));
    for (const host of facts().filter(h => h.state === 'active' && h.health === 'healthy' && !h.hq)) for (const b of capabilityView(host, now).bundles) bundles.set(b, (bundles.get(b) ?? 0) + 1);
    const sample = failures(root).filter(r => isHealFailure(r) && !failureHandoff(r) && r.owner === 'HEAL' &&
      (r.closed === undefined || r.closed >= now - window));
    const closed = sample.filter(r => r.closed !== undefined && r.proof?.startsWith('host ready '));
    const ages = closed.map(r => Math.max(0, (r.closed! - r.submitted) / 60000)).sort((a, b) => a - b);
    const attemptedHosts = new Set(sample.map(r => r.ref));
    const returnedHosts = new Set(closed.map(r => r.ref));
    // Count incidents, not reports; legacy closures lack evidence of autonomy.
    const completed = failures(root).filter(r => isHealFailure(r) && r.submitted <= now &&
      r.closed !== undefined && r.closed >= now - window && r.closed <= now);
    const autonomous = completed.filter(r => r.closureSource === 'automatic' && r.proof?.startsWith('host ready '));
    const metrics = { at: deps.now().toISOString(), processed: queue.length, resolved: resolved.length,
      immune_self_heal_rate: completed.length ? autonomous.length / completed.length : null,
      immune_closed_incidents: completed.length, immune_self_healed_incidents: autonomous.length,
      immune_unattributed_closures: completed.filter(r => !r.closureSource).length,
      immune_window_start: new Date(now - window).toISOString(),
      cap_gap_resolve_ratio: sample.length ? closed.length / sample.length : null,
      cap_gap_age_p50_min: ages.length ? ages[Math.floor(ages.length / 2)] : null,
      host_recovery_minutes: ages.length ? Math.max(...ages) : null,
      ready_return_ratio: attemptedHosts.size ? returnedHosts.size / attemptedHosts.size : null,
      hosts_capable_per_bundle: bundles.size ? Math.min(...bundles.values()) : null,
      bundles: Object.fromEntries(bundles), outcome: report.writeFailed.length ? 'fail' : 'ok' };
    writeFileSync(join(dir, 'last-tick.json'), JSON.stringify(metrics) + '\n');
    return metrics;
  } finally { unlock(); }
}

if (import.meta.main) {
  const root = effectiveInstanceRoot(), policy = loadReadinessPolicy();
  const facts = () => resourceFacts({ fresh: true }).hosts;
  const result = await healTick(root, { policy, done: liveReadinessGate().done, hosts: facts(), ssh: liveSsh,
    apply: liveApply(policy, liveSsh), role: liveRoleCtx(), tipEpoch: originTipEpoch(policy), now: () => new Date(),
    writeRows: rows => liveWriteRows(rows) }, facts);
  console.log(JSON.stringify(result));
}
