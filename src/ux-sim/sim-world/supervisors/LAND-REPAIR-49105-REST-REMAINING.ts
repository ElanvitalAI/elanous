import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spotCatchupFixture } from '../../../res-graphs/spot-catchup.fixture.js';
import { catchupArg, loadSpotPolicy, spotNativePackages } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-49105-REST-REMAINING',
  title: 'Merged spot catch-up keeps pinned readiness and resumes an interrupted install',
  async run(ctx) {
    // Main behavior: readiness dependencies have exact pins and catch-up emits them at the real door.
    const policy = loadSpotPolicy();
    const args = catchupArg(policy, null);
    if (JSON.stringify(args.nativePackages) !== JSON.stringify(['node-pty@1.1.0', 'bufferutil@4.1.0'])
      || !args.aptPackages.every((pkg: string) => pkg.includes('='))) {
      return simWorldFailure(JSON.stringify({ nativePackages: args.nativePackages, aptPackages: args.aptPackages }), 'merged main readiness pins were not preserved');
    }
    let refused = false;
    try { spotNativePackages(['node-pty', 'unversioned-tool']); } catch (error) {
      refused = error instanceof Error && error.message === 'missing exact spot native pin: unversioned-tool';
    }
    if (!refused) return simWorldFailure('unversioned-native-package-was-accepted', 'new readiness modules must fail closed without an exact pin');

    // PR behavior: the real catch-up entry point fails during native install, then resumes the same checkout.
    const home = mkdtempSync(join(ctx.universeRoot, 'worker-'));
    const { run, repo, git, origin, addons } = spotCatchupFixture(home);
    const interrupt = join(home, 'interrupt');
    const adds = join(home, 'fleet-adds');
    writeFileSync(interrupt, '');
    const first = await run();
    assert.equal(first.status, 1);
    assert.match(first.stderr, /native install failed on spot-sim/);
    assert.equal(existsSync(adds), false);
    const head = git('-C', repo, 'rev-parse', 'HEAD');
    assert.equal(head, git('-C', origin, 'rev-parse', 'main'));
    const marker = join(git('-C', repo, 'rev-parse', '--absolute-git-dir'), 'before-restart');
    writeFileSync(marker, head);
    unlinkSync(interrupt);
    const resumed = await run();
    assert.equal(resumed.status, 0, resumed.stderr);
    assert.equal(readFileSync(marker, 'utf8'), head);
    assert.equal(readFileSync(adds, 'utf8'), 'add\n');
    for (const name of addons) assert.ok(existsSync(join(repo, 'node_modules', name, 'index.js')));
    ctx.recorder.event('land-repair-49105', { pr: 49105, first: first.status, resumed: resumed.status, head, pinned: args.nativePackages });
    return { ok: true };
  },
}];
