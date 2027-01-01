// HEAL-LOOP-BODY: intake -> existing readiness recipes -> fresh capability row.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValuesText } from '../kit/ops-values/reader.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { failures, failureHandoff, isHealFailure, recordHealResult, type Failure } from '../kit/failure-inbox/index.js';
import { computeSelfHealRate, SERVER_GONE } from '../kit/immune/self-heal-rate.js';
import { resourceFacts } from '../kit/resource-facts/facts.js';
import { capabilityView } from '../kit/host-readiness/capability.js';
import { handoffGaps } from '../kit/host-readiness/gap-loop.js';
import { liveReadinessGate, loadReadinessPolicy } from '../kit/host-readiness/index.js';
import { liveApply } from '../kit/host-readiness/normalize.js';
import { liveServerAddresses } from '../kit/host-readiness/server-address.js';
import { liveRoleCtx, liveSsh, liveWriteRows, originTipEpoch, sweepReadiness, type SweepDeps } from '../kit/host-readiness/live.js';
import { openMsgStore } from '../msg/msg-store.js';
import { appendOnce } from '../msg/append-once.js';
import { appendJournal } from '../loop-agent/journal.js';
import { ROOM_BY } from './host-room.js';
import { FREE_UNASKED, refusedGates } from '../land-graph/train/main-gate-ask.js';

function gapTarget(row: { ref?: string; by?: string; line: string; evidence?: string }): { host: string; bundle?: string; missing?: string[] } | null {
  let missing: string[] | undefined;
  try {
    const parsed = JSON.parse(row.evidence ?? '{}') as { host?: unknown; bundle?: unknown; missing?: unknown };
    if (Array.isArray(parsed.missing)) missing = parsed.missing.filter((x): x is string => typeof x === 'string');
    if (row.ref && row.ref !== 'fleet-capacity') return { host: row.ref };
    if (row.by === 'HEAL' && row.ref === 'fleet-capacity') {
      const m = /^Capability gap ([^\s/]+)\/([^\s/:]+): restore granted abilities and remeasure\.$/.exec(row.line);
      if (m) return { host: m[1]!, bundle: m[2]!, ...(missing ? { missing } : {}) };
      if (typeof parsed.host === 'string' && parsed.host)
        return { host: parsed.host, ...(typeof parsed.bundle === 'string' ? { bundle: parsed.bundle } : {}), ...(missing ? { missing } : {}) };
    }
  } catch { /* ignore malformed evidence */ }
  if (row.ref && row.ref !== 'fleet-capacity') return { host: row.ref };
  if (row.by === 'HEAL' && row.ref === 'fleet-capacity') {
    const m = /^Capability gap ([^\s/]+)\/([^\s/:]+): restore granted abilities and remeasure\.$/.exec(row.line);
    if (m) return { host: m[1]!, bundle: m[2]! };
  }
  return null;
}

/** The servers the last attempt at this case brought back, when the case was reported again since. */
function restoredBefore(row: { error?: string; count: number }): string[] {
  try { const last = JSON.parse(row.error ?? '') as { back: string[]; count: number }; return row.count > last.count ? last.back : []; } catch { return []; }
}

/** `left` = the rows the world ledger has retired or removed (the active ones are `facts`). */
/** Which check a repair step repairs, for the steps that repair exactly one named check (kit/host-readiness/normalize.ts). Every other
 *  step is not matched to a bundle and counts against every case of its server. */
const STEP_REPAIRS: Readonly<Record<string, readonly string[]>> = { 'data-disk': ['data_disk'] };

/** What HEAL did with the failures it took up in the last hour, read from its own rows: repaired (a fresh reading closed it) · ended
 *  because the server is gone · not handled, by the reason each row gives. HEAL-SAYS-WHAT-IT-HANDLED (12-31: 399 of its last 400 rows
 *  were «no action», and its report gave rates only; nobody could see that it handled almost nothing). */
export interface HealHour { repaired: number; gone: number; open: number; why: Record<string, number> }
export function lastHour(file: string, now: number): HealHour {
  const said: HealHour = { repaired: 0, gone: 0, open: 0, why: {} };
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return said; }
  for (const line of text.slice(-2_000_000).split('\n')) { // not-policy: an hour of rows is far less; the first line of the cut may be torn and is skipped
    let row: { at?: string; failure?: string; ready?: boolean; closed?: boolean; gone?: string; gates?: number; actions?: string[]; detail?: string };
    try { row = JSON.parse(line) as typeof row; } catch { continue; }
    const at = Date.parse(row.at ?? '');
    if (!row.failure || !(at > now - 3_600_000 && at <= now)) continue;
    if (row.ready === true) { said.repaired++; continue; }
    if (row.gone && row.closed) { said.gone++; continue; }
    said.open++;
    const failed = (row.actions ?? []).filter(a => a.endsWith(':failed')).map(a => a.slice(0, -7));
    let checks: string[] = [];
    try { checks = (JSON.parse(row.detail ?? '') as { failed?: string[] }).failed ?? []; } catch { /* a plain sentence */ }
    const why = row.gates !== undefined ? 'main has no check: the servers asked did not come back'
      : row.detail?.startsWith('No eligible world host') ? 'no such server among the active ones'
        : failed.length ? `the repair did not work: ${failed.sort().join(', ')}`
          : checks.length ? `still failing: ${[...checks].sort().join(', ')}`
            : (row.detail ?? 'no reason given').replace(/\s+/gu, ' ').slice(0, 80);
    said.why[why] = (said.why[why] ?? 0) + 1;
  }
  return said;
}
export function hourLine(h: HealHour): string {
  const why = Object.entries(h.why).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 4).map(([w, n]) => `${w} ${n}`).join(' · '); // not-policy: the four largest reasons fit one line
  return `HEAL, last hour: repaired ${h.repaired} · ended, server gone ${h.gone} · not handled ${h.open}${why ? ` (${why})` : ''}`;
}

export async function healTick(root: string, deps: SweepDeps, facts = () => deps.hosts, left: () => readonly { host: string; state?: string }[] = () => []) {
  const dir = join(root, 'loop-agents/heal'); mkdirSync(dir, { recursive: true });
  let p;
  try {
    p = parse(withOpsValuesText('heal-loop.yaml', readFileSync(join(policiesDir(), 'heal-loop.yaml'), 'utf8')));
    if (![p?.intake_max, p?.kpi_window_min, p?.retry_hold_sec].every(Number.isFinite) || p.retry_hold_sec <= 0) throw Error('intake_max, kpi_window_min and positive retry_hold_sec must be finite numbers');
  } catch (e) {
    const row = { at: deps.now().toISOString(), outcome: 'error', processed: 0, resolved: 0,
      error: `HEAL policy heal-loop.yaml unavailable or invalid: ${e instanceof Error ? e.message : String(e)}` };
    appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify(row) + '\n');
    try {
      appendJournal(dir, [{ v: 1, at: row.at, agent: 'heal', status: 'failed', action: 'heal-tick', target: 'heal-loop.yaml', what: row.error, why: 'HEAL policy check', reason: row.error, before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'HEAL' }]);
    } catch { /* keep error row return when journal cannot be written */ }
    writeFileSync(join(dir, 'last-tick.json'), JSON.stringify(row) + '\n');
    return row;
  }
  const window = Math.max(1, Math.min(10080, p.kpi_window_min)) * 60000;
  const cap = Math.max(1, Math.min(64, Math.floor(p.intake_max)));
  const unlock = acquireLockSync(join(dir, '.tick.lock'), { maxTries: 1, breakDeadHolder: true });
  try {
    const now = +deps.now();
    // Yield failed cases only when intake is oversubscribed. With spare capacity,
    // retries must remain available for fresh measurements and recovery.
    const retryAfterMs = p.retry_hold_sec * 1000;
    const eligible = failures(root).filter(r => r.closed === undefined && !failureHandoff(r) && isHealFailure(r) && r.by !== ROOM_BY
      && !r.ref?.startsWith('main-unmeasured:'));
    const queue = eligible.filter(r => eligible.length <= cap || !(r.owner === 'HEAL' && r.error && r.quick !== undefined && r.quick <= now
        && (r.lastSeen ?? r.submitted) <= r.quick && now - r.quick < retryAfterMs))
      // «Main has no check» goes before every other case, however old (MAIN-ASKS-FOR-A-GATE, #53399). #63461 turned the two keys
      // round while it added the yield above, and since then an older case went first: main waited behind it.
      .sort((a, b) => Number(!refusedGates(a)) - Number(!refusedGates(b)) || (a.quick ?? a.submitted) - (b.quick ?? b.submitted)).slice(0, cap);
    const notReady = (r: typeof queue[number]) => Object.entries(refusedGates(r) ?? {}).filter(([, why]) => /^not-ready|unavailable$/.test(why)).map(([h]) => h);
    const targets = new Map(queue.map(r => [r.id, gapTarget(r)]));
    const gapMissing = new Map<string, Set<string>>();
    for (const target of targets.values()) {
      if (!target?.bundle || !target.host) continue;
      let checks = gapMissing.get(target.host);
      if (!checks) { checks = new Set(); gapMissing.set(target.host, checks); }
      for (const id of target.missing ?? []) checks.add(id);
    }
    const hosts = deps.hosts.filter(h => queue.some(r => targets.get(r.id)?.host === h.host || notReady(r).includes(h.host)));
    const report = await sweepReadiness({
      ...deps,
      hosts: hosts.map(h => ({ ...h, readiness: undefined })),
      inboxRoot: root,
      skipGapHandoff: true,
      gapRepairs: host => [...gapMissing.get(host) ?? []],
    });
    mkdirSync(join(root, 'msg'), { recursive: true });
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    const resolved: number[] = [];
    // A-GONE-SERVER-CLOSES-ITS-FAILURES (12-31: 550 open failures of 199 servers, 192 of them retired, each looked at once a day and
    // answered «no eligible host» since HEAL's first day; real repairs in a week: 12). A failure about one server is over when the world
    // ledger says that server is retired or removed: there is nothing left to restore. A server with no row at all stays open.
    const world = new Map(left().map(h => [h.host, h.state]));
    const goneState = (host: string | undefined): string | null => { const state = host ? world.get(host) : undefined; return state === 'retired' || state === 'removed' ? state : null; };
    let gone = 0;
    // Base readiness is not enough: role gaps, failed recipes and refused writes keep the intake open.
    type Measured = typeof report.results[number];
    const lacksBase = (r: Measured) => [...r.failed, ...report.changed.includes(r.host) ? [] : ['not-written'],
      ...r.checks.filter(c => !c.ok && (c.required || hosts.find(h => h.host === r.host)?.roles.some(role => deps.policy.roleChecks?.[role]?.includes(c.id)))).map(c => c.id)];
    // A-FAILED-STEP-COUNTS-AGAINST-ITS-OWN-BUNDLE (1 January: on a server with no volume to mount, «data-disk:failed» kept the case
    // of the base bundle open although every check of that bundle passed). A failed repair step counts against the bundle it belongs
    // to: the one that lacked a check this step repairs. «verification:failed» means that something is still missing after the
    // repairs, so it belongs to the bundles that still have a gap. A step that cannot be matched keeps every case open, as before.
    const failedSteps = (r: Measured, bundle?: string): string[] => {
      const failed = r.actions?.filter(a => a.endsWith(':failed')) ?? [], gaps = r.capabilityGaps;
      if (!bundle || !gaps) return failed;
      const lacked = new Set(gaps.before.find(g => g.bundle === bundle)?.missing ?? []), still = gaps.after.some(g => g.bundle === bundle);
      return failed.filter(a => {
        const step = a.slice(0, -':failed'.length);
        if (step === 'verification') return still || gaps.after.length === 0;
        const repairs = STEP_REPAIRS[step];
        return !repairs || repairs.some(check => lacked.has(check));
      });
    };
    const lacks = (r: Measured) => [...lacksBase(r), ...failedSteps(r)];
    const restoredHost = (r: Measured) => r.outcome === 'ready' && !lacks(r).length;
    try {
      for (const row of queue) {
        const refused = refusedGates(row);
        if (refused) {
          // Only a fresh result for main closes this case. HEAL restores and measures the servers that refused; when none came back it says so.
          const seen = report.results.filter(r => notReady(row).includes(r.host)), before = restoredBefore(row), back = seen.filter(r => restoredHost(r) && !before.includes(r.host)).map(r => r.host);   // refused again after a restore = not back
          const unasked = Object.keys(refused).filter(h => refused[h] === FREE_UNASKED);
          const detail = JSON.stringify({ count: row.count, back, unasked, still: Object.fromEntries(seen.filter(r => !back.includes(r.host)).map(r => [r.host, [...new Set(lacks(r))].join(', ') || refused[r.host]])) });
          const atIso = deps.now().toISOString();
          recordHealResult(root, row.id, +deps.now(), undefined, detail, row.count, row.observationRevision ?? 0);
          appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify({ at: atIso, by: 'HEAL', failure: row.id, kind: row.kind, gates: Object.keys(refused).length, back, unasked, ready: false, detail }) + '\n');
          appendJournal(dir, [{
            v: 1, at: atIso, agent: 'heal', status: back.length ? 'acted' : 'failed', action: 'restore-host',
            target: back.length ? back.join(',') : (notReady(row).join(',') || row.ref || String(row.id)),
            what: back.length ? `restored ${back.join(', ')} for failure ${row.id}` : detail,
            why: row.line, ...(back.length ? {} : { reason: detail }), before: null, after: null,
            evidence: [`failure:${row.id}`], undo: null, source: 'tick', by: 'HEAL',
          }]);
          const to = unasked.length ? 'TRAIN-MANAGER' : 'GUARDIAN';   // each is told once: the reason may change while the case is open
          if (!back.length) appendOnce(mail, `heal-handoff:${row.id}:${to}`, () => ({ from: 'HEAL', to, intent: 'request', needsAck: true,
            refs: ['failure:' + row.id], body: `Main has no check: ${row.id}. ${unasked.length ? `Free but never asked: ${unasked.join(', ')}. ` : 'No server can take it, one is needed. '}${detail}` }));
          continue;
        }
        const target = targets.get(row.id) ?? null;
        const result = target ? report.results.find(r => r.host === target.host) : undefined;
        const left = result ? null : goneState(target?.host);
        if (left) {
          const atIso = deps.now().toISOString();
          const proof = `${SERVER_GONE} ${target!.host} is ${left} in the world ledger`, detail = JSON.stringify({ gone: left });
          const closed = recordHealResult(root, row.id, +deps.now(), proof, detail, row.count, row.observationRevision ?? 0);
          appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify({ at: atIso, by: 'HEAL', failure: row.id, host: target!.host,
            kind: row.kind, actions: [], ready: false, gone: left, closed, ...(closed ? { proof } : {}), detail }) + '\n');
          appendJournal(dir, [{
            v: 1, at: atIso, agent: 'heal', status: closed ? 'acted' : 'failed', action: 'close-gone-host',
            target: target!.host, what: closed ? proof : detail, why: row.line, ...(closed ? {} : { reason: detail }),
            before: null, after: null, evidence: [`failure:${row.id}`], undo: null, source: 'tick', by: 'HEAL',
          }]);
          if (closed) gone++;
          continue;
        }
        const latest = failures(root).find(r => r.id === row.id);
        const alreadyClosed = latest?.closed !== undefined && latest.proof?.startsWith('host ready ');
        const bundleReady = !target?.bundle || (!!result && result.capabilityGaps?.after.every(g => g.bundle !== target.bundle));
        const ready = !!result && result.outcome === 'ready' && !lacksBase(result).length && !failedSteps(result, target?.bundle).length
          && bundleReady && (row.kind !== 'brain-login' || result.brainAuth === 'ok');
        let detail = result ? JSON.stringify({ actions: result.actions ?? [], failed: result.failed, why: result.why }) : 'No eligible world host for intake reference';
        const candidateProof = alreadyClosed
          ? latest!.proof
          : ready
            ? (target?.bundle ? `host ready ${result.host}/${target.bundle} measured ${result.measuredAt}` : `host ready ${result.host} ${result.measuredAt}`)
            : undefined;
        // A repeat arriving during repair invalidates this attempt. Only the inbox can accept a restore.
        const restored = alreadyClosed ? true : recordHealResult(root, row.id, +deps.now(), candidateProof, detail, row.count, row.observationRevision ?? 0);
        const proof = restored ? candidateProof : undefined;
        const recorded = failures(root).find(r => r.id === row.id);
        const inboxChanged = recorded?.error?.startsWith('Failure repeated during repair;') || recorded?.error?.startsWith('Observation changed during repair;');
        if (!alreadyClosed && !restored && inboxChanged) detail = 'Inbox changed during repair; restore not accepted. ' + detail;
        const atIso = deps.now().toISOString();
        const action = { at: atIso, by: 'HEAL', failure: row.id, host: target?.host ?? row.ref,
          kind: row.kind, actions: result?.actions ?? [], ready: restored, proof, detail };
        appendFileSync(join(dir, 'heal-actions.jsonl'), JSON.stringify(action) + '\n');
        const journalAction = target?.bundle ? 'restore-bundle' : 'restore-host';
        const journalTarget = target?.bundle ? `${target.host}/${target.bundle}` : (target?.host ?? row.ref ?? String(row.id));
        const journalWhat = restored
          ? ((result?.actions?.length ? result.actions.join(', ') : proof) ?? 'restored')
          : detail;
        appendJournal(dir, [{
          v: 1, at: atIso, agent: 'heal', status: restored ? 'acted' : 'failed', action: journalAction,
          target: journalTarget, what: journalWhat, why: row.line, ...(restored ? {} : { reason: detail }),
          before: null, after: null, evidence: [`failure:${row.id}`, ...(proof ? [proof] : [])],
          undo: null, source: 'tick', by: 'HEAL',
        }]);
        if (restored) resolved.push(Math.max(0, (+deps.now() - row.submitted) / 60000));
        else appendOnce(mail, 'heal-handoff:' + row.id, () => ({ from: 'HEAL', to: 'GUARDIAN', intent: 'request',
          refs: ['failure:' + row.id], body: `Capability restore remains open: ${row.id}. ${detail}` }));
      }
      // A case that stays open says what is still missing by the measurement HEAL just made, not by the one before its repair (the
      // round's own reading does not hand gaps on, so the row kept the old list until the next periodic reading). Only rows judged in
      // this round, only when the list changed, and after every judgement: a fresh observation moves the row's revision.
      for (const row of queue) {
        const target = targets.get(row.id);
        const gap = target?.bundle ? report.results.find(r => r.host === target.host)?.capabilityGaps?.after.find(g => g.bundle === target.bundle) : undefined;
        if (!gap || failures(root).find(r => r.id === row.id)?.closed !== undefined) continue;
        if (JSON.stringify(gap.missing) !== JSON.stringify(target!.missing ?? null)) await handoffGaps(root, gap.host, [gap], [], +deps.now()).catch(() => {});
      }
      // Only acknowledge intake mail whose durable action row was written; unrelated mail remains visible.
      for (const message of mail.list('HEAL', 0, cap)) if (queue.some(r => message.refs?.some(ref => ref.startsWith('failure:' + r.id + ':'))))
        mail.ackMessage('HEAL', message.id);
    } finally { mail.close(); }
    const bundles = new Map([...(liveReadinessGate().contract?.bundles?.keys() ?? [])].map(b => [b, 0]));
    for (const host of facts().filter(h => h.state === 'active' && h.health === 'healthy' && !h.hq)) for (const b of capabilityView(host, now).bundles) bundles.set(b, (bundles.get(b) ?? 0) + 1);
    const sample = failures(root).filter(r => isHealFailure(r) && !failureHandoff(r) && r.owner === 'HEAL' &&
      (r.closed === undefined || r.closed >= now - window) && !r.proof?.startsWith(SERVER_GONE));
    const closed = sample.filter(r => r.closed !== undefined && r.proof?.startsWith('host ready '));
    const ages = closed.map(r => Math.max(0, (r.closed! - r.submitted) / 60000)).sort((a, b) => a - b);
    const targetHost = (r: { ref?: string; by?: string; line: string; evidence?: string }) => gapTarget(r)?.host ?? r.ref;
    const attemptedHosts = new Set(sample.map(targetHost).filter((h): h is string => Boolean(h)));
    const returnedHosts = new Set(closed.map(targetHost).filter((h): h is string => Boolean(h)));
    // Count incidents, not reports; legacy closures lack evidence of autonomy.
    const selfHeal = computeSelfHealRate(root, now, window);
    const hour = lastHour(join(dir, 'heal-actions.jsonl'), now);
    const metrics = { at: deps.now().toISOString(), processed: queue.length, resolved: resolved.length, closed_gone: gone, hour, hourLine: hourLine(hour),
      // The report's own line (federation lint asks for it): it must begin with HEAL's first KPI and its value; then the hour in words.
      kpiLine: `cap_gap_resolve_ratio ${sample.length ? Math.round(closed.length / sample.length * 100) / 100 : 'unmeasured'} · ${hourLine(hour)}`,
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
    writeRows: rows => liveWriteRows(rows) }, facts, () => resourceFacts({ fresh: true }).retiredHosts ?? []);
  console.log(JSON.stringify(result));
}
