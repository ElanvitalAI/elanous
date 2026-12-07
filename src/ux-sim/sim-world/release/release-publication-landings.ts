import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  createRun, loadRun, readLedger, stepsFor, tickRelease, type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import { admitLandingMerge } from '../../../self-implement/frozen-merges.js';
import { createTempGitRemote } from '../../temp-git-remote.js';
import type { SimWorldScenario } from '../types.js';

const obsoleteControl = /\b(?:landing|rail)[_\s-]+freez(?:e|ing)|\b(?:landing|rail)[_\s-]+frozen|--force-freeze|\bfreeze\s+(?:on|off)\b/i;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-NO-FREEZE-GUARD-6',
  title: 'Both release plans permit development and main landings during publication',
  async run(ctx) {
    for (const quick of [false, true]) {
      const recipe = quick ? 'quick' : 'full';
      const root = join(ctx.universeRoot, recipe);
      mkdirSync(root);
      const fixture = createTempGitRemote();
      try {
        const { git, seed, remote } = fixture;
        const version = '0.4.7';
        const clock = {
          rehearsalAt: '2026-12-07T00:00:00Z',
          cutAt: '2026-12-07T01:00:00Z',
          publishAt: '2026-12-07T05:00:00Z',
        };
        const now = new Date(clock.publishAt);
        const cut = git(remote, ['rev-parse', 'refs/heads/main']);
        const releaseRef = 'refs/heads/release/' + version;
        git(seed, ['push', remote, cut + ':' + releaseRef]);
        git(seed, ['push', remote, cut + ':refs/heads/development']);

        const planOptions = {
          seatState: root, repo: fixture.checkout, worktree: fixture.checkout,
          instanceRoot: root, pregateHosts: [basename(ctx.universeRoot)],
        };
        const state = createRun(root, {
          version, quick, clock, notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep'),
        }, now, planOptions);
        const plan = stepsFor(state, planOptions);
        const legacy = plan.find(step => obsoleteControl.test(JSON.stringify(step)));
        if (legacy) return { ok: false, diff: recipe + ' recipe contains obsolete control in ' + legacy.id };
        ctx.recorder.event('release.recipe-checked', { recipe, steps: plan.map(step => step.id) });

        // The graph dispatches its real commands. The simulator supplies their receipts,
        // holding the publish receipt until both landings have completed.
        let publish: { pid: number; receipt: string } | undefined;
        let dispatches = 0;
        const deps: ExecDeps = {
          stateRoot: root, planOptions, now: () => now, mode: () => 'live',
          readNextNotes: () => '## What you get\nSynthetic publication.\n',
          detect: async () => null, post: () => 'synthetic-receipt',
          alive: pid => pid === publish?.pid,
          probes: {
            now: () => now, watch: async () => null, mtimeMs: () => null,
            readJson: () => ({ ok: true }), readLines: () => [],
            cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
            handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
          },
          start(step, command, _log, receipt) {
            const pid = ++dispatches;
            if (obsoleteControl.test(command)) throw new Error('Obsolete control in dispatched step ' + step.id);
            if (step.id === 'publish') {
              if (publish || !/\brelease publish\b.*--yes\b/.test(command)) {
                throw new Error('Expected one live publication dispatch');
              }
              publish = { pid, receipt };
            } else {
              writeFileSync(receipt, '0\n');
            }
            return pid;
          },
        };

        for (let tick = 0; tick < plan.length && !publish; tick++) {
          const result = await tickRelease(version, deps);
          if (result.hardStop || result.done) break;
        }
        if (!publish || loadRun(root, version)?.steps.publish.status !== 'running') {
          return { ok: false, diff: recipe + ' recipe did not start publication' };
        }
        ctx.recorder.event('release.publication-started', { recipe, cut });

        for (const branch of ['development', 'main']) {
          const ref = 'refs/heads/' + branch;
          const before = git(remote, ['rev-parse', ref]);
          const admission = admitLandingMerge(null, root, {}, undefined, { prodFreezeRoot: root });
          if (admission.kind !== 'merge') {
            return { ok: false, diff: branch + ' landing was refused during ' + recipe + ' publication' };
          }
          try {
            git(seed, ['checkout', '--detach', before]);
            git(seed, ['commit', '--allow-empty', '-m', 'Land ' + branch + ' change']);
            const head = git(seed, ['rev-parse', 'HEAD']);
            git(seed, ['push', remote, head + ':' + ref]);
            if (head === before || git(remote, ['rev-parse', ref]) !== head) {
              return { ok: false, diff: branch + ' did not advance during ' + recipe + ' publication' };
            }
            ctx.recorder.event('release.landing-completed', { recipe, branch, before, head });
          } finally {
            admission.end();
          }
        }

        writeFileSync(publish.receipt, '0\n');
        const result = await tickRelease(version, deps);
        const status = loadRun(root, version)?.steps.publish.status;
        const cutPreserved = git(remote, ['rev-parse', releaseRef]) === cut;
        ctx.recorder.event('release.publication-completed', { recipe, status, cutPreserved });
        if (result.hardStop || status !== 'done' || !cutPreserved ||
            obsoleteControl.test(JSON.stringify(readLedger(root, version)))) {
          return { ok: false, diff: recipe + ' recipe failed to close publication cleanly on its original cut' };
        }
      } finally {
        fixture.cleanup();
      }
    }
    return { ok: true };
  },
}];
