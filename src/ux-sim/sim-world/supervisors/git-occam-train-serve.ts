import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState, type SnapshotTarget } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { GhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readSharedPrHeads, sharedMainFresh, type LivePaths } from '../../../land-graph/train/live.js';
import type { SimWorldScenario } from '../types.js';

const TARGET: SnapshotTarget = { slug: null };
const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const NOW = Date.parse('2026-12-07T12:00:00.000Z');
function policy(): GhGovernorPolicy {
  return { localGitLatest: { staleMaxSec: 5 * 60 } } as GhGovernorPolicy;
}

function pathsWith(state: LocalGitLatestState | null): LivePaths {
  const dir = mkdtempSync(join(tmpdir(), 'git-occam-scene-'));
  if (state) {
    const p = localGitLatestPath(dir, TARGET);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, `${JSON.stringify(state)}\n`);
  }
  return {
    seatState: dir, repo: dir, tools: dir, stateRoot: dir,
    ledgerFile: join(dir, 'train.jsonl'), predictorFile: join(dir, 'p.json'),
    knowhowFile: join(dir, 'k.md'), landLock: join(dir, 'land.lk'),
  };
}

function state(): LocalGitLatestState {
  return {
    v: 1, slug: null, repo: '/tmp/repo', mainRef: 'refs/remotes/origin/main', mainSha: MAIN,
    prRefPrefix: 'refs/remotes/origin/pr', prHeads: { '7': HEAD },
    lastOkAt: NOW - 1_000, lastTryAt: NOW - 1_000, lastError: null, lastFailure: null, lastRecovery: null,
    refreshes: 1, failures: 0,
  };
}

function gitFetches(marker: string): number {
  const r = spawnSync('ps', ['-ax', '-o', 'command='], { encoding: 'utf8' });
  return (r.stdout ?? '').split('\n').filter(line => /\bgit\b.*\bfetch\b/.test(line) && line.includes(marker)).length;
}

/** Real train-serve readers. A fresh shared snapshot answers the PR head and never spawns git fetch. */
export function observeSnapshot(): { head: string | null; mainFresh: boolean; fetches: number } {
  const paths = pathsWith(state());
  try {
    const head = readSharedPrHeads(paths, [7], NOW, policy()).get(7) ?? null;
    return { head, mainFresh: sharedMainFresh(paths, NOW, policy()), fetches: gitFetches(paths.stateRoot) };
  } finally {
    rmSync(paths.stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GIT-OCCAM-TRAIN-SERVE',
  title: 'Train serve reads a PR head from the shared snapshot and spawns no git fetch',
  async run(ctx) {
    const observed = observeSnapshot();
    ctx.recorder.event('git-occam.snapshot', observed);
    if (observed.head === HEAD && observed.mainFresh && observed.fetches === 0) return { ok: true };
    return {
      ok: false,
      reason: 'snapshot-miss',
      diff: `head=${observed.head} mainFresh=${observed.mainFresh} fetches=${observed.fetches}`,
    };
  },
}];
