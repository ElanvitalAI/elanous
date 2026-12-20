/**
 * OP-WAIVER-CORE-SCOPE (P0 · owner OP · CEO 12-19 15:4x «직권 웨이버의 범위를 늘려주세요 · 속도 · 대표에 의해 가속 못하면 안 됨»).
 *
 * - S: the OP waiver door (seat-state op-waiver.sh → review-results/opwaiver-<PR>-<head12>.json) is a gate stamp only — since #46224 a head
 *   with an open core must on its own FAIL is never covered by it. 12-19 #48214 carried a CEO-approved OP waiver and still read «review
 *   fail by terra on this head»: the musts were (a) carried over from an earlier head (the target code is not in the current diff),
 *   (b) an edge OP had already split into its own cell, (c) «cannot confirm» from a truncated reviewer context. The PR never moves.
 * - C: the review ledger waiver row (CROWN / OP · land-graph/review-waivers.jsonl) is written only by the CROWN card and the verified
 *   break-glass CLI — the OP seat's own adjudication has no door, so every such FAIL waits for a new head that changes nothing.
 * - A: one more admission, narrow and fail-closed (review-hold.ts reviewAdmission asks judgeOpCoreWaiver): an OP stamp on this PR-own diff
 *   whose every must carries one of the dispositions with its evidence token, signed by OP under the CEO standing grant, over FAILs that
 *   were all reviewed before the stamp. CEO 12-19 15:5x widened it: security-4 musts too (disposition security-post-fu with its FU
 *   cell → one post-land security FU row is registered on admission · 12-07 rule) and any other must likely fixed later (post-fix-likely
 *   ⊕ FU cell). Still refused: a missing token / FU cell, any signer but OP, a different PR-own diff, a FAIL after the stamp, an unknown count. Policy waiver.op_core_scope absent = off.
 *   Every admission appends one audit row (who · which disposition · evidence) to the policy's audit ledger; the daily post-audit list
 *   for the COS bundle is `opCoreWaiverAuditList` (security waivers first).
 * 세 얼굴: 관측 = admission why «OP core waiver …» / «op core waiver refused: …» ⊕ the audit ledger · 판단 근거 = this judge ⊕
 *   graphs/policies/land-review-hold.yaml waiver.op_core_scope · 수복과 인계 = a refused stamp → a new head or a CROWN row · the daily
 *   audit list → COS (a wrong disposition = a follow-up cell, never a revert by itself).
 */
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendSecurityFu, loadSecurityFuPolicy } from './post-land-security-fu.js';

/** The dispositions an OP waiver may give a must (CEO 12-19 standing grant · 15:5x widened: security musts too, as a post-land FU). */
export const OP_CORE_DISPOSITIONS = ['carried-over', 'op-decision-split', 'reviewer-context-truncated', 'reviewer-error', 'security-post-fu', 'post-fix-likely'] as const;
/** Dispositions that hand the must to a follow-up cell (evidence = the FU cell ID). */
export const OP_FU_DISPOSITIONS: readonly OpCoreDisposition[] = ['security-post-fu', 'post-fix-likely'];
export type OpCoreDisposition = typeof OP_CORE_DISPOSITIONS[number];
/** The stamp's scope marker (op-waiver.sh same-head-core mode writes it). */
export const OP_CORE_SCOPE = 'core-must';

export interface OpCoreScopePolicy {
  /** Text the stamp's approvedBy must carry (the standing grant it rests on). */
  readonly approvedByMarker: string;
  /** Audit ledger path under the state root (one row per admitted head). */
  readonly auditLedger: string;
}

/** One blocking FAIL as the judge needs it: its counted security-4 findings (undefined = unknown) ⊕ its open must count ⊕ time. */
export interface OpCoreFail { readonly security: number | undefined; readonly count: number | null; readonly unknown: boolean; readonly at: string; readonly head: string;
  /** The FAIL's open must texts when classified — distinct texts across FAILs are each a must to dispose (#48239 r1). */
  readonly musts?: readonly string[] }

export interface OpCoreDispositionRow { readonly finding: number; readonly disposition: OpCoreDisposition; readonly evidence: string; readonly must?: string }
export interface OpCoreWaiverRow {
  readonly pr: number; readonly head: string; readonly by: string; readonly approvedBy: string; readonly at: string; readonly reason: string;
  readonly stampHead?: string;
  readonly dispositions: readonly OpCoreDispositionRow[];
  /** A blocking FAIL counted (or left unknown) security-4 findings — the audit list puts such a waiver first. */
  readonly security: boolean;
  /** FU cells named by security-post-fu / post-fix-likely dispositions. */
  readonly fuCells: readonly string[];
}
export type OpCoreJudgement = { readonly ok: true; readonly row: OpCoreWaiverRow } | { readonly ok: false; readonly why: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const CELL = /\b[A-Z][A-Z0-9]+(-[A-Z0-9]+)+\b/;
const CELL_OR_PR = /(#[1-9][0-9]*|\b[A-Z][A-Z0-9]+(-[A-Z0-9]+)+\b)/;
const PATH = /(^|[\s`'"(])[\w.@-]+\/[\w./@-]*\.[A-Za-z0-9]{1,6}\b/;
const SHA = /\b[0-9a-f]{7,40}\b/g;

/** The evidence token a disposition needs · null = present. */
export function evidenceGap(d: OpCoreDisposition, evidence: string, head: string): string | null {
  const e = evidence.trim();
  if (!e) return 'evidence empty';
  if (d === 'carried-over') {
    const prior = (e.match(SHA) ?? []).some(s => !head.toLowerCase().startsWith(s.toLowerCase()));
    return prior ? null : 'carried-over needs the earlier head sha in its evidence';
  }
  if (d === 'op-decision-split') return CELL_OR_PR.test(e) ? null : 'op-decision-split needs a cell ID or #PR in its evidence';
  if (d === 'security-post-fu' || d === 'post-fix-likely') return CELL.test(e) ? null : `${d} needs the FU cell ID in its evidence`;
  if (d === 'reviewer-context-truncated') return PATH.test(e) ? null : 'reviewer-context-truncated needs the truncated file path in its evidence';
  return e.length >= 8 ? null : 'reviewer-error needs a reason in its evidence';
}

/** OP-WAIVER-CORE-SCOPE mutation switch for the proof scene only (never set live): true = the judge is skipped (the pre-fix door). */
export const opCoreWaiverMutation = { off: false };

/** Does this OP stamp cover the blocking FAILs of this PR-own diff? Pure. */
export function judgeOpCoreWaiver(stamp: unknown, ctx: { readonly pr: number; readonly head: string; readonly carries?: (head: string) => boolean; readonly fails: readonly OpCoreFail[]; readonly policy: OpCoreScopePolicy }): OpCoreJudgement {
  if (opCoreWaiverMutation.off) return { ok: false, why: 'op core scope off' };
  if (!isObj(stamp) || !isObj(stamp.waiver)) return { ok: false, why: 'no waiver record' };
  const w = stamp.waiver;
  if (Number(stamp.pr) !== ctx.pr) return { ok: false, why: 'stamp names another PR' };
  if (typeof stamp.headCommit !== 'string' || !/^[0-9a-f]{40}$/.test(stamp.headCommit)) return { ok: false, why: 'invalid stamp head' };
  if (stamp.headCommit !== ctx.head && !ctx.carries?.(stamp.headCommit)) return { ok: false, why: `stamp on ${stamp.headCommit.slice(0, 12)} does not carry to this PR-own diff` };
  if (w.scope !== OP_CORE_SCOPE) return { ok: false, why: `stamp scope ${String(w.scope ?? 'none')} (core musts need ${OP_CORE_SCOPE})` };
  if (w.by !== 'OP') return { ok: false, why: `issuer ${String(w.by ?? '?')} is not OP` };
  const approvedBy = typeof w.approvedBy === 'string' ? w.approvedBy : '';
  if (!approvedBy.includes(ctx.policy.approvedByMarker)) return { ok: false, why: `approvedBy lacks «${ctx.policy.approvedByMarker}»` };
  const at = typeof w.at === 'string' ? w.at : '';
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return { ok: false, why: 'stamp time unreadable' };
  if (!ctx.fails.length) return { ok: false, why: 'no blocking FAIL to cover' };
  for (const f of ctx.fails) {
    if (f.unknown || f.count === null) return { ok: false, why: 'a FAIL with an unknown finding count' };
    // #48239 r5: an unclassified FAIL (no must texts) cannot be matched must by must — never waived (a new head or a CROWN row)
    if (!f.musts || !f.musts.length) return { ok: false, why: `an unclassified FAIL on ${f.head.slice(0, 12)} (no must texts) — not waivable` };
    const t = Date.parse(f.at);
    if (!Number.isFinite(t) || t >= atMs) return { ok: false, why: `a FAIL on ${f.head.slice(0, 12)} at ${f.at || '?'} is not before the stamp` };
  }
  // every distinct open must across the FAILs needs its own disposition (#48239 r1: the max of the counts let two different musts on two
  // FAILs pass with one) — the same text on two FAILs (a re-saved / scoped copy) is one must · an unclassified FAIL adds its whole count.
  const texts = new Set<string>(); let untexted = 0;
  for (const f of ctx.fails) {
    if (f.musts && f.musts.length) for (const t of f.musts) texts.add(t.replace(/\s+/g, ' ').trim());
    else untexted += f.count ?? 0;
  }
  const n = texts.size + untexted;
  const ds = Array.isArray(w.dispositions) ? w.dispositions : [];
  if (ds.length !== n) return { ok: false, why: `dispositions ${ds.length} ≠ open musts ${n}` };
  const rows: OpCoreDispositionRow[] = [];
  for (const d of ds) {
    if (!isObj(d) || typeof d.finding !== 'number' || typeof d.disposition !== 'string' || typeof d.evidence !== 'string') return { ok: false, why: 'malformed disposition' };
    if (!(OP_CORE_DISPOSITIONS as readonly string[]).includes(d.disposition)) return { ok: false, why: `disposition ${d.disposition} not in ${OP_CORE_DISPOSITIONS.join('|')}` };
    const gap = evidenceGap(d.disposition as OpCoreDisposition, d.evidence, stamp.headCommit);
    if (gap) return { ok: false, why: `finding ${d.finding}: ${gap}` };
    rows.push({ finding: d.finding, disposition: d.disposition as OpCoreDisposition, evidence: d.evidence.trim().slice(0, 300),
      ...(typeof d.must === 'string' && d.must.trim() ? { must: d.must.replace(/\s+/g, ' ').trim() } : {}) });
  }
  // #48239 r2·r4: each classified must is named by its own disposition (`must` = its text, or a ≥ 16-char head of it) and every distinct
  // classified must is named — also beside an unclassified FAIL (its musts have no text: exactly its count of dispositions name none).
  if (texts.size) {
    const covered = new Set<string>(); let unnamed = 0;
    for (const row of rows) {
      const m = row.must;
      if (!m) { unnamed += 1; continue; }
      const hit = [...texts].find(t => t === m || (m.length >= 16 && t.startsWith(m)));
      if (!hit) return { ok: false, why: `finding ${row.finding}: disposition names no open must («${m.slice(0, 40)}»)` };
      covered.add(hit);
    }
    if (covered.size !== texts.size) return { ok: false, why: `musts disposed ${covered.size} of ${texts.size} (a classified must is not named)` };
    if (unnamed !== untexted) return { ok: false, why: `dispositions without a must ${unnamed} ≠ unclassified musts ${untexted}` };
  }
  // CEO 12-19 15:5x: a FAIL counting security-4 findings is waivable only as a post-land security FU (12-07 rule: security review =
  // post-land · score ≥ threshold = security FU) — at least one must so disposed, its FU cell named.
  const security = ctx.fails.some(f => f.security !== 0);
  if (security && !rows.some(r => r.disposition === 'security-post-fu')) return { ok: false, why: 'security-4 findings on a FAIL need a security-post-fu disposition with its FU cell' };
  const findings = rows.map(r => r.finding).sort((a, b) => a - b);
  if (findings.some((x, i) => x !== i + 1)) return { ok: false, why: `findings must be 1..${n}` };
  const fuCells = [...new Set(rows.filter(r => OP_FU_DISPOSITIONS.includes(r.disposition)).map(r => r.evidence.match(CELL)![0]))];
  return { ok: true, row: { pr: ctx.pr, head: ctx.head, stampHead: stamp.headCommit, by: 'OP', approvedBy, at, reason: String(w.reason ?? '').slice(0, 300), dispositions: rows, security, fuCells } };
}

/** «carried-over×1, op-decision-split×1» */
export function dispositionSummary(rows: readonly OpCoreDispositionRow[]): string {
  const c = new Map<string, number>();
  for (const r of rows) c.set(r.disposition, (c.get(r.disposition) ?? 0) + 1);
  return [...c].map(([k, v]) => `${k}×${v}`).join(', ');
}

/** Append one audit row per admitted head (deduped on pr ⊕ head ⊕ stamp time). */
export function recordOpCoreWaiverAudit(stateRoot: string, policy: OpCoreScopePolicy, row: OpCoreWaiverRow, now = new Date()): boolean {
  const p = join(stateRoot, policy.auditLedger);
  const key = `${row.pr}:${row.head}:${row.at}`;
  try { if (readFileSync(p, 'utf8').split('\n').some(l => l.includes(`"key":"${key}"`))) return false; } catch { /* no ledger yet */ }
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, `${JSON.stringify({ key, admittedAt: now.toISOString(), ...row, audit: 'pending', bundle: 'COS-daily' })}\n`);
  return true;
}

/** The daily post-audit list (COS bundle): rows admitted in [now − hours, now]. */
export function opCoreWaiverAuditList(stateRoot: string, policy: OpCoreScopePolicy, now = new Date(), hours = 24): Array<OpCoreWaiverRow & { admittedAt: string }> {
  let text = '';
  try { text = readFileSync(join(stateRoot, policy.auditLedger), 'utf8'); } catch { return []; }
  const from = now.getTime() - hours * 3_600_000;
  const out: Array<OpCoreWaiverRow & { admittedAt: string }> = [];
  for (const l of text.split('\n')) {
    try {
      const j = JSON.parse(l) as OpCoreWaiverRow & { admittedAt: string };
      const t = Date.parse(j.admittedAt);
      if (Number.isFinite(t) && t >= from && t <= now.getTime()) out.push(j);
    } catch { /* torn line */ }
  }
  // security waivers first (CEO 12-19 15:5x), then oldest first
  return out.sort((a, b) => Number(b.security === true) - Number(a.security === true) || Date.parse(a.admittedAt) - Date.parse(b.admittedAt));
}

/** The post-land cover of one admitted OP waiver: its audit row ⊕ (security waiver) one post-land security FU row (12-07 rule · the
 *  security windows score and cell it like any other FU · scored at the policy threshold so it is never dropped as «below»). */
export function recordOpCoreWaiver(stateRoot: string, policy: OpCoreScopePolicy, row: OpCoreWaiverRow, now = new Date(),
  fu = loadSecurityFuPolicy()): { audit: boolean; securityFu: boolean } {
  const audit = recordOpCoreWaiverAudit(stateRoot, policy, row, now);
  if (!row.security) return { audit, securityFu: false };
  appendSecurityFu(stateRoot, { at: now.toISOString(), pr: row.pr, head: row.head, score: fu.threshold, owner: fu.fuOwner, cc: 'OP', state: 'open', source: 'review',
    findingsRef: `${opCoreWaiverFile(row.pr, row.stampHead ?? row.head)} · ${row.fuCells.join(',') || 'FU?'}` }, fu.ledger);
  return { audit, securityFu: true };
}

/** OP-WAIVER-CORE-SCOPE: the core-scope stamp's own file — never the land train's gate stamp name (opwaiver-<PR>-<head12>.json), which
 *  the train overwrites with its plain stamp on every landing attempt (#48239 r2) · still `opwaiver-` prefixed so every review-results
 *  scanner skips it as a waiver file (kit/review-loop/land-gate-waiver.ts isLandGateWaiver). */
export function opCoreWaiverFile(pr: number | string, head: string): string {
  return `opwaiver-core-${pr}-${head.slice(0, 12).toLowerCase()}.json`;
}

export function readOpCoreWaiver(configRoot: string, pr: number, head: string): unknown {
  try {
    return JSON.parse(readFileSync(join(configRoot, 'review-results', opCoreWaiverFile(pr, head)), 'utf8'));
  } catch { return null; }
}

/** Select by signature time before judging dispositions. Never fall back past a newer matching refusal. */
export function selectOpCoreStamp(stamps: readonly unknown[], carries: (head: string) => boolean): unknown {
  const time = (s: unknown) => {
    const at = isObj(s) && isObj(s.waiver) ? s.waiver.at : undefined;
    const t = typeof at === 'string' ? Date.parse(at) : NaN;
    return Number.isFinite(t) ? t : Infinity; // unreadable time on a matching stamp fails closed
  };
  const ordered = [...stamps].sort((a, b) => time(b) - time(a));
  return ordered.find(s => isObj(s) && typeof s.headCommit === 'string' && /^[0-9a-f]{40}$/.test(s.headCommit)
    && carries(s.headCommit)) ?? ordered[0]; // retain a mismatch for the refusal
}

/** One line per waiver of the daily COS bundle (security first). */
export function opCoreWaiverAuditLines(rows: ReadonlyArray<OpCoreWaiverRow & { admittedAt: string }>): string[] {
  return rows.map(r => `${r.security ? '[보안] ' : ''}#${r.pr} @${r.head.slice(0, 12)} · ${r.by} · ${r.dispositions.map(d => `${d.finding}:${d.disposition}(${d.evidence.slice(0, 60)})`).join(' · ')}${r.fuCells.length ? ` · FU ${r.fuCells.join(',')}` : ''}`);
}

/** The daily post-audit hand-off to COS: once per KST day, the last 24 h of OP core-scope waivers as ONE digest mail (none → no mail) ·
 *  the day marker `<auditLedger>.digest.json` is the trigger's goal. Returns what it did. */
export function postOpCoreWaiverAuditDigest(stateRoot: string, policy: OpCoreScopePolicy, post: (body: string) => void, now = new Date()):
  { posted: boolean; rows: number; day: string; skipped?: 'already-today' } {
  const day = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const marker = join(stateRoot, `${policy.auditLedger}.digest.json`);
  try { if ((JSON.parse(readFileSync(marker, 'utf8')) as { day?: string }).day === day) return { posted: false, rows: 0, day, skipped: 'already-today' }; } catch { /* first run */ }
  const rows = opCoreWaiverAuditList(stateRoot, policy, now, 24);
  if (rows.length) {
    const sec = rows.filter(r => r.security).length;
    post([`[OP 직권 웨이버 사후 감사 · ${day} · ${rows.length}건 (보안 ${sec})] — 처분이 틀리면 FU 칸(되돌림 아님)`, ...opCoreWaiverAuditLines(rows)].join('\n').slice(0, 3800));
  }
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, `${JSON.stringify({ day, at: now.toISOString(), rows: rows.length })}\n`);
  return { posted: rows.length > 0, rows: rows.length, day };
}
