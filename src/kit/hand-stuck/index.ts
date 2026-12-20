// kit/hand-stuck — STANDING-DECISION-EXPIRY ⊕ SUPPLY-SIGNAL-TO-BRD (대표 11-30 17:4x «온통 손이 들려 있다 · 왜 eln OP 가 스스로 못
// 푸나 · 항상 구조적인 문제를 고민하고 개선하라»).
//
// S: 17:38 — HAND-29 · HAND-18 sat BLOCKED on an OP standing decision with no expiry («0.4.1 명시 배정 전 미래판 WIP 금지» ⊕
//    «JUD 우선 · work next 금지»); 0.4.1 had almost no cell a hand could pull, and BRD read cells only — the shortage («idle
//    hands ⊕ hands blocked on supply» vs «ready cells») never reached the seat that splits umbrellas or pulls the next board.
// C: structured facts only — the mail ledger's kind · sender · created/expires, the seat state code ⊕ its detail
//    (graphs/policies/seat-marks.yaml reading), the board's ready count. Citation = a `#<id>` / `msg:<id>` / `decision:<id>`
//    token in the block's detail or cell-block reason (an id reference, never a body keyword). Every number is in
//    graphs/policies/hand-stuck.yaml.
// Q: when does an OP/coordinator decision stop binding hands, who learns it, and when does a supply shortage reach BRD?
// A: ① decisionSweep — the effective expiry of a decision = its stamped expiry, capped at `max_h` after it was written (a row
//       without one lapses at `max_h`); lapsed → withdraw (one line to its reader and to each citing hand) · live → count the
//       hands whose block cites it (one OP line per hour) · ≥ review_hands_min → one OP review card.
//    ② supplySignal — starved = idle hands holding nothing ⊕ hands BLOCKED on a supply code holding nothing; starved > ready
//       (+margin) → one supply event to the board leader, with the block reasons counted.
// 세 얼굴: 관측 = the sweep / signal result in board-steward.jsonl (`mail.stuck`) ⊕ the mails it writes (provenance keys) ·
//          판단 근거 = the pure functions below · 수복과 인계 = withdrawal reaches the blocked hand through its seat mail (it
//          resumes) · the review card is OP's · the supply event is BRD's (split umbrellas · pull the next board forward).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const HAND_STUCK_POLICY_FILE = join(import.meta.dir, '../../../graphs/policies/hand-stuck.yaml');

export interface HandStuckPolicy {
  readonly decision: { readonly decisionWaitMin: number; readonly ttlH: number; readonly maxH: number; readonly lookbackH: number; readonly reviewHandsMin: number; readonly deciderDepthMax: number; readonly sender: string };
  readonly supply: { readonly reasons: readonly string[]; readonly margin: number; readonly space: string };
  readonly detection?: { readonly cardHandsMin: number; readonly cardWindowMin: number; readonly escalateUnansweredMin: number; readonly recentBlockWindowMin: number };
}

/** The policy from a parsed YAML document — a missing or malformed number is a loud error (the file is the only source). */
export function handStuckPolicyFrom(doc: unknown): HandStuckPolicy {
  const o = (doc && typeof doc === 'object' ? doc : {}) as Record<string, Record<string, unknown> | undefined>;
  const d = o.decision ?? {}; const s = o.supply ?? {}; const det = o.detection ?? {};
  const num = (v: unknown, k: string, min = 1): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`hand-stuck.yaml: ${k} must be a number ≥ ${min}`); return v; };
  const str = (v: unknown, k: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`hand-stuck.yaml: ${k} must be a word`); return v.trim(); };
  const reasons = Array.isArray(s.reasons) && s.reasons.every((r) => typeof r === 'string') ? (s.reasons as string[]).map((r) => r.trim().toUpperCase()) : null;
  if (!reasons?.length) throw new Error('hand-stuck.yaml: supply.reasons must list block codes');
  return {
    decision: {
      decisionWaitMin: Math.max(1, Math.min(num(d.ttl_h, 'decision.ttl_h') * 60,
        typeof d.decision_wait_min === 'number' && Number.isFinite(d.decision_wait_min)
          ? Math.trunc(d.decision_wait_min) : num(det.escalate_unanswered_min, 'detection.escalate_unanswered_min'))),
      ttlH: num(d.ttl_h, 'decision.ttl_h'), maxH: num(d.max_h, 'decision.max_h'), lookbackH: num(d.lookback_h, 'decision.lookback_h'),
      reviewHandsMin: num(d.review_hands_min, 'decision.review_hands_min'), deciderDepthMax: num(d.decider_depth_max, 'decision.decider_depth_max'), sender: str(d.sender, 'decision.sender').toUpperCase() },
    supply: { reasons, margin: num(s.margin, 'supply.margin', 0), space: str(s.space, 'supply.space') },
    detection: {
      cardHandsMin: num(det.card_hands_min, 'detection.card_hands_min'),
      cardWindowMin: num(det.card_window_min, 'detection.card_window_min'),
      escalateUnansweredMin: num(det.escalate_unanswered_min, 'detection.escalate_unanswered_min'),
      recentBlockWindowMin: num(det.recent_block_window_min, 'detection.recent_block_window_min'),
    },
  };
}

export function readHandStuckPolicy(file: string = HAND_STUCK_POLICY_FILE): HandStuckPolicy {
  return handStuckPolicyFrom(parseYaml(readFileSync(file, 'utf8')));
}

/** The expiry `msg post` stamps on a `decision` mail that names none (null = the policy file is unreadable → unchanged). */
export function decisionTtlMs(): number | null {
  try { return readHandStuckPolicy().decision.ttlH * 3_600_000; } catch { return null; }
}

const PASSIVE: ReadonlySet<string> = new Set(['info', 'notice', 'status', 'board-notice', 'bulletin']);
const up = (s: string | null | undefined): string => (s ?? '').trim().toUpperCase();
const HOUR_MS = 3_600_000;

/** The message ids a block's detail / reason cites: `#123` · `msg:123` · `decision:123` tokens (an id reference, not a keyword). */
export function citedIds(text: string | null | undefined): number[] {
  if (!text) return [];
  const out = new Set<number>();
  for (const m of text.matchAll(/(?:^|[^\w#])(?:#|msg:|decision:)(\d{2,12})\b/gu)) out.add(Number(m[1]));
  return [...out];
}

// ── ① standing decision expiry ────────────────────────────────────────────────────────────────────────────────────

export interface DecisionRow { readonly id: number; readonly sender: string; readonly recipient: string; readonly kind: string | null; readonly createdAt: string; readonly expiresAt: string | null; readonly body: string }
/** A hand as the sweep reads it: its seat, its BLOCKED detail (absent = not blocked) and the reasons of its open cell blocks. */
export interface HandBlockIn { readonly seat: string; readonly state?: string; readonly reason?: string; readonly detail?: string; readonly blockTexts?: readonly string[]; readonly idle?: boolean; readonly holds?: number }

/** When a decision stops binding: its own expiry, capped at `max_h` after it was written (none → `max_h`). */
export function effectiveExpiry(row: Pick<DecisionRow, 'createdAt' | 'expiresAt'>, policy: HandStuckPolicy): number {
  const cap = Date.parse(row.createdAt) + policy.decision.maxH * HOUR_MS;
  const own = row.expiresAt ? Date.parse(row.expiresAt) : Number.NaN;
  return Number.isFinite(own) ? Math.min(own, cap) : cap;
}

export interface DecisionSweep {
  /** Lapsed decisions (withdraw each once): the reader ⊕ the hands whose block cites it. */
  readonly expired: ReadonlyArray<{ readonly row: DecisionRow; readonly notify: readonly string[] }>;
  /** Live decisions and the hands blocked citing them (only those with ≥ 1). */
  readonly blocking: ReadonlyArray<{ readonly row: DecisionRow; readonly hands: readonly string[] }>;
  /** Live decisions blocking ≥ review_hands_min hands → one OP review card each. */
  readonly review: ReadonlyArray<{ readonly row: DecisionRow; readonly hands: readonly string[] }>;
  /** «결정이 막는 손 N — #id SENDER k (HAND-…)» · '' when none. */
  readonly line: string;
}

/** Pure: which decisions lapsed, which still bind, and whom each one blocks. `isDecider(sender)` = HQ/coordinator. */
export function decisionSweep(rows: readonly DecisionRow[], hands: readonly HandBlockIn[], nowMs: number, policy: HandStuckPolicy, isDecider: (seat: string) => boolean): DecisionSweep {
  const citing = new Map<number, string[]>();
  for (const h of hands) {
    if (up(h.state) !== 'BLOCKED' && !(h.blockTexts?.length)) continue;
    const ids = new Set([...(up(h.state) === 'BLOCKED' ? citedIds(h.detail) : []), ...(h.blockTexts ?? []).flatMap(citedIds)]);
    for (const id of ids) citing.set(id, [...(citing.get(id) ?? []), up(h.seat)]);
  }
  const expired: Array<{ row: DecisionRow; notify: string[] }> = [];
  const blocking: Array<{ row: DecisionRow; hands: string[] }> = [];
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    if (!isDecider(row.sender)) continue;
    const hs = [...new Set(citing.get(row.id) ?? [])].sort();
    const kind = (row.kind ?? '').trim().toLowerCase();
    // A passive mail (info · notice · status · board-notice) never binds anyone, cited or not.
    if (PASSIVE.has(kind)) continue;
    if (kind !== 'decision' && hs.length === 0) continue;
    if (effectiveExpiry(row, policy) <= nowMs) expired.push({ row, notify: [...new Set([up(row.recipient), ...hs])].filter((s) => s && s !== up(row.sender)) });
    else if (hs.length) blocking.push({ row, hands: hs });
  }
  const review = blocking.filter((b) => b.hands.length >= policy.decision.reviewHandsMin);
  const total = new Set(blocking.flatMap((b) => b.hands)).size;
  const line = blocking.length === 0 ? '' : `결정이 막는 손 ${total} — ${blocking.sort((a, b) => b.hands.length - a.hands.length || a.row.id - b.row.id).slice(0, 5)
    .map((b) => `#${b.row.id} ${up(b.row.sender)} ${b.hands.length} (${b.hands.slice(0, 4).join(' ')}${b.hands.length > 4 ? ' …' : ''})`).join(' · ')}`;
  return { expired, blocking, review, line };
}

const flat = (s: string, n: number): string => { const t = s.replace(/\s+/gu, ' ').trim(); return Array.from(t).length > n ? `${Array.from(t).slice(0, n - 1).join('')}…` : t; };
const stamp = (iso: string): string => iso.slice(5, 16).replace('T', ' ');

/** The one-line withdrawal a lapsed decision's reader and each citing hand receive. */
export function withdrawalLine(row: DecisionRow, policy: HandStuckPolicy): string {
  return `[결정 만료 · #${row.id}] ${up(row.sender)} 결정(${stamp(row.createdAt)}Z «${flat(row.body, 80)}»)은 만료돼 철회됐다(상시 결정 최대 ${policy.decision.maxH}h · graphs/policies/hand-stuck.yaml)`
    + ` — 이 결정을 근거로 막혀 있었다면 지금 재개한다(eln work next). 아직 필요하면 ${up(row.sender)} 가 새로 낸다.`;
}

/** The OP review card for a live decision that blocks ≥ review_hands_min hands. */
export function reviewCard(b: { row: DecisionRow; hands: readonly string[] }): string {
  return `[결정 재검토 · #${b.row.id}] ${up(b.row.sender)} 결정(${stamp(b.row.createdAt)}Z «${flat(b.row.body, 80)}»)이 지금 손 ${b.hands.length} 을 막는다 (${b.hands.join(' ')})`
    + ` — 유지면 만료를 명시해 다시 낸다(eln msg post --kind decision --expires <dur>) · 아니면 철회(eln msg post --retracts ${b.row.id}).`;
}

// ── ② supply signal → the board leader ───────────────────────────────────────────────────────────────────────────

export interface SupplySignal {
  readonly idle: number;
  /** Supply-blocked hands by block code. */
  readonly blocked: Readonly<Record<string, number>>;
  readonly starved: number;
  readonly ready: number;
  readonly fire: boolean;
  /** «손 막힘 사유: DEPENDENCY_WAIT 7 · OWNER_UNKNOWN 2 · …» over every BLOCKED hand (all codes) · '' when none. */
  readonly reasonsLine: string;
}

/** Pure: idle hands holding nothing ⊕ hands BLOCKED on a supply code holding nothing, against the ready cells. */
export function supplySignal(hands: readonly HandBlockIn[], ready: number, policy: HandStuckPolicy): SupplySignal {
  const supply = new Set(policy.supply.reasons);
  const all = new Map<string, number>(); const blocked: Record<string, number> = {}; let idle = 0;
  for (const h of hands) {
    const holds = h.holds ?? 0;
    if (up(h.state) === 'BLOCKED') {
      const code = up(h.reason) || '?';
      all.set(code, (all.get(code) ?? 0) + 1);
      if (holds === 0 && supply.has(code)) blocked[code] = (blocked[code] ?? 0) + 1;
      continue;
    }
    if (h.idle && holds === 0) idle += 1;
  }
  const starved = idle + Object.values(blocked).reduce((n, k) => n + k, 0);
  const reasonsLine = all.size === 0 ? '' : `손 막힘 사유: ${[...all].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c, n]) => `${c} ${n}`).join(' · ')}`;
  return { idle, blocked, starved, ready, fire: starved > 0 && starved > ready + policy.supply.margin, reasonsLine };
}

/** The supply event body to the board leader. */
export function supplyEventLine(s: SupplySignal, version: string, next: string): string {
  const b = Object.entries(s.blocked).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([c, n]) => `${c} ${n}`).join(' · ');
  return `[공급 사건 · ${version}] 일 없는 손 ${s.starved} (쉬는 손 ${s.idle}${b ? ` · 공급 막힘 ${b}` : ''}) > 준비 칸 ${s.ready}`
    + ` — 우산 칸을 쪼개 준비 칸을 만들거나 다음 판(${next}) 칸을 앞당긴다(eln release checklist). ${s.reasonsLine}`.trimEnd();
}

/** The hour bucket of a key (one event / one OP line per hour). */
export const hourKey = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 13);

export {
  classifyElsPaneState, evaluateStuckDecisionAndEscalation, queryRemotePanels,
  REMOTE_CODEX_FUEL_INCIDENT_KEY, summarizeStuckHands, syncRemoteCodexFuelExhaustedIncident,
  type CodexFuelIncidentSyncResult, type DecisionCardEmission, type ElsPaneSnapshot, type NormalizedElsState,
  type RemoteHostPanelInput, type RemotePanelProbe, type RemotePanelProbeResult, type RemotePaneStatus,
  type StuckDispatchResult, type StuckHandEventIn, type StuckHandsSummary, type StuckOwnerSummary, type StuckSummarySources,
} from './detect.js';
