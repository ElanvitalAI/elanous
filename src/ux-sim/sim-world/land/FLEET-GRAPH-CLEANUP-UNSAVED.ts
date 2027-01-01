// FLEET-GRAPH-CLEANUP-UNSAVED — the real goal-to-main cleanup door, with synthetic conductor snapshots.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFlowLedger, liveFlowPorts, runGoalFlow } from '../../../land-graph/goal-flow/live.js';
import type { FlowPorts, FlowRow } from '../../../land-graph/goal-flow/index.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const RESOURCES = ['folder', 'seat', 'key', 'lease', 'branch'] as const;
const RETAINED = 'retained';
const RECHECK = '; recheck the conductor and resource ownership before cleanup.';

type Fixture = {
  readonly repo: string;
  readonly worktree: string;
  readonly keyFile: string;
  readonly lease: string;
  readonly branch: string;
  readonly mainHead: string;
  readonly uncollectedHead?: string;
};

const git = (cwd: string, args: readonly string[]): string => execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();

function fixture(root: string, active: boolean): Fixture {
  const repo = join(root, 'repo');
  const worktree = join(root, 'worktree');
  const keyFile = join(root, 'loop-agents', 'fleet-conductor', 'keys', 'g.json');
  const lease = join(root, 'nexus', 'cell-writer-leases.jsonl');
  const branch = 'goal-g-branch';
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-b', 'main']);
  git(repo, ['config', 'user.email', 'sim@elanous.test']);
  git(repo, ['config', 'user.name', 'Sim']);
  writeFileSync(join(repo, 'README.md'), 'fixture\n');
  git(repo, ['add', 'README.md']);
  git(repo, ['commit', '-m', 'init']);
  const mainHead = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['worktree', 'add', '-b', branch, worktree, mainHead]);
  if (!active) {
    writeFileSync(join(worktree, 'uncollected.txt'), 'this commit is not held elsewhere\n');
    git(worktree, ['add', 'uncollected.txt']);
    git(worktree, ['commit', '-m', 'uncollected']);
  }
  mkdirSync(join(repo, 'graphs', 'policies'), { recursive: true });
  writeFileSync(join(repo, 'graphs', 'policies', 'fleet-conductor.yaml'), 'cleanup:\n  rebuildable_ignored_path_parts:\n    - .cache\n');
  mkdirSync(join(root, 'loop-agents', 'fleet-conductor', 'keys'), { recursive: true });
  mkdirSync(join(root, 'nexus'), { recursive: true });
  writeFileSync(keyFile, '{"key":"fixture"}\n');
  writeFileSync(lease, JSON.stringify({ cell: 'g', worktree, endedAt: null }) + '\n');
  if (!active) writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'pr-terminal.json'), '{"7":{"state":"MERGED"}}\n');
  const uncollectedHead = active ? undefined : git(worktree, ['rev-parse', 'HEAD']);
  return { repo, worktree, keyFile, lease, branch, mainHead, ...(uncollectedHead ? { uncollectedHead } : {}) };
}

type LedgerRow = FlowRow & { run: string };

async function walk(root: string, fixtureData: Fixture, active: boolean, run: string): Promise<LedgerRow[]> {
  const goal = { id: 'g', pr: 7, status: active ? 'placed' : 'done', batch: 'b', worktree: fixtureData.worktree, keyFile: fixtureData.keyFile, ship: { branch: fixtureData.branch } };
  writeFileSync(join(root, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({
    goals: { g: goal }, batches: { b: { id: 'b', state: active ? 'placed' : 'harvested' } },
  }));
  const live = liveFlowPorts(root, fixtureData.repo, { pr: 7, wait: true }, run);
  const ports: FlowPorts = {
    ...live,
    implemented: async () => 7,
    headOf: async () => fixtureData.mainHead,
    gate: async () => ({ ok: true, evidence: 'synthetic pass' }),
    repair: async () => null,
    seats: async () => {},
    landed: async () => ({ ok: true, landed: true, evidence: 'synthetic landed' }),
    confirm: async () => ({ ok: true, evidence: 'synthetic confirmed' }),
    now: () => 0,
    sleep: async () => {},
  };
  const result = await runGoalFlow(ports, false);
  if (!result.green || result.run.path.at(-1) !== 'done') throw new Error(`goal flow did not finish: ${result.run.path.join('>')}`);
  return readFileSync(goalFlowLedger(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as FlowRow & { run: string });
}

function cleanupRows(rows: readonly LedgerRow[], run: string): FlowRow[] {
  return rows.filter(row => row.run === run && row.node === 'cleanup');
}

function allRetained(rows: readonly FlowRow[]): boolean {
  return rows.length === RESOURCES.length
    && JSON.stringify(rows.map(row => row.resource)) === JSON.stringify(RESOURCES)
    && rows.every(row => row.outcome === RETAINED && typeof row.why === 'string' && row.why.includes('Not removed:'));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-GRAPH-CLEANUP-UNSAVED',
  title: 'Active work and uncollected commits are never deleted and state the literal reason',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    try {
      const activeRoot = join(ctx.universeRoot, 'active');
      mkdirSync(join(activeRoot, 'loop-agents', 'fleet-conductor'), { recursive: true });
      const activeFixture = fixture(activeRoot, true);
      const activeRows = cleanupRows(await walk(activeRoot, activeFixture, true, 'active'), 'active');
      const activeReason = 'Not removed: the conductor still reports a placed body' + RECHECK;
      const activeOk = allRetained(activeRows)
        && activeRows.every(row => row.code === 'body-active' && row.why === activeReason)
        && existsSync(activeFixture.worktree) && existsSync(activeFixture.keyFile) && existsSync(activeFixture.lease)
        && git(activeFixture.repo, ['branch', '--list', activeFixture.branch]).includes(activeFixture.branch);
      ctx.recorder.event('cleanup.unsaved.active', {
        expected: { resources: [...RESOURCES], outcome: RETAINED, code: 'body-active', reason: activeReason },
        observed: activeRows.map(row => ({ resource: row.resource, outcome: row.outcome, code: row.code, why: row.why })),
        untouched: activeOk,
      });
      if (!activeOk) return { ok: false, reason: 'active work was not retained with the literal body-active reason', diff: JSON.stringify(activeRows) };

      const commitRoot = join(ctx.universeRoot, 'uncollected');
      mkdirSync(join(commitRoot, 'loop-agents', 'fleet-conductor'), { recursive: true });
      const commitFixture = fixture(commitRoot, false);
      const commitRows = cleanupRows(await walk(commitRoot, commitFixture, false, 'uncollected'), 'uncollected');
      const folder = commitRows.find(row => row.resource === 'folder');
      const commitReason = `Not removed: commit ${commitFixture.uncollectedHead} exists only in the ended work folder${RECHECK}`;
      const commitOk = allRetained(commitRows)
        && folder?.outcome === RETAINED && folder.code === 'commit-only-here' && folder.why === commitReason
        && existsSync(commitFixture.worktree) && existsSync(commitFixture.keyFile) && existsSync(commitFixture.lease)
        && git(commitFixture.repo, ['branch', '--list', commitFixture.branch]).includes(commitFixture.branch);
      ctx.recorder.event('cleanup.unsaved.uncollected', {
        expected: { folder: { outcome: RETAINED, code: 'commit-only-here', reason: commitReason }, resources: [...RESOURCES] },
        observed: commitRows.map(row => ({ resource: row.resource, outcome: row.outcome, code: row.code, why: row.why })),
        untouched: commitOk,
      });
      if (!commitOk) return { ok: false, reason: 'an uncollected commit was not retained with its literal reason', diff: JSON.stringify(commitRows) };
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'cleanup scene setup or the real graph entry point failed', diff: String(error).slice(0, 1500) };
    }
  },
}];
