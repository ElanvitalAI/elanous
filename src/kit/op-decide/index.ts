// kit/op-decide — the OP Elan decides first (OP-ELAN-DECIDES-FIRST · 0.4.18 P0 · 대표 12-18 02:2x «크리티컬 문제를 제외하고는 스스로 결정 ·
// KPI 및 조직 변경 권한 · 선 수습 · 후 사후보고»). Pure: policy · the decisions a CEO tick heal / a decide-inbox case asks for ·
// critical-or-act classification (fail closed) · door argv · the safe worktree sweep plan · the digest body. The live half is ./live.ts.
// S: 12-17 315 of 794 OP organ prescriptions went to CLAUDE-OP (no reader) — the organ diagnosed and deferred instead of deciding.
// 세 얼굴: 관측 = decisions.jsonl rows / 판단 근거 = graphs/policies/op-decide.yaml ⊕ op-mandate.yaml / 수복과 인계 = undo per row ·
//   critical → Director card · digest mail every digest.every_min.
import { applyOpKnobs, type OpRanges } from '../op-decide/knobs.js';
import type { KnobRow } from '../elan-ledger/index.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const OP_DECIDE_PATH = join(import.meta.dir, '../../../graphs/policies/op-decide.yaml');

export interface OpDecidePolicy extends OpRanges {
  readonly self: string;
  readonly critical: { readonly tags: readonly string[]; readonly crown_read: readonly string[]; readonly crown_match: string; readonly money_vars: readonly string[] };
  readonly acts: Readonly<Record<string, { readonly door: string | null; readonly undo: string; readonly cell?: string }>>;
  readonly cases: Readonly<Record<string, readonly string[]>>;
  readonly symptoms: Readonly<Record<string, { readonly kind?: string; readonly subject?: string; readonly tags?: readonly string[]; readonly by_cause?: Readonly<Record<string, string>> }>>;
  readonly per_tick_max: number;
  readonly card_repeat_min: number;
  readonly cover_retry_max: number;
  readonly worktree_sweep: { readonly enabled: number; readonly unused_min: number; readonly per_tick_max: number; readonly read_budget_sec: number; readonly act_budget_sec: number; readonly remove_min_sec: number };
  /** OP-CEO-TICK-TIMEOUT-1218: one deadline for every blocking call of an op-ceo-tick (op-mandate/live tickCalls) */
  readonly tick: { readonly budget_sec: number; readonly min_call_sec: number; readonly act_reserve_sec: number; readonly read_keep_min: number };
  readonly digest: { readonly every_min: number; readonly max_rows: number };
  readonly paths: { readonly inbox: string; readonly ledger: string; readonly digest: string; readonly cursor: string };
  readonly doors: Readonly<Record<string, readonly string[]>>;
}

export function loadOpDecide(path = OP_DECIDE_PATH, rows: readonly KnobRow[] = []): OpDecidePolicy {
  const p = parseYaml(readFileSync(path, 'utf8')) as OpDecidePolicy & { schema?: string };
  const errors: string[] = [];
  if (p?.schema !== 'op-decide@1') errors.push('schema: op-decide@1');
  if (!p?.self) errors.push('self');
  if (!p?.critical?.tags?.length) errors.push('critical.tags');
  for (const [k, a] of Object.entries(p?.acts ?? {})) if (a.door !== null && !p.doors?.[a.door]) errors.push(`acts.${k}.door ${a.door} not in doors`);
  for (const [k, kinds] of Object.entries(p?.cases ?? {})) for (const kind of kinds) if (!p.acts?.[kind]) errors.push(`cases.${k}: ${kind} not in acts`);
  for (const d of ['director-card', 'digest']) if (!p?.doors?.[d]) errors.push(`doors.${d}`);
  if (!(p?.per_tick_max > 0) || !(p?.digest?.every_min > 0) || !(p?.worktree_sweep?.unused_min > 0) || !(p?.card_repeat_min > 0) || !(p?.cover_retry_max > 0)) errors.push('per_tick_max · card_repeat_min · cover_retry_max · digest.every_min · worktree_sweep.unused_min > 0');
  if (!(p?.worktree_sweep?.read_budget_sec > 0) || !(p?.worktree_sweep?.act_budget_sec > 0) || !(p?.worktree_sweep?.remove_min_sec > 0) || !(p?.tick?.budget_sec > 0) || !(p?.tick?.min_call_sec > 0) || !(p?.tick?.read_keep_min > 0) || !(p?.tick?.act_reserve_sec > 0 && p.tick.act_reserve_sec < p.tick.budget_sec)) errors.push('worktree_sweep.read_budget_sec · act_budget_sec · remove_min_sec · tick.budget_sec · tick.min_call_sec · tick.act_reserve_sec > 0 (OP-CEO-TICK-TIMEOUT-1218 — the tick must end inside the recipe timeout)');
  if (errors.length) throw new Error(`op-decide.yaml: ${errors.join(' · ')}`);
  applyOpKnobs('op-decide', p, rows);
  return p;
}

/** One decision OP makes. vars fill the door's placeholders; a placeholder left unfilled = the decision cannot be executed → critical. */
export interface Decision {
  /** the inbox row's ref (a super-cover card key) — set on inbox decisions only */
  readonly ref?: string;
  /** how many times OP already tried this inbox case (OP's ladder · cover_retry_max) */
  readonly attempt?: number;
  /** Successful cover action awaiting a later sub-loop tick. */
  readonly verifyAfter?: string;
  readonly key: string; readonly kind: string; readonly subject: string; readonly why: string; readonly evidence: string;
  readonly source: 'tick' | 'inbox'; readonly tags?: readonly string[]; readonly vars?: Readonly<Record<string, string>>;
}
export type Tier = 'act' | 'critical' | 'proposal';
export interface Classified { readonly tier: Tier; readonly reason: string }

/** critical = a critical tag · money vars · an unknown kind · a crown read that conflicts or fails · a door that cannot be filled.
 *  An act kind with no door = proposal (a digest row naming its cell · never a card). */
export function classify(d: Decision, p: OpDecidePolicy, crownConflict: boolean | null): Classified {
  const tags = [...(d.tags ?? []), ...(Object.keys(d.vars ?? {}).some(v => p.critical.money_vars.includes(v)) ? ['money'] : [])];
  const hit = tags.find(t => p.critical.tags.includes(t));
  if (hit) return { tier: 'critical', reason: `tag ${hit}` };
  const act = p.acts[d.kind];
  if (!act) return { tier: 'critical', reason: `unknown kind ${d.kind} (fail closed)` };
  if (p.critical.crown_read.includes(d.kind)) {
    if (crownConflict === null) return { tier: 'critical', reason: 'crown read failed (fail closed)' };
    if (crownConflict) return { tier: 'critical', reason: 'crown-conflict: the target in force was set by 👑' };
  }
  if (act.door === null) return { tier: 'proposal', reason: `no door yet — cell ${act.cell ?? '?'}` };
  const argv = argvFor(d, p);
  if (!argv) return { tier: 'critical', reason: `door ${act.door} vars missing (fail closed)` };
  return { tier: 'act', reason: `non-critical ${d.kind}` };
}

const fill = (argv: readonly string[], v: Readonly<Record<string, string>>): string[] =>
  argv.map(a => a.replace(/\{([a-z_]+)\}/gu, (m, k: string) => (k in v ? v[k]! : m)));

/** the act door's argv, or null when a placeholder stays unfilled (never a half-filled door). worktree-sweep fills per path (live). */
export function argvFor(d: Decision, p: OpDecidePolicy): string[] | null {
  const act = p.acts[d.kind];
  if (!act?.door) return null;
  if (d.kind === 'worktree-sweep') return [...p.doors[act.door]!]; // per-path vars at execution
  const argv = fill(p.doors[act.door]!, { to: d.subject, body: `${d.why} · ${d.evidence}`, done: `${d.subject} 가 원인을 닫거나 근거 한 줄로 거절`, ...(d.vars ?? {}) });
  return argv.some(a => /\{[a-z_]+\}/u.test(a)) ? null : argv;
}

export const cardArgv = (p: OpDecidePolicy, d: Decision, c: Classified): string[] =>
  fill(p.doors['director-card']!, { body: `${d.key} · ${d.kind} ${d.subject} · ${c.reason} · ${d.why} · ${d.evidence}`.slice(0, 900) });

/** heal from op-ceo-tick (row.heal) → OP's own decisions. Only the parts that climbed to OP-DECIDE / a no-reader address. */
export interface HealLike {
  readonly symptom: string; readonly key: string; readonly owner: string; readonly door: string;
  readonly orders?: readonly { readonly cause: string; readonly owner: string; readonly order: string; readonly decide?: boolean; readonly subject?: string; readonly value: number; readonly held?: string }[];
}
export function decisionsFromHeal(heal: HealLike | null, dev: { readonly detail: string; readonly owner?: string } | undefined, p: OpDecidePolicy): Decision[] {
  if (!heal) return [];
  const s = p.symptoms[heal.symptom];
  const out: Decision[] = [];
  for (const o of heal.orders ?? []) {
    if (!o.decide || o.held) continue; // r1 must 2: a held cause (open cell · declined · cooldown) is not decided either
    const kind = s?.by_cause?.[o.cause] ?? 'unknown';
    out.push({ key: `${heal.symptom}:${o.cause}`, kind, subject: o.subject ?? '?', why: o.order, evidence: dev?.detail ?? '', source: 'tick' });
  }
  if (heal.orders || heal.door !== 'decide') return out; // HQ overload: one decision per cause above
  const subjects = (() => {
    if (!s?.subject) return ['?'];
    if (s.subject === 'down') return (heal.key.split(':')[1] ?? '?').split(',');
    if (s.subject === 'owner') return [dev?.owner ?? '?'];
    return [s.subject];
  })();
  for (const subject of subjects) out.push({ key: `${heal.key}`, kind: s?.kind ?? 'unknown', subject, why: `${heal.symptom} climbed to OP`, evidence: dev?.detail ?? '', source: 'tick', ...(s?.tags ? { tags: s.tags } : {}) });
  return out;
}

/** one decide-inbox row: a super-cover card (key breach:<SUB> · stalled:<SUB> · delegated:<rx>) or any Elan's ask with a structured ask */
export interface InboxRow {
  readonly at: string; readonly from: string; readonly key: string; readonly body: string;
  /** the sender's own card key (super-cover:<SUPER>:<case>:<opened at>) — OP joins its outcome to the carded rows */
  readonly ref?: string;
  readonly attempt?: number;
  /** Successful cover action awaiting a later sub-loop tick. */
  readonly verifyAfter?: string;
  readonly ask?: { readonly kind: string; readonly subject?: string; readonly tags?: readonly string[]; readonly vars?: Readonly<Record<string, string>> };
}
/** order target of an inbox case: the sub's liaison deputy, else the card's sender (a reading owner · never a no-reader address). */
export function decisionsFromInbox(r: InboxRow, p: OpDecidePolicy, deputyOf: (a: string) => string | null): Decision[] {
  const evidence = `${r.from} · ${r.body}`.slice(0, 400);
  const ref = { ...(r.verifyAfter ? { verifyAfter: r.verifyAfter } : {}), ...(r.ref ? { ref: r.ref } : {}), ...(r.attempt ? { attempt: r.attempt } : {}) };
  if (r.ask) return [{ ...ref, key: r.key, kind: r.ask.kind, subject: r.ask.subject ?? r.from, why: r.body.slice(0, 200), evidence, source: 'inbox', ...(r.ask.tags ? { tags: r.ask.tags } : {}), ...(r.ask.vars ? { vars: r.ask.vars } : {}) }];
  const [prefix, sub] = [r.key.split(':')[0]!, r.key.split(':').slice(1).join(':')];
  const kinds = p.cases[prefix];
  if (!kinds || !sub) return [{ ...ref, key: r.key, kind: 'unknown', subject: r.from, why: `case ${prefix} unknown`, evidence, source: 'inbox' }];
  return kinds.map(kind => {
    const subject = kind === 'order' ? deputyOf(prefix === 'delegated' ? r.from : sub) ?? r.from : sub;
    return { ...ref, key: r.key, kind, subject, why: `${prefix} ${sub} — ${r.from} could not close it`, evidence, source: 'inbox' };
  });
}

/** a seat worktree as the live reader sees it */
export interface WorktreeFact { readonly path: string; readonly branch: string | null; readonly clean: boolean | null; readonly lastUsedMs: number | null; readonly cwdInside: boolean; readonly primary: boolean;
  /** the work is on main or its PR is closed, and nothing in the tree would be lost · null = unread */
  readonly settled: boolean | null }
/** the sweep: every condition must hold — an unreadable fact (null) keeps the worktree (fail closed) · oldest first · per_tick_max. */
export function planWorktreeSweep(wts: readonly WorktreeFact[], p: OpDecidePolicy, nowMs: number): { remove: WorktreeFact[]; keep: Record<string, number> } {
  const keep: Record<string, number> = {};
  const k = (why: string) => { keep[why] = (keep[why] ?? 0) + 1; };
  const ok = wts.filter(w => {
    if (w.primary) return k('primary'), false;
    if (!w.branch) return k('detached-or-unreadable'), false; // a detached HEAD has no branch to keep → not ours to remove
    if (w.clean !== true) return k(w.clean === null ? 'status-unreadable' : 'dirty'), false;
    if (w.cwdInside) return k('process-cwd'), false;
    if (w.lastUsedMs === null || nowMs - w.lastUsedMs < p.worktree_sweep.unused_min * 60_000) return k('recent'), false; // not-policy: unit conversion
    if (w.settled !== true) return k(w.settled === null ? 'settled-unreadable' : 'not-landed'), false;
    return true;
  }).sort((a, b) => a.lastUsedMs! - b.lastUsedMs!);
  if (ok.length > p.worktree_sweep.per_tick_max) keep['per-tick-cap'] = ok.length - p.worktree_sweep.per_tick_max;
  return { remove: ok.slice(0, p.worktree_sweep.per_tick_max), keep };
}

/** a decision ledger row: what · why · evidence · undo · rc («선 수습 · 후 보고» — every act is on the ledger before the digest) */
export interface DecisionRow extends Decision { readonly at: string; readonly tier: Tier; readonly reason: string; readonly argv: readonly string[]; readonly undo: string; rc?: number | null; out?: string }

export function digestDue(lastAtMs: number | null, nowMs: number, p: OpDecidePolicy): boolean {
  return lastAtMs === null || nowMs - lastAtMs >= p.digest.every_min * 60_000; // not-policy: unit conversion
}
export function digestBody(rows: readonly DecisionRow[], p: OpDecidePolicy): { n: number; body: string } {
  const by = (t: Tier) => rows.filter(r => r.tier === t).length;
  const lines = rows.slice(-p.digest.max_rows).map(r => `${r.at.slice(11, 16)}Z ${r.tier} ${r.kind} ${r.subject} rc=${r.rc ?? '-'} · ${r.reason} · undo: ${r.undo}`);
  return { n: rows.length, body: [`Actions ${by('act')} · Critical ${by('critical')} · Proposals ${by('proposal')}`, ...lines].join('\n') };
}
