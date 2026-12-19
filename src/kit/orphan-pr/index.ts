// kit/orphan-pr — ORPHAN-FAIL-PR-ADOPTION (0.4.20 P0 · OP 12-18 22:5x · 대표 23:0x «지금 바로 구현»). Policy = graphs/policies/orphan-fail-pr.yaml.
//
// S: 12-18 37 open PRs had a GREEN receipt and a review FAIL on their head, no commit after the FAIL — 2/3 with no authoring body left.
//    Their LAND-REPAIR cells had no writer, and the conductor row of each (29 «done» with no effect · 8 «carded» FLEET-NO-PUSH-FOREIGN-PR
//    «the owner's lane») kept the cell out of supply for good.
// C: «the author keeps it» was read from an ADDRESS (branch · title · hq-lane receipt), never from a body that still acts.
// Q: when does a FAILed PR stop being its author's, and how does it reach supply?
// A: decideOrphan (pure) — the newest review of the CURRENT head is a FAIL older than answer_grace_min ⊕ no fresh writer on its repair
//    cell ⊕ no live conductor goal ⊕ its author (policy `authors`) has no acting body → `adopt`: one DSP supply row (the adoption
//    ledger · receiver resolved by kit/owner-body: adopt_to → deputy / up → the stand-in row) ⊕ the head marked adopted. The PR, its
//    branch and the conductor's row are left as they are (r5 · OP: removing / archiving the conductor row and the push right =
//    EDGE cell ORPHAN-ADOPT-ARCHIVE-ATOMIC). Older than close_after_days (or past max_adoptions) → one `close-candidate` row.
// 세 얼굴: 관측 = the adoption ledger rows {kind · pr · head · why · resolved_body} ⊕ the DSP tick line / 판단 근거 = the review ledger ⊕
//   the conductor row ⊕ the cell writer ⊕ owner-body / 수복과 인계 = adopt → a DSP supply row naming its receiver ·
//   no acting receiver → the «대행 요청» row ⊕ OP card · old → close-candidate row for OP.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { bodyVerdictOf, resolveOwnerBody, type OwnerBodyFacts, type OwnerBodyPolicy, type ResolvedOwnerBody } from '../owner-body/index.js';

export const ORPHAN_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/policies/orphan-fail-pr.yaml');

export interface OrphanPolicy {
  readonly answerGraceMin: number; readonly closeAfterDays: number; readonly perTickMax: number; readonly maxAdoptions: number;
  readonly adoptTo: string; readonly cellPrefix: string; readonly ledger: string; readonly adopted: string; readonly writerFreshMin: number;
  /** branch → the author's address (`$1` = the branch regex's first group) — its body is read by the caller's `authorActs` */
  readonly authors: ReadonlyArray<{ readonly branch: RegExp; readonly address: string }>;
}
const bad = (m: string): never => { throw new Error(`orphan-fail-pr.yaml: ${m}`); };
const int = (v: unknown, k: string, min = 0): number => (typeof v === 'number' && Number.isInteger(v) && v >= min ? v : bad(`${k} must be an integer ≥ ${min}`));
const str = (v: unknown, k: string): string => (typeof v === 'string' && v.trim() ? v.trim() : bad(`${k} must be a non-empty string`));
const rel = (v: unknown, k: string, ext: string): string => { const s = str(v, k); return s.startsWith('/') || s.split('/').includes('..') || !s.endsWith(ext) ? bad(`${k} must be a ${ext} path under the state root`) : s; };

export function parseOrphanPolicy(raw: unknown): OrphanPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return bad('not a mapping');
  const y = raw as Record<string, unknown>;
  const loops = y.authors ?? [];
  if (!Array.isArray(loops)) bad('authors must be a list');
  const prefix = str(y.cell_prefix, 'cell_prefix');
  if (!/^[A-Z][A-Z0-9-]*-$/u.test(prefix)) bad('cell_prefix must be UPPER-KEBAB ending in «-»');
  return {
    answerGraceMin: int(y.answer_grace_min, 'answer_grace_min'), closeAfterDays: int(y.close_after_days, 'close_after_days', 1),
    perTickMax: int(y.per_tick_max, 'per_tick_max'), maxAdoptions: int(y.max_adoptions, 'max_adoptions'),
    adoptTo: str(y.adopt_to, 'adopt_to').toUpperCase(), cellPrefix: prefix, ledger: rel(y.ledger, 'ledger', '.jsonl'), adopted: rel(y.adopted, 'adopted', '.json'),
    writerFreshMin: int(y.writer_fresh_min, 'writer_fresh_min'),
    authors: (loops as unknown[]).map((x, i) => {
      const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
      let re: RegExp; try { re = new RegExp(str(o.branch, `authors[${i}].branch`)); } catch (e) { return bad(`authors[${i}].branch: ${e instanceof Error ? e.message : String(e)}`); }
      return { branch: re, address: str(o.address, `authors[${i}].address`).toUpperCase() };
    }),
  };
}

/** The policy with the ledger's operating values on top (`eln ops-value` · graphs/policies/ops-values.yaml) — never throws on the overlay. */
export function loadOrphanPolicy(path = ORPHAN_POLICY_FILE, stateRoot?: string): OrphanPolicy {
  let doc: unknown = parse(readFileSync(path, 'utf8'));
  if (path === ORPHAN_POLICY_FILE) {
    try { doc = (require('../ops-values/reader.js') as typeof import('../ops-values/reader.js')).withOpsValues('orphan-fail-pr.yaml', doc, stateRoot ? { stateRoot } : {}); } catch { /* the YAML as written */ }
  }
  return parseOrphanPolicy(doc);
}

// ── facts ⊕ decision (pure) ────────────────────────────────────────────────────────────────────────────────────────────

export interface OrphanPrFacts {
  readonly pr: number; readonly head: string; readonly branch: string; readonly title: string;
  readonly createdAt: string | null; readonly draft: boolean;
  /** the newest completed review of the CURRENT head, when its verdict is a FAIL · null = not failed on this head */
  readonly fail: { readonly at: string; readonly verdict: string } | null;
  /** the repair cell's writer (seat ⊕ when) · null = none · 'unknown' = a board could not be read (never read as «none») */
  readonly writer: { readonly seat: string; readonly at: string } | null | 'unknown';
  /** the conductor row of the repair cell · null = none */
  readonly goal: { readonly status: string } | null;
  /** this head is already adopted (the adopted map) */
  readonly adoptedHead: boolean;
  /** heads of this PR adopted before (all of them) */
  readonly adoptions: number;
}
/** no-receiver = the author ended but no body on adopt_to's chain acts → a «대행 요청» row, NOT adopted (re-judged every tick, adopted
 *  once a receiver acts) · unmeasured = a fact could not be read (held — never adopted on an unknown) */
export type OrphanKind = 'not-failed' | 'author-may-answer' | 'author-alive' | 'adopted' | 'adopt' | 'no-receiver' | 'close-candidate' | 'unmeasured';
export interface OrphanDecision { readonly kind: OrphanKind; readonly pr: number; readonly head: string; readonly why: string; readonly cell: string;
  /** adopt: the body that receives the repair (kit/owner-body) */
  readonly resolved?: ResolvedOwnerBody }

/** Statuses of a conductor row that still carry the work (never archived — the goal is on its way). */
const LIVE_GOAL = new Set(['routed', 'written', 'verified', 'placed', 'autopsy', 'ship']);
const MIN = 60_000; // not-policy: one minute in ms

/** Does the author address have a body that acts right now? (live: a loop → kit/owner-body bodyVerdictOf · a seat → a live pane / tab ·
 *  scenes inject) */
export type AuthorActs = (address: string) => { readonly acting: boolean; readonly why: string };

/** The author address of a branch (first `authors` match · `$1` filled) · null = no author body to read (a sub-agent · a capsule). */
export function authorOf(branch: string, p: Pick<OrphanPolicy, 'authors'>): string | null {
  for (const a of p.authors) { const m = a.branch.exec(branch); if (m) return a.address.replace('$1', (m[1] ?? '').toUpperCase()); }
  return null;
}

export function decideOrphan(f: OrphanPrFacts, p: OrphanPolicy, body: OwnerBodyFacts, bp: Pick<OwnerBodyPolicy, 'seatsWithoutBody' | 'proxy'>, now: Date, authorActs: AuthorActs): OrphanDecision {
  const cell = `${p.cellPrefix}${f.pr}`;
  const d = (kind: OrphanKind, why: string, extra: Partial<OrphanDecision> = {}): OrphanDecision => ({ kind, pr: f.pr, head: f.head, cell, why, ...extra });
  if (!f.fail) return d('not-failed', 'the current head has no review FAIL');
  if (f.draft) return d('author-may-answer', 'draft — its author is still shaping it');
  if (f.adoptedHead) return d('adopted', `head ${f.head.slice(0, 12)} already adopted`);
  const failMs = Date.parse(f.fail.at);
  const ageMin = Number.isFinite(failMs) ? (now.getTime() - failMs) / MIN : Number.NaN;
  if (!Number.isFinite(ageMin) || ageMin < p.answerGraceMin) return d('author-may-answer', Number.isFinite(ageMin) ? `FAIL ${Math.round(ageMin)}m ago (< ${p.answerGraceMin}m) — the author may still push` : 'FAIL time unknown — the author keeps it');
  if (f.writer === 'unknown') return d('unmeasured', `a release board could not be read — the writer of ${cell} is not confirmed absent (held)`);
  const wMs = f.writer ? Date.parse(f.writer.at) : Number.NaN;
  if (f.writer && Number.isFinite(wMs) && now.getTime() - wMs < p.writerFreshMin * MIN) return d('author-alive', `${f.writer.seat} writes ${cell} (${Math.round((now.getTime() - wMs) / MIN)}m ago)`);
  if (f.goal && LIVE_GOAL.has(f.goal.status)) return d('author-alive', `conductor goal ${cell} is ${f.goal.status} — a repair is on its way`);
  const author = authorOf(f.branch, p);
  if (author) {
    const v = authorActs(author);
    if (v.acting) return d('author-alive', `author ${author}: ${v.why}`);
  }
  const ended = `작성 몸 끝남 — FAIL ${Math.round(ageMin)}m · 뒤 커밋 0${f.writer ? ` · writer ${f.writer.seat} stale` : ' · writer 없음'}${f.goal ? ` · conductor ${f.goal.status}` : ''}${author ? ` · ${author} 행동 몸 없음` : ''}`;
  const createdMs = f.createdAt ? Date.parse(f.createdAt) : Number.NaN;
  if (Number.isFinite(createdMs) && now.getTime() - createdMs > p.closeAfterDays * 1440 * MIN) return d('close-candidate', `${ended} · opened ${Math.floor((now.getTime() - createdMs) / (1440 * MIN))}d ago (> ${p.closeAfterDays}d)`);
  if (f.adoptions >= p.maxAdoptions) return d('close-candidate', `${ended} · adopted ${f.adoptions}× already (max ${p.maxAdoptions})`);
  const resolved = resolveOwnerBody(p.adoptTo, body, bp);
  if (resolved.proxy) return d('no-receiver', `${ended} · ${resolved.why}`, { resolved });
  return d('adopt', ended, { resolved });
}

/** One tick's decisions — `adopt` capped at per_tick_max (the rest wait for the next tick, reason named). */
export function planOrphans(prs: readonly OrphanPrFacts[], p: OrphanPolicy, body: OwnerBodyFacts, bp: Pick<OwnerBodyPolicy, 'seatsWithoutBody' | 'proxy'>, now: Date, authorActs: AuthorActs): OrphanDecision[] {
  let adopts = 0;
  return prs.map(f => {
    const x = decideOrphan(f, p, body, bp, now, authorActs);
    if (x.kind !== 'adopt') return x;
    if (adopts >= p.perTickMax) return { ...x, kind: 'author-may-answer' as const, why: `${x.why} · per_tick_max ${p.perTickMax} reached — next tick` };
    adopts++;
    return x;
  });
}

/** The adopted heads map file: { "<pr>": ["<head>", …] }. */
export type AdoptedMap = Record<string, string[]>;
export const isAdopted = (m: AdoptedMap, pr: number, head: string): boolean => (m[String(pr)] ?? []).some(h => head.toLowerCase().startsWith(h.toLowerCase()) || h.toLowerCase().startsWith(head.toLowerCase()));
