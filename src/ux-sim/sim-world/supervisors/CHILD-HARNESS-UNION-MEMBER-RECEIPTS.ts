import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriverPolicy } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-UNION-MEMBER-RECEIPTS',
  title: 'Child harness carries CHILD-HARNESS-UNION-MEMBER slices and receipts with preserved association',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'child-harness-union-member-'));
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    try {
      git(repo, 'init', '-q', '-b', 'main');
      git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');

      const basePolicy = loadWorkerFleetPolicy();
      const driverPolicy: FleetDriverPolicy = {
        ...basePolicy.drivers['child-harness']!,
        defaultRuntime: 'graph',
        runtimes: {
          graph: [
            'sh',
            '-c',
            'if grep -q "slice-alpha" "$2"; then echo \'{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42"}\'; elif grep -q "slice-beta" "$2"; then echo \'{"stage":"merged","ok":true,"graphRunId":"si-run-beta"}\'; else echo "broken-line"; exit 1; fi',
            '_',
            '{goal_file}',
            '{goal_file}',
          ],
        },
        workspaceDir: '.worktrees/capsule',
        salvageDir: '.worktrees/capsule-salvage',
      };

      const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: (ref) => ref === '42' }, {
        engineSettings: {
          engines: { graph: 'graph' },
          graph: 'test.yaml',
          entrance: 'self-implement',
          goalFile: 'goal.md',
          doneArtifact: { graph: { 'pr-opened': 'pr', merged: 'pr' }, agent: null, runtime: {} },
          deliverableRuntime: {},
        },
        graphTerminals: { 'pr-opened': 'done', merged: 'done' },
        graphNodeKinds: {},
        salvagePushPolicy: null,
        afterDone: null,
      });

      const fleetPolicy = { ...basePolicy, drivers: { ...basePolicy.drivers, 'child-harness': driverPolicy } };
      const fleet = createWorkerFleet({ store: new WorkerRegistryStore(':memory:'), drivers: [driver], policy: fleetPolicy });

      const alpha = { captain: 'captain', lease: 'lease-alpha', unit: 'slice-alpha', verb: 'make', ladderLevel: 3 };
      const beta = { captain: 'captain', lease: 'lease-beta', unit: 'slice-beta', verb: 'make', ladderLevel: 2 };
      const gamma = { captain: 'captain', lease: 'lease-gamma', unit: 'slice-gamma', verb: 'make', ladderLevel: 1 };

      const batch = await runFleetBatch({
        goals: [
          { id: 'g-alpha', goal: 'implement slice-alpha', member: alpha },
          { id: 'g-beta', goal: 'implement slice-beta', member: beta },
          { id: 'g-gamma', goal: 'implement slice-gamma', member: gamma },
        ],
        kind: 'child-harness',
        owner: 'test',
        params: { repo },
        fleet,
        host: { hostname: 'test', totalRamMb: 32_768, freeRamMb: 32_768, cpus: 32 },
        policy: loadFleetBatchPolicy(),
      });

      const eAlpha = batch.envelopes.find((e) => e.id === 'g-alpha');
      const eBeta = batch.envelopes.find((e) => e.id === 'g-beta');
      const eGamma = batch.envelopes.find((e) => e.id === 'g-gamma');

      assert.ok(eAlpha && eBeta && eGamma, 'All three union member envelopes must be present');
      assert.deepEqual(eAlpha.member, alpha);
      assert.deepEqual(eAlpha.memberReceipt, { member: alpha, receipt: `${repo}#42`, kind: 'code', status: 'done' });
      assert.deepEqual(eBeta.member, beta);
      assert.deepEqual(eBeta.memberReceipt, { member: beta, receipt: 'si-run-beta', kind: 'graph', status: 'blocked' });
      assert.deepEqual(eGamma.member, gamma);
      assert.deepEqual(eGamma.memberReceipt, { member: gamma, receipt: null, kind: 'none', status: 'blocked' });

      ctx.recorder.event('child-harness.union-member-receipts', {
        alpha: eAlpha.memberReceipt,
        beta: eBeta.memberReceipt,
        gamma: eGamma.memberReceipt,
        nonLinux: 'not-measured: No non-Linux runner is available.',
      });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
