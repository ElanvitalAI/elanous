// KIT mail-route · steward:mail block answers (BLOCK-AUTO-ANSWER ② · 대표 11-29 20:3x «그것을 왜 eln OP 스스로 못 하나» ·
// 20:5x «우편 집사 위에 얹어라»).
//
// S: 11-29 19:4x OP had ~54 unanswered `eln work block` rows; eln OP's turns ran long, so Claude OP answered 65 by script in four
//    patterns (seat-state/OP/evidence/20261129/SUPPLY-UNBLOCK-2.md): A WIP conflict → pool · B receipt/judging standard →
//    OPS-RULES answer · C another writer / design detail → the hand decides · D launch path → implement directly. None of the
//    65 was the CEO's call.
// C: the four answers were the same every time — a table, not a judgement. OP is the wrong place for a table.
// A: the mail steward's `blockAnswer` table (steward-mail.yaml) answers a block that waits on one of its recipients, from
//    STRUCTURED fields only (block kind · --about topic · the cell's board/PR state), at the block door (`eln work block`)
//    and on every steward tick: an answer row bound to the block (kit/work-pull/block-answers) ⊕ release (resume row → pool)
//    or proceed (the cell comes back to the hand first) ⊕ one mail per hand. Crown stakes (money · security · irreversible ·
//    scope) and approval/HOLD kinds are never answered here — one wake-now mail to the recipient. No rule → the block waits.
// BLOCK-ANSWER-RUNNER-STATUS (대표 11-30 09:2x «BRD 가 3개가 블록인데 왜 OP 에게 안 갔나»): 11-30 BRD sat on 3 TC blocks and 1 JUD
//    block, all «the existing runner's state · coordinates · raw output · receipt path» (27 of 69 ✋ overnight had the same
//    shape) — answerFor was OP only, so a block on TC/JUD waited for a seat that was itself waiting. Two LOOKUP patterns answer
//    for ANY recipient (`openPatterns`): E (--about runner) = the run doctor's ledger lookup (open PRs · run ledger · land
//    ledger · PREGATE-GREEN receipts · the cell's writer → the last runner's PR/run/host/head/receipt and whether it lives ·
//    none = «기존 수행선 없음 — 새로 실행 허용(재발사 아님)») · F (--about board) = the canonical board (HQ · activeBoardVersion
//    · the cell's status/owner/writer). The lookup line rides the answer ({@link BlockFacts.detail}); its signer is
//    `answerBy` (E = RUN-DOCTOR).
// 세 얼굴: 관측 = block-answers.jsonl (auto: true · pattern) ⊕ the steward report blockAnswers KPI ⊕ log `steward.block.answer` ·
// 판단 근거 = steward-mail.yaml blockAnswer (rules in order) over {@link BlockFacts} · 수복과 인계 = a failed write leaves the
// block open (the next tick retries · the block clock still releases it at 90 min); crown → the recipient wakes.
import { openPrHolder, type DoorPr, type PullPolicy } from '../work-pull/index.js';
import { prNamesCell } from '../../steward/space/cell-wait.js';
import type { BlockReleaseNotice } from '../work-pull/block-answers.js';

// ── policy ─────────────────────────────────────────────────────────────────────────────

export type BlockPattern = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';
export type BlockRuleAction = 'release' | 'proceed';
export type WriterState = 'none' | 'live' | 'stale';

/** The structured facts a rule reads. */
export interface BlockFacts {
  readonly kind: string;
  readonly about: string;
  readonly otherWip: boolean;
  readonly ownPr: boolean;
  readonly otherWriter: WriterState;
  readonly cellPr: boolean;
  readonly pregatePark?: boolean;
  /** BLOCK-ANSWER-RUNNER-STATUS — the runner lookup's verdict (E · `lookups.<about>`) · 'none' when not looked up ·
   *  'unknown' when the lookup failed (no rule answers on it: the block waits — never «no runner» without the ledgers). */
  readonly runner?: WriterState | 'unknown';
  /** The lookup's one line (E · F) — rides the answer text, never matched on. */
  readonly detail?: string;
}
type FactKey = Exclude<keyof BlockFacts, 'detail'>;
const FACT_KEYS: readonly FactKey[] = ['kind', 'about', 'otherWip', 'ownPr', 'otherWriter', 'cellPr', 'runner', 'pregatePark'];

export interface BlockRule { readonly pattern: BlockPattern; readonly when: Readonly<Partial<Record<FactKey, string | boolean>>>; readonly action: BlockRuleAction }

export interface BlockAnswerPolicy {
  readonly answerFor: ReadonlySet<string>;
  readonly topics: ReadonlySet<string>;
  readonly crownTopics: ReadonlySet<string>;
  readonly escalateKinds: ReadonlySet<string>;
  readonly rules: readonly BlockRule[];
  readonly answers: Readonly<Record<string, string>>;
  /** BLOCK-ANSWER-RUNNER-STATUS — patterns answered whatever the recipient (a ledger lookup, not the recipient's judgement). */
  readonly openPatterns: ReadonlySet<string>;
  /** The answer's signer per pattern (E = RUN-DOCTOR) · absent = the steward's voice. */
  readonly answerBy: Readonly<Record<string, string>>;
  /** `--about` topic → lookup id (runner-status · board-canon) — the live facts reader runs it for that topic only. */
  readonly lookups: Readonly<Record<string, string>>;
  /** `eln work block` without --about: kinds inferred · topic when another seat writes / an open PR names the cell · else. */
  readonly inferAbout: { readonly kinds: ReadonlySet<string>; readonly whenHeld: string; readonly otherwise: string };
  /** The one successor sentence (`eln work who` ⊕ the ✋ DEPENDENCY_WAIT answer). */
  readonly successor: string;
}

const PATTERNS = new Set<string>(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
const ACTIONS = new Set<string>(['release', 'proceed']);
const low = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const set = (raw: unknown, map: (s: string) => string): Set<string> => new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').map(map) : []);

/** Parse steward-mail.yaml `blockAnswer` (problems are appended, never thrown: a bad rule is skipped). Pure. */
export function parseBlockAnswerPolicy(raw: unknown, problems: string[]): BlockAnswerPolicy {
  const doc = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const rules: BlockRule[] = [];
  for (const [i, r] of (Array.isArray(doc.rules) ? doc.rules : []).entries()) {
    const x = (r ?? {}) as Record<string, unknown>;
    const pattern = up(x.pattern); const action = low(x.action);
    const when = (x.when && typeof x.when === 'object' ? x.when : {}) as Record<string, unknown>;
    const keys = Object.keys(when);
    if (!PATTERNS.has(pattern) || !ACTIONS.has(action) || !keys.length || keys.some((k) => !FACT_KEYS.includes(k as FactKey))) {
      problems.push(`blockAnswer.rules[${i}]: needs pattern ${[...PATTERNS].join('|')} · action release|proceed · when over ${FACT_KEYS.join('/')}`);
      continue;
    }
    const w: Partial<Record<FactKey, string | boolean>> = {};
    for (const k of keys) { const v = when[k]; w[k as FactKey] = typeof v === 'boolean' ? v : low(v); }
    rules.push({ pattern: pattern as BlockPattern, when: w, action: action as BlockRuleAction });
  }
  const answers: Record<string, string> = {};
  const a = (doc.answers && typeof doc.answers === 'object' ? doc.answers : {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(a)) if (typeof v === 'string' && v.trim()) answers[k.trim()] = v.trim();
  for (const r of rules) if (!answers[`${r.pattern}-${r.action}`]) problems.push(`blockAnswer.answers: missing ${r.pattern}-${r.action}`);
  const map = (raw: unknown, key: (k: string) => string, val: (v: string) => string): Record<string, string> => {
    const out: Record<string, string> = {};
    const o = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
    for (const [k, v] of Object.entries(o)) if (typeof v === 'string' && v.trim() && key(k)) out[key(k)] = val(v);
    return out;
  };
  return {
    answerFor: set(doc.answerFor, up), topics: set(doc.topics, low), crownTopics: set(doc.crownTopics, low),
    escalateKinds: set(doc.escalateKinds, low), rules, answers,
    openPatterns: new Set([...set(doc.openPatterns, up)].filter((x) => PATTERNS.has(x))),
    answerBy: map(doc.answerBy, up, up), lookups: map(doc.lookups, low, low),
    inferAbout: (() => {
      const o = (doc.inferAbout && typeof doc.inferAbout === 'object' ? doc.inferAbout : {}) as Record<string, unknown>;
      return { kinds: set(o.kinds, low), whenHeld: low(o.whenHeld), otherwise: low(o.otherwise) };
    })(),
    successor: typeof doc.successor === 'string' ? doc.successor.trim() : '',
  };
}

// ── one block ──────────────────────────────────────────────────────────────────────────

export interface OpenBlock { readonly version: string; readonly cell: string; readonly by: string; readonly on: string; readonly at: string; readonly kind?: string; readonly about?: string; readonly reason?: string;
  /** BLOCK-ANSWER-RUNNER-STATUS — `eln work block --ref pr:<n>|run:<id>|cell:<id>` (structured · what the lookup reads). */
  readonly refs?: readonly string[] }

export type BlockAnswerDecision =
  | { readonly verdict: 'answer'; readonly pattern: BlockPattern | 'manual'; readonly action: BlockRuleAction; readonly text: string; readonly rule: number; readonly voice?: string }
  | { readonly verdict: 'crown'; readonly why: string }
  | { readonly verdict: 'wait'; readonly why: 'not-for-steward' | 'no-rule' };

/** The table's answer for one block. Pure: crown stakes / escalate kinds first, then the rules in order. A recipient outside
 *  answerFor gets only the open (lookup) patterns. */
export function decideBlockAnswer(block: OpenBlock, facts: BlockFacts, policy: BlockAnswerPolicy): BlockAnswerDecision {
  const forSteward = policy.answerFor.has(up(block.on));
  const open = policy.openPatterns ?? new Set<string>();
  if (!forSteward && !policy.rules.some((r) => open.has(r.pattern))) return { verdict: 'wait', why: 'not-for-steward' };
  if (facts.about && policy.crownTopics.has(facts.about)) return { verdict: 'crown', why: `about:${facts.about}` };
  if (policy.escalateKinds.has(facts.kind)) return { verdict: 'crown', why: `kind:${facts.kind}` };
  for (const [i, r] of policy.rules.entries()) {
    if (!forSteward && !open.has(r.pattern)) continue;
    const hit = Object.entries(r.when).every(([k, v]) => facts[k as FactKey] === v);
    if (!hit) continue;
    const base = policy.answers[`${r.pattern}-${r.action}`] ?? '';
    const voice = policy.answerBy?.[r.pattern];
    return { verdict: 'answer', pattern: r.pattern, action: r.action, text: facts.detail ? `${base} · 조회: ${facts.detail}` : base, rule: i, ...(voice ? { voice } : {}) };
  }
  return { verdict: 'wait', why: forSteward ? 'no-rule' : 'not-for-steward' };
}

export interface FactInput {
  readonly block: OpenBlock;
  /** The block's board cells (id · status · owner · writer). */
  readonly cells: readonly { readonly id: string; readonly status: string; readonly owner?: string; readonly writer?: { readonly seat: string; readonly at: string } }[];
  /** Open PRs with their author seat (branch prefix · null = unknown). */
  readonly prs: readonly (DoorPr & { readonly draft?: boolean })[];
  readonly nowMs: number;
  readonly pull: Pick<PullPolicy, 'writerLeaseMin' | 'doorPrHoldMin'>;
  /** BLOCK-ANSWER-RUNNER-STATUS — the lookup result for this block's topic (live: kit/mail-route/runner-status) · absent = none. */
  readonly lookup?: { readonly state?: WriterState; readonly line: string } | null;
  /** Explicitly configured pregate host aliases; absent means no automatic release. */
  readonly pregateHosts?: readonly string[];
}

const ownerSeat = (owner: string | undefined): string => up((owner ?? '').split('/')[0]);

/** The structured facts of one block (board ⊕ open PRs). Pure. */
export function blockFacts(input: FactInput): BlockFacts {
  const { block, cells, prs, nowMs, pull } = input;
  const by = up(block.by);
  const p = pull as PullPolicy;
  const mine = prs.filter((pr) => up(pr.author) === by);
  const others = prs.filter((pr) => pr.author && up(pr.author) !== by);
  const ownPr = openPrHolder(block.cell, '', mine, nowMs, p) !== undefined;
  const fresh = (iso: string, min: number): boolean => { const t = Date.parse(iso); return Number.isFinite(t) && nowMs - t <= min * 60_000; };
  const otherWip = cells.some((c) => c.id !== block.cell && c.status === 'yellow' && (ownerSeat(c.owner) === by || up(c.writer?.seat) === by))
    || mine.some((pr) => fresh(pr.updatedAt, pull.doorPrHoldMin) && openPrHolder(block.cell, '', [pr], nowMs, p) === undefined);
  const cell = cells.find((c) => c.id === block.cell);
  const w = cell?.writer && up(cell.writer.seat) !== by ? cell.writer : undefined;
  let otherWriter: WriterState = 'none';
  if (w) otherWriter = fresh(w.at, pull.writerLeaseMin) ? 'live' : 'stale';
  else if (openPrHolder(block.cell, by, others, nowMs, p)) otherWriter = 'live';
  else if (openPrHolder(block.cell, by, others, nowMs, { ...p, doorPrHoldMin: Number.MAX_SAFE_INTEGER / 60_000 })) otherWriter = 'stale';
  // Only the exact status-only form seen in the QA ledger, backed by the author's open PR for this cell.
  // Extra text, unknown author, a different recipient, or a crown topic must never be inferred away.
  const park = /^PR #(\d+) ([a-z0-9][a-z0-9._-]*) pregate 실행 중$/i.exec((block.reason ?? '').trim());
  const pregatePark = low(block.kind) === 'question' && low(block.about) === 'other' && up(block.on) === 'PREGATE'
    && !!park && (input.pregateHosts ?? []).some((host) => low(host) === low(park[2]))
    && mine.some((pr) => pr.number === Number(park[1]) && prNamesCell(pr, block.cell));
  return {
    kind: low(block.kind) || 'question', about: low(block.about), otherWip, ownPr, otherWriter, pregatePark,
    cellPr: prs.some((pr) => prNamesCell(pr, block.cell)),
    runner: input.lookup === null ? 'unknown' : input.lookup?.state ?? 'none', ...(input.lookup?.line ? { detail: input.lookup.line } : {}),
  };
}

// ── apply (one block · I/O by deps) ────────────────────────────────────────────────────

export interface ApplyDeps {
  readonly now: Date;
  /** The steward's mail address (graphs/loop-agents/steward-mail identity.address = COS) — also the head of its mail bodies. */
  readonly voice: string;
  /** Write the answer row (idempotent by block) · false = not written. */
  readonly answer: (block: OpenBlock, row: { pattern: string; action: 'proceed' | 'release' | 'escalate'; text: string; releaseNotice?: BlockReleaseNotice }) => boolean;
  /** Return the cell to the pool and close the block · false = retry. */
  readonly resume: (block: OpenBlock, reason: string, actor?: string) => boolean;
  /** One mail, idempotent by key · id or null. */
  readonly post: (key: string, input: { to: string; kind: string; intent: string; body: string; refs: string[]; from?: string }) => number | null;
  /** Record that the release notice was delivered (idempotent mail permits another attempt on failure). */
  readonly markReleaseNotified?: (block: OpenBlock) => boolean;
}

export interface Applied { readonly block: OpenBlock; readonly decision: BlockAnswerDecision; readonly written: boolean }

export const blockIdOf = (b: Pick<OpenBlock, 'version' | 'cell' | 'at'>): string => `block:${b.version}:${b.cell}:${b.at}`;

/** The hand's answer mail (one per block · the hand's router opens a turn: an order from the steward). */
export function handAnswerBody(b: OpenBlock, d: Extract<BlockAnswerDecision, { verdict: 'answer' }>, voice: string): string {
  const next = d.action === 'release' ? `칸 ${b.cell} 은 풀로 갔다 — 너는 지금 수행선을 계속하거나 eln work next.` : `칸 ${b.cell} 은 너에게 먼저 돌아간다 — eln work next 로 다시 잡고 진행.`;
  return `[${up(d.voice ?? voice)} · 자동 답 ${d.pattern} · ${b.version}] ${b.cell} (blocked-on ${up(b.on)}) — ${d.text}\n${next}`;
}

/** Finish the effects of a durable release answer. The same calls can be retried after either write fails. */
export function finishBlockRelease(b: OpenBlock, pattern: string, notice: BlockReleaseNotice, deps: ApplyDeps, actor?: string): boolean {
  const manual = pattern === 'manual';
  if (!deps.resume(b, manual ? 'answer:manual' : `auto-answer:${pattern}`, actor)) return false;
  const refs = [`cell:${b.cell}`, `blocked-on:${up(b.on)}`];
  if (!manual) refs.push(`block-answer:${blockIdOf(b)}`);
  const key = manual ? `work-answer:${b.version}:${b.cell}:${b.at}:release` : `steward-block:${blockIdOf(b)}:answer`;
  const posted = deps.post(key, { to: up(notice.to), kind: manual ? 'reply' : 'request', intent: 'request', body: notice.body, refs,
    ...(notice.voice ? { from: notice.voice } : {}) });
  return posted !== null && (deps.markReleaseNotified?.(b) ?? true);
}

/** Apply the table to one block: answer row ⊕ resume (release) ⊕ the hand's mail · crown → one wake mail to the recipient. */
export function applyBlockAnswer(b: OpenBlock, d: BlockAnswerDecision, deps: ApplyDeps): Applied {
  if (d.verdict === 'wait') return { block: b, decision: d, written: false };
  const refs = [`cell:${b.cell}`, `blocked-on:${up(b.on)}`, `block-answer:${blockIdOf(b)}`];
  if (d.verdict === 'crown') {
    const id = deps.post(`steward-block:${blockIdOf(b)}:crown`, { to: up(b.on), kind: 'decision', intent: 'decision',
      body: `[${up(deps.voice)} · 결정 필요 · ${d.why}] ${b.cell} (${b.version}) — ${up(b.by)} 가 ${up(b.on)} 의 결정을 기다린다: ${b.reason ?? ''}. 답 = eln work answer ${b.cell} --text "<결정>"`,
      refs: [...refs, 'reason:HUMAN_DECISION'] });
    return { block: b, decision: d, written: id !== null };
  }
  const body = handAnswerBody(b, d, deps.voice);
  const releaseNotice = d.action === 'release' ? { to: b.by, body, rule: d.rule, voice: d.voice ?? deps.voice } : undefined;
  if (!deps.answer(b, { pattern: d.pattern, action: d.action, text: d.text, ...(releaseNotice ? { releaseNotice } : {}) })) {
    return { block: b, decision: d, written: false };
  }
  if (releaseNotice) return { block: b, decision: d, written: finishBlockRelease(b, d.pattern, releaseNotice, deps) };
  deps.post(`steward-block:${blockIdOf(b)}:answer`, { to: up(b.by), kind: 'request', intent: 'request', body, refs, ...(d.voice ? { from: d.voice } : {}) });
  return { block: b, decision: d, written: true };
}

// ── KPI ────────────────────────────────────────────────────────────────────────────────

export interface BlockAnswerKpi { readonly hours: number; readonly answered: number; readonly auto: number; readonly autoShare: number; readonly byPattern: Readonly<Record<string, number>>; readonly line: string }

/** Answer rows in the window → auto share and pattern counts. Pure. */
export function blockAnswerKpi(rows: readonly { at: string; auto: boolean; pattern: string }[], nowMs: number, hours = 24): BlockAnswerKpi {
  const since = nowMs - hours * 3_600_000;
  const inWin = rows.filter((r) => { const t = Date.parse(r.at); return Number.isFinite(t) && t >= since && t <= nowMs; });
  const auto = inWin.filter((r) => r.auto);
  const byPattern: Record<string, number> = {};
  for (const r of inWin) byPattern[r.pattern] = (byPattern[r.pattern] ?? 0) + 1;
  const share = inWin.length ? Math.round((auto.length / inWin.length) * 1000) / 10 : 0;
  const parts = Object.entries(byPattern).sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `${k} ${v}`).join(' · ');
  return { hours, answered: inWin.length, auto: auto.length, autoShare: share, byPattern,
    line: `block answers ${hours}h ${inWin.length} · auto ${auto.length} (${share}%)${parts ? ` · ${parts}` : ''}` };
}
