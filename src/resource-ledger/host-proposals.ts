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
}

const posNum = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`host-registry policy: proposals.${key} must be a number ≥ 0`);
  return v;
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
}

export interface ConsumeDeps {
  readonly now: Date;
  readonly policy: ProposalPolicy;
  /** the ledger rows (proposals ⊕ cognition ⊕ observations) */
  events(): readonly { event: string }[];
  /** the guardian's one write door (writeHost) */
  write(w: HostWrite): HostWritePlan;
  /** append the answer rows */
  record(rows: readonly WorldHostCognitionEvent[]): void;
  /** one reply mail to the proposer · absent = no mail */
  reply?(key: string, to: string, body: string): void;
  /** the guardian's writer name (default loop:guardian) */
  readonly by?: string;
}

export interface ConsumeReport {
  readonly at: string;
  readonly pending: number;
  readonly answered: ProposalAnswer[];
}

const isFrom = (by: string, list: readonly string[]): boolean => list.some(w => w.toLowerCase() === by.trim().toLowerCase());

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
  const pending = proposals.filter(x => !answered.has(proposalKey(x))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const out: ProposalAnswer[] = [];
  let budget = p.consumePerTick;
  for (const x of pending) {
    const key = proposalKey(x);
    const age = nowMs - Date.parse(x.at);
    if (!(age <= p.maxAgeHours * 3600_000)) { out.push({ key, proposal: x, verdict: 'expired', why: `older than ${p.maxAgeHours}h — never applied late; re-propose if it still holds` }); continue; }
    // superseded only by a newer row asking for the same fields (a later health set does not swallow an earlier tag change)
    const fields = JSON.stringify(Object.keys(x.change).sort());
    const newer = pending.find(y => y !== x && y.by === x.by && y.host === x.host && y.op === x.op && JSON.stringify(Object.keys(y.change).sort()) === fields && Date.parse(y.at) > Date.parse(x.at));
    if (newer) { out.push({ key, proposal: x, verdict: 'superseded', why: `a newer ${x.op} by ${x.by} for ${x.host} (${newer.at}) is the one answered` }); continue; }
    if (!isFrom(x.by, p.applyFrom)) { out.push({ key, proposal: x, verdict: 'left-for-crown', why: `${x.by} is not in proposals.apply_from (${p.applyFrom.join(' · ')}) — CROWN reviews it` }); continue; }
    if (budget <= 0) continue;
    budget--;
    if (x.change.health === 'ready') {
      const win = nowMs - p.readyBlockOnFailedObservationMin * MIN_MS;
      const last = observations.filter(o => o.host === x.host && Date.parse(o.at) >= win).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
      if (last && !last.ok) { out.push({ key, proposal: x, verdict: 'refused', why: `${x.host} latest observation ${last.signal} failed at ${last.at} — not ready by a word; the health tick lifts it when ssh ⊕ tailnet answer` }); continue; }
    }
    // the proposal's change first: it can never override op · host · by · reason
    const w: HostWrite = { ...(x.change as Partial<HostWrite>), op: x.op as HostWrite['op'], host: x.host, by, reason: `proposal ${x.by}@${x.at}: ${x.reason}`.slice(0, 1000) };
    let plan: HostWritePlan | null = null;
    try { plan = d.write(w); } catch (e) { out.push({ key, proposal: x, verdict: 'refused', why: `write failed — ${e instanceof Error ? e.message : String(e)}` }); continue; }
    const ok = plan.result === 'applied' || plan.result === 'noop';
    out.push({ key, proposal: x, verdict: ok ? 'applied' : 'refused', why: plan.why, write: plan.result });
  }
  if (out.length) {
    d.record(out.map(a => ({ event: 'world-host-cognition' as const, at, by, host: a.proposal.host, changeKey: a.key,
      cognition: `proposal by ${a.proposal.by} (${a.proposal.at}): ${a.proposal.op} ${JSON.stringify(a.proposal.change)} — ${a.proposal.reason}`.slice(0, 1000),
      action: `${a.verdict}: ${a.why}`.slice(0, 1000), result: a.verdict === 'applied' ? 'acted' as const : 'no-action' as const })));
    if (d.reply) for (const a of out) {
      if (!isFrom(a.proposal.by, p.applyFrom)) continue;
      try { d.reply(`${a.key}:answer`, a.proposal.by, `[수호자 · 원장 제안 회신] ${a.proposal.host} ${a.proposal.op} ${JSON.stringify(a.proposal.change)} (${a.proposal.at}) → ${a.verdict} — ${a.why}`); } catch { /* the cognition row is the answer */ }
    }
  }
  return { at, pending: pending.length, answered: out };
}

/** The live pass: the lease ledger · writeHost(loop:guardian) · cognition rows appended · reply through the pulse's post. */
export function liveConsumeProposals(now = new Date(), opts: { ledgerPath?: string; reply?: (key: string, to: string, body: string) => void } = {}): ConsumeReport | null {
  const policy = tryProposalPolicy();
  if (!policy) return null;
  /* eslint-disable @typescript-eslint/no-require-imports */
  const rl = require('./resource-ledger.js') as typeof import('./resource-ledger.js');
  const hr = require('./host-registry.js') as typeof import('./host-registry.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const path = opts.ledgerPath ?? rl.resourceLedgerPath();
  return consumeProposals({
    now, policy,
    events: () => rl.readResourceLedger(path),
    write: w => hr.writeHost(w, { ledgerPath: path, now }),
    record: rows => rl.recordWorldEvents(rows, path),
    ...(opts.reply ? { reply: opts.reply } : {}),
  });
}
