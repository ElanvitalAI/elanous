// GUARDIAN-OP-ANSWER-NOT-APPLIED (0.4.12 · OP 12-11) — the host registry proposal queue GUARDIAN answers, and the repeat fold.
//
// S: a write to the host registry by anyone outside `writers` is recorded as a `world-host-proposal` row «for GUARDIAN».
// C: nothing ever read those rows. 12-11 OP proposed «minih --health ready» (maintenance 5/5 passed) and it sat 80 min unanswered,
//    while the guardian's own health tick wrote `set gcp2 --health down` for a seed-only host (code default, never registered) —
//    refused «not in the registry» and re-appended ~680 times in a day, burying the one proposal that mattered.
// Q: how does a proposal reach GUARDIAN's one write — oldest first, answered either way, back to the proposer — and how does a
//    standing refusal stop flooding the queue?
// A: `consumeProposals(…)` — each guardian pulse takes the oldest unanswered `proposed` rows (policy consume_per_tick), expires the
//    stale ones (max_age_hours · never applied late), supersedes an older row by the same proposer for the same host·op, leaves rows
//    by proposers outside apply_from for CROWN, refuses a health→ready while the host's latest observation failed, and applies the
//    rest through writeHost(by loop:guardian). Every answer is one `world-host-cognition` row (changeKey host-proposal:…) — the
//    «answered» mark — and one reply mail to the proposer. `repeatOf(…)` folds a non-applied row equal to one already written within
//    dedupe_min (writeHost appends nothing).
// 세 얼굴 — 관측: `eln world host proposals` ⊕ `eln world host show <h>` (cognition rows) ⊕ the reply mail · 판단 근거:
//   graphs/policies/host-registry.yaml `proposals:` ⊕ the host's observations · 수복과 인계: applied = the guardian's own write
//   (reversible by the next proposal) · refused / left for CROWN = named in the reply, the proposer re-proposes or asks 대표.
//
// GUARDIAN-DIRECTOR-PRIORITY (대표 12-19 07:2x «호스트 태그 등은 수호자가 대신 적용하되, DIRECTOR 의 요청이 최우선으로 처리되는
// 구조»): a proposal by a `priority_from` seat (DIRECTOR · OP) whose pane seat the els server confirmed (`byConfirmed`) goes to the
// head of the queue — before every older proposal, outside consume_per_tick, and the pulse answers the queue before its own probes and
// health tick. Only the order changes: apply_from, the write door's checks and the failed-probe refusal stay as they are.
// `overduePriority(…)` names a priority proposal still unanswered past priority_alarm_min (shadow / off / a failing pass) — the pulse
// alarms the proposer and the guardian's supervisor once per proposal.
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { hostRegistryPolicyPath } from '../kit/resource-facts/host-tags.js';
import type { HostWrite, HostWritePlan } from './host-registry.js';
import type { WorldHostCognitionEvent, WorldHostProposalEvent } from './world-ledger-events.js';

export interface ProposalPolicy {
  readonly consumePerTick: number;
  readonly maxAgeHours: number;
  readonly applyFrom: readonly string[];
  readonly readyBlockOnFailedObservationMin: number;
  readonly dedupeMin: number;
  /** GUARDIAN-DIRECTOR-PRIORITY: proposers whose confirmed proposal heads the queue (default DIRECTOR · OP). */
  readonly priorityFrom: readonly string[];
  /** a priority proposal unanswered this long → one alarm (default 6 min ≈ 3 guardian pulses). */
  readonly priorityAlarmMin: number;
}

const posNum = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`host-registry policy: proposals.${key} must be a number ≥ 0`);
  return v;
};

/** The seats that speak for the CEO console (the OP face): DIRECTOR (the eln TUI seat · 대표 12-19) ⊕ OP (its address until cutover). */
export const DEFAULT_PRIORITY_FROM: readonly string[] = ['DIRECTOR', 'OP'];
const strList = (v: unknown, key: string): string[] => {
  if (!Array.isArray(v) || !v.every(x => typeof x === 'string')) throw new Error(`host-registry policy: proposals.${key} must be a string list`);
  return v as string[];
};

/** Strict parse of the `proposals:` block (throws naming the bad key). */
export function parseProposalPolicy(text: string): ProposalPolicy {
  const d = parseYaml(text) as Record<string, unknown> | null;
  const p = d?.proposals as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('host-registry policy: proposals must be a mapping');
  const from = p.apply_from;
  if (!Array.isArray(from) || !from.every(x => typeof x === 'string')) throw new Error('host-registry policy: proposals.apply_from must be a string list');
  return {
    consumePerTick: Math.floor(posNum(p.consume_per_tick, 'consume_per_tick')),
    maxAgeHours: posNum(p.max_age_hours, 'max_age_hours'),
    applyFrom: from as string[],
    readyBlockOnFailedObservationMin: posNum(p.ready_block_on_failed_observation_min, 'ready_block_on_failed_observation_min'),
    dedupeMin: posNum(p.dedupe_min, 'dedupe_min'),
    priorityFrom: p.priority_from === undefined ? DEFAULT_PRIORITY_FROM : strList(p.priority_from, 'priority_from'),
    priorityAlarmMin: p.priority_alarm_min === undefined ? 6 : posNum(p.priority_alarm_min, 'priority_alarm_min'),
  };
}

let cached: { path: string; policy: ProposalPolicy } | null = null;
export function loadProposalPolicy(path = hostRegistryPolicyPath()): ProposalPolicy {
  if (cached && cached.path === path) return cached.policy;
  const policy = parseProposalPolicy(readFileSync(path, 'utf8'));
  cached = { path, policy };
  return policy;
}
/** Never throws: the policy or null (no block = no consume · no fold — the old behaviour). */
export function tryProposalPolicy(path?: string): ProposalPolicy | null { try { return loadProposalPolicy(path); } catch { return null; } }

const MIN_MS = 60_000;
const sameProposal = (a: WorldHostProposalEvent, b: WorldHostProposalEvent): boolean => a.by === b.by && a.host === b.host && a.op === b.op
  && a.result === b.result && a.why === b.why && JSON.stringify(a.change) === JSON.stringify(b.change);

/** The cognition row key that marks one proposal answered. */
export const proposalKey = (p: Pick<WorldHostProposalEvent, 'by' | 'host' | 'op' | 'at'>): string => `host-proposal:${p.by}:${p.host}:${p.op}:${p.at}`;
/** The cognition row key that marks a priority answer's reply delivered (GUARDIAN-DIRECTOR-PRIORITY r1). */
export const repliedKey = (proposal: string): string => `${proposal}:replied`;

/** Pure: the earlier equal non-applied row within the window (newest first scan · stops past the window), or null.
 *  A `proposed` row the guardian already answered is not a repeat — a re-proposal after an answer is a new request. */
export function repeatOf(events: readonly { event: string; at?: string }[], ev: WorldHostProposalEvent, windowMin: number): WorldHostProposalEvent | null {
  if (!(windowMin > 0)) return null;
  const cutoff = Date.parse(ev.at) - windowMin * MIN_MS;
  const answered = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    const t = typeof e.at === 'string' ? Date.parse(e.at) : NaN;
    if (e.event === 'world-host-cognition') { answered.add((e as WorldHostCognitionEvent).changeKey); continue; }
    if (Number.isFinite(t) && t < cutoff) break;
    if (e.event !== 'world-host-proposal') continue;
    const x = e as WorldHostProposalEvent;
    if (sameProposal(x, ev) && !(x.result === 'proposed' && answered.has(proposalKey(x)))) return x;
  }
  return null;
}

export type ProposalVerdict = 'applied' | 'refused' | 'expired' | 'superseded' | 'left-for-crown';
export interface ProposalAnswer {
  readonly key: string;
  readonly proposal: WorldHostProposalEvent;
  readonly verdict: ProposalVerdict;
  readonly why: string;
  /** the write result when the guardian wrote (applied · noop · refused) */
  readonly write?: HostWritePlan['result'];
  /** answered at the head of the queue (GUARDIAN-DIRECTOR-PRIORITY) */
  readonly priority?: boolean;
}

export interface ConsumeDeps {
  readonly now: Date;
  readonly policy: ProposalPolicy;
  /** the ledger rows (proposals ⊕ cognition ⊕ observations) */
  events(): readonly { event: string }[];
  /** the guardian's one write door (writeHost) */
  write(w: HostWrite, key?: string): HostWritePlan;
  /** append the answer rows */
  record(rows: readonly WorldHostCognitionEvent[]): void;
  /** one reply mail to the proposer · absent = no mail. A priority reply counts as delivered only when this neither throws nor
   *  returns null / false (the pulse's post returns null on a failed append) — undelivered ones are re-posted next pass. */
  reply?(key: string, to: string, body: string): unknown;
  /** the guardian's writer name (default loop:guardian) */
  readonly by?: string;
}

export interface ConsumeReport {
  readonly at: string;
  readonly pending: number;
  readonly answered: ProposalAnswer[];
  /** priority replies re-posted this pass (their first post failed) */
  readonly resent?: number;
}

const isFrom = (by: string, list: readonly string[]): boolean => list.some(w => w.toLowerCase() === by.trim().toLowerCase());
/** A queue-head proposal: a priority_from seat ⊕ an apply_from seat ⊕ the els server confirmed the seat (a typed --by is not enough). */
export const isPriorityProposal = (x: Pick<WorldHostProposalEvent, 'by' | 'byConfirmed'>, p: ProposalPolicy): boolean =>
  x.byConfirmed === true && isFrom(x.by, p.priorityFrom) && isFrom(x.by, p.applyFrom);
/** Queue order: priority proposals first, then oldest first (a stable sort keeps time order inside each band). */
const queueOrder = (p: ProposalPolicy) => (a: WorldHostProposalEvent, b: WorldHostProposalEvent): number =>
  (Number(isPriorityProposal(b, p)) - Number(isPriorityProposal(a, p))) || (Date.parse(a.at) - Date.parse(b.at));

/** Pure-ish (deps injected): one pass over the proposal queue — oldest first, at most consume_per_tick applied/refused answers. */
export function consumeProposals(d: ConsumeDeps): ConsumeReport {
  const nowMs = d.now.getTime(); const at = d.now.toISOString(); const p = d.policy; const by = d.by ?? 'loop:guardian';
  const events = d.events();
  const answered = new Set<string>();
  const proposals: WorldHostProposalEvent[] = [];
  const observations: { host: string; at: string; ok: boolean; signal: string }[] = [];
  for (const e of events) {
    if (e.event === 'world-host-cognition') answered.add((e as WorldHostCognitionEvent).changeKey);
    else if (e.event === 'world-host-proposal' && (e as WorldHostProposalEvent).result === 'proposed') proposals.push(e as WorldHostProposalEvent);
    else if (e.event === 'world-host-observation') observations.push(e as unknown as { host: string; at: string; ok: boolean; signal: string });
  }
  const pending = proposals.filter(x => !answered.has(proposalKey(x))).sort(queueOrder(p));
  // GUARDIAN-DIRECTOR-PRIORITY r1: a priority answer whose reply never went out (post failed) is re-posted this pass, same key.
  const cognitionOf = new Map<string, WorldHostCognitionEvent>();
  for (const e of events) if (e.event === 'world-host-cognition') cognitionOf.set((e as WorldHostCognitionEvent).changeKey, e as WorldHostCognitionEvent);
  // No age cap: an answer stays owed until delivered, however long the post outage (r1b).
  const unreplied = d.reply ? proposals.filter(x => isPriorityProposal(x, p) && answered.has(proposalKey(x)) && !answered.has(repliedKey(proposalKey(x)))) : [];
  const out: ProposalAnswer[] = [];
  let budget = p.consumePerTick;
  // GUARDIAN-DIRECTOR-PRIORITY r5 ② (the regression this PR's reorder would open): the units a priority proposal set this pass
  // (host × unit) — the ordinary budget must not overwrite them later in the same pass. Units: one per tag (add ⊕ remove of the same tag collide · another tag does not) · `state` for add · retire · rm ·
  // restore · one per other field (capacity per key). A non-priority row loses only the units the console set: the rest still applies.
  const won = new Set<string>();
  const STATE_OPS = new Set(['add', 'retire', 'rm', 'restore']);
  const unitsOf = (x: WorldHostProposalEvent): string[] => {
    const u: string[] = STATE_OPS.has(x.op) ? ['state'] : [];
    for (const [k, v] of Object.entries(x.change)) {
      if ((k === 'addTags' || k === 'removeTags') && Array.isArray(v)) for (const t of v) u.push(`tag:${String(t)}`);
      else if (k === 'capacity' && v && typeof v === 'object') for (const c of Object.keys(v)) u.push(`capacity.${c}`);
      else u.push(k);
    }
    return u.map(n => `${x.host}\u0000${n}`);
  };
  /** The non-priority change minus the units the console set this pass — null when nothing of it may still apply. */
  const remainder = (x: WorldHostProposalEvent): Record<string, unknown> | null => {
    const hit = (n: string) => won.has(`${x.host}\u0000${n}`);
    if (STATE_OPS.has(x.op) && hit('state')) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x.change)) {
      if ((k === 'addTags' || k === 'removeTags') && Array.isArray(v)) { const keep = v.filter(t => !hit(`tag:${String(t)}`)); if (keep.length) out[k] = keep; }
      else if (k === 'capacity' && v && typeof v === 'object') { const keep = Object.fromEntries(Object.entries(v).filter(([c]) => !hit(`capacity.${c}`))); if (Object.keys(keep).length) out[k] = keep; }
      else if (!hit(k)) out[k] = v;
    }
    return Object.keys(out).length || STATE_OPS.has(x.op) ? out : null;
  };
  for (const x of pending) {
    const key = proposalKey(x);
    const age = nowMs - Date.parse(x.at);
    const priority = isPriorityProposal(x, p);
    const pr = priority ? { priority } : {};
    if (!(age <= p.maxAgeHours * 3600_000)) { out.push({ key, proposal: x, verdict: 'expired', ...pr, why: `older than ${p.maxAgeHours}h — never applied late; re-propose if it still holds` }); continue; }
    // Only a newer proposal covering every affected unit replaces this one. Different tags are independent.
    const units = unitsOf(x);
    // GUARDIAN-DIRECTOR-PRIORITY r5 ①: a confirmed priority row is out of the newer/supersede search for any unconfirmed row
    // (only a newer confirmed one replaces it) · the general same-pass conflict model = EDGE cell GUARDIAN-DIRECTOR-CONFLICT-RESOLVE
    const newer = pending.find(y => y !== x && y.by === x.by && y.host === x.host && y.op === x.op && units.length > 0 && units.every(u => unitsOf(y).includes(u)) && Date.parse(y.at) > Date.parse(x.at)
      && (isPriorityProposal(y, p) || !isPriorityProposal(x, p)));
    if (newer) { out.push({ key, proposal: x, verdict: 'superseded', ...pr, why: `a newer ${x.op} by ${x.by} for ${x.host} (${newer.at}) is the one answered` }); continue; }
    if (!isFrom(x.by, p.applyFrom)) { out.push({ key, proposal: x, verdict: 'left-for-crown', why: `${x.by} is not in proposals.apply_from (${p.applyFrom.join(' · ')}) — CROWN reviews it` }); continue; }
    if (!priority && budget <= 0) continue;   // a priority proposal never waits for the per-tick budget · no budget = stays pending
    // r5 ② after apply_from and the budget gate (r1e): a CROWN-bound row stays left-for-crown, a row without budget stays pending
    const clash = !priority && unitsOf(x).some(u => won.has(u));
    const change = clash ? remainder(x) : x.change;
    if (change === null) { out.push({ key, proposal: x, verdict: 'superseded', why: `a confirmed priority request set ${x.host} ${x.op} ${JSON.stringify(x.change)} this pass — it stands; re-propose to change it` }); continue; }
    if (!priority) budget--;
    if (change.health === 'ready') {
      const win = nowMs - p.readyBlockOnFailedObservationMin * MIN_MS;
      const last = observations.filter(o => o.host === x.host && Date.parse(o.at) >= win).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
      if (last && !last.ok) { out.push({ key, proposal: x, verdict: 'refused', ...(priority ? { priority } : {}), why: `${x.host} latest observation ${last.signal} failed at ${last.at} — not ready by a word; the health tick lifts it when ssh ⊕ tailnet answer` }); continue; }
    }
    // the proposal's change first: it can never override op · host · by · reason
    const w: HostWrite = { ...(change as Partial<HostWrite>), op: x.op as HostWrite['op'], host: x.host, by, reason: `proposal ${x.by}@${x.at}: ${x.reason}`.slice(0, 1000) };
    let plan: HostWritePlan | null = null;
    try { plan = d.write(w, key); } catch (e) { out.push({ key, proposal: x, verdict: 'refused', ...(priority ? { priority } : {}), why: `write failed — ${e instanceof Error ? e.message : String(e)}` }); continue; }
    const ok = plan.result === 'applied' || plan.result === 'noop';
    if (ok && priority) for (const u of unitsOf(x)) won.add(u);
    const trimmed = clash ? ` · applied without what a confirmed priority request set this pass (${JSON.stringify(x.change)} → ${JSON.stringify(change)})` : '';
    out.push({ key, proposal: x, verdict: ok ? 'applied' : 'refused', why: `${plan.why}${trimmed}`, write: plan.result, ...(priority ? { priority } : {}) });
  }
  if (out.length) {
    d.record(out.map(a => ({ event: 'world-host-cognition' as const, at, by, host: a.proposal.host, changeKey: a.key,
      cognition: `proposal by ${a.proposal.by} (${a.proposal.at}): ${a.proposal.op} ${JSON.stringify(a.proposal.change)} — ${a.proposal.reason}`.slice(0, 1000),
      action: `${a.verdict}: ${a.why}`.slice(0, 1000), result: a.verdict === 'applied' ? 'acted' as const : 'no-action' as const })));
  }
  const replied: WorldHostCognitionEvent[] = [];
  const send = (x: WorldHostProposalEvent, key: string, priority: boolean, result: string): void => {
    let ok = false;
    try { const r = d.reply!(`${key}:answer`, x.by, `[수호자 · ${priority ? '우선 처리 회신' : '원장 제안 회신'}] ${x.host} ${x.op} ${JSON.stringify(x.change)} (${x.at}) → ${result}`); ok = r !== null && r !== false; }
    catch { ok = false; }   // the cognition row is the answer; a priority reply is retried next pass
    if (ok && priority) replied.push({ event: 'world-host-cognition', at, by, host: x.host, changeKey: repliedKey(key),
      cognition: `reply to ${x.by} for ${key}`.slice(0, 1000), action: 'replied', result: 'acted' });
  };
  if (d.reply) {
    for (const x of unreplied) { const key = proposalKey(x); send(x, key, true, cognitionOf.get(key)?.action ?? 'answered'); }
    for (const a of out) if (isFrom(a.proposal.by, p.applyFrom)) send(a.proposal, a.key, a.priority === true, `${a.verdict} — ${a.why}`);
  }
  if (replied.length) d.record(replied);
  return { at, pending: pending.length, answered: out, ...(unreplied.length ? { resent: unreplied.length } : {}) };
}

/** Pure: priority proposals still unanswered past priority_alarm_min (and inside max_age) — oldest first. The pulse alarms each once. */
export function overduePriority(events: readonly { event: string }[], p: ProposalPolicy, now: Date): WorldHostProposalEvent[] {
  const answered = new Set<string>(); const rows: WorldHostProposalEvent[] = [];
  for (const e of events) {
    if (e.event === 'world-host-cognition') answered.add((e as WorldHostCognitionEvent).changeKey);
    else if (e.event === 'world-host-proposal' && (e as WorldHostProposalEvent).result === 'proposed') rows.push(e as WorldHostProposalEvent);
  }
  const nowMs = now.getTime();
  // not answered, or answered but its reply never went out (GUARDIAN-DIRECTOR-PRIORITY r1)
  // an unanswered one inside max_age (past it the pass answers «expired» — which is owed a reply too) · an answered-but-unreplied one
  // at any age (the answer is owed until the post goes through · r1b)
  return rows.filter(x => isPriorityProposal(x, p)).filter(x => {
    const age = nowMs - Date.parse(x.at); if (!(age > p.priorityAlarmMin * MIN_MS)) return false;
    if (!answered.has(proposalKey(x))) return age <= p.maxAgeHours * 3600_000;
    return !answered.has(repliedKey(proposalKey(x)));
  })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The live pass: the lease ledger · writeHost(loop:guardian) · cognition rows appended · reply through the pulse's post. */
export function liveConsumeProposals(now = new Date(), opts: { ledgerPath?: string; reply?: (key: string, to: string, body: string) => unknown } = {}): ConsumeReport | null {
  const policy = tryProposalPolicy();
  if (!policy) return null;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const rl = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  const hr = require('./host-registry.js') as typeof import('./host-registry.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const path = opts.ledgerPath ?? rl.resourceLedgerPath();
  let report: ConsumeReport | null = null;
  // Serialize passes across guardian processes; each write has its own ledger lock.
  rl.withResourceLedgerLock(`${path}.proposal-pass`, () => {
    report = consumeProposals({
      now, policy,
      events: () => rl.readResourceLedger(path),
      write: (w, key) => hr.writeHost(w, { ledgerPath: path, now, proposalSafety: true, proposalKey: key }),
      record: rows => rl.recordWorldEvents(rows, path),
      ...(opts.reply ? { reply: opts.reply } : {}),
    });
  });
  return report;
}
