// JUDGE-FINDING-PROOF-LINK — live wiring: reviews from the saved review files, code from the headquarters repo, scenes on a test host.
import { randomUUID } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { defaultChecklistEvidenceRunDeps } from '../../cli/release-checklist-read-cli.js';
import { gitAt, type GitRun } from '../../git-fs/smart-run.js';
import { proveFinding, reviewThatRaised, type FindingProofRow, type ReviewedHead } from './finding-proof.js';
import { restrictedCell, savedReviewAt } from './contract-review.js';
import { findingGone, makerFamily, liveGoneReviewer, type GoneReviewer } from './finding-gone.js';
import type { EvidenceDispatchOutcome, EvidenceRunRequest } from '../../release-loop/checklist-evidence-run.js';
import { listChecklist, type ChecklistItem } from '../../release-loop/checklist.js';
import { evidencePrRefs, HQ_REPO_DIR } from '../../release-loop/green-triage.js';
import { recordEligible } from './record-eligibility.js';
import { headBranchOf, repairMakers, type HeadBranch } from './repair-makers.js';
import { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { placementRemoteHosts } from '../../self-implement/gate-remote.js';

export interface FindingProofRequest { readonly version: string; readonly cell: string; readonly pr: number; readonly landed: string; readonly finding: number; readonly scene: string; readonly undo: string;
  /** The later pull request that fixed a finding which was open when the cell landed. */
  readonly repair?: { pr: number; landed: string; /** The brains that wrote it, as the mission record names them. */ makers: readonly string[]; conversations?: readonly string[] } }
/** What the live run reads outside the state root. A scene replaces the board and the test host. */
export interface FindingProofDoors { readonly repo: string; readonly scenesOf: (version: string, cell: string) => readonly string[];
  /** A security, money, deletion or customer cell. A cell that is not found counts as one. */
  readonly restricted: (version: string, cell: string) => boolean; readonly eligible?: (version: string, cell: string, pr: number, landed: string, repair: { pr: number; landed: string }) => boolean; readonly hosts: () => { local: string; test: readonly string[] };
  readonly dispatch: (request: EvidenceRunRequest) => EvidenceDispatchOutcome; readonly reviewer: GoneReviewer;
  /** The branch of the repair's pull request, to find the missions that made it. */
  readonly branchOf?: (pr: number) => HeadBranch | null }

export function liveDoors(): FindingProofDoors {
  const deps = defaultChecklistEvidenceRunDeps('JUDGE', () => true);
  return {
    repo: HQ_REPO_DIR,
    scenesOf: (version, cell) => {
      const contract = listChecklist(version).items.find((item) => item.id === cell)?.contract;
      return contract ? [...contract.core, ...contract.edges, ...(contract.universe ?? [])].flatMap((row) => row.proof.kind === 'sim' ? [row.proof.ref] : []) : [];
    },
    restricted: (version, cell) => { const item = listChecklist(version).items.find((row) => row.id === cell); return !item || restrictedCell(item); },
    eligible: (version, cell, pr, landed, repair) => {
      try { return findingProofEligible(listChecklist(version).items.find(row => row.id === cell), gitAt(HQ_REPO_DIR), pr, landed, repair); }
      catch { return false; }
    },
    // The same list the dispatch below admits, so no host is asked that it would refuse. Headquarters is never in it.
    hosts: () => ({ local: deps.localHost(), test: placementRemoteHosts('test-run', 'finding-proof') }),
    dispatch: (request) => deps.dispatch(request),
    reviewer: liveGoneReviewer,
    branchOf: (pr) => headBranchOf((args) => { const read = runGhCliWithResult(args, { cwd: HQ_REPO_DIR, caller: 'finding-proof' }); return { status: read.exitCode, stdout: read.stdout.toString('utf8') }; }, pr),
  };
}

/** Decide same-company eligibility from the actual checklist row and both landed diffs. */
export function findingProofEligible(item: ChecklistItem | undefined, git: GitRun, pr: number, landed: string, repair: { pr: number; landed: string }): boolean {
  try {
    if (!item) return false;
    const refs = evidencePrRefs(item.evidence ?? '');
    if (!refs.includes(pr) || refs.some(ref => ref !== pr)) return false;
    const facts = [{ pr, landed }, repair].map(row => {
      const diff = git(['diff', '--name-only', '--no-renames', `${row.landed}^1`, row.landed]);
      return { pr: row.pr, merged: true, landedHead: row.landed, files: diff.status === 0 ? diff.stdout.split('\n').filter(Boolean) : null, receipt: null, securityFindings: [], binding: null };
    });
    return recordEligible(item, item.contract, facts);
  } catch { return false; }
}

/** Every saved review of the pull request, newest first. */
export function savedReviews(stateRoot: string, pr: number, repo: string): ReviewedHead[] {
  const dir = join(stateRoot, 'review-results'), found: { review: ReviewedHead; at: number }[] = [];
  for (const name of readdirSync(dir)) {
    const short = new RegExp(`^pr-${pr}-([a-f0-9]{12})\\.json$`, 'u').exec(name)?.[1];
    if (!short) continue;
    const full = gitAt(repo)(['rev-parse', '--verify', '--quiet', `${short}^{commit}`]);
    const entry = full.status === 0 ? savedReviewAt(stateRoot, pr, full.stdout.trim()) : null;
    if (entry) found.push({ at: statSync(join(dir, name)).mtimeMs, review: { head: full.stdout.trim(), must: entry.must, security: entry.securityFindings, findings: entry.findings ?? [] } });
  }
  return found.sort((a, b) => b.at - a.at).map((row) => row.review);
}

/** The newest saved review whose head carries the same change as the landed commit, and the ones before it. */
function landedReview(stateRoot: string, git: GitRun, pr: number, landed: string, repo: string): [ReviewedHead | undefined, ReviewedHead[]] {
  const change = (from: string, to: string): string | null => {
    const r = git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '-U0', from, to]);
    return r.status === 0 && r.stdout.trim() ? r.stdout.replace(/^(?:index .*|@@ .*)$/gmu, '') : null;
  };
  const wanted = change(`${landed}^1`, landed), all = savedReviews(stateRoot, pr, repo);
  const at = wanted === null ? -1 : all.findIndex(({ head }) => { const base = git(['merge-base', `${landed}^1`, head]); return base.status === 0 && change(base.stdout.trim(), head) === wanted; });
  return at < 0 ? [undefined, []] : [all[at], all.slice(at + 1)];
}

/** The repair must be on main after the cell's change and have a finished review. Its own scenes may prove the finding. */
function laterRepair(stateRoot: string, git: GitRun, repair: { pr: number; landed: string }, cellLanded: string, main: string, sha: (ref: string) => string | null, repo: string): { pr: number; landed: string; review: ReviewedHead; scenes: string[] } | { refused: string } {
  const landed = sha(repair.landed), before = (a: string, b: string): boolean => git(['merge-base', '--is-ancestor', a, b]).status === 0;
  if (!landed || landed === cellLanded || !before(cellLanded, landed) || !before(landed, main)) return { refused: `The repair #${repair.pr} is not on main after the change of the cell` };
  if (!git(['log', '-1', '--format=%s', landed]).stdout.includes(`(#${repair.pr})`)) return { refused: `The repair commit is not the one of #${repair.pr}` };
  const [review] = landedReview(stateRoot, git, repair.pr, landed, repo);
  if (!review) return { refused: `The repair #${repair.pr} has no finished review of the landed change` };
  const files = git(['diff', '--name-only', '--no-renames', `${landed}^1`, landed]).stdout.split('\n');
  return { pr: repair.pr, landed, review, scenes: files.flatMap((file) => {
    const world = /^src\/ux-sim\/worlds\/packs\/([^/]+)\/[^/]+\.yaml$/u.exec(file)?.[1];
    try { return world ? ((parse(git(['show', `${landed}:${file}`]).stdout) as { scenarios?: { id?: string }[] } | null)?.scenarios ?? []).map((s) => `${world}/${s.id}`) : []; } catch { return []; }
  }) };
}

/** The brains that signed the commits of the repair. */
function signedBy(git: GitRun, repair: { landed: string; review: ReviewedHead }): string[] {
  const log = git(['log', '--format=%(trailers:key=Co-Authored-By,valueonly)', `${repair.landed}^1..${repair.review.head}`]);
  return log.status === 0 ? log.stdout.split('\n').flatMap((line) => (makerFamily(line) ? [line.trim()] : [])) : [];
}

export async function liveFindingProof(stateRoot: string, request: FindingProofRequest, doors: FindingProofDoors = liveDoors()): Promise<{ row: FindingProofRow } | { refused: string }> {
  const git = gitAt(doors.repo);
  const sha = (ref: string): string | null => { const r = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]); return r.status === 0 ? r.stdout.trim() : null; };
  const landed = sha(request.landed), main = sha('refs/remotes/origin/main') ?? sha('refs/heads/main');
  if (!landed || !main) return { refused: 'The landed commit or main is unreadable' };
  if (git(['merge-base', '--is-ancestor', landed, main]).status !== 0) return { refused: 'The change is not on main' };
  if (!git(['log', '-1', '--format=%s', landed]).stdout.includes(`(#${request.pr})`)) return { refused: `The landed commit is not the one of #${request.pr}` };
  const [review, older] = landedReview(stateRoot, git, request.pr, landed, doors.repo);
  if (!review) return { refused: 'No finished review of the landed change' };
  const repair = request.repair && laterRepair(stateRoot, git, request.repair, landed, main, sha, doors.repo);
  if (repair && 'refused' in repair) return repair;
  const finding = review.findings.filter((f) => f.class === 'core' && f.fixed === true)[request.finding - 1];
  const earlier = finding && reviewThatRaised(older, finding);
  if (!repair && (!finding || !earlier)) return { refused: 'No such fixed core finding, or no earlier review raised it' };
  const { local, test: hosts } = doors.hosts();
  const runScene = (commit: string, scene: string) => {
    const why: string[] = [];
    for (const host of hosts) {
      const runId = randomUUID();
      const ran = doors.dispatch({ runId, cellId: request.cell, version: request.version, host, ledgerHost: local, commit, argv: ['eln', 'sim', 'run', scene] });
      if (ran.kind === 'ran') return { rc: ran.rc, output: ran.outputTail, host, runId };
      why.push(`${host}: ${ran.reason}`);
    }
    throw new Error(`No test host ran the scene: ${why.join(' · ') || 'none registered'}`);
  };
  // Looked up only where a reader of the maker's company may count at all.
  const ordinary = !!repair && !doors.restricted(request.version, request.cell) && doors.eligible?.(request.version, request.cell, request.pr, landed, repair) === true;
  const known = ordinary ? repairMakers(stateRoot, doors.branchOf?.(repair.pr) ?? null) : null;
  return proveFinding(stateRoot, git, { cell: request.cell, pr: request.pr, head: review.head, landed, main, review, earlier, ...(repair ? { repair } : {}), finding: request.finding, scene: request.scene,
    cellScenes: [...doors.scenesOf(request.version, request.cell), ...(repair?.scenes ?? [])], undo: request.undo, restricted: doors.restricted(request.version, request.cell),
    ...(repair ? { gone: (text: string, fixLines, red) => findingGone({ git, main, finding: text, raised: { pr: request.pr, landed }, repair, fixLines, scene: request.scene, red,
      allowSame: !!known, makerConversations: known?.map((maker) => maker.conversation), makers: [...request.repair!.makers, ...signedBy(git, repair), ...(known ?? []).map((maker) => maker.brain)] }, doors.reviewer) } : {}) }, runScene);
}
