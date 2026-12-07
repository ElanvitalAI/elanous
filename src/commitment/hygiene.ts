// commitment/hygiene — 약속 위생 (COS-LOOP-V4 PR-2 · 0.4.4 P0 · owner COS · 내부 문서 `DECISION-TIERS` §10 «약속 위생»).
//
// S: 12-02 OP 의 살아 있는 약속 495 중 482 가 blocked(396 이 24h+) — 주인 TC 93 · 없음 83 · DSP 60 · GUARDIAN 50 · JUD(탭 0) 23.
//    펄스 다이제스트 «needs action» 대부분이 OP 가 닫을 수 없는 남의 일이었다.
// C: 약속은 주인·기한·닫힘 조건 없이 생겼고, 만료 청소(pulse-digest staleMailReplies)는 open 만 봤다 — blocked 는 영원했다.
// Q: 생길 때 계약을 갖추고, 기한을 넘기면 주인이 닫게 하고, 그래도 안 닫히면 끝나게 하려면?
// A: graphs/policies/commitment-hygiene.yaml ⊕ 이 순수 함수들.
//    ① contractErrors — 주인(assignee) · 기한(checkAt) · 닫힘 조건(doneWhen | closeWhen) 중 빠진 것 → 원장(add)이 거부.
//    ② hygienePlan — 살아 있는(open · blocked) 약속마다: 탭 없는 주인 → 살아 있는 주인(alias) · 기한 1회 경과 → 재촉(주인별 1통) ·
//       재촉 뒤 한 기한 더 → 사건(주인별 1건 · 병합) ⊕ 자동 닫힘(dropped · 사유 줄) · 주인 없음 → 첫 기한에 닫힘(ownerless).
//    ③ digestOwnerOf — 펄스 다이제스트가 OP 몫(주인 OP ∧ 기한 경과)과 남의 몫(delegated N)을 가르는 한 규칙.
// 세 얼굴: 관측 = sweeps.jsonl 감사 줄(commitment-hygiene) ⊕ `eln commitment hygiene` / 판단 근거 = 정책 YAML ⊕ 항목의 checkAt·
//   nudgedAt·assignee / 수복과 인계 = 재촉 우편(주인) → 사건(주인 · 사다리) → 닫힘 사유 줄(원장에 남음).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { readHolds } from '../hold-ledger/hold-ledger.js';
import type { CommitmentEntry } from './ledger.js';

export const COMMITMENT_HYGIENE_PATH = join(import.meta.dir, '../../graphs/policies/commitment-hygiene.yaml');

export type ContractField = 'owner' | 'deadline' | 'close_when';
export interface HygienePolicy {
  readonly require: readonly ContractField[];
  readonly legacySpanMs: number;
  readonly minSpanMs: number;
  readonly nudgeFrom: string;
  readonly perOwnerMaxIds: number;
  readonly perSweepMaxMails: number;
  /** Pre-contract rows (created before `beforeMs`) older than `closeAfterMs` = legacy backlog → closed without a nudge. */
  readonly legacy: { readonly beforeMs: number; readonly closeAfterMs: number } | null;
  readonly incidentBy: string;
  readonly incidentSeverity: string;
  readonly ownerAliases: Readonly<Record<string, string>>;
  /** S6: alias shapes (AGY-n → HAND-AGY-n) after the exact aliases. */
  readonly aliasPatterns: readonly { readonly re: RegExp; readonly to: string }[];
  /** S6: when an owner counts as gone (no tab · no mail for silentDays) and where a gone hand's rows go. null = every owner live. */
  readonly ownerLive: { readonly silentMs: number; readonly handPrefix: string; readonly handKind: string } | null;
  readonly digestOwner: string;
  /** S8 (12-02 16:1x): rows never auto-closed — recent activity · crown origin · an open PR (null = no protection block). */
  readonly protect: { readonly recentMs: number; readonly crownOrigin: boolean; readonly openPr: boolean } | null;
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const MIN = 60_000; // 출처: 내부 문서 `DECISION-TIERS` §10 (unit conversion · one minute in ms)

/** Parse the policy · throws on a malformed file (the live loader turns that into «no hygiene», never a silent default). */
export function parseHygienePolicy(text: string): HygienePolicy {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  if (y.version !== 1) throw new Error('commitment-hygiene: version 1 required');
  const req = Array.isArray(y.require) ? y.require.filter((x): x is ContractField => x === 'owner' || x === 'deadline' || x === 'close_when') : [];
  const num = (v: unknown, at: string): number => { if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v; throw new Error(`commitment-hygiene: ${at} must be a positive number`); };
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
  const nudge = obj(y.nudge); const inc = obj(y.incident); const leg = obj(y.legacy);
  const legBefore = typeof leg.before === 'string' ? Date.parse(leg.before) : Number.NaN;
  const pats: { re: RegExp; to: string }[] = [];
  for (const raw of Array.isArray(y.owner_alias_patterns) ? y.owner_alias_patterns : []) {
    const r = obj(raw);
    if (typeof r.match !== 'string' || typeof r.to !== 'string') throw new Error('commitment-hygiene: owner_alias_patterns rows are { match, to }');
    pats.push({ re: new RegExp(r.match, 'u'), to: r.to });
  }
  const ol = obj(y.owner_live);
  const ownerLive = Object.keys(ol).length ? { silentMs: num(ol.silent_days, 'owner_live.silent_days') * 24 * 60 * MIN, handPrefix: typeof ol.hand_prefix === 'string' ? ol.hand_prefix : 'HAND-', handKind: typeof ol.hand_kind === 'string' ? ol.hand_kind : 'hand-assign' } : null;
  const pr = obj(y.protect);
  const protect = Object.keys(pr).length ? { recentMs: num(pr.recent_activity_h, 'protect.recent_activity_h') * 60 * MIN, crownOrigin: pr.crown_origin === true, openPr: pr.open_pr === true } : null;
  const legacy = Number.isFinite(legBefore) ? { beforeMs: legBefore, closeAfterMs: num(leg.close_after_h, 'legacy.close_after_h') * 60 * MIN } : null;
  const aliases: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(y.owner_aliases))) { const a = up(k); const b = up(v); if (SEAT.test(a) && SEAT.test(b) && a !== b) aliases[a] = b; }
  const from = up(nudge.from); const by = up(inc.by); const digestOwner = up(y.digest_owner);
  if (!SEAT.test(from) || !SEAT.test(by) || !SEAT.test(digestOwner)) throw new Error('commitment-hygiene: nudge.from · incident.by · digest_owner are seat addresses');
  return {
    require: req, legacySpanMs: num(y.legacy_span_min, 'legacy_span_min') * MIN, minSpanMs: num(y.min_span_min, 'min_span_min') * MIN,
    nudgeFrom: from, perOwnerMaxIds: Math.floor(num(nudge.per_owner_max_ids, 'nudge.per_owner_max_ids')),
    perSweepMaxMails: Math.floor(num(nudge.per_sweep_max_mails, 'nudge.per_sweep_max_mails')), legacy,
    incidentBy: by, incidentSeverity: typeof inc.severity === 'string' && inc.severity.trim() ? inc.severity.trim() : 'P2',
    ownerAliases: aliases, aliasPatterns: pats, ownerLive, digestOwner, protect,
  };
}

let cache: { at: number; policy: HygienePolicy | null } | null = null;
/** The shipped policy (cached 60 s) · null = missing / malformed (callers skip hygiene and say so). */
export function loadHygienePolicy(path: string = COMMITMENT_HYGIENE_PATH, nowMs = Date.now()): HygienePolicy | null {
  if (path === COMMITMENT_HYGIENE_PATH && cache && nowMs - cache.at < 60_000) return cache.policy;
  let policy: HygienePolicy | null = null;
  try { policy = parseHygienePolicy(readFileSync(path, 'utf8')); } catch { policy = null; }
  if (path === COMMITMENT_HYGIENE_PATH) cache = { at: nowMs, policy };
  return policy;
}

/** The contract fields a new commitment lacks (empty = it may be recorded). Pure. */
export function contractErrors(input: { assignee?: string; checkAt?: string; doneWhen?: string; closeWhen?: string }, policy: Pick<HygienePolicy, 'require'>): ContractField[] {
  const missing: ContractField[] = [];
  for (const f of policy.require) {
    if (f === 'owner' && !SEAT.test(up(input.assignee))) missing.push(f);
    if (f === 'deadline' && !(typeof input.checkAt === 'string' && Number.isFinite(Date.parse(input.checkAt)))) missing.push(f);
    if (f === 'close_when' && !((input.doneWhen ?? '').trim() || (input.closeWhen ?? '').trim())) missing.push(f);
  }
  return missing;
}

/** The live owner of a commitment (alias for an address with no tab · '' = none). Pure. */
export function ownerOf(e: Pick<CommitmentEntry, 'assignee'>, policy: Pick<HygienePolicy, 'ownerAliases'> & Partial<Pick<HygienePolicy, 'aliasPatterns'>>): string {
  const a = up(e.assignee);
  if (!SEAT.test(a)) return '';
  if (policy.ownerAliases[a]) return policy.ownerAliases[a]!;
  for (const p of policy.aliasPatterns ?? []) if (p.re.test(a)) return a.replace(p.re, p.to);
  return a;
}

/** When the commitment is due (its checkAt, else created + legacy span) and the span the next due adds. Pure. */
export function dueOf(e: Pick<CommitmentEntry, 'checkAt' | 'createdAt'>, policy: Pick<HygienePolicy, 'legacySpanMs' | 'minSpanMs'>): { dueMs: number; spanMs: number } {
  const created = Date.parse(e.createdAt);
  const check = typeof e.checkAt === 'string' ? Date.parse(e.checkAt) : Number.NaN;
  const dueMs = Number.isFinite(check) ? check : created + policy.legacySpanMs;
  return { dueMs, spanMs: Math.max(policy.minSpanMs, Number.isFinite(created) ? dueMs - created : policy.legacySpanMs) };
}

/** Pulse digest (⑤): whose this live commitment is now — 'mine' (the digest owner's · due passed) · 'not-due' · 'delegated' (another owner). */
export function digestOwnerOf(e: CommitmentEntry, policy: HygienePolicy, nowMs: number): 'mine' | 'not-due' | 'delegated' {
  const owner = ownerOf(e, policy);
  if (owner && owner !== policy.digestOwner) return 'delegated';
  return nowMs >= dueOf(e, policy).dueMs ? 'mine' : 'not-due';
}

export type HygieneAction =
  | { readonly kind: 'reowner'; readonly id: string; readonly from: string; readonly to: string }
  | { readonly kind: 'nudge'; readonly owner: string; readonly ids: readonly string[] }
  | { readonly kind: 'close'; readonly id: string; readonly owner: string; readonly reason: string }
  | { readonly kind: 'incident'; readonly owner: string; readonly key: string; readonly ids: readonly string[]; readonly detail: string };

/**
 * Pure: one sweep over a seat's commitments. Only live rows (open · blocked). A row the digest owner holds itself (owner = OP) is
 * the digest's, not the sweep's (OP closes its own) — except an ownerless one, which has nobody to nudge and closes at its first due.
 */
/** S8: the facts a row's protection needs beyond the row itself (the live sweep reads the msg store ⊕ the open-PR snapshot). */
export interface ProtectFacts {
  /** The mail this commitment follows is a crown original (crown directive · human origin · the crown mark in its body). */
  crownOrigin(e: CommitmentEntry): boolean;
  /** The PR numbers the row points at (text · conditions · the followed mail) that are open — null = the open list is unknown. */
  openPrs(e: CommitmentEntry): { referenced: readonly number[]; open: readonly number[] | null };
}

/** Last real activity of a row: a status transition (updatedAt) or a waker attached — hygiene bookkeeping (nudge · owner move) is not activity. */
export function lastActivityMs(e: Pick<CommitmentEntry, 'updatedAt' | 'wakers'>): number {
  return Math.max(Date.parse(e.updatedAt) || 0, ...(e.wakers ?? []).map(w => Date.parse(w.attachedAt) || 0));
}

/** Pure: why this row must not be auto-closed now (null = it may close). Unknown open-PR list + a referenced PR = protected. */
export function protectReason(e: CommitmentEntry, policy: Pick<HygienePolicy, 'protect'>, nowMs: number, facts: ProtectFacts | null): string | null {
  const p = policy.protect;
  if (!p) return null;
  if (nowMs - lastActivityMs(e) < p.recentMs) return 'recent-activity';
  if (p.crownOrigin && facts?.crownOrigin(e)) return 'crown-origin';
  if (p.openPr && facts) {
    const r = facts.openPrs(e);
    if (r.referenced.length && (r.open === null || r.open.length)) return r.open === null ? 'pr-unknown' : `open-pr:${r.open.join(',')}`;
  }
  return null;
}

export function hygienePlan(seat: string, entries: readonly CommitmentEntry[], policy: HygienePolicy, nowMs: number, facts: ProtectFacts | null = null): HygieneAction[] {
  const out: HygieneAction[] = [];
  const kept = (e: CommitmentEntry): boolean => protectReason(e, policy, nowMs, facts) !== null;
  const nudge = new Map<string, string[]>(); const overdue = new Map<string, CommitmentEntry[]>();
  for (const e of entries) {
    if (e.status !== 'open' && e.status !== 'blocked') continue;
    const raw = up(e.assignee); const owner = ownerOf(e, policy);
    if (raw && owner && raw !== owner) out.push({ kind: 'reowner', id: e.id, from: raw, to: owner });
    const { dueMs, spanMs } = dueOf(e, policy);
    if (nowMs < dueMs) continue;
    const created = Date.parse(e.createdAt);
    if (policy.legacy && created < policy.legacy.beforeMs && nowMs - created >= policy.legacy.closeAfterMs && !kept(e)) {
      out.push({ kind: 'close', id: e.id, owner, reason: `legacy backlog — pre-contract ${e.status} row ${Math.floor((nowMs - created) / (60 * MIN))}h old${owner ? ` (owner ${owner})` : ''} · commitment-hygiene` });
      continue;
    }
    if (!owner && kept(e)) continue;
    if (!owner) { out.push({ kind: 'close', id: e.id, owner: '', reason: `ownerless — no owner to nudge (due ${new Date(dueMs).toISOString().slice(5, 16)}Z) · commitment-hygiene` }); continue; }
    if (owner === up(seat) || owner === policy.digestOwner) continue;
    const nudged = typeof e.nudgedAt === 'string' ? Date.parse(e.nudgedAt) : Number.NaN;
    if (!Number.isFinite(nudged)) { (nudge.get(owner) ?? nudge.set(owner, []).get(owner)!).push(e.id); continue; }
    if (nowMs >= Math.max(dueMs + spanMs, nudged + spanMs) && !kept(e)) (overdue.get(owner) ?? overdue.set(owner, []).get(owner)!).push(e);
  }
  // the owners with the most rows first · at most per_sweep_max_mails mails a sweep (the rest are nudged by the next sweeps)
  for (const [owner, ids] of [...nudge].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, policy.perSweepMaxMails)) out.push({ kind: 'nudge', owner, ids });
  for (const [owner, rows] of overdue) {
    for (const e of rows) out.push({ kind: 'close', id: e.id, owner, reason: `auto-closed: owner ${owner} missed the due twice (nudged ${String(e.nudgedAt).slice(5, 16)}Z) · commitment-hygiene` });
    out.push({ kind: 'incident', owner, key: `commitment-overdue:${up(seat)}:${owner}`, ids: rows.map(e => e.id),
      detail: `${up(seat)} 의 약속 ${rows.length}건이 주인 ${owner} 에게서 기한을 두 번 넘김(재촉 뒤에도) — 자동 닫힘 · ${rows.slice(0, 6).map(e => `${e.id} «${e.text.slice(0, 60)}»`).join(' · ')}` });
  }
  return out;
}

/** The nudge mail body (one per owner per sweep). Pure. */
export function nudgeBody(seat: string, owner: string, rows: readonly CommitmentEntry[], policy: HygienePolicy): string {
  const shown = rows.slice(0, policy.perOwnerMaxIds);
  const lines = shown.map(e => `${e.id} «${e.text.slice(0, 90)}»${e.status === 'blocked' ? ` · blocked: ${(e.reason ?? '?').slice(0, 60)}` : ''}`);
  return `[${policy.nudgeFrom} · 약속 재촉 · ${up(seat)} → ${owner}] ${up(seat)} 의 약속 ${rows.length}건의 기한이 지났다 — 주인은 ${owner}. 닫거나(eln commitment done <id> --evidence …) 못 하면 사유(eln commitment blocked <id> --evidence …) · 한 기한 더 지나면 사건 ⊕ 자동 닫힘 — ${lines.join(' │ ')}${rows.length > shown.length ? ` │ 그 밖 ${rows.length - shown.length}건` : ''}`;
}

export interface HygieneDeps {
  readonly ledger: import('./ledger.js').CommitmentLedger;
  readonly policy: HygienePolicy;
  readonly nowMs: number;
  /** One nudge mail (idempotent by key) → its id · null = not written (the row stays un-nudged → next sweep). */
  readonly post: (m: { from: string; to: string; body: string; refs: string[]; key: string }) => number | null;
  /** One incident (kit/incident raise · merged per key) → an outcome line. */
  readonly raise: (i: { key: string; owner: string; by: string; severity: string; detail: string; refs: string[] }) => string;
  readonly holdOn?: (now: Date) => string | undefined;
  readonly audit?: (row: Record<string, unknown>) => void;
  /** S6: where a nudge / incident for `owner` goes — the owner itself · a forward · gone (no mail · incident to `coordinator`, '' =
   *  the incident policy's coordinator fallback). Absent = every owner live. */
  readonly resolveOwner?: (owner: string) => { readonly to: string } | { readonly gone: true; readonly coordinator: string };
  /** S8 protection facts (crown origin · open PRs) · absent = only the recent-activity rule (and no open-PR knowledge → PR-referencing rows are not known). */
  readonly facts?: ProtectFacts | null;
}
export interface HygieneResult { readonly reowned: number; readonly nudged: number; readonly closed: number; readonly ownerless: number; readonly incidents: readonly string[]; readonly gone?: readonly string[]; readonly heldBy?: string }

/** Apply one sweep to a seat's ledger (each step fail-soft: a row that moved meanwhile is skipped). */
export function sweepHygiene(seat: string, deps: HygieneDeps): HygieneResult {
  const heldBy = deps.holdOn?.(new Date(deps.nowMs));
  if (heldBy) {
    deps.audit?.({ at: new Date(deps.nowMs).toISOString(), seat, sweep: 'commitment-hygiene', heldBy });
    return { reowned: 0, nudged: 0, closed: 0, ownerless: 0, incidents: [], heldBy };
  }
  const entries = deps.ledger.list(seat);
  const plan = hygienePlan(seat, entries, deps.policy, deps.nowMs, deps.facts ?? null);
  const at = new Date(deps.nowMs).toISOString();
  let reowned = 0; let nudged = 0; let closed = 0; let ownerless = 0; const incidents: string[] = []; const gone: string[] = [];
  const resolve = (owner: string) => deps.resolveOwner?.(owner) ?? { to: owner };
  const byId = new Map(entries.map(e => [e.id, e] as const));
  for (const a of plan) {
    try {
      if (a.kind === 'reowner') { deps.ledger.setOwner(seat, a.id, a.to, `${a.from} has no tab → ${a.to} (commitment-hygiene owner_aliases)`); reowned += 1; }
      else if (a.kind === 'nudge') {
        const rows = a.ids.map(id => byId.get(id)).filter((e): e is CommitmentEntry => !!e);
        const where = resolve(a.owner);
        if ('gone' in where) {
          // S6: no mail to a dead address — one incident (the owner's coordinator · else the incident fallback) · the rows count as
          // nudged so the second due closes them as usual
          gone.push(a.owner);
          incidents.push(deps.raise({ key: `commitment-owner-gone:${up(seat)}:${a.owner}`, owner: where.coordinator, by: deps.policy.incidentBy, severity: deps.policy.incidentSeverity,
            detail: `${up(seat)} 의 약속 ${a.ids.length}건의 주인 ${a.owner} 이(가) 없다(탭·우편 없음) — 주인을 다시 정하거나 닫는다 · ${rows.slice(0, 6).map(e => `${e.id} «${e.text.slice(0, 60)}»`).join(' · ')}`,
            refs: a.ids.slice(0, 12).map(i => `commitment:${i}`) }));
          for (const cid of a.ids) { try { deps.ledger.markNudged(seat, cid, at); nudged += 1; } catch { /* closed meanwhile */ } }
          continue;
        }
        const id = deps.post({ from: deps.policy.nudgeFrom, to: where.to, body: nudgeBody(seat, a.owner, rows, deps.policy),
          refs: ['commitment-hygiene:nudge', ...a.ids.slice(0, 20).map(i => `commitment:${i}`)], key: `commitment-hygiene:nudge:${seat}:${a.owner}:${a.ids.join(',')}`.slice(0, 200) });
        if (id === null) continue;
        for (const cid of a.ids) { try { deps.ledger.markNudged(seat, cid, at); nudged += 1; } catch { /* closed meanwhile */ } }
      } else if (a.kind === 'close') { deps.ledger.markDropped(seat, a.id, a.reason); closed += 1; if (!a.owner) ownerless += 1; }
      else { const w = resolve(a.owner); incidents.push(deps.raise({ key: a.key, owner: 'gone' in w ? w.coordinator : w.to, by: deps.policy.incidentBy, severity: deps.policy.incidentSeverity, detail: a.detail, refs: a.ids.slice(0, 12).map(i => `commitment:${i}`) })); }
    } catch { /* the row moved meanwhile — the next sweep sees it */ }
  }
  if (reowned || nudged || closed || incidents.length) deps.audit?.({ at, seat, sweep: 'commitment-hygiene', reowned, nudged, closed, ownerless, incidents });
  return { reowned, nudged, closed, ownerless, incidents, ...(gone.length ? { gone } : {}) };
}

/** Live ports for the sweep: the msg store (nudge) ⊕ kit/incident (sweep owner incident). Fail-soft. */
/** S6: what the owner check reads — the address book row · loop agent addresses · mail sent since · the gone hand's owner. */
export interface OwnerWorld {
  addressRow(owner: string): { readonly answer?: string; readonly forward?: string; readonly automation?: string } | null;
  isLoopAgent(owner: string): boolean;
  /** Mails `owner` sent since `sinceMs` · null = unknown (→ live). */
  sentSince(owner: string, sinceMs: number): number | null;
  /** Where a gone hand's rows go (the hand-assign owner of decision-routing). */
  handOwner(kind: string): string;
}

/** Pure: where a nudge / incident for `owner` goes — the address book row (forward · answer none → automation), then a loop agent
 *  address is live, then silence for owner_live.silent_days = gone (a hand → the hand-assign owner · else the incident fallback ''). */
export function resolveOwnerFrom(owner: string, policy: Pick<HygienePolicy, 'ownerLive'>, w: OwnerWorld, nowMs: number): { to: string } | { gone: true; coordinator: string } {
  const row = w.addressRow(owner);
  if (row?.forward) return { to: row.forward };
  if (row && row.answer === 'none') return row.automation ? { to: row.automation } : { gone: true, coordinator: '' };
  const lv = policy.ownerLive;
  if (!lv || w.isLoopAgent(owner)) return { to: owner };
  const sent = w.sentSince(owner, nowMs - lv.silentMs);
  if (sent === null || sent > 0) return { to: owner };
  return { gone: true, coordinator: owner.startsWith(lv.handPrefix) ? w.handOwner(lv.handKind) : '' };
}

/** S6 live: the shipped address book · graphs/loop-agents · the msg store (read-only) · decision-routing. Fail-open = live. */
export function liveResolveOwner(owner: string, _stateRoot?: string, policy: HygienePolicy | null = loadHygienePolicy()): { to: string } | { gone: true; coordinator: string } {
  if (!policy) return { to: owner };
  try {
    const book = (require('../kit/mail-door/addresses.js') as typeof import('../kit/mail-door/addresses.js')).readMailAddressBook();
    const { readAgents } = require('../kit/supervisor-index/owners.js') as typeof import('../kit/supervisor-index/owners.js');
    const agents = readAgents(join(import.meta.dir, '../..'));
    return resolveOwnerFrom(owner, policy, {
      addressRow: (o) => book.rows.get(o) ?? null,
      isLoopAgent: (o) => agents.some(a => a.address === o || (a.voices ?? []).includes(o)),
      sentSince: (o, since) => {
        try {
          const { openMsgStoreReadOnly } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
          const store = openMsgStoreReadOnly();
          try { return (store.db.query('SELECT COUNT(*) AS n FROM msg_messages WHERE sender = ? AND created_at >= ?').get(o, new Date(since).toISOString()) as { n: number }).n; } finally { store.close(); }
        } catch { return null; }
      },
      handOwner: (kind) => (require('../kit/decision-routing/index.js') as typeof import('../kit/decision-routing/index.js')).routeDecisionLive({ kind, fallback: '' }).to,
    }, Date.now());
  } catch { return { to: owner }; }
}

export function liveHygienePorts(stateRoot?: string): Pick<HygieneDeps, 'post' | 'raise' | 'resolveOwner' | 'holdOn'> {
  return {
    holdOn: now => readHolds(stateRoot ?? effectiveInstanceRoot(), now)
      .find(hold => hold.state === 'active' && hold.cells.includes('COMMITMENT-HYGIENE'))?.id,
    post: (m) => {
      try {
        const { openMsgStore, defaultMsgStorePath } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
        const store = openMsgStore(defaultMsgStorePath());
        try { return store.appendWithProvenance({ from: m.from, to: m.to, kind: 'request', intent: 'request', refs: m.refs, body: m.body }, m.key).id; } finally { store.close(); }
      } catch { return null; }
    },
    resolveOwner: (owner) => liveResolveOwner(owner, stateRoot),
    raise: (i) => {
      try {
        const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
        const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
        const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
        const io = live.liveIncidentIo(stateRoot ?? elanousStateRoot(), live.msgStoreMail(i.by));
        if (!io) return `${i.key} — 사건 정책 없음`;
        return `${i.key} ${k.raise(io, { key: i.key, owner: i.owner || null, by: i.by, severity: i.severity, detail: i.detail, refs: i.refs }, new Date()).outcome}`;
      } catch (e) { return `${i.key} 실패 ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`; }
    },
  };
}

/** PR numbers a row points at (its text · evidence · reason · conditions · wakers ⊕ the followed mail's body). Pure. */
export function referencedPrs(e: CommitmentEntry, mailBody: string | null): number[] {
  const text = [e.text, e.evidence, e.reason ?? '', e.doneWhen ?? '', e.closeWhen ?? '', ...(e.wakers ?? []).map(w => w.condition), mailBody ?? ''].join(' ');
  const out = new Set<number>();
  for (const m of text.matchAll(/(?:#|pr-merged:|pregate-receipt:|pr:)(\d{4,6})\b/gu)) out.add(Number(m[1]));
  return [...out];
}

/** S8 facts from a mail reader and an open-PR set (null = unknown → PR-referencing rows are kept). Pure over its inputs. */
export function protectFactsFrom(mailOf: (e: CommitmentEntry) => { readonly body?: string; readonly crownDirective?: string; readonly origin?: { readonly kind?: string; readonly delegatedByCrown?: boolean } | null } | null, open: ReadonlySet<number> | null): ProtectFacts {
  const CROWN_MARK = /\u{1F451}/u;
  return {
    crownOrigin(e) {
      const m = mailOf(e);
      return !!m && (!!m.crownDirective || m.origin?.kind === 'human' || m.origin?.delegatedByCrown === true || CROWN_MARK.test(m.body ?? ''));
    },
    openPrs(e) {
      const referenced = referencedPrs(e, mailOf(e)?.body ?? null);
      return { referenced, open: open === null ? null : referenced.filter(n => open.has(n)) };
    },
  };
}

/** Live S8 facts: the msg store (the followed mail · read-only) ⊕ the gh-governor open-PR snapshot (API 0). Fail-safe: an unreadable
 *  snapshot makes the open list unknown (PR-referencing rows are kept) · an unreadable mail is not crown (the other rules still apply). */
export function liveProtectFacts(stateRoot?: string): ProtectFacts & { close(): void } {
  let store: import('../msg/msg-store.js').MsgStore | null = null; let storeFailed = false;
  const mailOf = (e: CommitmentEntry): import('../msg/msg-store.js').Message | null => {
    const m = /^msg:(\d+)$/u.exec(e.sessionId ?? '');
    if (!m || storeFailed) return null;
    try {
      if (!store) { const ms = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js'); store = ms.openMsgStoreReadOnly(); }
      return store.getMessage(Number(m[1]));
    } catch { storeFailed = true; return null; }
  };
  let open: Set<number> | null = null;
  try {
    const { readCachedOpenPrs } = require('../kit/pr-aging/dup-supersede.js') as typeof import('../kit/pr-aging/dup-supersede.js');
    const { elanousStateRoot } = require('../autopilot/state-paths.js') as typeof import('../autopilot/state-paths.js');
    const prs = readCachedOpenPrs(stateRoot ?? elanousStateRoot());
    open = prs.length ? new Set(prs.map(p => Number(p.number))) : null;
  } catch { open = null; }
  return { ...protectFactsFrom(mailOf, open), close() { try { (store as { close(): void } | null)?.close(); } catch { /* closed */ } } };
}
