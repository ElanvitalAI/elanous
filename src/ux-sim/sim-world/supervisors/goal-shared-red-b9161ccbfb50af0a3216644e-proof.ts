import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clearCutCommit, measuredCutCommit, nameCutCommit } from '../../../release-loop/cut-commit.js';
import { createRehearsal, defaultHandCut, rehearsalKey, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-B9161CCBFB50AF0A3216644E-PROOF',
  title: 'Rehearsal cuts the named commit or the tip',
  async run(ctx) {
    const failures: string[] = [];
    for (const scenario of ['named', 'unnamed', 'cleared', 'unusable'] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, 'rehearsal-cut-'));
      const repo = join(root, 'repo'), remote = join(root, 'remote.git'), rail = join(root, 'land-rail'), wt = join(root, 'cut');
      mkdirSync(repo); mkdirSync(rail);
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
      git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid'); git('remote', 'add', 'origin', remote);
      const now = new Date('2026-12-24T19:01:00.000Z');
      const clock = { rehearsalAt: '2026-12-24T19:00:00.000Z', cutAt: '2026-12-24T19:00:00.000Z', publishAt: '2026-12-24T21:00:00.000Z' };
      writeFileSync(join(repo, 'unrelated.txt'), 'unrelated PR change\n');
      git('add', '.'); git('commit', '-q', '-m', 'first landing'); const named = git('rev-parse', 'HEAD');
      git('commit', '-q', '--allow-empty', '-m', 'later landing'); const tip = git('rev-parse', 'HEAD');
      git('push', '-q', '-u', 'origin', 'main');
      const green = (passed: string[]) => writeFileSync(join(rail, 'installable-main.json'), JSON.stringify({ head: passed.at(-1), passed }));
      green([named, tip]);
      for (const kind of ['web', 'desktop']) writeFileSync(join(rail, `${kind}-build.json`), JSON.stringify({ at: clock.cutAt, ok: true, commit: tip }));
      const version = '0.4.99';
      if (scenario !== 'unnamed') nameCutCommit(root, repo, version, named, 'OP', 'looked at', now);
      if (scenario === 'cleared') clearCutCommit(root, version);
      if (scenario === 'unusable') green([tip]);
      const started: string[] = [];
      const deps: ExecDeps = {
        now: () => now, stateRoot: root, mode: () => 'live', detect: async () => null, alive: () => false,
        probes: { now: () => now, watch: async () => null, mtimeMs: () => null, readJson: () => ({ ok: true }), readLines: () => [], cells: async () => [], idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0, publishedVersions: async () => [], installedVersion: async () => null },
        start: (step, cmd, logPath, rcPath) => {
          started.push(step.id);
          const run = step.id === 'cut' ? spawnSync('sh', ['-c', cmd.slice(0, cmd.indexOf(' && cd ', cmd.indexOf('worktree add')))], { encoding: 'utf8' }) : { status: 0, stdout: '', stderr: '' };
          writeFileSync(logPath, run.stdout + run.stderr); writeFileSync(rcPath, `${run.status}\n`); return 100 + started.length;
        },
        post: () => 'msg#1', planOptions: { seatState: root, repo, worktree: wt, instanceRoot: root, cli: 'synthetic' },
        handCut: defaultHandCut({ worktree: () => wt }), cutCommit: (at, v) => measuredCutCommit(root, repo, at, v),
      };
      createRehearsal(root, { version, clock }, now, deps.planOptions);
      await tickRelease(rehearsalKey(version), deps);
      const cut = join(repo, '.claude', 'wt', `release-${version}-rehearsal`);
      const actual = execFileSync('git', ['-C', cut, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
      const observed = actual === named ? 'named' : actual === tip ? 'tip' : 'other';
      const expected = scenario === 'named' ? 'named' : 'tip';
      if (observed !== expected) failures.push(`${scenario}: expected ${expected}, got ${observed}`);
      if (readFileSync(join(cut, 'unrelated.txt'), 'utf8') !== 'unrelated PR change\n') failures.push(`${scenario}: unrelated change lost`);
      ctx.recorder.event('rehearsal-cut', { scenario, observed });
    }
    return failures.length ? simWorldFailure('rehearsal selection failed', failures.join('; ')) : { ok: true };
  },
}];
