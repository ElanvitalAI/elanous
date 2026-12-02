// KIT mail-route · question policy gate — QUESTION-TO-POLICY-GATE (0.4.3 P0 · 대표 11-28 «질문 안 생기는 구조»).
// Before a hand / subagent / coordinator asks OP · 대표 a question (or raises ✋), this policy answers what it can:
//   rule hit  → the question is NOT sent (0건 발신) and no mail row is written: the entrance appends one enforcement
//               receipt (rule · door · owner/executor) to kpi.events_ledger and the sender reads the policy answer.
//               No durable receipt (no ledger · write refused) = fail-open: the question goes out as addressed.
//   rule miss → the question goes out as addressed AND one «정책 구멍» (policy-gap) event is logged so an
//               upstream cell can be opened to close the hole.
// A refused / missing table = fail-open: the question goes out as addressed (a PARSE failure also logs a
// policy-hole event; a MISSING file is the door off). Shape follows upward-mail.ts: the policy is DATA
// (graphs/policies/question-routing.yaml), mtime-cached, pure verdict over the envelope, JSONL KPI lines under
// <state>/msg/ (question-routing.yaml kpi.ledger · policy_gap.ledger). 세 얼굴: 관측 = the KPI ledger ⊕
// `readQuestionKpi` · 판단 근거 = {@link questionPolicyVerdict} over the policy file · 수복과 인계 = add the
// missing rule to the YAML (the gap event names the question) · delete the file = door off.
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

export const QUESTION_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/question-routing.yaml');
/** The gaps ledger used when the policy itself failed to parse (its own name is unreadable). */
export const QUESTION_GAPS_DEFAULT = 'question-policy-gaps.jsonl';

export interface QuestionPolicyRule {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly rule: string;
  readonly enforceDoor: string;
  readonly owner: string;
  readonly secondaryOwner: string | null;
  /** Enforcement metadata (e.g. the human-only door goes around OP); NOT a match filter. */
  readonly bypassTargets: readonly string[];
  readonly refsAny: readonly string[];
  /** Each group matches when EVERY regex in it matches the body (case-insensitive). */
  readonly groups: readonly (readonly RegExp[])[];
}

export interface QuestionPolicy {
  readonly targets: ReadonlySet<string>;
  readonly passSenders: ReadonlySet<string>;
  /** Rule owners that mean «the asker runs the door itself» (YAML `asker_owners`). */
  readonly askerOwners: ReadonlySet<string>;
  readonly questionKinds: ReadonlySet<string>;
  readonly questionIntents: ReadonlySet<string>;
  readonly handRaiseMarkers: readonly string[];
  readonly questionMarkers: readonly string[];
  readonly gap: { readonly eventKind: string; readonly refPrefix: string; readonly ledger: string; readonly upstreamQueue: string };
  readonly kpi: { readonly ledger: string; readonly eventsLedger: string; readonly windowHours: number; readonly enforcementRefPrefix: string };
  readonly rules: readonly QuestionPolicyRule[];
}

export type QuestionPolicyLoad = { readonly ok: true; readonly policy: QuestionPolicy } | { readonly ok: false; readonly reason: 'missing' | 'invalid' };

const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const low = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const words = (v: unknown): string[] => list(v).map(low).filter(Boolean);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const fname = (v: unknown, d: string): string => (typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,80}$/u.test(v.trim()) ? v.trim() : d);
const res = (v: unknown): RegExp[] => list(v).flatMap((x) => { try { return typeof x === 'string' && x.trim() ? [new RegExp(x, 'iu')] : []; } catch { return []; } });

const ruleFrom = (v: unknown): QuestionPolicyRule | null => {
  const o = obj(v);
  const id = str(o.id).trim();
  const m = obj(o.match);
  const refsAny = list(m.refs_any).map(low).filter(Boolean);
  const groups = list(m.any_groups).map((g) => res(obj(g).all)).filter((g) => g.length > 0);
  const door = str(o.enforce_door).trim();
  const owner = up(o.owner);
  if (!id || !door || !owner || (!refsAny.length && !groups.length)) return null;
  return {
    id, category: str(o.category, 'auto_rule'), title: str(o.title, id), rule: str(o.rule), enforceDoor: door, owner,
    secondaryOwner: up(o.secondary_owner) || null, bypassTargets: list(o.bypass_targets).map(up).filter(Boolean), refsAny, groups,
  };
};

/** Parse the table · null = refused (fail-closed: the gate is off, questions go out). Pure. */
export function questionPolicyFrom(raw: unknown): QuestionPolicy | null {
  const o = obj(raw);
  if (o.version !== 1 && o.schema !== 'question-routing/1') return null;
  const targets = list(o.targets).map(up).filter(Boolean);
  const rules = list(o.rules).map(ruleFrom).filter((r): r is QuestionPolicyRule => r !== null);
  if (!targets.length || !rules.length) return null;
  const gapO = obj(o.policy_gap);
  const kpiO = obj(o.kpi);
  return {
    targets: new Set(targets),
    passSenders: new Set(list(o.pass_senders).map(up).filter(Boolean)),
    askerOwners: new Set(list(o.asker_owners).map(up).filter(Boolean)),
    questionKinds: new Set(words(o.question_kinds)),
    questionIntents: new Set(words(o.question_intents)),
    handRaiseMarkers: list(o.hand_raise_markers).map((x) => str(x)).filter(Boolean),
    questionMarkers: words(o.question_markers),
    gap: {
      eventKind: str(gapO.event_kind, 'policy-gap'), refPrefix: str(gapO.ref_prefix, 'policy-gap:'),
      ledger: fname(gapO.ledger, QUESTION_GAPS_DEFAULT), upstreamQueue: str(gapO.upstream_queue, 'policy-gap-upstream'),
    },
    kpi: {
      ledger: fname(kpiO.ledger, 'question-policy-kpi.jsonl'), eventsLedger: fname(kpiO.events_ledger, 'question-policy-events.jsonl'),
      windowHours: typeof kpiO.window_hours === 'number' && kpiO.window_hours > 0 ? kpiO.window_hours : 24,
      enforcementRefPrefix: str(kpiO.enforcement_ref_prefix, 'policy-enforce:'),
    },
    rules,
  };
}

let cache: { key: string; load: QuestionPolicyLoad } | null = null;
/** The shipped table (mtime-cached) · `{ok:false, reason:'missing'}` = door off · `'invalid'` = fail-closed + hole event. Never throws. */
export function loadQuestionPolicy(file = QUESTION_POLICY_FILE): QuestionPolicyLoad {
  let key: string;
  try { key = `${file}@${statSync(file).mtimeMs}`; } catch { return { ok: false, reason: 'missing' }; }
  if (cache?.key === key) return cache.load;
  let load: QuestionPolicyLoad;
  try {
    const policy = questionPolicyFrom(parseYaml(readFileSync(file, 'utf8')));
    load = policy ? { ok: true, policy } : { ok: false, reason: 'invalid' };
  } catch { load = { ok: false, reason: 'invalid' }; }
  cache = { key, load };
  return load;
}

/** The load the entrance uses: an explicit one wins (null = door explicitly off); under bun test the default is off (tests opt in). */
export function defaultQuestionPolicyLoad(explicit?: QuestionPolicyLoad | null): QuestionPolicyLoad | null {
  if (explicit !== undefined) return explicit;
  // Same test isolation as liveUpwardLadder: a test never reads the shipped table — it injects its own.
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  return loadQuestionPolicy();
}

/** One «정책 집행» receipt — the durable row that replaces a question the policy answered (TC #264886 «치환+집행 영수»). */
export type PolicyEnforcementReceipt = {
  readonly id: string;
  readonly at: string;
  readonly event: 'policy-enforce';
  readonly rule: string;
  readonly category: string;
  /** Who executes the door (the rule owner · `HAND` = the asker itself · `CROWN` = the 대표 card, never via OP). */
  readonly owner: string;
  readonly secondaryOwner: string | null;
  /** The seat that runs the door: `ASKER` / `HAND` resolve to the asking seat (TC #264886 ①③), others stay the owner. */
  readonly executor: string;
  readonly door: string;
  readonly answer: string;
  readonly asker: string;
  /** The guarded address the question was aimed at — it received nothing. */
  readonly addressed: string;
  readonly bypass: readonly string[];
  readonly via: 'refs' | 'body';
  readonly handRaise: boolean;
  readonly question: string;
  readonly refs: readonly string[];
};

/**
 * QUESTION-TO-POLICY-GATE enforcement receipt — a rule hit means the question is NEVER sent (0건 발신) and NO mail row
 * is written in anyone's name (the owner / 대표 never «said» anything): the entrance appends THIS receipt to the events
 * ledger instead and the sender reads the policy answer + door. Pure.
 */
export function policyEnforcementReceipt(p: QuestionPolicy, m: QuestionProbe, v: Extract<QuestionVerdict, { action: 'enforce' }>, at: string, id: string): PolicyEnforcementReceipt {
  const r = v.rule;
  return {
    id, at, event: 'policy-enforce', rule: r.id, category: r.category, owner: r.owner, secondaryOwner: r.secondaryOwner,
    executor: p.askerOwners.has(r.owner) ? up(m.from) : r.owner,
    door: r.enforceDoor, answer: r.rule, asker: up(m.from), addressed: up(m.to), bypass: [...r.bypassTargets], via: v.why,
    handRaise: isHandRaise(p, m), question: (m.body ?? '').slice(0, 300), refs: [...(m.refs ?? [])],
  };
}

/** Where the KPI/gap JSONL lines go: `<state>/msg` live · null under bun test (a test passes its own dir). */
export function defaultQuestionLedgerDir(root = elanousStateRoot()): string | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  return join(root, 'msg');
}

/** The mail fields this gate reads (an envelope at the entrance). */
export interface QuestionProbe {
  readonly from: string;
  readonly to: string;
  readonly body: string;
  readonly kind?: string;
  readonly intent?: string;
  readonly refs?: readonly string[] | null;
  readonly replyTo?: number | null;
}

/** Does the post carry an explicit ✋ marker (body or refs)? Pure. */
export function isHandRaise(p: QuestionPolicy, m: QuestionProbe): boolean {
  return p.handRaiseMarkers.some((x) => (m.body ?? '').includes(x))
    || (m.refs ?? []).some((r) => p.handRaiseMarkers.some((x) => low(r).includes(low(x))));
}

/** Is this post a question / ask aimed at a guarded target at all? Pure. */
export function isPolicyQuestion(p: QuestionPolicy, m: QuestionProbe): boolean {
  if (!p.targets.has(up(m.to))) return false;
  if (p.passSenders.has(up(m.from))) return false;
  if (isHandRaise(p, m)) return true; // an explicit ✋ is always evaluated, even as a reply
  if (typeof m.replyTo === 'number') return false; // an answer to the recipient's own ask is not a question
  if (p.questionKinds.has(low(m.kind)) || p.questionIntents.has(low(m.intent))) return true;
  const body = m.body ?? '';
  return p.questionMarkers.some((x) => body.toLowerCase().includes(x));
}

const refHits = (rule: QuestionPolicyRule, refs: readonly string[]): boolean =>
  refs.some((r) => { const v = low(r); return rule.refsAny.some((x) => v === x || v.startsWith(`${x}:`)); });
const groupHits = (rule: QuestionPolicyRule, body: string): boolean => rule.groups.some((g) => g.every((re) => re.test(body)));

export type QuestionVerdict =
  | { readonly action: 'pass'; readonly why: string }
  | { readonly action: 'enforce'; readonly rule: QuestionPolicyRule; readonly why: 'refs' | 'body' }
  | { readonly action: 'gap'; readonly why: 'no rule' };

/** What the gate does with one post: `pass` = not the gate's business · `enforce` = first matching rule (ordered) · `gap` = a hole. Pure. */
export function questionPolicyVerdict(p: QuestionPolicy, m: QuestionProbe): QuestionVerdict {
  const to = up(m.to);
  if (!p.targets.has(to)) return { action: 'pass', why: 'not a guarded target' };
  if (p.passSenders.has(up(m.from))) return { action: 'pass', why: 'pass sender' };
  if (!isPolicyQuestion(p, m)) return { action: 'pass', why: 'not a question' };
  const refs = m.refs ?? [];
  const body = m.body ?? '';
  for (const rule of p.rules) {
    if (refHits(rule, refs)) return { action: 'enforce', rule, why: 'refs' };
    if (groupHits(rule, body)) return { action: 'enforce', rule, why: 'body' };
  }
  return { action: 'gap', why: 'no rule' };
}

/** The one line the sender / caller reads for an enforced question (the policy answer). Pure. */
export function questionPolicyNote(p: QuestionPolicy, m: QuestionProbe, v: Extract<QuestionVerdict, { action: 'enforce' }>, receiptId?: string): string {
  const r = v.rule;
  const secondary = r.secondaryOwner ? ` · 2차 ${r.secondaryOwner}` : '';
  const via = v.why === 'refs' ? 'refs' : '본문';
  return `policy: ${up(m.to)} 질문 → 정책 «${r.title}»(${r.id} · ${r.category} · ${via} 적중) — 발신 0건, 정책 답으로 집행 `
    + `(${r.enforceDoor} · owner ${r.owner}${secondary}${receiptId ? ` · 영수 ${receiptId}` : ''}) — ${r.rule}`;
}

/** One KPI/gap JSONL line under `dir` (fail-soft: a ledger refusal never blocks routing). */
export function appendQuestionKpi(dir: string, file: string, row: Record<string, unknown>): boolean {
  try { mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, file), `${JSON.stringify(row)}\n`); return true; } catch { return false; }
}

export interface QuestionKpiSnapshot {
  readonly at: string;
  readonly windowHours: number;
  /** Questions answered by the policy instead of being sent (target: all of them). */
  readonly enforced: number;
  /** Questions that left as mail because no rule covered them (target 0) — the «정책 구멍» count. */
  readonly gaps: number;
  /** DONE-WHEN KPI — questions to a guarded target that HIT a rule but still went out (receipt refused · fail-open). Target 0. */
  readonly policyHitSent: number;
  /** ✋ among the gated questions (the ✋/착지 numerator: every enforced ✋ landed on a door, not on OP). */
  readonly handRaises: number;
  readonly handRaisesEnforced: number;
  /** enforced / (enforced + gaps + policyHitSent) · null when no question was gated in the window. */
  readonly hitRate: number | null;
  readonly byRule: Record<string, number>;
}

/** Read the KPI over the ledger dir (the entrance appends one line per verdict). Never throws. */
export function readQuestionKpi(dir: string, p: QuestionPolicy, nowMs = Date.now()): QuestionKpiSnapshot {
  const since = nowMs - p.kpi.windowHours * 3_600_000;
  let lines: string[] = [];
  try { lines = readFileSync(join(dir, p.kpi.ledger), 'utf8').split('\n').filter(Boolean); } catch { lines = []; }
  const byRule: Record<string, number> = {};
  let enforced = 0;
  let gaps = 0;
  let policyHitSent = 0;
  let handRaises = 0;
  let handRaisesEnforced = 0;
  for (const line of lines) {
    try {
      const r = JSON.parse(line) as { at?: string; action?: string; rule?: string | null; handRaise?: boolean };
      const at = r.at ? Date.parse(r.at) : Number.NaN;
      if (!Number.isFinite(at) || at < since || at > nowMs) continue;
      if (r.action === 'enforce') { enforced += 1; const k = r.rule ?? '?'; byRule[k] = (byRule[k] ?? 0) + 1; }
      else if (r.action === 'gap') gaps += 1;
      else if (r.action === 'enforce-failopen') policyHitSent += 1;
      else continue;
      if (r.handRaise === true) { handRaises += 1; if (r.action === 'enforce') handRaisesEnforced += 1; }
    } catch { /* a torn line is skipped */ }
  }
  const total = enforced + gaps + policyHitSent;
  return { at: new Date(nowMs).toISOString(), windowHours: p.kpi.windowHours, enforced, gaps, policyHitSent, handRaises, handRaisesEnforced, hitRate: total ? enforced / total : null, byRule };
}

/** A stored mail as the audit reads it (msg-store Message has these fields). */
export interface SentMailProbe extends QuestionProbe {
  readonly createdAt: string;
}

/**
 * DONE-WHEN KPI from the mail side — «24h 안 OP·대표 행 질문 중 정책이 답하는 것» = 0. Re-runs the verdict over the mails
 * that WERE stored in the window: any hit is a question the gate should have enforced (a leak). Pure.
 */
export function policyHitQuestionsSent(p: QuestionPolicy, mails: readonly SentMailProbe[], nowMs = Date.now()): { readonly count: number; readonly byRule: Record<string, number> } {
  const since = nowMs - p.kpi.windowHours * 3_600_000;
  const byRule: Record<string, number> = {};
  let count = 0;
  for (const m of mails) {
    const at = Date.parse(m.createdAt);
    if (!Number.isFinite(at) || at < since || at > nowMs) continue;
    const v = questionPolicyVerdict(p, m);
    if (v.action !== 'enforce') continue;
    count += 1;
    byRule[v.rule.id] = (byRule[v.rule.id] ?? 0) + 1;
  }
  return { count, byRule };
}
