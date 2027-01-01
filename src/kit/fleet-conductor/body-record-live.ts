// BODY-BRAIN-RECORD, live: the conductor's ledger ⊕ main (is the PR there, what did it change) ⊕ the brain catalog. Reads only.
import { join } from 'node:path';
import { bodyRuns, measured, type BodyRow, type BodyRun, type InstallMark } from './body-record.js';
import { loadFleetConductorPolicy, readLedger } from './graph-nodes.js';
import { withEnded } from './ended-batches.js';
import { goalFactReader, liveGoalFactPorts } from './goal-facts.js';
import { kindOf } from './index.js';
import { givesNoPr } from './no-pr-goals.js';
import { catalogCandidate, loadBrainDoorPolicy } from '../brain-door/index.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { defaultHost, projectRail, readRailRows } from '../stage-ledger/rail.js';
import { fileReviewLedgerStore, parseReviewSubject, REVIEW_STAGE } from '../stage-ledger/review.js';
import { openCore, readReviewProof } from '../review-loop/proof.js';
import { gitAt, mergedFiles, mergedOnMain } from '../../land-graph/landed-local.js';

/** Core finding count of each PR's first completed review from `<stateRoot>/stage-ledger/review.jsonl`. Unread, unreviewed, or invalid = null (never 0). */
function firstReviewCoreCounts(stateRoot: string): ReadonlyMap<number, number | null> {
  const firstByPr = new Map<number, number | null>();
  const read = fileReviewLedgerStore(stateRoot).read();
  if (!read.ok) return firstByPr;
  const completed: { pr: number; atMs: number; order: number; meta: Record<string, unknown> }[] = [];
  for (let order = 0; order < read.rows.length; order++) {
    const row = read.rows[order]!;
    if (row.stage !== REVIEW_STAGE) continue;
    const subject = parseReviewSubject(row.subject);
    if (!subject) continue;
    const meta = row.meta && typeof row.meta === 'object' && !Array.isArray(row.meta) ? row.meta as Record<string, unknown> : null;
    if (!meta || meta.state !== 'result' || meta.reviewed !== true || meta.failed === true || meta.overload === true) continue;
    if (typeof meta.gap === 'string' && meta.gap.trim()) continue;
    const atMs = Date.parse(row.at);
    if (!Number.isFinite(atMs)) continue;
    completed.push({ pr: subject.pr, atMs, order, meta });
  }
  completed.sort((a, b) => a.atMs - b.atMs || a.order - b.order);
  for (const entry of completed) {
    if (firstByPr.has(entry.pr)) continue;
    const proof = readReviewProof(entry.meta);
    if (proof.invalidFindings) { firstByPr.set(entry.pr, null); continue; }
    const must = Array.isArray(entry.meta.must) ? entry.meta.must.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
    firstByPr.set(entry.pr, new Set([...must, ...openCore(proof).map(f => f.text)]).size);
  }
  return firstByPr;
}

/** `reach` = also the finished runs back to this moment (an install older than the window). */
export function liveBodyRuns(hours?: number, reach?: string, stateRoot = elanousStateRoot(), now = new Date()): { runs: BodyRun[]; since: string } {
  const policy = loadFleetConductorPolicy(undefined, stateRoot); const door = loadBrainDoorPolicy().policy;
  const since = new Date(now.getTime() - (hours !== undefined ? hours * 60 : policy.yield.windowMin) * 60_000).toISOString();
  const tasks = goalFactReader(liveGoalFactPorts(stateRoot));
  const git = gitAt(process.cwd()); const onMain = mergedOnMain(stateRoot, git); const files = mergedFiles(stateRoot, git);
  const firstReviews = firstReviewCoreCounts(stateRoot);
  const dir = join(stateRoot, 'loop-agents', 'fleet-conductor'), from = reach && reach < since ? reach : since;
  return { since, runs: bodyRuns(Object.values(withEnded(dir, readLedger({ dir }).batches, { since: Date.parse(from) })), from, {
    kindOf: goal => kindOf(goal, policy),
    environment: reason => policy.environment.patterns.some(p => p.test(reason)),
    emptyTask: goal => givesNoPr(goal) || !tasks.detail(goal),
    brainOf: ran => {
      if (!door) return null;
      const payer = Object.entries(door.providers).find(([, r]) => r.mission === ran)?.[1].usage;   // a mission names its agent, a capsule its route
      if (payer) return { payer, model: null };
      const c = catalogCandidate(door, ran);
      return c && { payer: door.providers[c.provider]?.usage ?? c.provider, model: c.model };
    },
    merged: pr => { try { return onMain(pr); } catch { return null; } },
    files: pr => { try { return files(pr); } catch { return null; } },
    firstReviewCoreCount: pr => firstReviews.get(pr) ?? null,
  }) };
}

/** The install to count from: the newest that ended well on this host, or `from` (a commit) and every one after it · null = not on file. */
export function liveInstall(from?: string, stateRoot = elanousStateRoot()): InstallMark | null {
  const own = projectRail(readRailRows(stateRoot)).entries.flatMap(e => {
    const sha = /([0-9a-f]{12,40})$/u.exec(e.target ?? '')?.[1];
    return e.kind === 'install' && e.outcome === 'ok' && e.endedAt && sha && e.host.toLowerCase() === defaultHost() ? [{ sha, at: e.endedAt }] : [];
  });
  const i = from ? own.findIndex(e => e.sha.startsWith(from) || from.startsWith(e.sha)) : own.length - 1;
  return i < 0 ? null : { shas: own.slice(i).map(e => e.sha), at: own[i]!.at };
}

const BODY = { mission: 'mission', capsule: 'child harness', subagent: 'subagent' } as const;
const groupOf = (r: BodyRow): string => JSON.stringify([r.body, r.payer, r.model, r.work]);
/** `known` = the rows of a longer window: a body or brain of it that has not worked since is «not known yet», never left out. */
export function renderBodyTable(rows: readonly BodyRow[], title: string, known: readonly BodyRow[] = []): string {
  const here = new Set(rows.map(groupOf)); const quiet = known.filter(r => !here.has(groupOf(r)));
  const head = ['body', 'brain', 'work', 'done', 'failed', 'nothing to do', 'empty task', 'not started*', 'PRs', 'on main', 'median min', 'why failed'];
  const cells = rows.map(r => [BODY[r.body], [r.payer, r.model].filter(Boolean).join(' '), r.work, ...(measured(r) ? [r.results.done, r.results.failed] : ['not known yet', '']), r.results.nothing, r.results.empty, r.results.environment + r.results.returned + r.results.lost,
    r.prs, r.landed ?? '?', r.medianMin === null ? '-' : Math.round(r.medianMin), Object.entries(r.causes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join(' · ') || '-'].map(String));
  cells.push(...quiet.map(r => [BODY[r.body], [r.payer, r.model].filter(Boolean).join(' '), r.work, 'not known yet', '', '', '', '', '', '', '', '']));
  const w = head.map((h, i) => Math.max(h.length, ...cells.map(c => c[i]!.length)));
  return [title, ...[head, ...cells].map(c => c.map((x, i) => x.padEnd(w[i]!)).join('  ').trimEnd()),
    '* no usable tree or tools, turned away by our own check, no room, or the host went away: this says nothing about the body or its brain.'].join('\n');
}
