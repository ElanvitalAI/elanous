import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const testFiles = [
  'scripts/release-loop/release-loop-graph.test.ts',
  'scripts/release-loop/release-loop-graph-structure.test.ts',
] as const;
const named = 'graph dry-run previews automatic path without executing commands';
const repairedSegment = "'prepare', 'packed-service', 'upgrade'";
const unrepairedSegment = "'prepare', 'upgrade'";

const expectedPath = [
  'traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start',
  'cutoff', 'pre-gate-join', 'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate',
  'cloud-leave-ok', 'gate-cutover-switch', 'traffic-gate-passed', 'pre-prepare-join', 'prepare',
  'packed-service', 'upgrade', 'tui', 'docs', 'known-issues', 'notes-check', 'auto-approve',
  'publish', 'npm-publish', 'release-published-event', 'traffic-npm-published',
  'release-post-publish-join', 'verify', 'desktop-build', 'desktop-win-sign',
  'desktop-win-feed-stage', 'desktop-feed-publish', 'approve-win-signed-upload',
];

const expectedPlannedPath = [
  'traffic-prep', 'cut-branch', 'gate-image-prebuild', 'readiness-countdown', 'traffic-cut-start',
  'cutoff', 'checklist-gate', 'regression-suite', 'prefetch', 'pre-gate-join',
  'cloud-approval-check', 'cloud-join', 'pod-reuse-prep', 'gate', 'cloud-leave-ok',
  'gate-cutover-switch', 'traffic-gate-passed', 'export-check', 'pwa', 'mac-smoke',
  'pre-prepare-join', 'prepare', 'packed-service', 'upgrade', 'tui', 'docs', 'known-issues',
  'notes-check', 'auto-approve', 'publish', 'npm-publish', 'release-published-event',
  'traffic-npm-published', 'docs-land', 'version-dev-bump', 'release-post-publish-join',
  'verify', 'desktop-build', 'desktop-win-sign', 'desktop-win-feed-stage',
  'desktop-feed-publish', 'approve-win-signed-upload',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-SHARED-RED-79C06553244FEDC5E070DEB1-PROOF',
    title: 'Repair shared failure: graph dry-run previews automatic path without executing commands',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'dry-run-state');
      const scratch = join(ctx.universeRoot, 'release-loop-dry-run-proof');
      mkdirSync(stateRoot, { recursive: true });
      try {
        // C1: drive the real graph runner in dry-run mode against ctx.universeRoot with a throwing runBash.
        const state = await runGraph(join(root, 'graphs/release/release-loop.yaml'), {
          input: { version: '9.9.9', previousVersion: '0.2.3' },
          deps: {
            root: stateRoot,
            runBash: async () => { throw new Error('dry-run executed command'); },
          },
          dryRun: true,
        });
        if (state.status !== 'awaiting-approval') {
          return simWorldFailure('C1: dry-run status mismatch', `expected awaiting-approval, got ${state.status}`);
        }
        if (state.executed !== 0 || state.nodes.some((n) => n.executed)) {
          return simWorldFailure('C1: dry-run executed a command', `executed=${state.executed}`);
        }
        if (state.pending?.nodeId !== expectedPath.at(-1)) {
          return simWorldFailure('C1: dry-run pending node mismatch', String(state.pending?.nodeId));
        }
        if (JSON.stringify(state.path) !== JSON.stringify(expectedPath)) {
          return simWorldFailure('C1: dry-run path mismatch', JSON.stringify(state.path));
        }
        if (JSON.stringify(state.plannedPath) !== JSON.stringify(expectedPlannedPath)) {
          return simWorldFailure('C1: dry-run plannedPath mismatch', JSON.stringify(state.plannedPath));
        }

        // E1/U1: verify unrepaired test fails on main and repaired focused tests pass in both files.
        mkdirSync(join(scratch, 'scripts', 'release-loop'), { recursive: true });
        for (const entry of readdirSync(root)) {
          if (entry !== 'scripts') symlinkSync(join(root, entry), join(scratch, entry));
        }
        for (const entry of readdirSync(join(root, 'scripts'))) {
          if (entry !== 'release-loop') symlinkSync(join(root, 'scripts', entry), join(scratch, 'scripts', entry));
        }
        for (const entry of readdirSync(join(root, 'scripts', 'release-loop'))) {
          if (testFiles.some((f) => f.endsWith(`/${entry}`))) continue;
          symlinkSync(join(root, 'scripts', 'release-loop', entry), join(scratch, 'scripts', 'release-loop', entry));
        }

        for (const testFile of testFiles) {
          const source = readFileSync(join(root, testFile), 'utf8');
          if (source.split(repairedSegment).length < 3) {
            return simWorldFailure('Repair anchor missing in test file', testFile);
          }
          writeFileSync(join(scratch, testFile), source.replaceAll(repairedSegment, unrepairedSegment));

          const before = spawnSync(process.execPath, ['test', testFile, '-t', named], { cwd: scratch, encoding: 'utf8' });
          const red = (before.stdout ?? '') + (before.stderr ?? '');
          if (before.status !== 1 || !red.includes('(fail) ' + named) || !red.includes('packed-service')) {
            return simWorldFailure(`E1: unrepaired ${testFile} did not reproduce failure`, red || String(before.error));
          }

          const after = spawnSync(process.execPath, ['test', testFile, '-t', named], { cwd: root, encoding: 'utf8' });
          const green = (after.stdout ?? '') + (after.stderr ?? '');
          if (after.status !== 0 || !/\b1 pass\b/.test(green) || !/\b0 fail\b/.test(green) || green.includes('(fail)')) {
            return simWorldFailure(`U1: repaired ${testFile} did not pass`, green || String(after.error));
          }
        }

        ctx.recorder.event('release-loop.dry-run.proof', {
          status: state.status,
          executed: state.executed,
          pathLength: state.path.length,
          plannedPathLength: state.plannedPath?.length ?? 0,
        });
        return { ok: true };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
