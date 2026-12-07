import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  defaultHandCut, readLedger, saveRun, stepsFor, tickRelease, type ExecDeps, type ReleaseClock, type RunState,
} from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = '0.4.7';
const RELEASE_REF = 'refs/heads/release/0.4.7';
const CLOCK: ReleaseClock = {
  rehearsalAt: '2026-12-07T00:00:00Z',
  cutAt: '2026-12-07T01:00:00Z',
  publishAt: '2026-12-07T05:00:00Z',
};
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_DATE: CLOCK.cutAt,
  GIT_COMMITTER_DATE: CLOCK.cutAt,
  LC_ALL: 'C',
};

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV }).trim();
}

export const simWorldScenarios = [
  {
    id: 'RELEASE-NO-FREEZE-GUARD-5',
    title: 'Release graph adopts the recorded cut and protects the fixed release ref as main advances',
    async run(ctx) {
      const root = ctx.universeRoot;
      const worktree = join(root, 'cut');
      const remote = join(root, 'remote.git');
      mkdirSync(worktree);
      git(root, 'init', '-q', '--bare', remote);
      git(worktree, 'init', '-q', '-b', 'main');
      git(worktree, 'config', 'user.name', 'Release simulation');
      git(worktree, 'config', 'user.email', 'release-simulation@example.invalid');
      git(worktree, 'remote', 'add', 'origin', remote);
      const manifest = join(worktree, 'package.json');
      writeFileSync(manifest, '{"version":"0.4.7-dev.0"}\n');
      git(worktree, 'add', 'package.json');
      git(worktree, 'commit', '-qm', 'Base');
      const base = git(worktree, 'rev-parse', 'HEAD');
      git(worktree, 'switch', '-q', '--detach');
      writeFileSync(manifest, '{"version":"0.4.7"}\n');
      git(worktree, 'commit', '-qam', 'Cut');
      const cutSha = git(worktree, 'rev-parse', 'HEAD');
      writeFileSync(join(root, 'cut.sha'), cutSha + '\n');

      git(worktree, 'switch', '-q', 'main');
      git(worktree, 'commit', '-qm', 'Main advances', '--allow-empty');
      git(worktree, 'push', '-q', 'origin', 'main');
      const mainSha = git(remote, 'rev-parse', 'refs/heads/main');
      git(worktree, 'switch', '-q', '--detach', cutSha);
      ctx.recorder.event('release.cut-input', { base, cutSha, mainSha });

      const now = new Date(CLOCK.publishAt);
      // This scene starts with an existing hand cut. Seed its pending graph
      // state using a virtual dispatch target, independent of the host registry.
      const state: RunState = {
        version: VERSION, quick: true, clock: CLOCK, profile: 'quick-surgery',
        notesFile: join(root, 'notes.md'), prepDir: join(root, 'prepared'),
        createdAt: CLOCK.rehearsalAt, lastProgressAt: CLOCK.rehearsalAt, hardStop: null, steps: {},
      };
      const planOptions = {
        seatState: root, worktree, repo: worktree, instanceRoot: root, pregateHosts: [`sim-${VERSION}`],
      };
      const plan = stepsFor(state, planOptions);
      for (const step of plan) state.steps[step.id] = { status: 'pending' };
      saveRun(root, state);
      const obsolete = /(?:landing|rail)[-_\s]+freez(?:e|ing)|(?:landing|rail)[-_\s]+frozen|--force-freeze|\bfreeze\s+(?:on|off)\b/i;
      const legacyStep = plan.find(step => obsolete.test(JSON.stringify(step)));
      if (legacyStep) return { ok: false, diff: 'Obsolete control in release step ' + legacyStep.id };
      const push = plan.find(step => step.id === 'cut-push')?.cmd;
      if (!push) return { ok: false, diff: 'The release-ref push is missing from the plan' };

      const started: string[] = [];
      let prepareArgs: string[] = [];
      const cards: string[] = [];
      const deps: ExecDeps = {
        stateRoot: root, planOptions, now: () => now, mode: () => 'live',
        handCut: defaultHandCut({ worktree: () => worktree }),
        readNextNotes: () => '## What you get\nFixed release refs.\n',
        probes: {
          now: () => now, watch: async () => null, mtimeMs: () => null,
          readJson: path => JSON.parse(readFileSync(path, 'utf8')),
          readLines: () => [JSON.stringify({ poll: VERSION + ':L-3', voter: 'OP', answer: 'GO', sha: cutSha, evidence: 'Synthetic approval' })],
          cells: async () => [], idleSeats: async () => [], landedCount: async () => 0,
          handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null,
        },
        detect: async () => null, alive: () => false,
        post: (_to, _kind, body) => { cards.push(body); return String(cards.length); },
        start(step, cmd, logPath, rcPath) {
          started.push(step.id);
          // Real Git transport to a local bare remote. The shell expands the real prepare
          // command, with its build entry point substituted by an argument recorder.
          let rc = 0;
          let output = '';
          if (step.id === 'cut-push' || step.id === 'prepare') {
            const shell = step.id === 'prepare' ? 'bun() { printf "%s\\n" "$@"; }; ' + cmd : cmd;
            const child = spawnSync('sh', ['-c', shell], { env: GIT_ENV, encoding: 'utf8' });
            rc = child.status ?? 1;
            output = child.stdout + child.stderr;
            if (step.id === 'prepare') prepareArgs = child.stdout.trim().split('\n');
          }
          writeFileSync(logPath, output);
          writeFileSync(rcPath, String(rc) + '\n');
          return started.length;
        },
      };

      let result = await tickRelease(VERSION, deps);
      for (let i = 0; i < plan.length && !result.done && !result.hardStop; i++) {
        result = await tickRelease(VERSION, deps);
      }
      const ledger = readLedger(root, VERSION);
      const adopted = ledger.filter(row => row.kind === 'cut-adopted').map(row => row.sha);
      const cutFlag = prepareArgs.indexOf('--cut-commit');
      const prepareSha = cutFlag === -1 ? null : prepareArgs[cutFlag + 1];
      const publishCount = started.filter(step => step === 'publish').length;
      const pushedRef = git(remote, 'rev-parse', '--verify', RELEASE_REF);
      ctx.recorder.event('release.graph-result', { adopted, prepareSha, pushedRef, publishCount, done: result.done });

      if (!result.done || result.hardStop || started.includes('cut') || adopted.length !== 1 || adopted[0] !== cutSha ||
          prepareSha !== cutSha || publishCount !== 1 || pushedRef !== cutSha || mainSha === cutSha ||
          cards.length !== 0 || obsolete.test(JSON.stringify(ledger))) {
        return { ok: false, diff: 'The live graph did not finish once from the protected cut SHA' };
      }

      // Main and the cut are siblings. Replaying the exact push from main must
      // fail to move the existing release ref.
      git(worktree, 'switch', '-q', '--detach', mainSha);
      const rejected = spawnSync('sh', ['-c', push], { env: GIT_ENV, encoding: 'utf8' });
      const retainedSha = git(remote, 'rev-parse', RELEASE_REF);
      ctx.recorder.event('release.divergent-push', { exit: rejected.status, retainedSha });
      if (rejected.status !== 1 || !/non-fast-forward|fetch first/.test(rejected.stderr) || retainedSha !== cutSha ||
          git(remote, 'rev-parse', 'refs/heads/main') !== mainSha) {
        return { ok: false, diff: 'A divergent push must leave both remote refs intact' };
      }

      return { ok: true };
    },
  },
] satisfies readonly SimWorldScenario[];
