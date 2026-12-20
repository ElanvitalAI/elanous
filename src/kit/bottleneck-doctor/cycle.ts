import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireTickLock } from '../tick-lock/index.js';
import { evalSignal } from '../pipeline-council/index.js';
import { doctorReadings, MINUTE, missingRequired, probeTrouble, recovered, verification, testRunQueueReason, type Candidate, type DoctorPolicy, type Draft, type Facts, type NonBindingRed, type ObservationRx } from './index.js';

export interface Episode extends Draft {
  id: string;
  opened: number;
  failures: number;
  checked: number | null;
  notified?: boolean;
  rung?: number;
  /** #47893 r1t m4: the TC rung's lever row could not be written — retried on every later tick of this episode (one TC notice) */
  tc_lever_pending?: { actor: string; cause: string; why: string };
  /** Set once the exhausted ladder has raised its one request — a later exhausted tick adds no mail. */
  exhausted_requested?: boolean;
  /** BOTTLENECK-DOCTOR-STALE-CAUSE-FU ①: consecutive ticks the cause's evidence read 0 (reset by any non-zero reading) */
  symptom_absent?: number;
  /** the facts.at the absent count last read — a second verify on the same tick does not count again */
  symptom_at?: number;
  /** why a verified case closed — `symptom-gone` = its evidence read 0 for `symptom_gone_ticks` ticks (the KPI may still be red) */
  closed_by?: 'symptom-gone';
  state: 'open' | 'ongoing' | 'verified' | 'failed';
  hosts: string[];
}
interface State {
  episodes: Episode[];
  sample: { id: string; first: number; covered: boolean; missed: boolean } | null;
  missed: number;
  nonBinding?: NonBindingRed & { at: number; reading: number };
  throttles?: Record<string, { since: number; suppressed: number }>;
}
export interface Ports {
  prescribe(row: Episode): string | void;
  settle(row: Episode): void;
  notice(key: string, to: string, body: string, note?: { intent?: 'request' | 'info'; deadlineAt?: string; doneWhen?: string }): void;
  /** the due passed and the owner did not close it: the same tick hands it to the stand-in (absent = no succession port) */
  succeed?(row: Episode): void;
  /** ORG-SUPPLY-UNDER-TC: a rung owned by the TC address fires this first — one TC Rx row to the stage's sub-coordinator (its lever
   *  fires on its own tick · rx-levers.yaml) · returns the row id, or null when not written (absent port = mail only). */
  tcLever?(row: Episode, lever: { actor: string; cause: string }): { ok: true; id: string } | { ok: false; why: string };
}
export const doctorHome = (root: string) => join(root, 'loop-agents', 'bottleneck-doctor');

function readState(home: string): State {
  try { return JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')) as State; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { episodes: [], sample: null, missed: 0, throttles: {} };
  }
}
export function ongoingCandidate(root: string, options: readonly Candidate[]): Candidate | undefined {
  const state = readState(doctorHome(root));
  return options.find(option => state.episodes.some(row => row.cause_key === option.cause_key && row.state !== 'verified'));
}

function write(home: string, name: string, value: unknown) {
  const path = join(home, name);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value));
  renameSync(tmp, path);
}

export function cycle(root: string, facts: Facts, candidate: Candidate | undefined, draft: Draft | null, policy: DoctorPolicy, ports: Ports, nonBinding?: NonBindingRed) {
  const home = doctorHome(root);
  mkdirSync(home, { recursive: true });
  const lock = acquireTickLock(home, new Date());
  if (lock.held) throw new Error('Bottleneck Doctor cycle is already running');
  try {
    const state = readState(home);
    const { at } = facts;
    const ownerWindow = policy.owner_window_min * MINUTE;
    state.episodes = state.episodes.filter(row => row.state !== 'verified' || at - row.opened < ownerWindow);
    const throttles = state.throttles ??= {};
    for (const [owner, throttle] of Object.entries(throttles)) {
      if (at - throttle.since >= ownerWindow) delete throttles[owner];
    }
    // a check the doctor observed as null (its source missing or stale) is its own observation defect: one notice per metric per day to
    // the source owner — never a silent null (a key the observer does not provide at all is absent, not null)
    const day = new Date(at).toISOString().slice(0, 10);
    for (const metric of Object.keys(policy.checks)) {
      if (facts.metrics[metric] === null) ports.notice(`doctor:unobserved:${metric}:${day}`, policy.unobserved_owner ?? 'COS', `Observation defect · ${metric} unobserved (no fresh source) — the doctor cannot judge this stage; connect or refresh its source.`);
    }
    const anyThroughputRed = Object.entries(policy.checks).some(([metric, check]) =>
      check.target && facts.metrics[metric] != null && facts.metrics[metric]! < (facts.metrics[`target:${metric}`] ?? -Infinity));
    const coveredSample = anyThroughputRed ? facts.throughputAt : null;
    if (state.sample && !state.sample.covered && !state.sample.missed && at - state.sample.first >= policy.missed_after_min * MINUTE) {
      ports.notice(`doctor:missed:${state.sample.id}`, 'COS', `Missed KPI drop. Throughput sample ${state.sample.id} has no prescription or ongoing cause.`);
      state.sample.missed = true;
      state.missed++;
    }
    if (coveredSample && state.sample?.id !== coveredSample) state.sample = { id: coveredSample, first: at, covered: false, missed: false };

    let outcome = 'clear';
    let rx: ObservationRx | undefined;
    let escalation: { rung: number; previous_owner: string; new_owner: string; deadline_at: string; tc_lever?: string | null; tc_lever_failed?: string; also_op?: string } | undefined;
    let tcLeverRetry: { id: string } | { failed: string } | undefined;
    let latency: number | null = null;
    const selected = candidate ?? draft;
    const validDraft = draft?.action.trim() && draft.owner.trim() && draft.metric.trim()
      && draft.verify.trim() && Number.isFinite(Date.parse(draft.due_at));
    if (selected && !validDraft) {
      ports.notice(`doctor:ownerless:${selected.cause_key}`, 'ORG-SENSOR', `ownerless · ${selected.stage} · ${selected.cause_key}`);
      outcome = 'ownerless';
    }
    if (draft && validDraft) {
      const existing = state.episodes.find(row => row.cause_key === draft.cause_key && row.state !== 'verified');
      if (existing) {
        outcome = 'ongoing';
        // #47893 r1t m4: a TC lever row that failed to write is retried every tick of the episode until it lands (never dropped)
        if (existing.tc_lever_pending && ports.tcLever) {
          const { why: _w, ...lever } = existing.tc_lever_pending;
          const r = ports.tcLever(existing, lever);
          if (r.ok) { delete existing.tc_lever_pending; tcLeverRetry = { id: r.id }; }
          else { existing.tc_lever_pending = { ...lever, why: r.why }; tcLeverRetry = { failed: r.why }; }
        }
        if (existing.state === 'open') {
          ports.settle({ ...existing, state: 'ongoing' });
          existing.state = 'ongoing';
        }
        const ladder = policy.escalation;
        const lastStep = existing.rung === undefined ? existing.checked ?? existing.opened : existing.opened;
        if (existing.state === 'failed' && selected?.cause_key === existing.cause_key && ladder
          && at - lastStep >= ladder.escalate_after_min * MINUTE) {
          const rungs = (ladder.causes[existing.cause_key] ?? ladder.default).rungs;
          // Legacy episodes are on rung 1. The policy lists only the prescriptions above it.
          const rung = existing.rung ?? 1;
          const next = rungs[rung - 1];
          if (next) {
            const nextRung = rung + 1;
            const row: Episode = { ...existing, ...draft, id: `${existing.id}:rung-${nextRung}`,
              rung: nextRung, owner: next.owner ?? existing.owner, action: next.action,
              due_at: new Date(at + policy.due_min * MINUTE).toISOString(), opened: at, checked: null,
              failures: 0, state: 'open', hosts: facts.overloadedHosts };
            // ORG-SUPPLY-UNDER-TC: the TC rung fires the stage's lever FIRST (a TC Rx row the sub-coordinator's hook pulls on its tick)
            // — the mail to TC that follows is the record, not the act
            delete row.tc_lever_pending; // a new rung starts clean (Object.assign below would carry the old rung's pending lever)
            if (existing.tc_lever_pending) delete existing.tc_lever_pending;
            // #47893 r1u m1: (stage, cause_key) first — the stage default only when the cause has no row of its own
            const byStage = ladder.tc_owner && row.owner === ladder.tc_owner ? ladder.tc_levers?.[row.stage] : undefined;
            const pick = byStage ? (byStage.causes?.[row.cause_key] ?? byStage) : undefined;
            const lever = pick ? { actor: pick.actor, cause: pick.cause } : undefined;
            const tcLever = lever && ports.tcLever ? ports.tcLever(row, lever) : undefined;
            // #47893 r1t m4: a failed lever write is kept on the episode (retried next ticks) ⊕ one TC notice with the reason
            if (tcLever && !tcLever.ok) {
              row.tc_lever_pending = { ...lever!, why: tcLever.why };
              ports.notice(`doctor:tc-lever-failed:${row.id}`, ladder.tc_owner!, `TC lever row not written for ${row.cause_key} at ${row.stage} (${lever!.actor}.${lever!.cause}): ${tcLever.why} — retried every tick of this episode`, { intent: 'info' });
            }
            const deliveredTo = ports.prescribe(row);
            escalation = { rung: nextRung, previous_owner: existing.owner, new_owner: row.owner, deadline_at: row.due_at,
              ...(tcLever ? (tcLever.ok ? { tc_lever: tcLever.id } : { tc_lever: null, tc_lever_failed: tcLever.why }) : {}) };
            rx = { action: row.action, owner: row.owner, deadline_at: row.due_at, signal: row.metric,
              ...(deliveredTo && deliveredTo !== row.owner ? { delivered_to: deliveredTo } : {}),
              evidence: { reading: facts.metrics[row.metric] ?? null, bound: row.bound, reason: row.cause_reason, verify: row.verify } };
            Object.assign(existing, row);
            latency = state.sample ? (at - state.sample.first) / MINUTE : 0;
            outcome = 'escalated';
          } else {
            outcome = 'ladder-exhausted';
            // One request for the life of the case: the metric's liaison-map primary_kpi owner (when one exists) and OP.
            // A later exhausted tick — the 54 ladder-exhausted rows of 12-15 — adds no mail and never parks the case at COS.
            const deadlineAt = new Date(at + policy.due_min * MINUTE).toISOString();
            // ORG-SUPPLY-UNDER-TC: the ladder ends at TC (exhausted_request_owner) — OP is asked too only for a crown · budget · org cause
            const opClass = ladder.op_causes?.[existing.cause_key];
            escalation = { rung, previous_owner: existing.owner, new_owner: ladder.exhausted_request_owner, deadline_at: deadlineAt, ...(opClass ? { also_op: opClass } : {}) };
            if (!existing.exhausted_requested) {
              const kpiOwner = policy.kpi_owners?.[existing.metric];
              const backedUp = kpiOwner ? mailboxBackedUp(root, kpiOwner, at) : null;
              const gap = kpiOwner ? '' : ` Gap: ${existing.metric} has no primary_kpi owner in liaison-map — this request goes to ${ladder.exhausted_request_owner} alone.`;
              const sla = backedUp ? ` ${kpiOwner!.address}'s mailbox is backed up past its SLA (${kpiOwner!.sla_min} min): ${backedUp}.` : '';
              const body = `Ladder exhausted at rung ${rung} for ${existing.cause_key} (${existing.metric}). ${existing.owner}: ${existing.action}. Verify ${existing.verify}.${gap}${sla}`;
              const note = { intent: 'request' as const, deadlineAt, doneWhen: existing.verify };
              if (kpiOwner) ports.notice(`doctor:exhausted:${existing.cause_key}:${kpiOwner.address}`, kpiOwner.address, body, note);
              ports.notice(`doctor:exhausted:${existing.cause_key}:${ladder.exhausted_request_owner}`, ladder.exhausted_request_owner, body, note);
              if (opClass && ladder.exhausted_request_owner !== 'OP') ports.notice(`doctor:exhausted:${existing.cause_key}:OP`, 'OP', `[${opClass}] ${body}`, note);
              existing.exhausted_requested = true;
            }
          }
        }
      } else if (throttles[draft.owner] || state.episodes.some(row =>
        row.owner === draft.owner && at - row.opened < ownerWindow)) {
        const throttle = throttles[draft.owner] ??= { since: at, suppressed: 0 };
        if (throttle.suppressed < policy.storm_stop_after) {
          throttle.suppressed++;
          if (throttle.suppressed === policy.storm_stop_after) {
            ports.notice(`doctor:storm:${draft.owner}:${throttle.since}`, 'COS',
              `OP card · Bottleneck Doctor paused new deliveries to ${draft.owner} until ${new Date(throttle.since + ownerWindow).toISOString()}.`);
          }
        }
        outcome = throttle.suppressed >= policy.storm_stop_after ? 'stopped' : 'narrowed';
      } else {
        const row: Episode = { ...draft, id: `${draft.cause_key}@${new Date(at).toISOString()}`, opened: at,
          failures: 0, checked: null, state: 'open', hosts: facts.overloadedHosts };
        const deliveredTo = ports.prescribe(row);
        rx = { action: row.action, owner: row.owner, deadline_at: row.due_at, signal: row.metric,
          ...(deliveredTo && deliveredTo !== row.owner ? { delivered_to: deliveredTo } : {}),
          evidence: { reading: facts.metrics[row.metric] ?? null, bound: row.bound, reason: row.cause_reason, verify: row.verify } };
        state.episodes.push(row);
        latency = state.sample ? (at - state.sample.first) / MINUTE : 0;
        outcome = 'prescribed';
      }
    }
    if (coveredSample && state.sample && (outcome === 'prescribed' || outcome === 'ongoing' || outcome === 'escalated' || outcome === 'ladder-exhausted')) state.sample.covered = true;
    const hold = state.episodes.some(row => row.metric === 'host_load_per_cpu' && row.state !== 'verified');
    write(home, 'delegation-hold.json', { hold, hosts: hold ? facts.overloadedHosts : [], at: new Date(at).toISOString() });
    // BOTTLENECK-DOCTOR-INCOMPLETE-NOT-CLEAR ①: no red is «clear» only when the required KPIs were read — a null lands/greens
    // (12-11 02:00~: throughput row stale 4 h) is «unmeasured» with the missing names, never «병목 없음»
    const missing = missingRequired(facts, policy);
    // Keep the measured red visible until a later reading shows the queue drain.
    const previous = state.nonBinding;
    const retained = selected ? undefined : nonBinding ?? previous;
    const reading = retained ? facts.metrics[retained.metric] : null;
    const decreasing = retained?.metric === previous?.metric && previous !== undefined
      && at > previous.at && at - previous.at <= policy.max_fact_age_min * MINUTE
      && reading != null && reading < previous.reading;
    const unresolved = retained && reading !== 0 && !decreasing ? retained : undefined;
    if (!unresolved) delete state.nonBinding;
    else {
      if (reading != null && Number.isFinite(reading) && (!previous || at > previous.at)) {
        state.nonBinding = { metric: unresolved.metric, cause: unresolved.cause, reason: unresolved.reason, at, reading };
      }
      if (outcome === 'clear') outcome = reading == null ? 'unmeasured' : 'non-binding';
    }
    if (outcome === 'clear' && missing.length) outcome = 'unmeasured';
    const trouble = probeTrouble(facts, policy);
    const causeReason = selected?.cause_reason ?? unresolved?.reason ?? testRunQueueReason(facts.metrics, policy, facts.at);
    const open = state.episodes.filter(row => row.exhausted_requested && row.state !== 'verified')
      .map(row => ({ cause: row.cause_key, age_min: Math.max(0, Math.floor((at - row.opened) / MINUTE)) }));
    const report = { at: new Date(at).toISOString(), outcome, cause: selected?.cause_key ?? unresolved?.cause ?? null,
      ...(open.length ? { open } : {}),
      ...(rx ? { rx } : {}),
      ...escalation,
      ...(tcLeverRetry ? { tc_lever_retry: tcLeverRetry } : {}),
      ...(causeReason ? { cause_reason: causeReason } : {}),
      ...(missing.length ? { missing } : {}), ...(trouble.failed.length || trouble.slow.length ? { probe_trouble: trouble } : {}),
      kpi: { bottleneck_detect_to_prescription_min: latency, missed_kpi_drops: state.missed } };
    write(home, 'state.json', state);
    appendFileSync(join(home, 'observations.jsonl'), JSON.stringify({ ...report, metrics: facts.metrics, throughputAt: facts.throughputAt,
      ...(facts.probes ? { probes: facts.probes } : {}) }) + '\n');
    return report;
  } finally { lock.release(); }
}


/** Unacked mail to the owner older than its liaison-map SLA — named in the escalation, never a reason to skip it. */
function mailboxBackedUp(root: string, owner: { address: string; sla_min: number }, at: number): string | null {
  const path = join(root, 'msg', 'messages.db');
  if (!existsSync(path)) return null;
  try {
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    const db = new Database(path, { readonly: true });
    try {
      const row = db.query(`SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM msg_messages m
        WHERE m.recipient = ? AND m.needs_ack = 1
        AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id AND a.recipient = m.recipient)`).get(owner.address) as { n: number; oldest: string | null } | null;
      if (!row?.n || !row.oldest) return null;
      const ageMin = (at - Date.parse(row.oldest)) / MINUTE;
      return ageMin > owner.sla_min ? `${row.n} unacked, oldest ${Math.floor(ageMin)} min` : null;
    } finally { db.close(); }
  } catch { return null; }
}

/** The owner recorded an action row for this cause (one JSON line {at, cause, action} in the policy ledger). */
function ownerActed(root: string, ledger: string, cause: string): boolean {
  const path = join(root, ledger);
  if (!existsSync(path)) return false;
  return readFileSync(path, 'utf8').split('\n').some(line => {
    if (!line.trim()) return false;
    try { const row = JSON.parse(line) as { cause?: unknown; action?: unknown }; return row.cause === cause && typeof row.action === 'string' && row.action.trim() !== ''; }
    catch { return false; }
  });
}

/** `symptom(cause_key)` = the cause's evidence count this tick (null = unread · absent port = no symptom close). */
export function verify(root: string, facts: Facts, policy: DoctorPolicy, ports: Ports, symptom?: (cause: string) => number | null) {
  const home = doctorHome(root);
  const lock = acquireTickLock(home, new Date());
  if (lock.held) throw new Error('Bottleneck Doctor cycle is already running');
  try {
    const state = readState(home);
    const goneAfter = policy.symptom_gone_ticks;
    for (const row of state.episodes) {
      if (row.state === 'verified') continue;
      // BOTTLENECK-DOCTOR-STALE-CAUSE-FU ①: the cause itself vanished (0 evidence rows, N ticks running) → the case closes even while the
      // KPI it was opened on stays red — that red now belongs to whatever cause the ranking names next, not to this one.
      const count = symptom && goneAfter ? symptom(row.cause_key) : null;
      if (count !== null && facts.at > (row.symptom_at ?? -Infinity)) {
        row.symptom_absent = count === 0 ? (row.symptom_absent ?? 0) + 1 : 0;
        row.symptom_at = facts.at;
      }
      if (goneAfter && (row.symptom_absent ?? 0) >= goneAfter) {
        row.closed_by = 'symptom-gone';
        ports.settle({ ...row, state: 'verified' });
        row.state = 'verified';
        continue;
      }
      if (facts.at < Date.parse(row.due_at) + policy.remeasure_min * MINUTE) continue;
      Object.assign(row, verification(row, policy, facts));
      const signal = policy.checks[row.metric]?.signal;
      const verdict = signal ? evalSignal(signal, doctorReadings(facts), facts.at).red : undefined;
      if (verdict === null || (!signal && facts.metrics[row.metric] == null)) continue;
      const acted = policy.refusal_at_least?.[row.cause_key] === undefined && row.exhausted_requested === true && policy.escalation ? ownerActed(root, policy.escalation.action_ledger, row.cause_key) : false;
      if (signal ? verdict === false : recovered(row, facts) || acted) {
        ports.settle({ ...row, state: 'verified' });
        row.state = 'verified';
        continue;
      }
      if (row.state === 'failed' || (row.checked !== null && facts.at < row.opened + policy.ongoing_min * MINUTE)) continue;
      row.checked = facts.at;
      row.failures++;
      // 12-09 09:50 audit: due 09:28 passed with failures 1 · ongoing and nobody took it — the first miss hands it on in the same tick
      if (row.failures === 1 && row.rung === undefined) ports.succeed?.(row);
      if (row.failures >= policy.failures_before_card) {
        // The human node owns the COS handoff. Keep the failed episode until measured recovery.
        ports.settle({ ...row, state: 'failed' });
        row.state = 'failed';
        // Escalated prescriptions advance via cycle. The exhausted ladder owns the daily COS card.
        if (row.rung !== undefined) row.notified = true;
      }
    }
    const hold = state.episodes.some(row => row.metric === 'host_load_per_cpu' && row.state !== 'verified');
    write(home, 'delegation-hold.json', { hold, hosts: hold ? facts.overloadedHosts : [], at: new Date(facts.at).toISOString() });
    write(home, 'state.json', state);
    return state.episodes.filter(row => row.state === 'failed' && !row.notified);
  } finally { lock.release(); }
}

export function handoff(root: string, rows: readonly Episode[], ports: Ports) {
  if (!rows.length) return;
  const home = doctorHome(root);
  const lock = acquireTickLock(home, new Date());
  if (lock.held) throw new Error('Bottleneck Doctor cycle is already running');
  try {
    const state = readState(home);
    const pending = new Set(rows.map(row => row.id));
    for (const row of state.episodes) {
      if (!pending.has(row.id) || row.state !== 'failed' || row.notified) continue;
      ports.notice(`doctor:failed:${row.stage}:${row.id}`, 'COS',
        `OP card · What ${row.owner} missed: ${row.stage} did not recover after ${row.failures} checks. ${row.action}. Verify ${row.verify}. Due ${row.due_at}.`);
      row.notified = true;
    }
    write(home, 'state.json', state);
  } finally { lock.release(); }
}
