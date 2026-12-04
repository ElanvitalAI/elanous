// WORKTREE-LEDGER-ALL-PATHS — exercise the default steward against the scattered legacy roots.
import { existsSync, mkdirSync, rmSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runDiskSteward } from '../../../disk-steward/steward.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORKTREE-LEDGER-ALL-PATHS',
  title: 'Worktrees converge to one location and no seven-day inactive trees remain',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home');
    // Independent legacy-location fixtures: no manual reclaim requests or injected target list.
    const trees = [
      'elanous-hq/work/a', 'elanous-hq/worktrees/b', 'work/c', 'worktrees/d',
      'source/worktrees/e', '.elanous/worktrees/run/f', '.elanous/graph-runs/run/tree-g',
      '.cache/job-wt', 'seat-state/op/train-artifacts',
    ].map((path) => join(home, path));
    const now = new Date('2026-12-10T12:00:00Z');
    const old = new Date('2026-12-02T12:00:00Z');
    for (const tree of trees) {
      mkdirSync(tree, { recursive: true });
      utimesSync(tree, old, old);
    }
    const active = join(home, 'elanous-hq/worktrees/active');
    mkdirSync(active, { recursive: true });
    const stateDir = join(ctx.universeRoot, 'steward');
    const previousHome = process.env.HOME;
    process.env.HOME = home;
    let result: Awaited<ReturnType<typeof runDiskSteward>>;
    try {
      result = await runDiskSteward({ apply: true }, {
      stateDir, ledgerPath: join(stateDir, 'requests.jsonl'), now: () => now,
      listOpenPrs: () => ({ ok: true, value: { heads: new Set(), shas: new Set() } }),
      listLiveDirectories: () => ({ ok: true, value: [] }),
      readTree: () => ({ branch: 'fixture', sha: 'fixture' }),
      isOwnerLive: () => false, protectedRoots: [], isReleaseWindow: () => false,
      git: () => ({ status: 0, stdout: '', stderr: '' }), sleep: async () => {},
      removeDir: (path) => {
        if (!trees.includes(path)) return { ok: false, error: 'outside fixture' };
        rmSync(path, { recursive: true, force: true });
        return { ok: true };
      },
      });
    } finally {
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
    }
    const remaining = trees.filter(existsSync);
    const locations = new Set([...remaining, ...(existsSync(active) ? [active] : [])].map(dirname)).size;
    const stale = remaining.length;
    const oneLocation = existsSync(active) && locations === 1;
    const noStale = stale === 0;
    ctx.recorder.event('worktree-ledger-observed', { outcome: result.outcome, considered: result.considered, reclaimed: result.reclaimed, locations, stale });
    ctx.recorder.event('done-when-one-location', { expected: 1, actual: locations, ok: oneLocation });
    ctx.recorder.event('done-when-seven-day-inactive-zero', { expected: 0, actual: stale, ok: noStale });
    if (!oneLocation) return { ok: false, reason: 'default steward does not consolidate scattered worktree locations', diff: `worktree locations: expected 1, actual ${locations}` };
    if (!noStale) return { ok: false, reason: 'default steward does not reclaim seven-day inactive worktrees', diff: `seven-day inactive worktrees: expected 0, actual ${stale}` };
    return { ok: true };
  },
}];
