// HEAL-LOOP-BODY: intake -> existing readiness recipes -> fresh capability row.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { failures, failureHandoff, isHealFailure, recordHealResult } from '../kit/failure-inbox/index.js';
import { computeSelfHealRate } from '../kit/immune/self-heal-rate.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { capabilityView } from '../kit/host-readiness/capability.js';
import { liveReadinessGate, loadReadinessPolicy } from '../kit/host-readiness/index.js';
import { liveApply } from '../kit/host-readiness/normalize.js';
import { liveServerAddresses } from '../kit/host-readiness/server-address.js';
import { liveRoleCtx, liveSsh, liveWriteRows, originTipEpoch, sweepReadiness, type SweepDeps } from '../kit/host-readiness/live.js';
import { openMsgStore } from '../msg/msg-store.js';
import { appendOnce } from '../msg/append-once.js';
import { ROOM_BY } from './host-room.js';
import { FREE_UNASKED, refusedGates } from '../land-graph/train/main-gate-ask.js';

function gapTarget(row: { ref?: string; by?: string; line: string; evidence?: string }): { host: string; bundle?: string } | null {
  if (row.ref && row.ref !== 'fleet-capacity') return { host: row.ref };
  if (row.by === 'HEAL' && row.ref === 'fleet-capacity') {
    const m = /^Capability gap ([^\s/]+)\/([^\s/:]+): restore granted abilities and remeasure\.$/.exec(row.line);
    if (m) return { host: m[1]!, bundle: m[2]! };
    try {
      const parsed = JSON.parse(row.evidence ?? '{}') as { host?: unknown; bundle?: unknown };
      if (typeof parsed.host === 'string' && parsed.host)
        return { host: parsed.host, ...(typeof parsed.bundle === 'string' ? { bundle: parsed.bundle } : {}) };
    } catch { /* ignore malformed evidence */ }
  }
  return null;
}

/** The servers the last attempt at this case brought back, when the case was reported again since. */
function restoredBefore(row: { error?: string; count: number }): string[] {
  try { const last = JSON.parse(row.error ?? '') as { back: string[]; count: number }; return row.count > last.count ? last.back : []; } catch { return []; }
}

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
    const queue = failures(root).filter(r => r.closed === undefined && !failureHandoff(r) && isHealFailure(r) && r.by !== ROOM_BY   // host-room.ts measures its own cases again
      && !r.ref?.startsWith('main-unmeasured:'))   // names a commit, not a host: 103 of 223 open rows on 12-24, ahead of everything newer
      // Landing waits for a gate for main, so that case goes first (MAIN-ASKS-FOR-A-GATE).
      .sort((a, b) => Number(!refusedGates(a)) - Number(!refusedGates(b)) || (a.quick ?? a.submitted) - (b.quick ?? b.submitted)).slice(0, cap);
    // a busy server comes back by itself; HEAL restores the ones that lack something
    const notReady = (r: typeof queue[number]) => Object.entries(refusedGates(r) ?? {}).filter(([, why]) => /^not-ready|unavailable$/.test(why)).map(([h]) => h);
    const hosts = deps.hosts.filter(h => queue.some(r => gapTarget(r)?.host === h.host || notReady(r).includes(h.host)));
    const report = await sweepReadiness({ ...deps, hosts: hosts.map(h => ({ ...h, readiness: undefined })), inboxRoot: root });
    mkdirSync(join(root, 'msg'), { recursive: true });
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    const resolved: number[] = [];
    // Base readiness is not enough: role gaps, failed recipes and refused writes keep the intake open.
    const lacks = (r: typeof report.results[number]) => [...r.failed, ...r.actions?.filter(a => a.endsWith(':failed')) ?? [], ...report.changed.includes(r.host) ? [] : ['not-written'],
      ...r.checks.filter(c => !c.ok && (c.required || hosts.find(h => h.host === r.host)?.roles.some(role => deps.policy.roleChecks?.[role]?.includes(c.id)))).map(c => c.id)];
    const restoredHost = (r: typeof report.results[number]) => r.outcome === 'ready' && !lacks(r).length;
    try {
      for (const row of queue) {
        const refused = refusedGates(row);
        if (refused) {
          // Only a fresh result for main closes this case. HEAL restores and measures the servers that refused; when none came back it says so.
          const seen = report.results.filter(r => notReady(row).includes(r.host)), before = restoredBefore(row), back = seen.filter(r => restoredHost(r) && !before.includes(r.host)).map(r => r.host);   // refused again after a restore = not back
          const unasked = Object.keys(refused).filter(h => refused[h] === FREE_UNASKED);
          const detail = JSON.stringify({ count: row.count, back, unasked, still: Object.fromEntries(seen.filter(r => !back.includes(r.host)).map(r => [r.host, [...new Set(lacks(r))].join(', ') || refused[r.host]])) });
          recordHealResult(root, row.id, +deps.now(), undefined, detail, row.count, row.observationRevision ?? 0);
          appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify({ at: deps.now().toISOString(), by: 'HEAL', failure: row.id, kind: row.kind, gates: Object.keys(refused).length, back, unasked, ready: false, detail }) + '\n');
          const to = unasked.length ? 'TRAIN-MANAGER' : 'GUARDIAN';   // each is told once: the reason may change while the case is open
          if (!back.length) appendOnce(mail, `heal-handoff:${row.id}:${to}`, () => ({ from: 'HEAL', to, intent: 'request', needsAck: true,
            refs: ['failure:' + row.id], body: `Main has no check: ${row.id}. ${unasked.length ? `Free but never asked: ${unasked.join(', ')}. ` : 'No server can take it, one is needed. '}${detail}` }));
          continue;
        }
        const target = gapTarget(row);
        const result = target ? report.results.find(r => r.host === target.host) : undefined;
        const latest = failures(root).find(r => r.id === row.id);
        const alreadyClosed = latest?.closed !== undefined && latest.proof?.startsWith('host ready ');
        const bundleReady = !target?.bundle || (!!result && result.capabilityGaps?.after.every(g => g.bundle !== target.bundle));
        const ready = !!result && restoredHost(result) && bundleReady && (row.kind !== 'brain-login' || result.brainAuth === 'ok');
        let detail = result ? JSON.stringify({ actions: result.actions ?? [], failed: result.failed, why: result.why }) : 'No eligible world host for intake reference';
        const candidateProof = alreadyClosed
          ? latest!.proof
          : ready
            ? (target?.bundle ? `host ready ${result.host}/${target.bundle} measured ${result.measuredAt}` : `host ready ${result.host} ${result.measuredAt}`)
            : undefined;
        // A repeat arriving during repair invalidates this attempt. Only the inbox can accept a restore.
        const restored = alreadyClosed ? true : recordHealResult(root, row.id, +deps.now(), candidateProof, detail, row.count, row.observationRevision ?? 0);
        const proof = restored ? candidateProof : undefined;
        if (!alreadyClosed && ready && !restored) detail = 'Inbox changed during repair; restore not accepted. ' + detail;
        const action = { at: deps.now().toISOString(), by: 'HEAL', failure: row.id, host: target?.host ?? row.ref,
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
    const targetHost = (r: { ref?: string; by?: string; line: string; evidence?: string }) => gapTarget(r)?.host ?? r.ref;
    const attemptedHosts = new Set(sample.map(targetHost).filter((h): h is string => Boolean(h)));
    const returnedHosts = new Set(closed.map(targetHost).filter((h): h is string => Boolean(h)));
    // Count incidents, not reports; legacy closures lack evidence of autonomy.
    const selfHeal = computeSelfHealRate(root, now, window);
    const metrics = { at: deps.now().toISOString(), processed: queue.length, resolved: resolved.length,
      immune_self_heal_rate: selfHeal.rate,
      immune_closed_incidents: selfHeal.closed, immune_self_healed_incidents: selfHeal.selfHealed,
      immune_unattributed_closures: selfHeal.unattributed,
      immune_window_start: selfHeal.windowStart,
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
    apply: liveApply(policy, liveSsh, undefined, root), role: liveRoleCtx(), addresses: liveServerAddresses(), tipEpoch: originTipEpoch(policy), now: () => new Date(),
    writeRows: rows => liveWriteRows(rows) }, facts);
  console.log(JSON.stringify(result));
}
