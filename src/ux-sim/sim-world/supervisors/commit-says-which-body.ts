import { execFileSync, spawn, type SpawnOptionsWithoutStdio } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, createProcessAgentRunner, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { writeSyntheticMissionLease } from '../worker/mission-env-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COMMIT-SAYS-WHICH-BODY',
  title: 'Mission and batch commits identify their run',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const env = { ...process.env }; delete env.GIT_COMMITTER_NAME; delete env.GIT_AUTHOR_NAME;
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const repo = (name: string) => {
      const cwd = join(ctx.universeRoot, name); mkdirSync(cwd, { recursive: true });
      git(cwd, 'init', '-q', '-b', 'main');
      git(cwd, 'config', 'user.name', 'Original Author');
      git(cwd, 'config', 'user.email', 'author@example.invalid');
      return cwd;
    };
    const check = (name: string, observed: string, expected: string) => {
      ctx.recorder.event('commit.identity.check', { name, observed, expected });
      return observed === expected ? null : simWorldFailure(`${name}: expected ${expected}; observed ${observed}`, name);
    };
    try {
      const state = join(ctx.universeRoot, 'mission-state');
      writeSyntheticMissionLease(state, 'claude');
      const store = createMissionOutStore(state);
      async function mission(name: string, id: string, prompt: string): Promise<string> {
        const cwd = repo(name);
        const record = store.create({ missionId: id, agent: 'claude', prompt, cwd,
          outputPath: join(cwd, 'answer.tmp'), targetOutputPath: join(cwd, 'answer.md') });
        const fakeBrain = ((_command: string, _args: readonly string[], options: SpawnOptionsWithoutStdio) => spawn('/bin/sh', ['-c',
          'cat >/dev/null; git commit --allow-empty -qm work && printf "done\\n" > "$1"', 'fake-brain', record.outputPath], options)) as unknown as typeof spawn;
        const runner = createProcessAgentRunner(state, fakeBrain, { PATH: process.env.PATH, HOME: ctx.universeRoot });
        await runMissionOutWorker(state, id, runner, { bodyOrder: () => ['claude'] });
        const result = store.read(id);
        if (result?.status !== 'completed') throw Error(`mission worker ${result?.status}: ${result?.error ?? 'unknown'}`);
        return git(cwd, 'show', '-s', '--format=%cn|%an');
      }
      const named = await mission('mission-named', '12345678-abcd-4123-8123-123456789abc', '[CELL-EXAMPLE] task');
      const missionCheck = check('mission shell and author', named, 'CELL-EXAMPLE · mission 12345678|Original Author');
      if (missionCheck) return missionCheck;
      const fallback = await mission('mission-unnamed', '87654321-abcd-4123-8123-123456789abc', 'a goal without a bracketed name');
      const fallbackCheck = check('goal-less mission', fallback, '87654321-abcd-4123-8123-123456789abc|Original Author');
      if (fallbackCheck) return fallbackCheck;

      const cwd = repo('batch');
      const make = await liveCapsuleAgentOptions();
      const agent = make({ goal: 'work', goalId: 'CELL-EXAMPLE', cwd, signal: new AbortController().signal,
        workdir: { run: 'abcdef12-3456', env: {}, workspace: { level: 'L2b' }, body: { id: 'one', artifactsDir: cwd, scratchDir: cwd } } as never });
      const shell = await agent.dispatchTool!('PtyShellStart', { cmd: '/bin/sh', args: ['-c', 'git commit --allow-empty -qm work'], yield_time_ms: 3000 });
      if (shell && typeof shell === 'object' && 'error' in shell) return simWorldFailure(`subagent shell error: ${String(shell.error)}`, 'subagent shell');
      const batchCheck = check('subagent shell and author', git(cwd, 'show', '-s', '--format=%cn|%an'), 'CELL-EXAMPLE · batch abcdef12|Original Author');
      if (batchCheck) return batchCheck;

      const plain = repo('unmarked');
      git(plain, 'commit', '--allow-empty', '-qm', 'base');
      git(plain, 'switch', '-qc', 'feature');
      git(plain, 'commit', '--allow-empty', '-qm', 'unmarked');
      const head = git(plain, 'rev-parse', 'HEAD');
      const plainCheck = check('unmarked commit', git(plain, 'show', '-s', '--format=%cn|%an'), 'Original Author|Original Author');
      if (plainCheck) return plainCheck;
      const pr: PrInfo = { number: 17, head, title: 'unmarked', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/fixture.ts'] };
      const receipt: Receipt = { head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture', focused: ['src/fixture.test.ts'] };
      const deps: LandDeps = { now: () => new Date('2026-12-23T00:00:00Z'), stateRoot: join(ctx.universeRoot, 'land-state'), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [pr], prNow: async () => pr, receipt: (_n, wanted) => wanted === head ? receipt : null,
        olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
        land: async () => { throw Error('dry landing must not call remote'); }, post: () => {}, record: () => {} };
      const decision = await tickLand(deps);
      const landCheck = check('unmarked landing decision', decision.decisions[0]?.action ?? 'unknown', 'land');
      if (landCheck) return landCheck;
      git(plain, 'switch', '-q', 'main'); git(plain, 'merge', '--ff-only', '-q', 'feature');
      const mergeCheck = check('unmarked merge', git(plain, 'rev-parse', 'HEAD'), head);
      if (mergeCheck) return mergeCheck;
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`unexpected: ${error instanceof Error ? error.message : String(error)}`, 'execution');
    }
  },
}];
