// MAIN-RED-PULSE-MEASURE-LANDS-COUNT — live throughput keeps the chosen repository's lands.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepBudget } from '../../../loops/step-budget.js';
import { runThroughputLive } from '../../../loops/throughput-controller-live.js';
import type { ThroughputActuators } from '../../../loops/throughput-controller.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-PULSE-MEASURE-LANDS-COUNT',
  title: 'A spent pulse budget writes lands from the selected repository only',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'pulse-lands-'));
    const savedRepo = process.env.ELANOUS_REPO;
    const savedState = process.env.ELANOUS_STATE_DIR;
    const gitConfig = join(root, 'gitconfig'); writeFileSync(gitConfig, '');
    const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitConfig };
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=Scene', '-c', 'user.email=scene@example.invalid', ...args], { cwd, env: gitEnv, stdio: 'pipe' });
    const makeRepo = (name: string, lands: number) => {
      const repo = join(root, name); mkdirSync(repo);
      git(repo, 'init', '-q', '-b', 'main');
      execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=Scene', '-c', 'user.email=scene@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'initial'], {
        cwd: repo, env: { ...gitEnv, GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z' }, stdio: 'pipe',
      });
      for (let i = 1; i <= lands; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `land (#${i})`);
      git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
      return repo;
    };
    const actuators: ThroughputActuators = { card: () => 'card', sentKeys: () => new Set(), record: () => {} };
    try {
      const noisy = makeRepo('other', 24);
      const two = makeRepo('two', 2);
      const empty = makeRepo('empty', 0);
      const measure = async (repo: string, name: string) => {
        const stateRoot = join(root, `${name}-state`);
        process.env.ELANOUS_REPO = repo;
        process.env.ELANOUS_STATE_DIR = stateRoot;
        let clock = 0; const budget = stepBudget(1, () => clock); clock = 10;
        let slowCalls = 0;
        await runThroughputLive({ stateRoot, seatState: join(root, `${name}-seat`) }, new Date(), 'live', {
          budget, actuators,
          handPool: async () => { slowCalls++; return []; },
          panes: async () => { slowCalls++; return null; },
        });
        const rows = readFileSync(join(stateRoot, 'loops', 'throughput-controller.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        return { rows: rows.length, lands: rows[0]?.lands, unmeasured: rows[0]?.unmeasured, slowCalls };
      };
      const other = await measure(noisy, 'other');
      const actual = await measure(two, 'two');
      const zero = await measure(empty, 'empty');
      const ok = other.rows === 1 && other.lands === 24 && actual.rows === 1 && actual.lands === 2 && zero.rows === 1 && zero.lands === 0
        && [other, actual, zero].every(row => row.slowCalls === 0 && Array.isArray(row.unmeasured) && row.unmeasured.includes('hands(over budget)'));
      ctx.recorder.event('pulse.lands.isolation', { other, actual, zero });
      return ok ? { ok: true } : { ok: false, reason: 'Spent-budget rows must reflect only the selected repository and skip slow probes', diff: JSON.stringify({ other, actual, zero }) };
    } finally {
      if (savedRepo === undefined) delete process.env.ELANOUS_REPO; else process.env.ELANOUS_REPO = savedRepo;
      if (savedState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = savedState;
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
