/**
 * LAND-AUTOFIX-ON-MERGE-CONFLICT (0.4.5 P0 · 대표 12-05 08:09 «랜딩 20, 초록 10 목표로 계속 달릴 수 있도록»).
 * S: 8 open PRs read «wait no-receipt» all night. Each had a same-head PREGATE-RED receipt stopped at merge-main; the finisher's
 *    smart-merge refresh and the repair lane had already merged origin/main (generated / ledger files settle by the repair lane's
 *    policy) and left the PR's OWN code hunks — the repair lane wrote «rework» and the land graph skipped the head with no ledger
 *    row, no refusal class and no card. Status kept the old no-receipt row; no hand ever saw a cell; a 3-week-old PR was never
 *    proposed for closing (smart-merge pushes keep the head young, so pr-aging's head age never got there).
 * A: {@link routeConflict} — a rework / unrepairable head becomes `merge-conflict`: a LAND-REPAIR-<PR> cell with the conflict file
 *    list (the repair-cell pass) · or, for a PR at least `pr_age_days` old with at least `conflict_files_min` conflicting files,
 *    one close-proposal card (the pr-aging close path · the land graph never closes). Values: graphs/policies/land-conflict-route.yaml.
 * 세 얼굴: 관측 = the land ledger decision row (status) ⊕ an `aging` row stage close-proposal / 판단 근거 = the repair lane row's
 *          conflict file list ⊕ the PR's createdAt / 수복과 인계 = the LAND-REPAIR cell (a hand) · the close card (author ⊕ landing owner).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface ConflictRoutePolicy { closeProposal: { prAgeDays: number; conflictFilesMin: number }; orphanAuthor?: { inactiveHours: number } }
export interface AuthorActivity { lastPushAt: string; lease: 'active' | 'absent' }

export const conflictRoutePolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'land-conflict-route.yaml');

/** Parse + validate (pure). A missing or malformed value throws — a broken policy is loud, never defaulted. */
export function parseConflictRoutePolicy(text: string): ConflictRoutePolicy {
  const y = parse(text) as { orphan_author?: { inactive_hours?: unknown }; close_proposal?: { pr_age_days?: unknown; conflict_files_min?: unknown } } | null;
  const c = y?.close_proposal;
  const pos = (v: unknown, k: string): number => {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`land-conflict-route policy: ${k} must be a positive integer`);
    return v;
  };
  if (!c || typeof c !== 'object') throw new Error('land-conflict-route policy: close_proposal must be a mapping');
  return { closeProposal: { prAgeDays: pos(c.pr_age_days, 'close_proposal.pr_age_days'), conflictFilesMin: pos(c.conflict_files_min, 'close_proposal.conflict_files_min') },
    ...(y?.orphan_author === undefined ? {} : { orphanAuthor: { inactiveHours: pos(y.orphan_author?.inactive_hours, 'orphan_author.inactive_hours') } }) };
}

/** The live policy · null = missing / malformed (then no close proposals: every rework head gets the repair cell). */
export function loadConflictRoutePolicy(path = conflictRoutePolicyPath()): ConflictRoutePolicy | null {
  try { return existsSync(path) ? parseConflictRoutePolicy(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

/**
 * The conflicting files a repair lane row names: «own-file hunks left: a, b» (needs-llm) · or the structured conflict card
 * («needs-finisher: … — N file(s) …:» then one «  <path> · …» line per file). Unreadable → [] (never guessed).
 */
export function conflictFilesOf(why: string): string[] {
  const own = /own-file hunks left: ([^\n]+)/u.exec(why);
  if (own) return [...new Set(own[1]!.split(' · ')[0]!.split(',').map(s => s.trim()).filter(Boolean))];
  if (!/needs-finisher: .* — \d+ file\(s\)/u.test(why)) return [];
  return [...new Set(why.split('\n').flatMap(l => { const m = /^ {2}(\S+) · /u.exec(l); return m ? [m[1]!] : []; }))];
}

export type ConflictRoute =
  | { kind: 'rebuild-goal'; files: string[]; why: string }
  | { kind: 'repair-cell'; files: string[]; why: string }
  | { kind: 'close-proposal'; files: string[]; ageDays: number; why: string };

const DAY_MS = 86_400_000;

/** Where a head the repair lane left with real code conflicts goes (pure). Orphaned rework takes precedence over the age-based close proposal. */
export function routeConflict(o: { files: readonly string[]; createdAt?: string; nowMs: number; orphan?: AuthorActivity }, p: ConflictRoutePolicy | null): ConflictRoute {
  const files = [...o.files];
  const created = o.createdAt ? Date.parse(o.createdAt) : Number.NaN;
  const ageDays = Number.isFinite(created) ? Math.floor((o.nowMs - created) / DAY_MS) : null;
  const list = files.length ? files.join(', ') : 'unknown';
  if (p?.orphanAuthor && o.orphan?.lease === 'absent') {
    const hours = Math.floor((o.nowMs - Date.parse(o.orphan.lastPushAt)) / 3_600_000);
    if (hours >= p.orphanAuthor.inactiveHours) {
      return { kind: 'rebuild-goal', files, why: `No active writer lease and no PR activity for ${hours}h. Rebuild on main and preserve both changes: ${list}` };
    }
  }
  if (p && ageDays !== null && ageDays >= p.closeProposal.prAgeDays && files.length >= p.closeProposal.conflictFilesMin) {
    return { kind: 'close-proposal', files, ageDays, why: `PR ${ageDays}d old ≥ ${p.closeProposal.prAgeDays}d · ${files.length} conflicting file(s) ≥ ${p.closeProposal.conflictFilesMin} after the main merge: ${list}` };
  }
  return { kind: 'repair-cell', files, why: `${files.length} conflicting file(s) after the main merge: ${list}` };
}

/** Shared decision text lets the repair-cell pass distinguish a rebuild from a close proposal. */
export const REBUILD_ACTION = 'Rebuild the orphaned change on main through the LAND-REPAIR cell';
export const CLOSE_PROPOSAL_ACTION = 'close proposal (old PR · code conflicts)';

/** The close-proposal card (same shape as the pr-aging close card · the code never closes). */
export function conflictCloseCard(pr: { number: number; title: string; head: string }, r: Extract<ConflictRoute, { kind: 'close-proposal' }>): string {
  return `[착지 집사 · 충돌 · 닫기 제안] #${pr.number} «${pr.title.slice(0, 80)}» @${pr.head.slice(0, 12)} — ${r.why}. 코드는 닫지 않는다: 트리아지가 닫는다(gh pr close ${pr.number}) · 살릴 거면 작성자가 git fetch && git merge origin/main → 충돌 해결 → push → pregate`;
}
