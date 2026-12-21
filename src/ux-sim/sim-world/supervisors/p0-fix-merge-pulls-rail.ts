import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { repairReconcileDeps } from '../../../cli/land-graph-cli.js';
import { pullRailForLanding } from '../../../cli/rail-ledger-cli.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { installJsonCommit } from '../../../land-graph/rail-watch.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, setTriggerStage, tickTriggers, triggersForEvent } from '../../../loops/trigger-registry.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { reconcileMergedLandRepairCells } from '../../../../scripts/release-loop/repair-pr-landed.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const version = '0.4.12';
const pr = 43850; // Incident under replay.
const id = `LAND-REPAIR-${pr}`;

export async function runRepairRailReplay(universe: string, seed: number) {
  const prev = getElanousConfigDirOverride();
  setElanousConfigDir(universe, 'programmatic');
  try {
    const repo = join(universe, 'repo');
    const install = join(universe, 'install');
    mkdirSync(repo, { recursive: true });
    mkdirSync(install, { recursive: true });
    const git = (...args: string[]) => {
      const result = runGitCommand(repo, args);
      if (result.status !== 0) throw new Error(result.stderr);
      return result.stdout.trim();
    };
    git('init', '-q');
    const commit = (message: string) => {
      git('-c', 'user.name=Rail Replay', '-c', 'user.email=rail@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '-q', '--allow-empty', '-m', `${message} ${seed}`);
      return git('rev-parse', 'HEAD');
    };
    const old = commit('Before the repair');
    const merge = commit('Squash merge of the repair');
    const later = commit('Following landing');
    const writeInstall = (commitSha: string) => writeFileSync(join(install, 'install.json'), JSON.stringify({ commit: commitSha.slice(0, 12) }));
    writeInstall(old);

    setBoard({ to: version, by: 'OP', cause: 'rail replay' });
    addItem(version, { id, title: 'Repair landing', priority: 'P0', doneCriterion: 'Installed build contains the merge' });
    const now = new Date(Date.UTC(2026, 11, 7, 5, seed));
    const receipt = { title: 'Routine-looking landing', body: `Cell: **${id}** (board ${version})`, state: 'MERGED', baseRefName: 'main', mergedAt: now.toISOString(), mergeCommit: { oid: merge } };
    const { repairReconcile } = repairReconcileDeps({ root: repo, slug: null }, repo, {
      readPr: () => receipt,
      installedSha: () => installJsonCommit(install),
    });
    const reconcile = () => reconcileMergedLandRepairCells({
      board: repairReconcile!.board,
      markDone: repairReconcile!.markDone,
      prStatus: repairReconcile!.prStatus ?? (() => receipt),
    });
    const before = await reconcile();
    const beforeStatus = listChecklist(version).items.find(item => item.id === id)?.status;

    const db = openTriggerRegistry(universe, root);
    try {
      const rail = readTriggerDecl('graphs/ops/rail.yaml', root);
      registerTrigger(db, rail, { now: new Date(now.getTime() - 1), packageRoot: root });
      setTriggerStage(db, rail.graphId, 'live', now);
      const ledger = triggerEventLedgerPath(universe);
      const matching: string[] = [];
      const emit = (args: readonly string[]) => {
        const topic = args[3]!;
        const data = Object.fromEntries(args.slice(5, -1).map(arg => arg.split(/=(.*)/u).slice(0, 2)));
        const row = appendTriggerEvent(ledger, topic, data, now);
        matching.push(...triggersForEvent(listTriggers(db), ledger, row, text => text.replaceAll('{stateRoot}', universe)));
        return matching.includes(rail.graphId);
      };
      const ignored = await pullRailForLanding(pr, { ...receipt, body: '' }, repo, { emit });
      const wrongBase = await pullRailForLanding(pr, { ...receipt, baseRefName: 'other' }, repo, { emit });
      const landing = seed % 2 === 0 ? { ...receipt, title: 'RLA-GATE-REPAIR replay repair', body: '' } : receipt;
      const requested = await pullRailForLanding(pr, { ...landing, labels: [{ name: 'CEO-urgent' }] }, repo, { emit });
      const dispatched: string[] = [];
      for (const graphId of matching) {
        await tickTriggers(db, {
          now: () => now,
          vars: { stateRoot: universe, seatState: universe },
          probes: { ...defaultConditionProbes(), now: () => now, mtimeMs: () => now.getTime(), facts: () => ({}) },
          runGraph: async (decl, _input, runId) => {
            dispatched.push(decl.graphId);
            return { status: 'done', runId };
          },
          postCard: async () => 'sim-card',
          scheduleAction: async () => {},
        }, { only: graphId });
      }
      const events = readFileSync(ledger, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { mergeSha: string });
      // The graph dispatch alone cannot close the cell. A later verified install can.
      const whileQueued = await reconcile();
      writeInstall(later);
      const after = await reconcile();
      const afterStatus = listChecklist(version).items.find(item => item.id === id)?.status;
      return {
        before: before.closed.length, beforeStatus, whileQueued: whileQueued.closed.length,
        ignored, wrongBase, requested, dispatched, eventCount: events.length, eventMatchesMerge: events[0]?.mergeSha === merge,
        after: after.closed.length, afterStatus,
      };
    } finally { db.close(); }
  } finally {
    resetElanousConfigDir();
    if (prev) setElanousConfigDir(prev, 'programmatic');
  }
}

export const expectedRepairRailReplay = {
  before: 0, beforeStatus: 'yellow' as const, whileQueued: 0,
  ignored: false, wrongBase: false, requested: true, dispatched: ['rail'], eventCount: 1, eventMatchesMerge: true,
  after: 1, afterStatus: 'done' as const,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'P0-FIX-MERGE-PULLS-RAIL',
  title: 'Repair merge wakes the rail and closes only after the install contains it',
  async run(ctx) {
    const result = await runRepairRailReplay(ctx.universeRoot, ctx.seed);
    ctx.recorder.event('repair-merge-rail-install', result);
    return JSON.stringify(result) === JSON.stringify(expectedRepairRailReplay)
      ? { ok: true }
      : { ok: false, reason: 'rail dispatch or install completion mismatch', diff: JSON.stringify(result) };
  },
}];
