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
import { existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';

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


/** The flow-council scan uses the same repair-cell door as the land graph, before a PR boards the train. */
export interface ConflictScanIo {
  listPrs(): Promise<import('./land-graph.js').PrInfo[]>;
  prNow(n: number): Promise<import('./land-graph.js').PrInfo | null>;
  git(args: string[], options?: { input?: string; env?: NodeJS.ProcessEnv }): { status: number | null; stdout: string; stderr: string };
  post(to: string, body: string, key: string): void;
}

type ScanRow = { kind: 'close-candidate' | 'owner-notified' | 'unmeasured'; pr: number; head: string; main: string; at: string; evidence: string; recipient?: string };
const sha = /^[0-9a-f]{40,64}$/i;
/** CONFLICTED-FLEET-PR-GETS-ONE-REPAIR: the cursor the scan persists in its summary so a rotation spans ticks. */
export interface ConflictScanRotation { phase: 'own' | 'external'; after: number | null; wrappedAt?: string }
export interface ConflictScanSummary { at: string; main: string; closeCandidates: ScanRow[]; unmeasured: Array<{ pr: number; head: string; why: string; since: string }>; conflicts?: Array<{ pr: number; head: string; main: string; evidence: string }>; rotation?: ConflictScanRotation }

/**
 * CONFLICTED-FLEET-PR-GETS-ONE-REPAIR (12-25 live reading): one pass pinned main and measured every open PR — at 1,279
 * open PRs the pass outran the 30-minute tick, the next tick broke the dead holder, and the pass died with no summary
 * and no cursor: 0 complete passes since 12-24 22:00Z, 14/14 sampled main conflicts without a repair goal. The pass now
 * measures a bounded chunk and resumes from the cursor persisted in its summary.
 */
export interface ConflictScanPolicy { chunkMaxPrs: number }

/** Parse + validate (pure). A missing or malformed value throws — a broken policy is loud, never defaulted. */
export function parseConflictScanPolicy(raw: unknown): ConflictScanPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('fleet-conductor policy: conflict_scan must be a map');
  const n = (raw as Record<string, unknown>).chunk_max_prs;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw new Error('fleet-conductor policy: conflict_scan.chunk_max_prs must be a positive integer');
  return { chunkMaxPrs: n };
}

/** Missing or malformed output is unmeasured; it is never displayed as an empty successful scan. */
export function readConflictScanSummary(root: string, allowPrevious = false): ConflictScanSummary | null {
  try {
    if (!allowPrevious && existsSync(join(root, 'flow-council', 'conflicts-error.json'))) return null;
    const value = JSON.parse(readFileSync(join(root, 'flow-council', 'conflicts.json'), 'utf8')) as ConflictScanSummary;
    if (!value || !Number.isFinite(Date.parse(value.at)) || !sha.test(value.main) || !Array.isArray(value.closeCandidates) || !Array.isArray(value.unmeasured)) return null;
    if (value.closeCandidates.some(row => row.kind !== 'close-candidate' || !Number.isSafeInteger(row.pr) || !sha.test(row.head) || !sha.test(row.main) || typeof row.evidence !== 'string' || !row.evidence)) return null;
    if (value.unmeasured.some(row => !Number.isSafeInteger(row.pr) || !sha.test(row.head) || typeof row.why !== 'string' || !row.why || !Number.isFinite(Date.parse(row.since)))) return null;
    if (value.conflicts !== undefined && (!Array.isArray(value.conflicts) || value.conflicts.some(row => !Number.isSafeInteger(row.pr) || row.pr <= 0 || !sha.test(row.head) || !sha.test(row.main) || typeof row.evidence !== 'string' || !row.evidence))) return null;
    const rotation = value.rotation;
    if (rotation !== undefined && (!rotation || typeof rotation !== 'object' || Array.isArray(rotation) || (rotation.phase !== 'own' && rotation.phase !== 'external')
      || !(rotation.after === null || (Number.isSafeInteger(rotation.after) && rotation.after > 0))
      || (rotation.wrappedAt !== undefined && (typeof rotation.wrappedAt !== 'string' || !Number.isFinite(Date.parse(rotation.wrappedAt)))))) return null;
    return value;
  } catch { return null; }
}

/** An unreadable or ambiguous Git result is never treated as a clean PR or a repairable conflict. */
function inspectConflict(io: ConflictScanIo, pr: import('./land-graph.js').PrInfo, main: string): { kind: 'conflict' | 'close' | 'clean' | 'unknown'; evidence: string; observedConflict?: boolean } {
  const git = io.git;
  if (!sha.test(pr.head)) return { kind: 'unknown', evidence: 'invalid PR head' };
  if (git(['cat-file', '-e', `${pr.head}^{commit}`]).status !== 0) {
    if (git(['fetch', '-q', 'origin', `pull/${pr.number}/head`]).status !== 0 || git(['cat-file', '-e', `${pr.head}^{commit}`]).status !== 0)
      return { kind: 'unknown', evidence: 'PR head unreadable' };
  }
  const ancestor = git(['merge-base', '--is-ancestor', pr.head, main]);
  if (ancestor.status === 0) return { kind: 'close', evidence: `head ${pr.head} is an ancestor of main ${main}` };
  if (ancestor.status !== 1) return { kind: 'unknown', evidence: 'ancestor check unreadable' };
  const mt = git(['merge-tree', '--write-tree', '--name-only', '--no-messages', main, pr.head]);
  if (mt.status !== 0 && mt.status !== 1) return { kind: 'unknown', evidence: 'merge-tree unreadable' };
  const [tree, ...lines] = mt.stdout.trim().split('\n');
  if (!tree || !sha.test(tree)) return { kind: 'unknown', evidence: 'merge-tree returned no valid tree' };
  if (mt.status === 0) {
    const t = git(['rev-parse', `${main}^{tree}`]);
    if (t.status !== 0 || !sha.test(t.stdout.trim())) return { kind: 'unknown', evidence: 'main tree unreadable' };
    return t.stdout.trim() === tree
      ? { kind: 'close', evidence: `merge tree ${tree} equals main ${main} tree` }
      : { kind: 'clean', evidence: `main ${main} merges cleanly with head ${pr.head}` };
  }
  const files = lines.map(x => x.trim()).filter(Boolean);
  if (!files.length) return { kind: 'unknown', evidence: 'conflicting files unreadable' };
  const base = git(['merge-base', main, pr.head]);
  if (base.status !== 0 || !sha.test(base.stdout.trim())) return { kind: 'unknown', evidence: 'merge base unreadable' };
  const patch = git(['diff', '--binary', '--no-ext-diff', base.stdout.trim(), pr.head]);
  if (patch.status !== 0 || !patch.stdout) return { kind: 'unknown', evidence: 'PR patch unreadable' };
  const temp = mkdtempSync(join(tmpdir(), 'conflict-patch-'));
  let reversed: ReturnType<ConflictScanIo['git']>;
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(temp, 'index') };
    if (git(['read-tree', main], { env }).status !== 0) return { kind: 'unknown', evidence: 'main tree unreadable' };
    reversed = git(['apply', '--reverse', '--check', '--cached', '--unidiff-zero', '-'], { env, input: patch.stdout });
  } finally { rmSync(temp, { recursive: true, force: true }); }
  if (reversed.status === 0) return { kind: 'close', observedConflict: true, evidence: `PR patch reverses cleanly from main ${main}` };
  if (reversed.status !== 1 || !/patch does not apply|does not exist in index/i.test(reversed.stderr)) return { kind: 'unknown', evidence: 'current-main patch check unreadable' };
  const cherry = git(['cherry', main, pr.head]);
  const commits = cherry.stdout.trim().split('\n').filter(Boolean);
  if (cherry.status !== 0 || !commits.length || commits.some(line => !/^[+-] [0-9a-f]{40,64}$/i.test(line)))
    return { kind: 'unknown', evidence: 'content comparison unreadable' };
  if (commits.every(line => line.startsWith('- '))) return { kind: 'unknown', evidence: 'historical patches are not proven in current main' };
  return { kind: 'conflict', evidence: `main ${main} conflicts with head ${pr.head}: ${files.join(', ')}` };
}

/** One pass is fenced against other council processes; board and mail writes are durable and retryable. A rotation spans passes: the cursor persisted in the summary keeps the walk moving instead of restarting it. */
export async function scanConflictedPrs(root: string, now: number, io: ConflictScanIo): Promise<{ outcome: 'ok' | 'partial' | 'fail'; error?: string }> {
  const { acquireLockAsync } = await import('../storage/file-lock.js');
  const { repairCellDeps } = await import('../cli/land-graph-cli.js');
  const { repairCellPass } = await import('./repair-cell.js');
  const { parseForeignPrPolicy } = await import('../kit/fleet-conductor/foreign-pr.js');
  const { appendFileSync, mkdirSync, writeFileSync, renameSync, rmSync } = await import('node:fs');
  const { checklistHistory, listChecklist } = await import('../release-loop/checklist.js');
  const { assignedVersions } = await import('../release-loop/feature-store.js');
  const dir = join(root, 'flow-council'); mkdirSync(dir, { recursive: true });
  const lock = await acquireLockAsync(join(dir, 'conflicts.lock'), { breakDeadHolder: true });
  try {
    const ledger = join(dir, 'conflicts.jsonl');
    const rows: ScanRow[] = existsSync(ledger) ? readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(line => {
      const row = JSON.parse(line) as ScanRow;
      if (!row || !['close-candidate', 'owner-notified', 'unmeasured'].includes(row.kind) || !Number.isSafeInteger(row.pr) || row.pr <= 0 || !sha.test(row.head) || !sha.test(row.main) || !Number.isFinite(Date.parse(row.at)) || typeof row.evidence !== 'string' || !row.evidence || (row.kind === 'owner-notified' && (typeof row.recipient !== 'string' || !row.recipient))) throw Error('malformed conflict ledger');
      return row;
    }) : [];
    const write = (row: ScanRow) => { if (!lock.stillHeld()) throw Error('conflict scan lock lost'); appendFileSync(ledger, JSON.stringify(row) + '\n'); rows.push(row); };
    const source = parse(readFileSync(join(policiesDir(), 'fleet-conductor.yaml'), 'utf8')) as { foreign_pr?: unknown; conflict_scan?: unknown };
    const fleet = parseForeignPrPolicy(source.foreign_pr);
    const scanPolicy = parseConflictScanPolicy(source.conflict_scan);
    const prs = await io.listPrs();
    if (!Array.isArray(prs)) throw Error('PR inventory unreadable');
    // FETCH_HEAD is shared with other Git processes. Pin the remote's exact main SHA before fetching,
    // then require that exact object locally; another fetch cannot silently change this comparison.
    const remote = io.git(['ls-remote', '--exit-code', 'origin', 'refs/heads/main']);
    const match = /^([0-9a-f]{40,64})\s+refs\/heads\/main\s*$/i.exec(remote.stdout);
    if (remote.status !== 0 || !match) throw Error('main unreadable');
    const main = match[1]!;
    if (io.git(['fetch', '-q', 'origin', 'main']).status !== 0 || io.git(['cat-file', '-e', `${main}^{commit}`]).status !== 0) throw Error('main fetch failed');
    const rc = repairCellDeps().repairCell!;
    const board = rc.board();
    if (!board?.items) throw Error('repair board unreadable');
    const decisions: import('./land-graph.js').TickResult['decisions'] = [];
    const candidates = new Map<number, import('./land-graph.js').PrInfo>();
    // A rotation spans ticks: the rows the scan still stands behind are carried in the summary it writes, dropped the
    // moment a PR is measured again (or leaves the inventory), so a partial rotation never reads as a failed one.
    const closeCandidates = new Map<string, ScanRow>(); const unmeasured = new Map<string, { pr: number; head: string; why: string; since: string }>();
    const previous = readConflictScanSummary(root, true);
    // Conflict observations are indexed with the scan summary, never by walking the conductor ledger.
    // An observation against an older main is not a measurement of the present merge.
    const conflicts = new Map<number, { pr: number; head: string; main: string; evidence: string }>();
    for (const row of previous?.conflicts ?? []) if (row.main === main) conflicts.set(row.pr, row);
    for (const row of previous?.closeCandidates ?? []) closeCandidates.set(`${row.pr}#${row.head}`, row);
    for (const row of previous?.unmeasured ?? []) unmeasured.set(`${row.pr}#${row.head}`, row);
    // conflict-summary-head-change (CONFLICTED-FLEET-PR-GETS-ONE-REPAIR review r1): a carried row whose PR's live
    // head has moved names a head that no longer exists. It is dropped at once — before this pass spends its chunk —
    // instead of surviving until the rotation happens to measure that PR again; comparing the current heads is what
    // the old full remeasure achieved by re-measuring every PR on every pass.
    const liveHeads = new Map(prs.map(pr => [pr.number, pr.head] as const));
    for (const [key, row] of closeCandidates) if (liveHeads.get(row.pr) !== row.head) closeCandidates.delete(key);
    for (const [key, row] of unmeasured) if (liveHeads.get(row.pr) !== row.head) unmeasured.delete(key);
    for (const [pr, row] of conflicts) if (liveHeads.get(pr) !== row.head) conflicts.delete(pr);
    const unread = (pr: import('./land-graph.js').PrInfo, evidence: string) => {
      conflicts.delete(pr.number);
      const key = `${pr.number}#${pr.head}`;
      closeCandidates.delete(key); // a PR this pass cannot measure is not a close candidate the scan stands behind
      const since = unmeasured.get(key)?.since ?? previous?.unmeasured.find(row => row.pr === pr.number && row.head === pr.head)?.since ?? new Date(now).toISOString();
      unmeasured.set(key, { pr: pr.number, head: pr.head, why: evidence, since });
      write({ kind: 'unmeasured', pr: pr.number, head: pr.head, main, at: new Date(now).toISOString(), evidence });
    };
    const markMeasured = (pr: number, head: string) => { closeCandidates.delete(`${pr}#${head}`); unmeasured.delete(`${pr}#${head}`); };
    // CONFLICTED-FLEET-PR-GETS-ONE-REPAIR (12-25 live reading): one pass could not measure a grown inventory inside its
    // tick, so it restarted from the first PR forever. Every row is validated before the heavy work, the fleet's own
    // branches walk first (their repair goal never queues behind the rest), and the pass stops at the policy's chunk,
    // persisting its cursor in the summary it writes. A dead tick costs the chunk, never the rotation.
    for (const row of prs) if (!Number.isSafeInteger(row.number) || row.number <= 0 || !sha.test(row.head)) throw Error('invalid PR inventory row');
    const ownOf = (p: import('./land-graph.js').PrInfo) => !p.crossRepo && !!p.headRef && fleet.ownBranch.test(p.headRef);
    const walk = [
      ...prs.filter(ownOf).sort((a, b) => a.number - b.number).map(p => ({ phase: 'own' as const, pr: p })),
      ...prs.filter(p => !ownOf(p)).sort((a, b) => a.number - b.number).map(p => ({ phase: 'external' as const, pr: p })),
    ];
    const resumed: ConflictScanRotation = previous?.rotation ?? { phase: 'own', after: null };
    const find = (phase: 'own' | 'external', after: number | null): number =>
      walk.findIndex(e => e.phase === phase && (after === null || e.pr.number > after));
    let index = resumed.phase === 'own' && resumed.after === null ? 0 : find(resumed.phase, resumed.after);
    if (index < 0) index = resumed.phase === 'own' ? find('external', null) : walk.length;
    let inspected = 0;
    for (; index < walk.length; index++) {
      const pr = walk[index]!.pr;
      if (!lock.stillHeld()) throw Error('conflict scan lock lost');
      if (inspected >= scanPolicy.chunkMaxPrs) break;
      if (pr.state !== 'OPEN' || pr.base !== 'main') continue;
      inspected++;
      // Merge hints cover only a rotating slice of the inventory. Measure every head against
      // pinned main, including heads whose hint was clean before main moved or is unknown.
      let verdict: ReturnType<typeof inspectConflict>;
      try { verdict = inspectConflict(io, pr, main); } catch { unread(pr, 'Git read failed'); continue; }
      const entry = { pr: pr.number, head: pr.head, main, at: new Date(now).toISOString(), evidence: verdict.evidence };
      if (verdict.kind === 'unknown') { unread(pr, verdict.evidence); continue; }
      if (verdict.kind === 'clean' || (verdict.kind === 'close' && !verdict.observedConflict && pr.headMove !== 'CONFLICTING')) { conflicts.delete(pr.number); markMeasured(pr.number, pr.head); continue; }
      let current: import('./land-graph.js').PrInfo | null;
      try { current = await io.prNow(pr.number); } catch { unread(pr, 'PR reread failed'); continue; }
      if (!current || current.state !== 'OPEN' || current.head !== pr.head || current.base !== pr.base || current.headRef !== pr.headRef || !!current.crossRepo !== !!pr.crossRepo || current.author !== pr.author) { unread(pr, 'PR changed or unreadable'); continue; }
      const latestMain = io.git(['ls-remote', '--exit-code', 'origin', 'refs/heads/main']);
      if (latestMain.status !== 0 || latestMain.stdout.trim() !== `${main}\trefs/heads/main`) { unread(pr, 'main moved or became unreadable'); continue; }
      if (verdict.kind === 'conflict') conflicts.set(pr.number, { pr: pr.number, head: pr.head, main, evidence: verdict.evidence });
      else conflicts.delete(pr.number);
      const own = ownOf(pr);
      if (!own) {
        if (!pr.author?.trim() || pr.author === '?' || pr.author.toLowerCase() === 'unknown') { unread(pr, 'owner unreadable'); continue; }
        if (!rows.some(r => r.kind === 'owner-notified' && r.pr === pr.number && r.head === pr.head && r.recipient === pr.author)) {
          try {
            io.post(pr.author, `PR #${pr.number} at ${pr.head} conflicts with main; please review it.`, `conflict-owner:${pr.number}:${pr.head}:${pr.author}`);
            write({ kind: 'owner-notified', ...entry, recipient: pr.author });
            // A notification that could not be sent is not a measurement: the row keeps its reason for the next pass to retry.
            markMeasured(pr.number, pr.head);
          } catch { unread(pr, 'owner notification failed'); }
        } else markMeasured(pr.number, pr.head);
        continue;
      }
      if (verdict.kind === 'close') {
        const row: ScanRow = { kind: 'close-candidate', ...entry };
        if (!rows.some(r => r.kind === row.kind && r.pr === pr.number && r.head === pr.head && r.main === main)) write(row);
        markMeasured(pr.number, pr.head);
        closeCandidates.set(`${pr.number}#${pr.head}`, row);
        continue;
      }
      const id = `${rc.policy().cell.idPrefix}${pr.number}`;
      const matches = [...board.items.values()].filter(item => item.source === `PR #${pr.number}` || item.id === id).map(item => ({ item, version: board.version }));
      const versions = new Set([...checklistHistory(id).map(row => row.version), ...assignedVersions()]);
      for (const version of versions) {
        if (version === board.version) continue;
        for (const item of listChecklist(version).items.filter(row => row.id === id || row.source === `PR #${pr.number}`)) matches.push({ item, version });
      }
      if (matches.length > 1) { unread(pr, 'multiple repair goals already exist'); continue; }
      const existing = matches[0];
      if (existing) {
        const marker = `merge-conflict for head ${pr.head}`;
        const body = existing.item.body ?? '';
        if (!body.includes(marker) && !(body.includes('refusal: merge-conflict — ') && body.includes(pr.head))) {
          try {
            if (!rc.promote) throw Error('repair board cannot update a goal');
            rc.promote(existing.version, existing.item, `${body}\n${marker}: ${verdict.evidence}`);
            // A reason that could not land is not a measurement: the pass stays partial with its reason until a pass updates the goal.
            markMeasured(pr.number, pr.head);
          } catch { unread(pr, 'repair goal update failed'); }
        } else markMeasured(pr.number, pr.head);
        continue;
      }
      candidates.set(pr.number, pr);
      decisions.push({ pr: pr.number, head: pr.head, action: 'skip', cls: 'merge-conflict', why: verdict.evidence, next: { owner: 'author', action: 'resolve conflict' } });
      markMeasured(pr.number, pr.head);
    }
    if (decisions.length) {
      // A cross-board collision is retried on the existing board next pass; it must not create a second copy.
      const guarded = { ...rc, add: (version: string, input: import('../release-loop/checklist.js').ChecklistAddInput, options?: { reuse?: boolean }) => {
        if (options?.reuse) throw Error('repair goal already exists on another board');
        rc.add(version, input, options);
      } };
      const result = repairCellPass(guarded, decisions, candidates, [], true);
      if (result.error) throw Error(result.error);
      // The existing per-pass cap stays intact. A pending batch rings the watcher's existing trigger,
      // so it need not wait for the next heartbeat to continue the remaining PRs.
      if (result.outcomes.some(row => row.action === 'skip' && row.why.startsWith('per_tick_max '))) {
        if (!lock.stillHeld()) throw Error('conflict scan lock lost');
        writeFileSync(join(dir, 'conflict-retry.bell'), new Date(now).toISOString());
      }
      for (const resultRow of result.outcomes) if (resultRow.action !== 'added') {
        const pr = candidates.get(resultRow.pr); if (pr) unread(pr, resultRow.why);
      }
    }
    if (!lock.stillHeld()) throw Error('conflict scan lock lost');
    // The rotation's carried rows stay bounded by the live inventory and its current heads: a row for a PR that
    // left it — or whose head has moved since the row was written — is not a result this pass stands behind.
    const numbers = new Set(prs.map(pr => pr.number));
    for (const [key, row] of closeCandidates) if (!numbers.has(row.pr) || liveHeads.get(row.pr) !== row.head) closeCandidates.delete(key);
    for (const [key, row] of unmeasured) if (!numbers.has(row.pr) || liveHeads.get(row.pr) !== row.head) unmeasured.delete(key);
    const wrapped = index >= walk.length;
    const last = index > 0 ? walk[index - 1] : undefined;
    const rotation: ConflictScanRotation = wrapped || !last
      ? { phase: 'own', after: null, ...(wrapped ? { wrappedAt: new Date(now).toISOString() } : {}) }
      : { phase: last.phase, after: last.pr.number, ...(resumed.wrappedAt ? { wrappedAt: resumed.wrappedAt } : {}) };
    if (!wrapped && walk.length) {
      // An unfinished rotation rings the same bell as a per-tick backlog: it continues at once, not at the next heartbeat.
      writeFileSync(join(dir, 'conflict-retry.bell'), new Date(now).toISOString());
    }
    const closeRows = [...closeCandidates.values()]; const unreadRows = [...unmeasured.values()];
    const summary = join(dir, 'conflicts.json'), temporary = `${summary}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify({ at: new Date(now).toISOString(), main, closeCandidates: closeRows, unmeasured: unreadRows, conflicts: [...conflicts.values()], rotation }));
    renameSync(temporary, summary);
    rmSync(join(dir, 'conflicts-error.json'), { force: true });
    return unreadRows.length ? { outcome: 'partial', error: `${unreadRows.length} PR(s) unmeasured` } : { outcome: 'ok' };
  } catch (error) {
    const message = String(error);
    try { if (lock.stillHeld()) { const path = join(dir, 'conflicts-error.json'), temp = `${path}.${process.pid}.tmp`; writeFileSync(temp, JSON.stringify({ at: new Date(now).toISOString(), outcome: 'fail', error: message })); renameSync(temp, path); } } catch { /* the failed scan remains visible in the graph */ }
    return { outcome: 'fail', error: message };
  } finally { lock.release(); }
}
