/**
 * FLEET-SKIP-CLAIMED-CELLS (0.4.14 P0) — is a board cell «already being built»?  One reader for the fleet conductor's goal
 * selection / placement and a hand's `eln work next` (graphs/policies/cell-busy.yaml).
 *
 * S: 12-13 OP claimed cells (`release checklist claim --by OP`) and fleet capsules built the same cells minutes later —
 *    #45931 vs #45935 · #45940 vs #45937/#45938; the morning audit (SEG1) found 49 cells with 2+ open PRs.
 * C: the conductor read only a hand's `writer` row and an owner pattern; the open-PR reader matched only a `(CELL)` title
 *    suffix — never the `[OP] CELL-ID — …` head form most seats write, never a body `칸:` line or the cell's `pr:N` evidence.
 * A: busy = a live claim (the checklist claim ledger: who · when · until = at + claim_expire_min) · a live writer lease of another
 *    seat (CELL-CLAIM-BLOCKS-FLEET-PICK: every claim writes one) · or an open PR naming the cell.
 *    Pure functions; the callers record the skip row (conductor event `cell-busy-skip` · work-next ledger `skipped.busy`).
 *
 * 세 얼굴: 관측 = the skip rows name the cell and why (claim seat · until · PR numbers) · 판단 근거 = the claim ledger rows ⊕
 * the open-PR snapshot · 수복과 인계 = the claim expires by policy (the cell is offered again) · a merged/closed PR frees it.
 */
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { GoalContract } from '../goal-contract/index.js';
import { builtScenes } from './main-scenes.js';

export interface CellBusyPolicy {
  readonly claimExpireMin: number;
  /** an open PR untouched longer than this no longer holds its cell (a stale PR is taken over) · null = never stale */
  readonly openPrStaleMin: number | null;
  /** cell ids never held back (a repair cell works ON an open PR by definition) */
  readonly exemptCells: RegExp | null;
  readonly ignoreClaimant: RegExp | null;
  readonly evidencePr: boolean;
}

export function parseCellBusyPolicy(doc: unknown): CellBusyPolicy {
  const d = (doc ?? {}) as Record<string, unknown>;
  const min = d.claim_expire_min;
  if (typeof min !== 'number' || !Number.isFinite(min) || min <= 0) throw new Error('cell-busy policy: claim_expire_min must be a positive number');
  const ig = d.ignore_claimant ?? '';
  if (typeof ig !== 'string') throw new Error('cell-busy policy: ignore_claimant must be a string');
  const ev = d.evidence_pr ?? true;
  if (typeof ev !== 'boolean') throw new Error('cell-busy policy: evidence_pr must be boolean');
  const stale = d.open_pr_stale_min ?? null;
  if (stale !== null && (typeof stale !== 'number' || !Number.isFinite(stale) || stale <= 0)) throw new Error('cell-busy policy: open_pr_stale_min must be a positive number or null');
  const ex = d.exempt_cells ?? '';
  if (typeof ex !== 'string') throw new Error('cell-busy policy: exempt_cells must be a string');
  return { claimExpireMin: min, ignoreClaimant: ig.trim() ? new RegExp(ig) : null, evidencePr: ev, openPrStaleMin: stale, exemptCells: ex.trim() ? new RegExp(ex) : null };
}

export function loadCellBusyPolicy(): CellBusyPolicy {
  return parseCellBusyPolicy(parse(readFileSync(new URL('../../../graphs/policies/cell-busy.yaml', import.meta.url), 'utf8')));
}

// ── the claim ledger ────────────────────────────────────────────────────────────────────────────────────────────────
export interface CellClaim { readonly seat: string; readonly at: string; readonly by: string }
export interface ClaimHistoryRow { readonly at: string; readonly by: string; readonly id: string; readonly field: string; readonly to: unknown; readonly force?: boolean }

const seatOf = (owner: string): string => owner.split('/')[0]!.trim().toUpperCase();

/** The claim target of one `claim` row (`to` = owner text · a forced row's `{ owner, force }` before decode) · null = released. */
function claimTarget(row: ClaimHistoryRow): { owner: string; force: boolean } | null {
  if (typeof row.to === 'string') return row.to.trim() && row.to !== '-' ? { owner: row.to.trim(), force: row.force === true } : null;
  if (row.to && typeof row.to === 'object') {
    const t = row.to as { owner?: unknown; force?: unknown };
    return typeof t.owner === 'string' && t.owner.trim() ? { owner: t.owner.trim(), force: t.force === true } : null;
  }
  return null;
}

/**
 * The current claim of each cell from the checklist history (the claim ledger): the last `claim` row, when it is a seat's own
 * claim (`claim --by X` written by X) or a forced assignment (OP names X) — a hand handing a cell back to its coordinator
 * (`to: OP · by: HAND-n`) is a return, not a claim. A later claim to someone else, a release, or a status change ends it.
 */
export function claimsFromHistory(history: readonly ClaimHistoryRow[]): Map<string, CellClaim> {
  const out = new Map<string, CellClaim>();
  for (const row of history) {
    if (row.field === 'status') { out.delete(row.id); continue; }
    if (row.field !== 'claim') continue;
    const t = claimTarget(row);
    if (!t) { out.delete(row.id); continue; }
    const self = seatOf(t.owner) === seatOf(String(row.by ?? ''));
    if (self || t.force) out.set(row.id, { seat: t.owner, at: row.at, by: String(row.by ?? '') });
    else out.delete(row.id);
  }
  return out;
}

/** A claim still holds the cell: younger than claim_expire_min, the claimant still owns the cell (when the owner is known),
 *  and not an ignored claimant. Returns the expiry (ISO) · null = not live. */
export function liveClaimUntil(claim: CellClaim | null | undefined, owner: string | null | undefined, nowMs: number, p: CellBusyPolicy): string | null {
  if (!claim) return null;
  if (p.ignoreClaimant?.test(claim.seat)) return null;
  if (owner !== undefined && (!owner || seatOf(owner) !== seatOf(claim.seat))) return null;
  const at = Date.parse(claim.at);
  if (!Number.isFinite(at)) return null;
  const until = at + p.claimExpireMin * 60_000;
  return nowMs < until ? new Date(until).toISOString() : null;
}

// ── open PRs naming a cell ──────────────────────────────────────────────────────────────────────────────────────────
export interface OpenPrLike {
  readonly number?: number;
  readonly branch?: string | null;
  readonly title?: string | null;
  readonly body?: string | null;
  readonly cell?: string | null;
  readonly state?: string | null;
  readonly updatedAt?: string | null;
}

const ID = '[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+';
const ID_RE = new RegExp(`^${ID}$`);
const PAREN_RE = new RegExp(`\\((${ID})\\)`, 'g');
// title head: `[OP] [P0] CELL-A · CELL-B — …` / `칸: CELL — …` / `「…」 CELL: …`
const HEAD_PREFIX_RE = /^\s*(?:(?:\[[^\]]*\]|「[^」]*」|【[^】]*】)\s*)*(?:칸\s*[:：]\s*)?/u;
const HEAD_ID_RE = new RegExp(`^(${ID})(?=$|[\\s—–:：·,+/&()])`);
const HEAD_SEP_RE = /^\s*(?:[·,+/&]|and)\s*/u;
const BODY_LINE_RE = /^\s*(?:[-*>]\s*)?(?:\*\*)?칸(?:\*\*)?\s*[:：]\s*(.+)$/u;

/** Cell ids in a PR title's head: after `[seat]` / 「…」 tags (and a `칸:` label), the leading ids joined by `·` `,` `+` `/`. */
export function titleHeadCells(title: string): string[] {
  let rest = title.replace(HEAD_PREFIX_RE, '');
  const out: string[] = [];
  for (;;) {
    const m = HEAD_ID_RE.exec(rest);
    if (!m) break;
    out.push(m[1]!);
    rest = rest.slice(m[0].length);
    const sep = HEAD_SEP_RE.exec(rest);
    if (!sep) break;
    rest = rest.slice(sep[0].length).replace(/^`/, '');
  }
  return out;
}

/** Every cell id a PR names, in the board's upper-case id form: its `cell` field · id-shaped tokens of its branch · the title
 *  head form · `(CELL)` anywhere in the title · body `칸:` lines. CELL-PR-LINK-READ-BY-ASSIGN-REST-SHARED-LOOKUP — the one
 *  shared lookup behind work next · work who · assignment, so a PR that names its cell only in the branch (or only in the body)
 *  is still that cell's PR on every door. Over-collected inert tokens are harmless: the map is keyed by real board cell ids. */
export function prCellIds(pr: OpenPrLike): Set<string> {
  const ids = new Set<string>();
  const add = (id: string): void => { const up = id.toUpperCase(); if (ID_RE.test(up)) ids.add(up); };
  if (pr.cell?.trim()) add(pr.cell.trim());
  // branch tokens: split on `/` `_` `.` and spaces — never on `-` (ids keep their hyphens); a capsule UUID segment starts
  // with a digit so it never passes ID_RE, and inert id-shaped tokens (a seat prefix) key nothing on a board.
  for (const tok of (pr.branch ?? '').split(/[\/\s_.]+/u)) add(tok);
  const title = pr.title ?? '';
  for (const id of titleHeadCells(title)) add(id);
  for (const m of title.matchAll(PAREN_RE)) add(m[1]!);
  for (const line of (pr.body ?? '').split(/\r?\n/u)) {
    const m = BODY_LINE_RE.exec(line);
    if (!m) continue;
    const head = m[1]!.split(/[(（—–]/u)[0]!.replace(/[`*]/g, ' ');
    for (const tok of head.split(/[\s·,+/&]+/u)) add(tok);
  }
  return ids;
}

const isOpen = (pr: OpenPrLike): boolean => pr.state !== 'CLOSED' && pr.state !== 'MERGED';

/** An open PR that still holds its cells: open, and touched within open_pr_stale_min (no `updatedAt` = fresh). */
export function holdingPr(pr: OpenPrLike, nowMs: number, p: Pick<CellBusyPolicy, 'openPrStaleMin'> | null): boolean {
  if (!isOpen(pr)) return false;
  if (!p?.openPrStaleMin || !pr.updatedAt) return true;
  const at = Date.parse(pr.updatedAt);
  return !Number.isFinite(at) || nowMs - at < p.openPrStaleMin * 60_000;
}

/** cell id → the open PRs naming it (closed / merged rows skipped · with `nowMs` ⊕ policy, stale PRs skipped). */
export function openPrCellMap(prs: readonly OpenPrLike[], nowMs?: number, p?: Pick<CellBusyPolicy, 'openPrStaleMin'>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const pr of prs) {
    if (!(nowMs !== undefined && p ? holdingPr(pr, nowMs, p) : isOpen(pr))) continue;
    for (const id of prCellIds(pr)) {
      const list = out.get(id) ?? [];
      if (typeof pr.number === 'number' && !list.includes(pr.number)) list.push(pr.number);
      out.set(id, list);
    }
  }
  return out;
}

/** PR numbers a cell's evidence cites as ITS PR: `pr:N` / `pr: #N` anywhere · a line starting `#N`. */
export function evidencePrNumbers(evidence: string | null | undefined): number[] {
  const out = new Set<number>();
  for (const m of (evidence ?? '').matchAll(/\bpr\s*:\s*#?(\d+)/giu)) out.add(Number(m[1]));
  for (const m of (evidence ?? '').matchAll(/(?:^|\n)\s*#(\d+)\b/gu)) out.add(Number(m[1]));
  return [...out];
}

// ── the verdict ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface CellBusyFacts {
  readonly nowMs: number;
  /** cell id → its current claim (claimsFromHistory) */
  readonly claims?: ReadonlyMap<string, CellClaim>;
  /** cell id → open PRs naming it (openPrCellMap) */
  readonly openByCell?: ReadonlyMap<string, readonly number[]>;
  /** every open PR number (for the evidence `pr:N` rule) */
  readonly openNumbers?: ReadonlySet<number>;
  /** CELL-CLAIM-BLOCKS-FLEET-PICK C2: board·cell (leaseKey) → its live writer lease (the claim's lease row · a hand's pull) —
   *  liveLeasesByCell · a lease of the same cell id on another board never applies (#46614 r1 core 2) */
  readonly leases?: ReadonlyMap<string, CellLease>;
  /** the green proof scenes main has (mainSceneIds) · absent = not read, nothing is held for it */
  readonly mainScenes?: ReadonlyMap<string, string>;
  /** is this pull request on main · absent = not known, so no pull request counts as landed */
  readonly merged?: (pr: number) => boolean;
}
/** A live writer lease on a cell: who · since when (its last receipt or its start). */
export interface CellLease { readonly seat: string; readonly at: string }

/** The lease rows of the writer-lease ledger (src/nexus/cell-writer-lease.ts CellWriterLease, structural). */
export interface LeaseRowLike { readonly version: string; readonly cell: string; readonly seat: string; readonly startedAt: string; readonly endedAt: string | null; readonly lastReceiptAt: string | null }

/** The key of a board's cell in the lease facts (the lease ledger keys its rows by board ⊕ cell the same way). */
export const leaseKey = (version: string, cell: string): string => `${version}\u0000${cell}`;

/** CELL-CLAIM-BLOCKS-FLEET-PICK C2 — board·cell (leaseKey) → its live lease: the latest row per board·cell, not ended, its last receipt
 *  (or start) inside `silenceMin` (the ledger's own window · E1: an expired lease no longer holds the cell). `gone` = a holder the
 *  caller knows is gone (a dead fleet-batch pid). Boards are never merged: the same cell id on two boards keeps two leases. */
export function liveLeasesByCell(rows: readonly LeaseRowLike[], nowMs: number, silenceMin: number, gone?: (seat: string) => boolean): Map<string, CellLease> {
  const latest = new Map<string, LeaseRowLike>();
  for (const r of rows) if (r && typeof r.cell === 'string' && typeof r.version === 'string') latest.set(leaseKey(r.version, r.cell), r);
  const out = new Map<string, CellLease>();
  for (const [key, r] of latest) {
    if (r.endedAt) continue;
    const at = r.lastReceiptAt ?? r.startedAt;
    const t = Date.parse(at);
    if (!Number.isFinite(t) || nowMs - t > silenceMin * 60_000) continue;
    if (gone?.(r.seat)) continue;
    out.set(key, { seat: r.seat, at });
  }
  return out;
}
export interface BusyCell { readonly id: string; readonly owner?: string | null; readonly evidence?: string | null; readonly claim?: CellClaim | null;
  /** the board the cell is on — the lease check reads this board's lease only · absent = no lease check */
  readonly version?: string;
  readonly contract?: GoalContract | null }

/** Why a cell is busy (a live claim · an open PR), or null = free to place. `exceptSeat` = the caller's own claim / nothing to skip. */
export function cellBusyWhy(cell: BusyCell, facts: CellBusyFacts, p: CellBusyPolicy, exceptSeat?: string): string | null {
  if (p.exemptCells?.test(cell.id)) return null;
  const claim = cell.claim ?? facts.claims?.get(cell.id) ?? null;
  const mine = (seat: string): boolean => !!exceptSeat && seatOf(seat) === seatOf(exceptSeat);
  const until = claim && !mine(claim.seat) ? liveClaimUntil(claim, cell.owner, facts.nowMs, p) : null;
  if (claim && until) return `claimed by ${claim.seat} at ${claim.at} (until ${until})`;
  // C2: a live lease of another seat (the claim's lease row · a hand pulling the cell) holds it as a claim does
  const lease = cell.version ? facts.leases?.get(leaseKey(cell.version, cell.id)) : undefined;
  if (lease && !mine(lease.seat) && !p.ignoreClaimant?.test(lease.seat)) return `leased by ${lease.seat} since ${lease.at}`;
  const prs = new Set(facts.openByCell?.get(cell.id) ?? []);
  if (p.evidencePr && facts.openNumbers) for (const n of evidencePrNumbers(cell.evidence)) if (facts.openNumbers.has(n)) prs.add(n);
  if (prs.size) return `open PR ${[...prs].sort((a, b) => a - b).map(n => `#${n}`).join(' ')}`;
  const built = facts.mainScenes ? builtScenes(cell.contract, facts.mainScenes, evidencePrNumbers(cell.evidence).some(n => facts.merged?.(n))) : null;
  if (built) return `already on main, check it: run ${built.slice(0, 3).join(' ')} and close the cell with its result`;
  return null;
}

// ── the fleet conductor's own ledger (a hand's `work next` reads it) ─────────────────────────────────────────────────
/** Goal statuses of a conductor goal still being built (queued for a batch · placed · autopsied for a retry · shipping). */
export const CONDUCTOR_IN_FLIGHT = ['routed', 'written', 'verified', 'placed', 'autopsy', 'ship'] as const;

/** In-flight goal rows of this board (the shared base of both conductor views) — a harness ask (no cell) is skipped. */
function* inFlightGoalRows(ledger: unknown, version: string): Generator<{ key: string; g: { id?: string; version?: string; status?: string; host?: string; batch?: string; askRunId?: string; pr?: number | null } }> {
  const goals = (ledger as { goals?: Record<string, { id?: string; version?: string; status?: string; host?: string; batch?: string; askRunId?: string; pr?: number | null }> } | null)?.goals;
  if (!goals || typeof goals !== 'object') return;
  for (const [id, g] of Object.entries(goals)) {
    if (!g || g.askRunId || g.version !== version || !(CONDUCTOR_IN_FLIGHT as readonly string[]).includes(String(g.status))) continue;
    yield { key: g.id ?? id, g };
  }
}

/** cell id → why the fleet conductor holds it (its ledger goal row in flight on this board · its `pr` when the goal names one) ·
 *  a harness ask (no cell) is skipped. */
export function conductorGoalsInFlight(ledger: unknown, version: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const { key, g } of inFlightGoalRows(ledger, version))
    out.set(key, `fleet conductor goal ${g.status}${g.host ? ` on ${g.host}` : ''}${g.batch ? ` (${g.batch})` : ''}${typeof g.pr === 'number' ? ` · pr #${g.pr}` : ''}`);
  return out;
}

/** cell id → the fleet conductor's in-flight goal PR numbers for it (the goal row's `pr`) — the fleet goal.pr half of the shared
 *  lookup: work who includes them as the cell's evidence PRs (receipts · land ledger read for them too). */
export function conductorGoalPrsInFlight(ledger: unknown, version: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const { key, g } of inFlightGoalRows(ledger, version)) {
    if (typeof g.pr !== 'number') continue;
    const list = out.get(key) ?? [];
    if (!list.includes(g.pr)) list.push(g.pr);
    out.set(key, list);
  }
  return out;
}
