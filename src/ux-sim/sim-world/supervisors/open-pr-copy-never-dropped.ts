import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { readOpenPrSnapshot, readOpenPrSnapshotFile } from '../../../kit/gh-governor/open-pr-snapshot.js';
import type { SimWorldScenario } from '../types.js';

const copyScene: SimWorldScenario = {
  id: 'OPEN-PR-COPY-NEVER-DROPPED',
  title: 'An unreadable PR keeps the last complete open list',
  async run(ctx) {
    try {
      const stateRoot = join(ctx.universeRoot, 'state');
      const target = { slug: 'sim/repo' };
      const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
      let now = 0, unreadable = false;
      const run = (args: string[]) => ({ ok: true, exitCode: 0, stderr: '', stdout: JSON.stringify(args[0] === 'pr'
        ? unreadable ? [{ number: 7, headRefOid: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', title: 'kept' }]
          : [{ number: 7, headRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'kept', files: [{ path: 'src/kept.ts' }] }]
        : { data: { repository: { p7: null } }, errors: [{ path: ['repository', 'p7'] }] }) });
      const deps = { stateRoot, now: () => now, policy, run, sleep: () => {} };
      readOpenPrSnapshot(target, deps);
      unreadable = true;
      now = policy.snapshot.ttlSec * 1000 + 1;
      const kept = readOpenPrSnapshot(target, deps);
      assert.equal(kept.source, 'stale');
      assert.equal(kept.fetchedAt, 0);
      assert.deepEqual(kept.prs, [{ number: 7, headRefOid: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', title: 'kept', files: [{ path: 'src/kept.ts' }] }]);
      assert.equal(kept.skipped, undefined);
      assert.equal(readOpenPrSnapshotFile(stateRoot, target)?.prs.length, 1);
      ctx.recorder.event('complete-copy-kept', { prs: kept.prs.length });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'complete copy was not preserved', diff: String(error) }; }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  copyScene,
  { ...copyScene, id: 'GOAL-LAND-REPAIR-62616-PROOF' },
];
