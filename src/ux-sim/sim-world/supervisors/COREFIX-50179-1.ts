// COREFIX-50179-1 — Finding 1: resolveOfficialWindowsInstaller preserves pre-existing same-name files and isolates concurrent runs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deployElanousRollout, resolveOfficialWindowsInstaller, type RolloutTarget } from '../../../office/elanous-rollout.js';
import { createSignedFeedFixture } from '../elan-organ/rollout-ps-boundary.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50179-1',
  title: 'Per-run staging path preserves existing same-name files and isolates concurrent rollouts',
  async run(ctx) {
    const feed = createSignedFeedFixture(ctx.universeRoot);
    const stagingDir = join(ctx.universeRoot, 'shared-staging');
    mkdirSync(stagingDir, { recursive: true });
    const existingPath = join(stagingDir, feed.exeName);
    const sentinel = 'EXISTING-ADMIN-FILE-MUST-SURVIVE';
    writeFileSync(existingPath, sentinel, 'utf8');

    const rejected = await resolveOfficialWindowsInstaller({
      stagingDir, expectedPublisher: feed.publisher, trustedKeys: [{ kid: feed.kid, spki: feed.spki }],
      fetch: feed.feedFetch, verifySignature: async () => ({ valid: false, reason: 'untrusted' }),
    });
    assert.equal(rejected.ok, false);
    assert.equal(existsSync(existingPath), true, 'pre-existing same-name file was deleted on verify failure');
    assert.equal(readFileSync(existingPath, 'utf8'), sentinel, 'pre-existing same-name file was overwritten on verify failure');

    const targets: readonly RolloutTarget[] = [{ id: 'pc-1', host: '10.30.0.101' }];
    const seenPaths: string[] = [];
    let releaseFirst!: () => void;
    const firstPaused = new Promise<void>((r) => { releaseFirst = r; });
    let firstEntered!: () => void;
    const waitFirstEntered = new Promise<void>((r) => { firstEntered = r; });
    const verify = async (p: string, pub: string) =>
      readFileSync(p, 'utf8').includes(`::SIG::${pub}`) ? { valid: true as const, publisher: pub, timestamped: true } : { valid: false as const, reason: 'invalid' };
    const succeedPs = (hold: boolean) => async (_f: string, args: string[], env: NodeJS.ProcessEnv) => {
      const p = args[args.indexOf('-InstallerPath') + 1]!;
      seenPaths.push(p);
      if (hold) { firstEntered(); await firstPaused; }
      assert.equal(existsSync(p), true, 'concurrent run deleted staged installer');
      return (JSON.parse(env.ELANOUS_ROLLOUT_TARGETS ?? '[]') as RolloutTarget[]).map((t) => JSON.stringify({
        targetId: t.id, host: t.host, status: 'succeeded', stage: 'complete', reason: 'installed', exitCode: 0, verifiedBeforeExecution: true, version: feed.version,
      })).join('\n');
    };

    const run1 = deployElanousRollout({ targets, stagingDir, expectedPublisher: feed.publisher, trustedKeys: [{ kid: feed.kid, spki: feed.spki }], fetch: feed.feedFetch, verifySignature: verify, runPowerShell: succeedPs(true) });
    await waitFirstEntered;
    const run2 = deployElanousRollout({ targets, stagingDir, expectedPublisher: feed.publisher, trustedKeys: [{ kid: feed.kid, spki: feed.spki }], fetch: feed.feedFetch, verifySignature: verify, runPowerShell: succeedPs(false) });
    const report2 = await run2;
    releaseFirst();
    const report1 = await run1;

    assert.equal(report1.status, 'succeeded');
    assert.equal(report2.status, 'succeeded');
    assert.notEqual(seenPaths[0], seenPaths[1], 'concurrent runs must use distinct per-run installer paths');
    assert.notEqual(dirname(seenPaths[0]!), stagingDir);
    assert.notEqual(dirname(seenPaths[1]!), stagingDir);
    assert.equal(existsSync(existingPath), true, 'pre-existing same-name file was deleted');
    assert.equal(readFileSync(existingPath, 'utf8'), sentinel, 'pre-existing same-name file was overwritten');
    ctx.recorder.event('office.rollout.staging', { uniquePaths: true, preservedExisting: true });
    return { ok: true };
  },
}];
