import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_PATH = [
  'traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown',
  'traffic-cut-start', 'cutoff', 'pre-gate-join', 'cloud-approval-check',
  'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok',
  'gate-cutover-switch', 'traffic-gate-passed', 'pre-prepare-join', 'prepare',
  'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check',
  'auto-approve', 'publish', 'npm-publish', 'release-published-event',
  'traffic-npm-published', 'release-post-publish-join', 'verify', 'desktop-build',
  'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish',
  'approve-win-signed-upload',
];

const EXPECTED_PLANNED_PATH = [
  'traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown',
  'traffic-cut-start', 'cutoff', 'checklist-gate', 'regression-suite',
  'prefetch', 'pre-gate-join', 'cloud-approval-check', 'cloud-join',
  'pod-reuse-prep', 'gate', 'cloud-leave-ok', 'gate-cutover-switch',
  'traffic-gate-passed', 'export-check', 'pwa', 'mac-smoke',
  'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs',
  'known-issues', 'notes-check', 'auto-approve', 'publish', 'npm-publish',
  'release-published-event', 'traffic-npm-published', 'docs-land',
  'version-dev-bump', 'release-post-publish-join', 'verify', 'desktop-build',
  'desktop-win-sign', 'desktop-win-feed-stage', 'desktop-feed-publish',
  'approve-win-signed-upload',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-CE9729E315E1D5F47D1EF379-PROOF',
    title: 'Release graph CLI dry-run previews automatic route without executing commands',
    async run(ctx) {
      const cliRoot = join(ctx.universeRoot, 'cli-dry-run');
      const graphRoot = join(ctx.universeRoot, 'graph-dry-run');
      mkdirSync(cliRoot, { recursive: true });
      mkdirSync(graphRoot, { recursive: true });

      const cliRun = await simCli(
        ['graph', 'run', 'graphs/release/release-loop.yaml', '--dry-run', '--json', '--input', '{"version":"9.9.9","previousVersion":"0.2.3"}'],
        { mode: 'spawn', allowPaths: [['graph', 'run']], stateRoot: cliRoot, cwd: resolve('.'), env: { NODE_ENV: 'test' } },
      );
      if (cliRun.exitCode !== 0) {
        return simWorldFailure(`exit=${cliRun.exitCode}: ${cliRun.stderr}`, 'exit=0');
      }

      const output = JSON.parse(cliRun.stdout.trim().split('\n').at(-1)!) as {
        status: string;
        path: string[];
        plannedPath?: string[];
        executed: number;
        pending?: { nodeId: string };
      };

      let executedCommands = 0;
      const state = await runGraph(resolve('graphs/release/release-loop.yaml'), {
        input: { version: '9.9.9', previousVersion: '0.2.3' },
        deps: {
          root: graphRoot,
          runBash: async () => {
            executedCommands += 1;
            throw new Error('dry-run executed command');
          },
        },
        dryRun: true,
      });

      const persisted = JSON.parse(readFileSync(state.statePath, 'utf8')) as { plannedPath?: string[] };

      const actual = {
        cliStatus: output.status,
        cliPending: output.pending?.nodeId,
        cliExecuted: output.executed,
        cliPath: output.path,
        cliPlannedPath: output.plannedPath,
        graphStatus: state.status,
        graphPending: state.pending?.nodeId,
        graphExecuted: state.executed,
        executedCommands,
        allNodesSkippedExecution: state.nodes.every((node) => !node.executed),
        graphPath: state.path,
        graphPlannedPath: persisted.plannedPath,
      };

      const expected = {
        cliStatus: 'awaiting-approval',
        cliPending: 'approve-win-signed-upload',
        cliExecuted: 0,
        cliPath: EXPECTED_PATH,
        cliPlannedPath: EXPECTED_PLANNED_PATH,
        graphStatus: 'awaiting-approval',
        graphPending: 'approve-win-signed-upload',
        graphExecuted: 0,
        executedCommands: 0,
        allNodesSkippedExecution: true,
        graphPath: EXPECTED_PATH,
        graphPlannedPath: EXPECTED_PLANNED_PATH,
      };

      ctx.recorder.event('release-graph-cli-dry-run', {
        cliStatus: output.status,
        cliExecuted: output.executed,
        executedCommands,
        pathLength: output.path.length,
        plannedPathLength: output.plannedPath?.length ?? 0,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 2, costUsd: 0, timeMs: 0 });

      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure(JSON.stringify(actual), JSON.stringify(expected));
      }
      return { ok: true };
    },
  },
];
