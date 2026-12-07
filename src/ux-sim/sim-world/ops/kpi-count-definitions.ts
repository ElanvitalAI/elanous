import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { classifyIdleLive } from '../../../fed-state/idle-live.js';
import type { KpiHand } from '../../../fed-observe/kpi-definitions.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'KPI-COUNT-DEFINITIONS',
  title: 'Count first-parent landings and pane-backed idle hands',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'kpi-repo.git');
    const now = Date.now();
    const git = (args: string[], options: { input?: string; minutesAgo?: number } = {}) => {
      const date = new Date(now - (options.minutesAgo ?? 1) * 60_000).toISOString();
      const result = spawnSync('git', ['--git-dir', repo, ...args], {
        encoding: 'utf8', input: options.input, env: {
          ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid',
          GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid',
          GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
        },
      });
      if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    git(['init', '--bare']);
    const tree = git(['mktree'], { input: '' });
    const commit = (subject: string, minutesAgo: number, ...parents: string[]) =>
      git(['commit-tree', tree, ...parents.flatMap(parent => ['-p', parent]), '-m', subject], { minutesAgo });
    const old = commit('Outside the window (#9)', 61);
    const side = commit('Second-parent landing (#99)', 50, old);
    const direct = commit('Direct update', 45, old);
    const first = commit('Rebased change (#10)', 30, direct);
    const duplicate = commit('Squashed change (#10)', 20, first);
    const second = commit('Merge with second parent (#11)', 10, duplicate, side);
    const tip = commit('Squashed change (#12)', 5, second);
    git(['update-ref', 'refs/remotes/origin/main', tip]);

    const previousRepo = process.env.ELANOUS_FED_GIT_DIR;
    const originalLog = console.log;
    const hands: KpiHand[] = [
      { seat: 'HAND-01', state: 'idle' },
      { seat: 'HAND-02', state: 'no-pane' },
      { seat: 'HAND-04', state: 'no-pane' },
      { seat: 'HAND-16', state: 'no-pane' },
    ];
    const readKpi = async (handTable: KpiHand[] | null) => {
      let output = '';
      console.log = (line: unknown) => { output = String(line); };
      const code = await runFedKpiCli({ json: true }, {
        readHands: async () => handTable,
        observeIdle: async () => classifyIdleLive({
          panes: [{ seat: 'HAND-01', state: 'IDLE', sinceMs: now }],
          cells: [{ status: 'ready' }], leases: [], nowMs: now,
          isHand: seat => handTable?.some(hand => hand.seat === seat) ?? false,
          hasWork: () => true,
        }),
      });
      if (code !== 0) throw new Error(`fed kpi returned ${code}`);
      const { landedPerHour, landedSource, idleWithWorkHands, noPaneHands } = JSON.parse(output);
      return { landedPerHour, landedSource, idleWithWorkHands, noPaneHands };
    };
    try {
      process.env.ELANOUS_FED_GIT_DIR = repo;
      const duplicate = await readKpi(hands);
      git(['update-ref', '-d', 'refs/remotes/origin/main']);
      const unreadableGit = await readKpi(hands);
      git(['update-ref', 'refs/remotes/origin/main', tip]);
      const missingHands = await readKpi(null);
      const readings = { duplicate, unreadableGit, missingHands };
      ctx.recorder.event('kpi.readings', readings);
      const source = 'git first-parent 60m';
      const expected = {
        duplicate: { landedPerHour: 3, landedSource: source, idleWithWorkHands: 1, noPaneHands: 3 },
        unreadableGit: { landedPerHour: null, landedSource: source, idleWithWorkHands: 1, noPaneHands: 3 },
        missingHands: { landedPerHour: 3, landedSource: source, idleWithWorkHands: null, noPaneHands: null },
      };
      const ok = JSON.stringify(readings) === JSON.stringify(expected);
      return ok ? { ok } : { ok, diff: `Expected ${JSON.stringify(expected)}, read ${JSON.stringify(readings)}` };
    } finally {
      console.log = originalLog;
      if (previousRepo === undefined) delete process.env.ELANOUS_FED_GIT_DIR;
      else process.env.ELANOUS_FED_GIT_DIR = previousRepo;
    }
  },
}];
