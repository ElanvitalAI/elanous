// Repair spawn must report the merge error even when removing its worktree fails.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-5EBA6202-18699-1-REST-OPEN',
  title: 'Repair merge failures survive cleanup',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repair-repo');
    mkdirSync(repo, { recursive: true });
    const head = 'a'.repeat(40);
    let removed = false;
    let started = false;
    const host: ChildHarnessHost = {
      git: (_cwd, args) => {
        if (args[0] === 'worktree' && args[1] === 'add') { mkdirSync(args.at(-2)!, { recursive: true }); return ''; }
        if (args[0] === 'worktree' && args[1] === 'remove') { removed = true; throw new Error('cleanup disk error'); }
        if (args.includes('merge')) throw new Error('merge failed: conflict in important.ts');
        if (args[0] === 'rev-parse' && args[1] === '--git-common-dir') return repo;
        if (args[0] === 'rev-parse') return head;
        return '';
      },
      start: () => { started = true; throw new Error('must not start'); },
      rssBytes: () => null,
      prHead: () => ({ base: head, branch: 'repair/example', head, state: 'OPEN', crossRepository: false }),
    };
    const driver = createChildHarnessFleetDriver(host, { afterDone: null, env: {} });
    let refusal = '';
    try {
      await driver.spawn({ goal: 'repair', owner: 'sim', params: { repo, repairPr: 17, goalId: 'LAND-REPAIR-17' } }, loadWorkerFleetPolicy().drivers['child-harness']!, () => {});
    } catch (error) { refusal = error instanceof Error ? error.message : String(error); }
    const c1 = removed && !started && refusal === 'merge failed: conflict in important.ts';

    const bin = join(ctx.universeRoot, 'bin');
    mkdirSync(bin, { recursive: true });
    const fakeGit = join(bin, 'git');
    writeFileSync(fakeGit, '#!/bin/sh\nexit 1\n');
    chmodSync(fakeGit, 0o755);
    let fallback = '';
    try { realChildHarnessHost.git(repo, ['merge', 'target'], undefined, { PATH: bin }); }
    catch (error) { fallback = error instanceof Error ? error.message : String(error); }
    const c2 = fallback.includes('Command failed: git') && fallback.includes('merge target');
    if (!(c1 && c2)) return simWorldFailure(`C1: ${c1 ? 'pass' : `merge diagnostic lost: ${refusal}; cleanup attempted=${removed}; started=${started}`}; C2: ${c2 ? 'pass' : `empty-output merge has no command failure message: ${JSON.stringify(fallback)}`}`);
    ctx.recorder.event('repair-failure-diagnostics', { c1, c2 });
    return { ok: true };
  },
}];
