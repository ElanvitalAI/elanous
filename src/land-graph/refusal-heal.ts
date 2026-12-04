/**
 * LAND-REFUSAL-SELF-HEAL (0.4.5 P0 · 대표 12-04 «착지 20/h · 초록 10/h 를 향해»).
 * S: 12-04 06–09Z the land graph made 41 land decisions and landed 13. The refusals did not heal themselves:
 *    · no-receipt / stale-head — the finisher's `pregate --light` ran in the shared git dir (not a work tree) and pregate
 *      refused before measuring (PREGATE_REFUSED NOT_GIT_CWD: 44 of the last 60 finisher pregates). The job was booked
 *      «failed» → a LAND-REPAIR hand cell for a PR nobody had measured.
 *    · stale-base-revert — #41990's own commits remove lines #42035 added; every tick the finisher «refreshed» (merged main
 *      → new head) and the new head took the land slot again: 24 heads, 46 refusals, same refusal context.
 * C: the finisher treated «pregate did not run» like «pregate was red», and a refresh cannot change the PR's own diff.
 * Q: how does each refusal class reach a state that lands (or a real repair) without a hand re-running it?
 * A: (1) {@link launcherRefusal}: a launcher-side refusal in the run's log → job «retry» (relaunch ≤ policy bound);
 *    (2) the finisher runs pregate from a land-owned work tree (land-graph-cli pregateCwd);
 *    (3) {@link ownOnlyRevert} + {@link ownRevertAcrossHeads}: a revert whose every hit is in the PR's own change binds every
 *        head with the same refusal context (same body · labels · receipt = same own diff) and routes to the repair cell
 *        (fleet conductor LAND-REPAIR-) instead of a refresh.
 * 세 얼굴: 관측 = finisher book state «retry» (relaunches · infra marker) · ledger decision «gate refused this head» on the new
 *          head / 판단 근거 = the run's log after its launch line ⊕ the hit tags «(own)» ⊕ the refusal context hash /
 *          수복과 인계 = relaunch from a work tree · past the bound or on an own revert → LAND-REPAIR cell (fleet repair).
 * Policy values: graphs/policies/land-refusal-heal.yaml.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { LedgerRow } from './land-graph.js';

export interface RefusalHealPolicy { markers: string[]; maxRelaunches: number; launchLine: string }

export const refusalHealPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'land-refusal-heal.yaml');

/** Parse + validate (pure). A malformed policy throws — never silently defaulted. */
export function parseRefusalHealPolicy(text: string): RefusalHealPolicy {
  const y = parse(text) as Record<string, unknown> | null;
  if (!y || typeof y !== 'object') throw new Error('land-refusal-heal policy: empty or not a mapping');
  const m = y.launcher_refusal_markers;
  if (!Array.isArray(m) || !m.length || !m.every(x => typeof x === 'string' && x.trim())) throw new Error('land-refusal-heal policy: launcher_refusal_markers must be a non-empty string list');
  const max = y.max_relaunches;
  if (typeof max !== 'number' || !Number.isInteger(max) || max < 0) throw new Error('land-refusal-heal policy: max_relaunches must be an integer ≥ 0');
  const line = y.launch_line;
  if (typeof line !== 'string' || !/^[A-Z][A-Z0-9_]{2,63}$/.test(line)) throw new Error('land-refusal-heal policy: launch_line must be an UPPER_SNAKE token');
  return { markers: (m as string[]).map(x => x.trim()), maxRelaunches: max, launchLine: line };
}

let cached: RefusalHealPolicy | null = null;
export function loadRefusalHealPolicy(path = refusalHealPolicyPath()): RefusalHealPolicy {
  if (cached && path === refusalHealPolicyPath()) return cached;
  if (!existsSync(path)) throw new Error(`land-refusal-heal policy missing: ${path}`);
  const p = parseRefusalHealPolicy(readFileSync(path, 'utf8'));
  if (path === refusalHealPolicyPath()) cached = p;
  return p;
}

/** The launcher refusal marker of the LAST run in a finisher pregate log (text after the last launch line) · null = it measured. */
export function launcherRefusal(log: string, p: Pick<RefusalHealPolicy, 'markers' | 'launchLine'>): string | null {
  const at = log.lastIndexOf(p.launchLine);
  const run = at >= 0 ? log.slice(at) : log;
  return p.markers.find(m => run.includes(m)) ?? null;
}

/** LAND-REFUSAL-SELF-HEAL ④: the one line of a red step's raw a repair capsule starts from — the first compiler / test /
 *  refusal line, else the last non-empty line (trimmed · ≤ 240 chars) · null = empty raw. */
export function pickRedLine(raw: string): string | null {
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  const hit = lines.find(l => /error TS\d+|^\(fail\)|\bFAIL\b|^error:|Error:|REFUSE|STOP\b|✗/.test(l)) ?? lines[lines.length - 1]!;
  return hit.slice(0, 240);
}

/** Hit list of a stale-base-revert why: «file←sha (own), file←sha (not own)» (the land deps' staleRevert format). */
const hitsOf = (why: string | undefined): string[] =>
  (why ?? '').replace(/^gate refused this head:\s*/, '').split(/,\s+/).filter(s => s.includes('←'));

/** Every wiped file is in the PR's own change — a refresh (merge main) cannot heal it; the own diff must change. A
 *  truncated / untagged hit is not proof → false (the old refresh route stays). */
export function ownOnlyRevert(why: string | undefined): boolean {
  const hits = hitsOf(why);
  return hits.length > 0 && hits.every(h => /\(own\)\s*$/.test(h));
}

/** An own-only stale-base-revert refusal of another head of this PR with the same refusal context (same body · labels ·
 *  receipt — a receipt reused by patch-id / own-diff = the same own change) binds this head too. */
export function ownRevertAcrossHeads(rows: readonly LedgerRow[], pr: number, head: string, ctx: string): LedgerRow | undefined {
  let hit: LedgerRow | undefined;
  for (const r of rows) {
    if (r.pr !== pr || r.head === head || r.event !== 'refused' || r.cls !== 'stale-base-revert' || !r.ctx || r.ctx !== ctx) continue;
    if (ownOnlyRevert(r.why)) hit = r;
  }
  return hit;
}
