import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cutReleaseBranchForRun } from '../../../../scripts/release-loop/version-node.js';
import { beginLandingMerge, readLandingFreeze } from '../../../release-loop/landing-freeze.js';
import { createTempGitRemote } from '../../temp-git-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-NO-FREEZE-GUARD-3',
  title: 'Main can land during a release cut and a competing run cannot replace the pin',
  async run(ctx) {
    const { git, seed, checkout, remote, gitEnv, cleanup } = createTempGitRemote();
    const version = '0.4.7';
    const branch = `refs/heads/release/${version}`;
    const readRef = (ref: string) => git(remote, ['rev-parse', ref]);
    const versionAt = (ref: string): string =>
      JSON.parse(git(remote, ['show', `${ref}:package.json`])).version;

    // The production cut invokes Git directly. Give it the fixture's file-only transport
    // and keep the override synchronous so another scene cannot inherit it.
    const previousGitEnv = Object.fromEntries(Object.keys(gitEnv).map((key) => [key, process.env[key]]));
    try {
      for (const [key, value] of Object.entries(gitEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      git(checkout, ['config', 'user.name', 'Release simulation']);
      git(checkout, ['config', 'user.email', 'release-simulation@example.invalid']);
      git(checkout, ['config', 'commit.gpgsign', 'false']);
      const writeDevVersion = (devVersion: string) => {
        writeFileSync(join(seed, 'package.json'), JSON.stringify({ name: 'fixture', version: devVersion }, null, 2));
        writeFileSync(join(seed, 'bun.lock'), JSON.stringify({ workspaces: { '': { version: devVersion, dependencies: {} } } }));
        git(seed, ['add', 'package.json', 'bun.lock']);
      };
      writeDevVersion('0.4.7-dev.0');
      git(seed, ['commit', '-m', 'Start development']);
      git(seed, ['push', 'origin', 'main']);
      const baseCommit = readRef('refs/heads/main');
      const now = new Date('2026-12-07T00:00:00Z');
      const deps = {
        root: ctx.universeRoot,
        freeze: () => readLandingFreeze(ctx.universeRoot, now),
        baseCommit,
        runId: 'release-owner',
      };
      let landed = '';
      let releaseRefAbsent = false;
      const cut = cutReleaseBranchForRun(checkout, version, {
        ...deps,
        install: () => {
          // Interleave the main landing after the cut is staged and before its ref is pushed.
          const guard = beginLandingMerge(ctx.universeRoot, now, ctx.universeRoot);
          try {
            if (guard.frozen) throw new Error('Main landing was frozen during the release cut');
            releaseRefAbsent = git(remote, ['for-each-ref', '--format=%(refname)', branch]) === '';
            writeDevVersion('0.4.7-dev.1');
            writeFileSync(join(seed, 'README.md'), 'Development continues during the release cut.\n');
            git(seed, ['add', 'README.md']);
            git(seed, ['commit', '-m', 'Land development change']);
            git(seed, ['push', 'origin', 'main']);
            landed = git(seed, ['rev-parse', 'HEAD']);
          } finally {
            guard.end();
          }
        },
      });
      const mainLanded = !!landed && landed !== baseCommit && readRef('refs/heads/main') === landed;
      const devVersion = versionAt('refs/heads/main');
      ctx.recorder.event('main-landed-during-cut', { landed: mainLanded, releaseRefAbsent, devVersion });
      if (!mainLanded || !releaseRefAbsent || devVersion !== '0.4.7-dev.1') {
        return { ok: false, diff: 'Development did not land on main while the release cut was in progress' };
      }

      const noInstall = () => { throw new Error('Existing release cut attempted another install'); };
      const retried = cutReleaseBranchForRun(checkout, version, { ...deps, baseCommit: landed, install: noInstall });
      let refused = false;
      try {
        cutReleaseBranchForRun(checkout, version, {
          ...deps, baseCommit: landed, runId: 'competing-release', install: noInstall,
        });
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('refusing to replace a foreign release branch')) throw error;
        refused = true;
      }

      const reused = retried.existing === true && retried.commit === cut.commit;
      const pinPreserved = !!cut.commit && readRef(branch) === cut.commit &&
        readRef(`${branch}^`) === baseCommit && versionAt(branch) === version;
      const mainPreserved = readRef('refs/heads/main') === landed;
      ctx.recorder.event('release-identity-checked', { reused, refused, pinPreserved, mainPreserved });
      if (!reused || !refused || !pinPreserved || !mainPreserved) {
        return { ok: false, diff: 'A retry or competing run violated the pinned release identity' };
      }
      return { ok: true };
    } finally {
      for (const [key, value] of Object.entries(previousGitEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      cleanup();
    }
  },
}];
