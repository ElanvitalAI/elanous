// KIT mail-route · question policy gate — QUESTION-TO-POLICY-GATE (0.4.3 P0 · 대표 11-28 «질문 안 생기는 구조»)
// ⊕ QUESTION-GATE-NO-DROP (CROWN 12-03 13:3x «COS 가 잘 필터링해서 전달 · 나머지도 30분 단위로 · 긴급 제외 · 무작정 수 제한 금지»).
// S: the gate answered a question by DROPPING it (0건 발신 · no mail row) and matched rules by body regexes — 12-03 13:2x a
//    CLAUDE-OP p0 decision relay to OP whose body held «OP … 잡고 … 풀» was classified as «who holds which cell» and vanished.
// C: a policy answer is a hint for the reader, never a reason to lose the mail; grounding by keyword is banned (CROWN 11-20).
// A: classification reads STRUCTURED fields only — kind (question_kinds) · intent · refs (`policy-shape:*` / `cause:*` on
//    a rule's refs_any · ✋ ref markers). No regex reads the body (on the «정책 구멍» path Jev, the decision model, picks a rule or none). Bypass first (straight as addressed): a pass sender · the
//    CEO's proxy lane · crown directive / crown refs · human origin · priority ≥ bypass.priority_min · kind / intent on the
//    bypass lists (decision · alert). A rule hit → the mail is DELIVERED to the COS doorkeeper's batch (batch.to · ref
//    `forwarded-from:<addressed>` ⊕ `door-tier:<batch.tier>` ⊕ `policy-answer:<rule>`) with the policy answer + door appended,
//    and the sender reads the same answer. A question with no rule → sent as addressed + one «정책 구멍» event.
// 세 얼굴: 관측 = the KPI ledger ⊕ `readQuestionKpi` ⊕ the receipt (events ledger) · 판단 근거 = {@link questionPolicyVerdict}
//   over graphs/policies/question-routing.yaml (structured fields only) · 수복과 인계 = COS folds the batched row into its
//   brief card (steward-mail brief_window_min) · a producer that wants a rule to fire sets the rule's ref · delete the file = door off.
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { isProxySeat } from '../../msg/proxy-lane.js';
import { roleOf } from '../qa-ledger/ledger.js';
import { isHandQuestionRecipient } from './hand-classifier.js';
import type { JevQuestion } from '../../decide/jev.js';
import { jevDecide, jevSite, jevTopChoice, readJevSites, type JevDecideDeps } from '../jev-decide/index.js';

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
  /** The ONLY match: a structured ref equal to (or `<x>:`-prefixed by) one of these. Body text is never matched. */
  readonly refsAny: readonly string[];
}

export interface PeerQuestionPolicy {
  /** The QA ledger role family eligible for structured peer self-service. */
  readonly role: string;
  /** Recipient role families the peer rules cover (YAML `recipient_roles` · default = `role`). */
  readonly recipientRoles?: readonly string[];
  readonly rules: readonly QuestionPolicyRule[];
}

export interface QuestionPolicy {
  readonly peerQuestions?: PeerQuestionPolicy;
  readonly handCoordinatorQuestions?: { readonly roles: readonly string[]; readonly recipients: readonly string[]; readonly rules: readonly QuestionPolicyRule[] };
  readonly targets: ReadonlySet<string>;
  readonly passSenders: ReadonlySet<string>;
  /** Rule owners that mean «the asker runs the door itself» (YAML `asker_owners`). */
  readonly askerOwners: ReadonlySet<string>;
  readonly questionKinds: ReadonlySet<string>;
  readonly questionIntents: ReadonlySet<string>;
  /** A ref with one of these prefixes marks the post as a question shape even without kind/intent (`policy-shape:`). */
  readonly questionRefPrefixes: readonly string[];
  /** ✋ markers — matched against REFS and kind only (never the body). */
  readonly handRaiseMarkers: readonly string[];
  /** Straight as addressed — never batched (urgent · crown · decision/alert · human origin · proxy lane). */
  readonly bypass: { readonly kinds: ReadonlySet<string>; readonly intents: ReadonlySet<string>; readonly priorityMin: number; readonly refPrefixes: readonly string[] };
  /** Where a rule hit goes instead of being dropped: the COS doorkeeper's box, its door tier, the answer ref prefix. */
  readonly batch: { readonly to: string; readonly tier: string; readonly answerRefPrefix: string };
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
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;

// QUESTION-GATE-NO-DROP: a rule matches by `match.refs_any` ONLY. Any other match key (the old body-regex `any_groups`) is
// not read — a rule without refs never fires.
const ruleFrom = (v: unknown): QuestionPolicyRule | null => {
  const o = obj(v);
  const id = str(o.id).trim();
  const refsAny = list(obj(o.match).refs_any).map(low).filter(Boolean);
  const door = str(o.enforce_door).trim();
  const owner = up(o.owner);
  if (!id || !door || !owner || !refsAny.length) return null;
  return {
    id, category: str(o.category, 'auto_rule'), title: str(o.title, id), rule: str(o.rule), enforceDoor: door, owner,
    secondaryOwner: up(o.secondary_owner) || null, bypassTargets: list(o.bypass_targets).map(up).filter(Boolean), refsAny,
  };
};

/** Parse the table · null = refused (fail-closed: the gate is off, questions go out). Pure. */
export function questionPolicyFrom(raw: unknown): QuestionPolicy | null {
  const o = obj(raw);
  if (o.version !== 1 && o.schema !== 'question-routing/1') return null;
  const targets = list(o.targets).map(up).filter(Boolean);
  const rules = list(o.rules).map(ruleFrom).filter((r): r is QuestionPolicyRule => r !== null);
  if (!targets.length || !rules.length) return null;
  const peer = obj(o.peer_questions);
  const coordinator = obj(o.hand_coordinator_questions);
  const coordinatorRoles = [coordinator.role, ...list(coordinator.roles)].map(up).filter((role) => SEAT.test(role));
  const coordinatorRecipients = list(coordinator.recipients).map(up).filter((seat) => SEAT.test(seat));
  const coordinatorRules = list(coordinator.rules).map(ruleFrom).filter((r): r is QuestionPolicyRule => r !== null);
  const peerRole = up(peer.role);
  const peerRules = list(peer.rules).map(ruleFrom).filter((r): r is QuestionPolicyRule => r !== null);
  const peerRecipientRoles = list(peer.recipient_roles).map(up).filter((role) => SEAT.test(role));
  const gapO = obj(o.policy_gap);
  const kpiO = obj(o.kpi);
  const byO = obj(o.bypass);
  const batchO = obj(o.batch);
  // No batch seat = refused (fail-open: the gate is off) — a rule hit must have somewhere to go that is not «nowhere».
  const batchTo = up(batchO.to);
  const batchTier = low(batchO.tier);
  if (!SEAT.test(batchTo) || !/^[a-z][a-z0-9-]{0,40}$/u.test(batchTier)) return null;
  return {
    targets: new Set(targets),
    ...(SEAT.test(peerRole) && peerRules.length ? { peerQuestions: { role: peerRole, recipientRoles: peerRecipientRoles.length ? peerRecipientRoles : [peerRole], rules: peerRules } } : {}),
    ...(coordinatorRoles.length && coordinatorRecipients.length && coordinatorRules.length ? { handCoordinatorQuestions: { roles: coordinatorRoles, recipients: coordinatorRecipients, rules: coordinatorRules } } : {}),
    passSenders: new Set(list(o.pass_senders).map(up).filter(Boolean)),
    askerOwners: new Set(list(o.asker_owners).map(up).filter(Boolean)),
    questionKinds: new Set(words(o.question_kinds)),
    questionIntents: new Set(words(o.question_intents)),
    questionRefPrefixes: words(o.question_ref_prefixes),
    handRaiseMarkers: list(o.hand_raise_markers).map((x) => str(x)).filter(Boolean),
    bypass: {
      kinds: new Set(words(byO.kinds)), intents: new Set(words(byO.intents)),
      priorityMin: typeof byO.priority_min === 'number' && Number.isFinite(byO.priority_min) ? byO.priority_min : 1,
      refPrefixes: words(byO.ref_prefixes),
    },
    batch: { to: batchTo, tier: batchTier, answerRefPrefix: str(batchO.answer_ref_prefix, 'policy-answer:') },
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

/** One «정책 답» receipt — the durable row of a question the policy answered (it was still delivered, via the COS batch). */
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
  /** The guarded address the question was aimed at — it reaches it through the COS batch (`batchedTo`). */
  readonly addressed: string;
  readonly batchedTo: string;
  readonly bypass: readonly string[];
  readonly via: 'refs' | 'jev';
  readonly handRaise: boolean;
  readonly question: string;
  readonly refs: readonly string[];
};

/**
 * QUESTION-GATE-NO-DROP receipt — a rule hit is DELIVERED (to the COS doorkeeper's batch, the policy answer attached); this
 * receipt in the events ledger records that the policy answered it (KPI · audit). Pure.
 */
export function policyEnforcementReceipt(p: QuestionPolicy, m: QuestionProbe, v: Extract<QuestionVerdict, { action: 'enforce' }>, at: string, id: string): PolicyEnforcementReceipt {
  const r = v.rule;
  return {
    id, at, event: 'policy-enforce', rule: r.id, category: r.category, owner: r.owner, secondaryOwner: r.secondaryOwner,
    executor: policyExecutor(p, m, r),
    door: r.enforceDoor, answer: r.rule, asker: up(m.from), addressed: up(m.to), batchedTo: p.batch.to, bypass: [...r.bypassTargets], via: v.why,
    handRaise: isHandRaise(p, m), question: (m.body ?? '').slice(0, 300), refs: [...(m.refs ?? [])],
  };
}

/** The seat that runs a rule's door: `ASKER` / `HAND` owners resolve to the asking seat. Pure. */
export const policyExecutor = (p: QuestionPolicy, m: Pick<QuestionProbe, 'from'>, r: QuestionPolicyRule): string => (p.askerOwners.has(r.owner) ? up(m.from) : r.owner);

/** Where the KPI/gap JSONL lines go: `<state>/msg` live · null under bun test (a test passes its own dir). */
export function defaultQuestionLedgerDir(root = elanousStateRoot()): string | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  return join(root, 'msg');
}

/** The mail fields this gate reads (an envelope at the entrance). `body` is carried for the receipt only — never classified. */
export interface QuestionProbe {
  readonly from: string;
  readonly to: string;
  readonly body: string;
  readonly kind?: string;
  readonly intent?: string;
  readonly refs?: readonly string[] | null;
  readonly replyTo?: number | null;
  readonly priority?: number | null;
  readonly crownDirective?: string | null;
  readonly origin?: { readonly kind?: string; readonly delegatedByCrown?: boolean } | null;
}

/** Does the post carry an explicit ✋ marker (kind or refs — never the body)? Pure. */
export function isHandRaise(p: QuestionPolicy, m: QuestionProbe): boolean {
  const kind = low(m.kind);
  return p.handRaiseMarkers.some((x) => low(x) === kind)
    || (m.refs ?? []).some((r) => p.handRaiseMarkers.some((x) => low(r).includes(low(x))));
}

/** Why the post goes straight as addressed (never batched) — null = the gate may look at it. Structured fields only. Pure. */
export function questionBypassReason(p: QuestionPolicy, m: QuestionProbe): string | null {
  if (p.passSenders.has(up(m.from))) return 'pass sender';
  if (isProxySeat(m.from)) return 'proxy lane';
  if (typeof m.crownDirective === 'string' && m.crownDirective.trim() !== '') return 'crown directive';
  if ((m.refs ?? []).some((r) => { const v = low(r); return p.bypass.refPrefixes.some((x) => v.startsWith(x)); })) return 'crown ref';
  if (m.origin?.kind === 'human' || m.origin?.delegatedByCrown === true) return 'human origin';
  if (typeof m.priority === 'number' && m.priority >= p.bypass.priorityMin) return 'urgent';
  if (p.bypass.kinds.has(low(m.kind))) return `kind ${low(m.kind)}`;
  if (p.bypass.intents.has(low(m.intent))) return `intent ${low(m.intent)}`;
  return null;
}

/** Is this post a question / ask aimed at a guarded target at all? Structured fields only (kind · intent · refs). Pure. */
export function isPolicyQuestion(p: QuestionPolicy, m: QuestionProbe): boolean {
  if (!p.targets.has(up(m.to))) return false;
  if (questionBypassReason(p, m) !== null) return false;
  if (isHandRaise(p, m)) return true; // an explicit ✋ is always evaluated, even as a reply
  return isNewQuestion(p, m);
}

function isNewQuestion(p: QuestionPolicy, m: QuestionProbe): boolean {
  if (typeof m.replyTo === 'number') return false;
  if (p.questionKinds.has(low(m.kind)) || p.questionIntents.has(low(m.intent))) return true;
  return (m.refs ?? []).some((r) => { const v = low(r); return p.questionRefPrefixes.some((x) => v.startsWith(x)); });
}

function isAutoRuleKind(kind: string | undefined): boolean {
  const normalized = low(kind);
  return normalized === 'question' || normalized === 'request';
}

const refHits = (rule: QuestionPolicyRule, refs: readonly string[]): boolean =>
  refs.some((r) => { const v = low(r); return rule.refsAny.some((x) => v === x || v.startsWith(`${x}:`)); });

export type QuestionVerdict =
  | { readonly action: 'pass'; readonly why: string; readonly blockedAutoRule?: string }
  | { readonly action: 'enforce'; readonly rule: QuestionPolicyRule; readonly why: 'refs' | 'jev'; readonly p?: number }
  | { readonly action: 'gap'; readonly why: 'no rule' };

/** What the gate does with one post: `pass` = not the gate's business · `enforce` = first rule whose refs match (ordered) →
 *  batched to COS with the answer · `gap` = a hole (sent as addressed). Pure. */
export function questionPolicyVerdict(p: QuestionPolicy, m: QuestionProbe): QuestionVerdict {
  const to = up(m.to);
  if (!p.targets.has(to)) {
    const coordinator = p.handCoordinatorQuestions;
    const senderRole = roleOf(m.from);
    const peer = p.peerQuestions;
    const rules = coordinator?.roles.includes(senderRole) && isHandQuestionRecipient(to, coordinator.recipients)
      ? coordinator.rules
      : peer?.role === senderRole && (peer.recipientRoles ?? [peer.role]).includes(roleOf(to)) ? peer.rules : null;
    if (!rules) {
      return { action: 'pass', why: 'not a guarded target' };
    }
    const bypass = questionBypassReason(p, m);
    if (bypass !== null) return { action: 'pass', why: bypass };
    if (!isNewQuestion(p, m)) return { action: 'pass', why: 'not a question' };
    const rule = rules.find((candidate) => refHits(candidate, m.refs ?? []));
    // Unmatched peer questions need the addressed peer. Keep the HQ classifier off this path.
    return rule ? { action: 'enforce', rule, why: 'refs' } : { action: 'pass', why: 'no peer self-service rule' };
  }
  const bypass = questionBypassReason(p, m);
  if (bypass !== null) return { action: 'pass', why: bypass };
  if (!isPolicyQuestion(p, m)) return { action: 'pass', why: 'not a question' };
  const refs = m.refs ?? [];
  const allowsAutoRule = isAutoRuleKind(m.kind);
  let blockedAutoRule: string | undefined;
  for (const rule of p.rules) {
    if (!refHits(rule, refs)) continue;
    if (rule.category !== 'auto_rule' || allowsAutoRule) return { action: 'enforce', rule, why: 'refs' };
    blockedAutoRule ??= rule.id;
  }
  if (blockedAutoRule) return { action: 'pass', why: 'ineligible auto-rule kind', blockedAutoRule };
  return { action: 'gap', why: 'no rule' };
}

/** The policy answer line appended to the batched mail (what COS ⊕ the addressed seat read next to the question). Pure. */
export function questionPolicyAnswerLine(p: QuestionPolicy, m: QuestionProbe, rule: QuestionPolicyRule): string {
  if (p.peerQuestions?.rules.includes(rule)) {
    return `[Policy answer · ${rule.id}] ${rule.rule} · Command: ${rule.enforceDoor} · Owner: ${policyExecutor(p, m, rule)}`;
  }
  return `[정책 답 · ${rule.id}] ${rule.rule} · 문: ${rule.enforceDoor} · 집행 ${policyExecutor(p, m, rule)}`;
}

/** The one line the sender / caller reads for a batched question (the policy answer). Pure. */
export function questionPolicyNote(p: QuestionPolicy, m: QuestionProbe, v: Extract<QuestionVerdict, { action: 'enforce' }>, receiptId?: string): string {
  const r = v.rule;
  if (p.peerQuestions?.rules.includes(r)) {
    return `${questionPolicyAnswerLine(p, m, r)} · Filed with ${p.batch.to}${receiptId ? ` · Receipt: ${receiptId}` : ''}`;
  }
  const secondary = r.secondaryOwner ? ` · 2차 ${r.secondaryOwner}` : '';
  return `policy: ${up(m.to)} 질문 → 정책 «${r.title}»(${r.id} · ${r.category} · ${v.why === 'jev' ? `Jev 판정 p=${(v.p ?? 0).toFixed(2)}` : 'refs 적중'}) — 버리지 않고 ${p.batch.to} 묶음(door-tier:${p.batch.tier})으로 전달 · 정책 답 `
    + `(${r.enforceDoor} · 집행 ${policyExecutor(p, m, r)}${secondary}${receiptId ? ` · 영수 ${receiptId}` : ''}) — ${r.rule}`;
}

// ── Jev (the decision model) for the «정책 구멍» path ── CROWN 12-03 15:5x «본문 정규식 제거 → jev 결정 모델로» ──────────
// A question whose structured fields name no rule is asked ONE closed choice through the jev-decide kit (site
// `question-gate.classify` in graphs/policies/jev-sites.yaml: timeout · threshold · params.maxBodyChars · egress · breaker).
// The words are this table's rule ids ⊕ `not-a-policy-question`. Jev only chooses COS-batch-with-answer vs delivery as
// addressed — every failure (no key · timeout · breaker · no-live-in-test) = delivery as addressed (fail-open to delivery).

export const QUESTION_JEV_SITE = 'question-gate.classify';
export const QUESTION_JEV_NONE = 'not-a-policy-question';

/** The closed choice: one criterion per rule (its title ⊕ answer) ⊕ the «none» word. Pure over the table. */
export function questionJevQuestion(p: QuestionPolicy, instructions: string): JevQuestion {
  return {
    type: 'choice', instructions,
    criteria: { ...Object.fromEntries(p.rules.map((r) => [r.id, `${r.title} — ${r.rule}`])), [QUESTION_JEV_NONE]: 'no rule clearly answers it (a decision, a report, a new problem, or not enough information)' },
  };
}

export type QuestionJevPick =
  | { readonly ok: true; readonly rule: QuestionPolicyRule | null; readonly word: string | null; readonly p: number; readonly threshold: number; readonly ms: number }
  | { readonly ok: false; readonly reason: string; readonly ms: number };

/** Ask Jev which rule (if any) answers the post. `rule` null = none / below threshold / unknown word. Never throws. */
export async function classifyQuestionByJev(p: QuestionPolicy, m: QuestionProbe, deps: JevDecideDeps = {}): Promise<QuestionJevPick> {
  try {
    const site = jevSite(QUESTION_JEV_SITE, deps.table ?? readJevSites());
    const maxChars = typeof site.params.maxBodyChars === 'number' && site.params.maxBodyChars > 0 ? site.params.maxBodyChars : 600;
    const instructions = site.questions.rule?.instructions ?? 'Does one of the policy rules already answer the mail in state? Pick that rule, or not-a-policy-question.';
    const state = { from: up(m.from), to: up(m.to), kind: m.kind ?? null, intent: m.intent ?? null, refs: [...(m.refs ?? [])], body: (m.body ?? '').slice(0, maxChars) };
    const eligiblePolicy = isAutoRuleKind(m.kind)
      ? p
      : { ...p, rules: p.rules.filter((rule) => rule.category !== 'auto_rule') };
    const decided = await jevDecide({ site, state, questions: { rule: questionJevQuestion(eligiblePolicy, instructions) } }, deps);
    if (!decided.ok) return { ok: false, reason: decided.reason, ms: decided.ms };
    const top = jevTopChoice(decided.response.answers?.rule);
    const rule = top.word && top.word !== QUESTION_JEV_NONE && top.p >= site.threshold ? eligiblePolicy.rules.find((r) => r.id === top.word) ?? null : null;
    return { ok: true, rule, word: top.word, p: top.p, threshold: site.threshold, ms: decided.ms };
  } catch (e) { return { ok: false, reason: `error:${e instanceof Error ? e.message.slice(0, 80) : String(e)}`, ms: 0 }; }
}

/** One KPI/gap JSONL line under `dir` (fail-soft: a ledger refusal never blocks routing). */
export function appendQuestionKpi(dir: string, file: string, row: Record<string, unknown>): boolean {
  try { mkdirSync(dir, { recursive: true }); appendFileSync(join(dir, file), `${JSON.stringify(row)}\n`); return true; } catch { return false; }
}

export interface QuestionKpiSnapshot {
  readonly at: string;
  readonly windowHours: number;
  /** Questions the policy answered — delivered through the COS batch with the answer attached (QUESTION-GATE-NO-DROP). */
  readonly enforced: number;
  /** Questions that left as mail because no rule covered them (target 0) — the «정책 구멍» count. */
  readonly gaps: number;
  /** Legacy (pre QUESTION-GATE-NO-DROP ledgers): a rule hit sent as addressed because no receipt could be written. Target 0. */
  readonly policyHitSent: number;
  /** Enforced auto rules on ineligible kinds, as recorded by earlier versions. */
  readonly autoRuleFalsePositives: number;
  /** Structured auto-rule matches rejected because the mail kind was ineligible. */
  readonly autoRuleFalsePositivesPrevented: number;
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
  let autoRuleFalsePositives = 0;
  let autoRuleFalsePositivesPrevented = 0;
  const autoRuleIds = new Set(p.rules.filter((rule) => rule.category === 'auto_rule').map((rule) => rule.id));
  let handRaises = 0;
  let handRaisesEnforced = 0;
  for (const line of lines) {
    try {
      const r = JSON.parse(line) as { at?: string; action?: string; rule?: string | null; kind?: string | null; handRaise?: boolean };
      const at = r.at ? Date.parse(r.at) : Number.NaN;
      if (!Number.isFinite(at) || at < since || at > nowMs) continue;
      if (r.action === 'enforce') {
        enforced += 1;
        const rule = r.rule ?? '?';
        byRule[rule] = (byRule[rule] ?? 0) + 1;
        if (autoRuleIds.has(rule) && r.kind !== undefined && !isAutoRuleKind(r.kind ?? undefined)) autoRuleFalsePositives += 1;
      }
      else if (r.action === 'auto-rule-kind-blocked') { autoRuleFalsePositivesPrevented += 1; continue; }
      else if (r.action === 'gap') gaps += 1;
      else if (r.action === 'enforce-failopen') policyHitSent += 1;
      else continue;
      if (r.handRaise === true) { handRaises += 1; if (r.action === 'enforce') handRaisesEnforced += 1; }
    } catch { /* a torn line is skipped */ }
  }
  const total = enforced + gaps + policyHitSent;
  return { at: new Date(nowMs).toISOString(), windowHours: p.kpi.windowHours, enforced, gaps, policyHitSent, autoRuleFalsePositives, autoRuleFalsePositivesPrevented, handRaises, handRaisesEnforced, hitRate: total ? enforced / total : null, byRule };
}

/** A stored mail as the audit reads it (msg-store Message has these fields). */
export interface SentMailProbe extends QuestionProbe {
  readonly createdAt: string;
}

/**
 * DONE-WHEN KPI from the mail side — «24h 안 OP·대표 행 질문 중 정책이 답하는 것» = 0. Re-runs the verdict over the mails
 * that were stored straight to a guarded target in the window: any hit is a question that skipped the COS batch (a leak). Pure.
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
