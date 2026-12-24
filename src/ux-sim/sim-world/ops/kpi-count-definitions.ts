import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerLandCommands } from '../../../cli/land-graph-cli.js';
import { collectOverview } from '../../../ops/overview-collect.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config/reader.js';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { classifyIdleLive } from '../../../fed-state/idle-live.js';
import { recordFact } from '../../../fed-state/ledger.js';
import { fedKpi } from '../../../fed-state/kpi.js';
import { appendLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } from '../../../land-steward/memory.js';
import { landGraphAgentTick } from '../../../loop-agent/v3/land-graph-kind.js';
import { collectFedSources } from '../../../fed-observe/sources-live.js';
import { countIdleHands, type KpiHand } from '../../../fed-observe/kpi-definitions.js';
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
    const worktree = join(ctx.universeRoot, 'dashboard-repo');
    mkdirSync(worktree, { recursive: true });
    symlinkSync(repo, join(worktree, '.git'));
    writeFileSync(join(repo, 'FETCH_HEAD'), '');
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
    const previousRoot = process.env.ELANOUS_STATE_DIR;
    const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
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
      process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
      const ts = new Date(now - 45 * 60_000).toISOString();
      appendLedger(ctx.universeRoot, { pr: 10, at: new Date(now - 30 * 60_000).toISOString(), head: first, event: 'landed', mode: 'live' });
      if (!recordFact({ ts, type: 'land', source: 'ledger' })) return { ok: false, diff: 'The landing ledger write failed: expected true, observed false.' };
      const countedOnce = fedKpi({ now: new Date(now), gitLands: false, extraLands: [{ ts, type: 'land', source: 'git:main' }] }).landed;
      const deps: LandDeps = {
        stateRoot: ctx.universeRoot, now: () => new Date(now), mode: 'live', dry: true, slots: 1,
        listPrs: async () => [], prNow: async () => null, receipt: () => null, olderReceiptHead: () => null,
        focused: () => 'unreadable', security: () => [], land: async () => { throw new Error('Unexpected land'); },
        post: () => {}, record: () => {},
      };
      const graphRead = () => landGraphAgentTick(deps, { memory: fileMemory(ctx.universeRoot), channel: () => {}, policy: null, router: null },
        loadCards(), { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR });
      const graphStatus = async () => {
        let output = '';
        console.log = (line: unknown) => { output = String(line); };
        try {
          const program = new Command();
          registerLandCommands(program, () => deps);
          await program.parseAsync(['land', 'graph', 'status', '--json'], { from: 'user' });
          return JSON.parse(output) as { landsLastHour?: number | null };
        } finally { console.log = originalLog; }
      };
      const dashboardStatus = () => runWithUserConfigSnapshot(
        { ...getUserConfig(), harness: { ...getUserConfig().harness, defaultRepo: worktree } },
        () => collectOverview({ now, sinceMs: 3_600_000, sinceLabel: '1h', root: ctx.universeRoot, seatEraDir: ctx.universeRoot }, {
          listSchedules: () => [], readCards: () => [], ledger: () => [], poolSpec: () => null, ps: () => '', readSchedulerRuns: () => [],
        }),
      );
      const graph = await graphRead();
      const graphSurface = await graphStatus();
      const opsDashboard = await dashboardStatus();
      const dashboard = await collectFedSources(new Date(now));
      const duplicate = await readKpi(hands);
      git(['update-ref', '-d', 'refs/remotes/origin/main']);
      const unreadableGit = await readKpi(hands);
      const unreadableGraph = await graphRead();
      const unreadableGraphSurface = await graphStatus();
      const unreadableOpsDashboard = await dashboardStatus();
      const unreadableDashboard = await collectFedSources(new Date(now));
      git(['update-ref', 'refs/remotes/origin/main', tip]);
      const missingHands = await readKpi(null);
      git(['update-ref', 'refs/remotes/origin/main', old]);
      const emptyHour = await readKpi(hands);
      const emptyGraph = await graphRead();
      const emptyGraphSurface = await graphStatus();
      const emptyOpsDashboard = await dashboardStatus();
      const emptyDashboard = await collectFedSources(new Date(now));
      const readings = { duplicate, unreadableGit, missingHands };
      ctx.recorder.event('kpi.readings', readings);
      const source = 'git first-parent 60m';
      // #49491 LANDING-KPI-COUNT-ALL-LANDINGS: every first-parent commit counts, with or without a PR.
      const expected = {
        duplicate: { landedPerHour: 5, landedSource: source, idleWithWorkHands: 1, noPaneHands: 3 },
        unreadableGit: { landedPerHour: null, landedSource: source, idleWithWorkHands: 1, noPaneHands: 3 },
        missingHands: { landedPerHour: 5, landedSource: source, idleWithWorkHands: null, noPaneHands: null },
      };
      const candidates = countIdleHands(hands, hands.map(hand => hand.seat));
      const checks: [string, unknown, unknown][] = [
        ['Hands without panes were counted as idle with work', ['HAND-01'], candidates.idleWithWork],
        ['Git and ledger counted the same landing more than once', 1, countedOnce],
        ['Land graph status has the wrong landing count', 5, graphSurface.landsLastHour],
        ['Operations overview has the wrong landing count', 5, opsDashboard.landings.value?.count],
        ['Unreadable Git was not unknown in land graph status', null, unreadableGraphSurface.landsLastHour],
        ['Unreadable Git was not unknown in operations overview', null, unreadableOpsDashboard.landings.value],
        ['An empty hour has the wrong land graph status count', 0, emptyGraphSurface.landsLastHour],
        ['An empty hour has the wrong operations overview count', 0, emptyOpsDashboard.landings.value?.count],
        ['Land graph tick has the wrong landing count', 5, graph.kpi?.landsLastHour],
        ['Operations dashboard has the wrong landing count', 5, dashboard.sources.kpi?.landedPerHour],
        ['Unreadable Git was not unknown in the land graph tick', null, unreadableGraph.kpi?.landsLastHour],
        ['Unreadable Git was not unknown in the operations dashboard', null, unreadableDashboard.sources.kpi?.landedPerHour],
        ['An empty hour has the wrong CLI landing count', 0, emptyHour.landedPerHour],
        ['An empty hour has the wrong land graph tick count', 0, emptyGraph.kpi?.landsLastHour],
        ['An empty hour has the wrong operations dashboard count', 0, emptyDashboard.sources.kpi?.landedPerHour],
        ['Unreadable Git was not unknown in the CLI', null, unreadableGit.landedPerHour],
        ['The CLI has the wrong idle hand count', 1, duplicate.idleWithWorkHands],
        ['The CLI has the wrong no-pane hand count', 3, duplicate.noPaneHands],
        ['The shipped fed kpi returned the wrong readings', expected, readings],
      ];
      for (const [message, want, got] of checks) {
        if (JSON.stringify(want) !== JSON.stringify(got)) return { ok: false, diff: `${message}: expected ${JSON.stringify(want)}, observed ${JSON.stringify(got)}.` };
      }
      return { ok: true };
    } finally {
      console.log = originalLog;
      if (previousRepo === undefined) delete process.env.ELANOUS_FED_GIT_DIR;
      else process.env.ELANOUS_FED_GIT_DIR = previousRepo;
      if (previousRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousRoot;
      if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
    }
  },
}];
