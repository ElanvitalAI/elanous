import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  createRun, defaultHandCut, loadRun, readLedger, stepsFor, tickRelease, type ExecDeps,
} from '../../../release-loop/release-graph-exec.js';
import { admitLandingMerge } from '../../../self-implement/frozen-merges.js';
import { createTempGitRemote } from '../../temp-git-remote.js';
import type { SimWorldScenario } from '../types.js';
import { historicalEvidenceFailure } from './no-freeze-evidence.js';
import historicalEvidence from './release-0.4.5-evidence.json';

const graphs = join(import.meta.dir, '../../../../graphs');
const freezeBranch = /\b(?:freeze[-_]check|freeze_targets|(?<![\w-])frozen\s*:\s*hold)|(?:land(?:ing)?|rail)[_\s/-]+freez|(?:land(?:ing)?|rail)[_\s/-]+frozen|(?:landing|land|rail).{0,32}동결/i;

function graphViolations(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return graphViolations(path);
    if (!entry.isFile()) return [];
    return readFileSync(path, 'utf8').split('\n').flatMap((line, index) =>
      (freezeBranch.test(line) || (entry.name === 'rail.yaml' && /^\s*frozen\s*:/.test(line))) ? [`${path.slice(graphs.length + 1)}:${index + 1}`] : []);
  });
}

const obsoleteControl = /\b(?:landing|rail)[_\s-]+freez(?:e|ing)|\b(?:landing|rail)[_\s-]+frozen|--force-freeze|\bfreeze\s+(?:on|off)\b/i;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-NO-FREEZE-GUARD-8',
  title: 'Release runs, graph declarations and historical records satisfy the no-freeze contract',
  async run(ctx) {
    const violations = graphViolations(graphs);
    const historyFailure = historicalEvidenceFailure(historicalEvidence);
    ctx.recorder.event('release.graph-audit', { count: violations.length, violations });
    ctx.recorder.event('release.historical-evidence', { evidence: historicalEvidence, failure: historyFailure });
    for (const quick of [false, true]) {
      const recipe = quick ? 'quick' : 'full';
      const root = join(ctx.universeRoot, recipe);
      mkdirSync(root);
      const fixture = createTempGitRemote({ parent: root });
      try {
        const { git, seed, remote } = fixture;
        const version = '0.4.7';
        const clock = {
          rehearsalAt: '2026-12-07T00:00:00Z',
          cutAt: '2026-12-07T01:00:00Z',
          publishAt: '2026-12-07T05:00:00Z',
        };
        const now = new Date(clock.publishAt);
        const { checkout } = fixture;
        writeFileSync(join(seed, 'package.json'), JSON.stringify({ version: version + '-dev.0' }));
        git(seed, ['add', 'package.json']);
        git(seed, ['commit', '-m', 'Synthetic development version']);
        git(seed, ['push', remote, 'main']);
        const base = git(seed, ['rev-parse', 'HEAD']);
        git(checkout, ['fetch', 'origin']);
        git(checkout, ['config', 'user.name', 'Release simulation']);
        git(checkout, ['config', 'user.email', 'release-simulation@example.invalid']);
        git(checkout, ['checkout', '--detach', base]);
        writeFileSync(join(checkout, 'package.json'), JSON.stringify({ version }));
        git(checkout, ['add', 'package.json']);
        git(checkout, ['commit', '-m', 'Synthetic release cut']);
        const cut = git(checkout, ['rev-parse', 'HEAD']);
        writeFileSync(join(root, 'cut.sha'), cut + '\n');
        const releaseRef = 'refs/heads/release/' + version;
        git(seed, ['push', remote, base + ':refs/heads/development']);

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
          handCut: defaultHandCut({ worktree: () => checkout }),
          readNextNotes: () => '## What you get\nSynthetic publication.\n',
          detect: async () => null, post: () => 'synthetic-receipt',
          alive: pid => pid === publish?.pid,
          probes: {
            now: () => now, watch: async () => null, mtimeMs: () => null,
            readJson: () => ({ ok: true }), readLines: () => [],
            cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
            handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
          },
          start(step, command, log, receipt) {
            const pid = ++dispatches;
            if (obsoleteControl.test(command)) throw new Error('Obsolete control in dispatched step ' + step.id);
            if (step.id === 'publish') {
              if (publish || !/\brelease publish\b.*--yes\b/.test(command)) {
                throw new Error('Expected one live publication dispatch');
              }
              publish = { pid, receipt };
            } else if (step.id === 'cut-push') {
              const result = spawnSync('sh', ['-c', command], {
                env: { ...process.env, ...fixture.gitEnv }, encoding: 'utf8',
              });
              writeFileSync(log, result.stderr ?? '');
              writeFileSync(receipt, String(result.status ?? 1) + '\n');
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
        const adoptedCut = readLedger(root, version).find(row => row.kind === 'cut-adopted')?.sha;
        const pushedCut = git(remote, ['rev-parse', releaseRef]);
        if (adoptedCut !== cut || pushedCut !== cut) {
          return { ok: false, diff: recipe + ' recipe did not adopt and push the recorded cut' };
        }
        ctx.recorder.event('release.publication-started', { recipe, cutAdoptedAndPushed: true });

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
            ctx.recorder.event('release.landing-completed', { recipe, branch, advanced: true });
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
    const failures = [
      historyFailure,
      violations.length ? `Landing or rail freeze declarations in graphs/: ${violations.join(', ')}` : null,
    ].filter(Boolean);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
