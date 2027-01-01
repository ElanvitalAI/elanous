import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAP = 'docs/conductor/CONDUCTOR.md';
const CELLS = 'docs/conductor/cells/';

type CommandResult = { status: number | null; stdout: string; stderr: string };
type Runner = (command: string, args: readonly string[], cwd: string) => CommandResult;

const runCommand: Runner = (command, args, cwd) => {
  const result = spawnSync(command, [...args], { cwd, encoding: 'utf8', timeout: 240_000, maxBuffer: 4 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? '', stderr: `${result.stderr ?? ''}${result.error?.message ?? ''}` };
};

export function needsConductorMapRefresh(changedFiles: readonly string[]): boolean {
  return changedFiles.some((file) => file.startsWith(CELLS) && file.endsWith('.md')) && !changedFiles.includes(MAP);
}

function requireOk(result: CommandResult, label: string): string {
  if (result.status !== 0) throw new Error(`${label}: ${result.stderr || result.stdout || `exit ${result.status}`}`);
  return result.stdout.trim();
}

/** After a fragment-only PR lands, open a generated-only follow-up from the fresh main tree. */
export async function openConductorMapRefreshPr(sourcePr: number, cwd: string, runner: Runner = runCommand): Promise<string | undefined> {
  if (!Number.isSafeInteger(sourcePr) || sourcePr < 1) throw new Error('source PR number must be positive');
  const viewed = JSON.parse(requireOk(runner('gh', ['pr', 'view', String(sourcePr), '--json', 'state,mergeCommit'], cwd), 'read source PR')) as {
    state?: string; mergeCommit?: { oid?: string } | null;
  };
  const mergeSha = viewed.mergeCommit?.oid;
  if (viewed.state !== 'MERGED' || !mergeSha || !/^[0-9a-f]{40,64}$/i.test(mergeSha)) throw new Error(`source PR #${sourcePr} merge receipt unavailable`);
  const branch = `docs/conductor-map-after-${sourcePr}-${mergeSha.slice(0, 8)}`;
  requireOk(runner('git', ['fetch', '--quiet', 'origin', 'main'], cwd), 'fetch main');
  const existing = runner('gh', ['pr', 'list', '--state', 'open', '--head', branch, '--json', 'url'], cwd);
  const existingUrl = existing.status === 0
    ? (JSON.parse(existing.stdout || '[]') as Array<{ url?: string }>)[0]?.url
    : undefined;
  if (existing.status !== 0 && existing.status !== null) throw new Error(`find existing conductor-map PR: ${existing.stderr || existing.stdout}`);
  if (existing.status === null) throw new Error(`find existing conductor-map PR: ${existing.stderr || existing.stdout}`);

  const tempRoot = mkdtempSync(join(tmpdir(), 'conductor-map-refresh-'));
  const worktree = join(tempRoot, 'tree');
  let worktreeAdded = false;
  let branchCreated = false;
  try {
    if (existingUrl) {
      requireOk(runner('git', ['fetch', '--quiet', 'origin', branch], cwd), 'fetch existing generated-map branch');
      requireOk(runner('git', ['worktree', 'add', '-b', branch, worktree, `origin/${branch}`], cwd), 'open existing generated-map worktree');
    } else {
      requireOk(runner('git', ['worktree', 'add', '-b', branch, worktree, 'origin/main'], cwd), 'create main worktree');
    }
    worktreeAdded = true;
    branchCreated = true;
    let url = existingUrl;
    if (!url) {
      requireOk(runner('bun', ['scripts/generate-conductor-cell-map.ts'], worktree), 'generate conductor cell map');
      requireOk(runner('bun', ['scripts/generate-conductor-cell-map.ts', '--check'], worktree), 'check conductor cell map');
      const diff = runner('git', ['diff', '--quiet', '--', MAP], worktree);
      if (diff.status === 0) return undefined;
      if (diff.status !== 1) throw new Error(`inspect generated map diff: ${diff.stderr || diff.stdout}`);
      requireOk(runner('git', ['add', '--', MAP], worktree), 'stage generated map');
      requireOk(runner('git', ['-c', 'user.name=elanous docs', '-c', 'user.email=docs@localhost', 'commit', '-m', `docs: refresh conductor map after #${sourcePr}`], worktree), 'commit generated map');
      requireOk(runner('git', ['push', 'origin', `HEAD:${branch}`], worktree), 'push generated-map branch');
      const bodyPath = join(tempRoot, 'body.md');
      writeFileSync(bodyPath, `## Situation\nPR #${sourcePr} landed new conductor cell fragments.\n\n## Complication\nThe shared §8 view is generated after source-only PRs land to keep their diffs independent.\n\n## Question\nHow does the published map catch up with the merged fragments?\n\n## Answer\nThis generated-only PR refreshes ${MAP} from current main. It receives a Terra review and is registered on the serialized land queue only when must-fix findings are zero.\n\n## Evidence\nThe generator and read-only --check passed in a fresh main worktree.\n`);
      url = requireOk(runner('gh', ['pr', 'create', '--base', 'main', '--head', branch,
        '--title', `docs: refresh conductor map after #${sourcePr}`, '--body-file', bodyPath], cwd), 'open generated-map PR');
    }

    const prNumber = /\/pull\/(\d+)(?:\D|$)/.exec(url ?? '')?.[1];
    if (!prNumber) throw new Error(`generated-map PR URL has no number: ${url ?? ''}`);
    const pr = JSON.parse(requireOk(runner('gh', ['pr', 'view', prNumber, '--json', 'state,headRefName,headRefOid'], cwd), 'read generated-map PR')) as {
      state?: string; headRefName?: string; headRefOid?: string;
    };
    const head = pr.headRefOid?.toLowerCase();
    if (pr.state !== 'OPEN' || pr.headRefName !== branch || !head || !/^[0-9a-f]{40}$/.test(head))
      throw new Error(`generated-map PR identity mismatch: #${prNumber} state=${pr.state} branch=${pr.headRefName} head=${pr.headRefOid}`);
    const worktreeHead = requireOk(runner('git', ['rev-parse', 'HEAD'], worktree), 'read generated-map worktree head').toLowerCase();
    if (worktreeHead !== head) throw new Error(`generated-map worktree head differs from PR #${prNumber}`);
    if (!existsSync(join(worktree, 'node_modules')) && existsSync(join(cwd, 'node_modules')))
      symlinkSync(join(cwd, 'node_modules'), join(worktree, 'node_modules'), 'dir');
    // REVIEW-MIX-CLAUDE-ACP-HALF: no reviewer flag — `self review` asks graphs/policies/review-mix.yaml (terra | claude-acp).
    const reviewOutput = requireOk(runner('bun', ['bin/elanous.mjs', 'self', 'review', prNumber,
      '--json', '--save', `conductor-map-refresh-${prNumber}`], worktree), 'review generated-map PR');
    const review = JSON.parse(reviewOutput) as { verdict?: string; mustFix?: unknown[]; headCommit?: string };
    if (!['pass', 'warn'].includes(review.verdict ?? '') || !Array.isArray(review.mustFix) || review.mustFix.length !== 0 || review.headCommit?.toLowerCase() !== head)
      throw new Error(`generated-map PR review is not enqueueable: verdict=${review.verdict} mustFix=${review.mustFix?.length ?? 'missing'} head=${review.headCommit ?? 'missing'}`);
    // OP-EMERGENCY-ENQUEUE-GRAPH: the train's own verdict through the OP enqueue graph (land-enqueue.sh retired — its own review rules).
    const enqueue = requireOk(runner('bun', ['bin/elanous.mjs', 'graph', 'run', 'graphs/land/op-emergency-enqueue.yaml', '--input',
      JSON.stringify({ pr: Number(prNumber), head, by: 'OP' })], cwd), 'enqueue generated-map PR');
    if (!/: done \(/.test(enqueue))
      throw new Error(`op-emergency-enqueue did not queue generated-map PR #${prNumber} head`);
    return url;
  } finally {
    if (worktreeAdded) runner('git', ['worktree', 'remove', '--force', worktree], cwd);
    if (branchCreated) runner('git', ['branch', '-D', branch], cwd);
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

/** A repair gets another attempt only while its target PR is observable and open. */
export function requireOpenConductorRepair(pr: number, view: (pr: number) => { state: string; head: string } | null): string {
  const target = view(pr);
  if (!target) throw new Error(`PR #${pr} did not respond`);
  if (target.state !== 'OPEN') throw new Error(`PR #${pr} is ${target.state}`);
  if (!/^[0-9a-f]{40}$/i.test(target.head)) throw new Error(`PR #${pr} returned no valid head`);
  return target.head;
}

/** The build a revived goal waits for: the oldest installed one that holds the named commit. */
export function buildForFix(fix: string, stateRoot: string, holds: (fix: string, build: string) => boolean): string {
  if (!/^[0-9a-f]{40}$/iu.test(fix)) throw new Error('--needs takes the full 40-character commit that holds the fix');
  const { oldestBuildWith, versionState } = require('../worker/fleet-placement-version.js') as typeof import('../worker/fleet-placement-version.js');
  const installs = versionState(stateRoot).installs ?? [];
  const build = oldestBuildWith(installs, sha => holds(fix, sha));
  if (!build) throw new Error(installs.length ? `no installed build holds ${fix.slice(0, 12)} yet (the last one is ${installs[0]!.slice(0, 12)})` : 'HQ has no record of an installed build');
  return build;
}

export function reviveConductorGoal(id: string, by: string, fix?: string): Promise<void> {
  const { liveDeps, reviveCardedGoalInTurn } = require('../kit/fleet-conductor/graph-nodes.js') as typeof import('../kit/fleet-conductor/graph-nodes.js');
  const { effectiveStateRoot } = require('../instance/resolve.js') as typeof import('../instance/resolve.js');
  const stateRoot = effectiveStateRoot();
  const { assertMsgPostLedgerWriteAllowed } = require('../msg/ledger-write-hq-guard.js') as typeof import('../msg/ledger-write-hq-guard.js');
  assertMsgPostLedgerWriteAllowed({ ledgerRoot: stateRoot });
  const deps = liveDeps({ input: { vars: { stateRoot } } });
  const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
  const needs = fix === undefined ? undefined : buildForFix(fix, stateRoot, (a, b) =>
    spawnSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: deps.policy.ship.cwd, stdio: 'ignore', timeout: 20_000 }).status === 0); // wait-reason: one local git read
  return reviveCardedGoalInTurn(deps, id, by, pr => requireOpenConductorRepair(pr, deps.ports.prView), 90_000, needs); // not-policy: longer than any one step of a round held the ledger on 12-30 (67 s)
}

/** `eln autopilot goal repair` on the live conductor ledger. Waits for its turn between two nodes of a running conductor. */
/** REPAIR-MANY-REST-LIST: the open PRs and their heads from one paged REST list (100 a page) · null = the list could not be read. */
export function parseOpenPrPages(text: string): Map<number, { head: string; isDraft: boolean }> | null {
  try {
    const pages = JSON.parse(text) as unknown;
    if (!Array.isArray(pages)) return null;
    const out = new Map<number, { head: string; isDraft: boolean }>();
    for (const p of pages.flat() as { number?: unknown; draft?: unknown; head?: { sha?: unknown } }[]) {
      if (typeof p?.number === 'number' && typeof p.head?.sha === 'string') out.set(p.number, { head: p.head.sha, isDraft: p.draft === true });
    }
    return out;
  } catch { return null; }
}

export async function repairConductorGoals(asks: readonly { pr: number; head: string; why: string; by: string }[]): Promise<import('../kit/fleet-conductor/repair-again.js').RepairAgain[]> {
  const { liveDeps } = await import('../kit/fleet-conductor/graph-nodes.js');
  const { repairAgainManyDoor } = await import('../kit/fleet-conductor/repair-again.js');
  const { effectiveStateRoot } = await import('../instance/resolve.js');
  const { seatStateRoot } = await import('../seat/seat-identity.js');
  const { assertMsgPostLedgerWriteAllowed } = await import('../msg/ledger-write-hq-guard.js');
  const { runGhCliWithResult } = await import('../git-fs/gh-cli.js');
  const stateRoot = effectiveStateRoot(), seatState = process.env.ELANOUS_SEAT_STATE ?? seatStateRoot();
  assertMsgPostLedgerWriteAllowed({ ledgerRoot: stateRoot });
  const d = liveDeps({ input: { vars: { stateRoot } } });
  // REPAIR-MANY-REST-LIST: one paged REST list instead of one GraphQL `pr view` per PR (12-23 a list of 24 used up a seat's hourly
  // GraphQL budget and every ask came back «could not be read»). A PR not in the list is not open. No list = each PR is read as before.
  const listed = asks.length > 1 ? runGhCliWithResult(['api', '--paginate', '--slurp', '/repos/{owner}/{repo}/pulls?state=open&per_page=100'],
    { cwd: d.policy.ship.cwd.replace('{seatState}', seatState), timeoutMs: 40_000 }) : null; // not-policy: under the caller's 60 s door bound
  const open = listed?.ok ? parseOpenPrPages(listed.stdout.toString('utf8')) : null;
  const deps = open ? { ...d, ports: { ...d.ports, prView: (pr: number) => {
    const o = open.get(pr);
    return o ? { state: 'OPEN', isDraft: o.isDraft, head: o.head } : d.ports.prView(pr);
  } } } : d;
  return repairAgainManyDoor(deps, asks, seatState, 45_000); // not-policy: under the caller's 60 s door bound
}

export async function repairConductorGoal(ask: { pr: number; head: string; why: string; by: string }): Promise<import('../kit/fleet-conductor/repair-again.js').RepairAgain> {
  const { liveDeps } = await import('../kit/fleet-conductor/graph-nodes.js');
  const { repairAgainDoor } = await import('../kit/fleet-conductor/repair-again.js');
  const { effectiveStateRoot } = await import('../instance/resolve.js');
  const { seatStateRoot } = await import('../seat/seat-identity.js');
  const { assertMsgPostLedgerWriteAllowed } = await import('../msg/ledger-write-hq-guard.js');
  const stateRoot = effectiveStateRoot();
  assertMsgPostLedgerWriteAllowed({ ledgerRoot: stateRoot });
  return repairAgainDoor(liveDeps({ input: { vars: { stateRoot } } }), ask, process.env.ELANOUS_SEAT_STATE ?? seatStateRoot(), 45_000); // not-policy: under the caller's 60 s door bound
}
