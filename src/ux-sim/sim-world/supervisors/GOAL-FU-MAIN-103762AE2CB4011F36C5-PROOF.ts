// GOAL-FU-MAIN-103762AE2CB4011F36C5-PROOF — CLI supervise option reaches Pod launch and self-implement-pod regression stays green.
import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { debug } from '../../../debug/log.js';
import { podSelfImplementSpawn, type Kubectl } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import { getUserConfig, runWithUserConfigSnapshot } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILE = 'src/task-orchestrator/surfaces/self-implement-pod.test.ts';
const TEST_NAME = 'self orchestrate CLI passes its actual supervise option into the Pod launch';
const PRE_REPAIR_COMMIT = 'fe9ade2bb683b891be652c6692a57f9cfac83d1f~1';

type PodJob = {
  kind: string;
  spec: { template: { spec: { containers: Array<{ args: string[] }> } } };
};

function makeSyntheticKubectl(): { kubectl: Kubectl; appliedJobs: PodJob[] } {
  const appliedJobs: PodJob[] = [];
  const kubectl: Kubectl = (args, input) => {
    if (args.includes('apply') && input) {
      const manifest = JSON.parse(input) as PodJob;
      if (manifest.kind === 'Job') appliedJobs.push(manifest);
    }
    if (args.some((arg) => arg.startsWith('jsonpath={.metadata.uid}'))) {
      return { status: 1, stdout: '', stderr: 'NotFound' };
    }
    const stdout = args.includes('current-context') ? 'sim-context'
      : args.includes('get') && args.includes('job') ? 'Complete' : '';
    return { status: 0, stdout, stderr: '' };
  };
  return { kubectl, appliedJobs };
}

function createIsolatedPreRepairTree(scratch: string): string {
  mkdirSync(join(scratch, 'src', 'task-orchestrator', 'surfaces'), { recursive: true });
  for (const entry of readdirSync(REPO_ROOT)) {
    if (entry !== 'src') symlinkSync(join(REPO_ROOT, entry), join(scratch, entry));
  }
  for (const entry of readdirSync(join(REPO_ROOT, 'src'))) {
    if (entry !== 'task-orchestrator') symlinkSync(join(REPO_ROOT, 'src', entry), join(scratch, 'src', entry));
  }
  for (const entry of readdirSync(join(REPO_ROOT, 'src', 'task-orchestrator'))) {
    if (entry !== 'surfaces') symlinkSync(join(REPO_ROOT, 'src', 'task-orchestrator', entry), join(scratch, 'src', 'task-orchestrator', entry));
  }
  for (const entry of readdirSync(join(REPO_ROOT, 'src', 'task-orchestrator', 'surfaces'))) {
    if (entry !== 'self-implement-pod.test.ts') {
      symlinkSync(join(REPO_ROOT, 'src', 'task-orchestrator', 'surfaces', entry), join(scratch, 'src', 'task-orchestrator', 'surfaces', entry));
    }
  }
  const preRepair = spawnSync('git', ['show', `${PRE_REPAIR_COMMIT}:${TEST_FILE}`], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (preRepair.status !== 0 || !preRepair.stdout) {
    throw new Error(`Cannot read ${PRE_REPAIR_COMMIT}:${TEST_FILE}: ${preRepair.stderr || String(preRepair.error)}`);
  }
  writeFileSync(join(scratch, TEST_FILE), preRepair.stdout);
  return scratch;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-103762AE2CB4011F36C5-PROOF',
    title: 'CLI supervise option reaches Pod launch and self-implement-pod regression stays green',
    async run(ctx) {
      const startMs = Date.now();
      const scratch = join(ctx.universeRoot, 'pre-repair');
      const fakeHome = join(ctx.universeRoot, 'fake-home');
      const fakeTmp = join(fakeHome, 'tmp');
      mkdirSync(fakeTmp, { recursive: true });
      const env = { ...process.env, HOME: fakeHome, TMPDIR: fakeTmp };

      try {
        // E1: Reproduce the pre-repair failure on the exact test case before commit fe9ade2bb683b891be652c6692a57f9cfac83d1f.
        createIsolatedPreRepairTree(scratch);
        const before = spawnSync(process.execPath, ['test', TEST_FILE, '-t', TEST_NAME], {
          cwd: scratch,
          encoding: 'utf8',
          timeout: 120_000,
          env,
        });
        const redOutput = `${before.stdout ?? ''}\n${before.stderr ?? ''}`;
        if (before.status !== 1 || !redOutput.includes(`(fail) podSelfImplementSpawn > ${TEST_NAME}`)) {
          return simWorldFailure(redOutput.slice(-3000), 'Pre-repair self-implement-pod.test.ts did not reproduce the expected failure');
        }
        ctx.recorder.event('mutation-repro', { exit: before.status, failedTest: TEST_NAME });

        // U1: Verify the repaired test passes on current main.
        const after = spawnSync(process.execPath, ['test', TEST_FILE, '-t', TEST_NAME], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 120_000,
          env,
        });
        const greenOutput = `${after.stdout ?? ''}\n${after.stderr ?? ''}`;
        if (after.status !== 0 || !/\b1 pass\b/.test(greenOutput) || !/\b0 fail\b/.test(greenOutput) || greenOutput.includes('(fail)')) {
          return simWorldFailure(greenOutput.slice(-3000), 'Repaired self-implement-pod.test.ts did not pass on main');
        }
        ctx.recorder.event('repaired-test', { exit: after.status, pass: 1, fail: 0 });

        // C1: Drive the real podSelfImplementSpawn entry point with synthetic kubectl for hostSupervised true/false/undefined.
        const config = getUserConfig(join(ctx.universeRoot, 'config.json'));
        const creds = () => ({
          elanousAuth: JSON.stringify({ version: 1, providers: {} }),
          codexAuth: JSON.stringify({ tokens: { access_token: 'synthetic', refresh_token: '' } }),
          ghToken: 'synthetic-gh',
        });
        for (const hostSupervised of [undefined, true, false] as const) {
          const { kubectl, appliedJobs } = makeSyntheticKubectl();
          const superviseEvents: Array<Record<string, unknown>> = [];
          const off = debug.registerSink({
            name: `sim-supervise-${String(hostSupervised)}`,
            emit: (record) => {
              if (record.category === 'pod.self-implement' && record.event === 'child-supervise') {
                superviseEvents.push(record.data as Record<string, unknown>);
              }
            },
          });
          try {
            const done = await runWithUserConfigSnapshot(config, () =>
              podSelfImplementSpawn({
                kubectl,
                credentials: creds,
                env: { NODE_ENV: 'test' },
                ...(hostSupervised === undefined ? {} : { hostSupervised }),
              })({ feature: 'synthetic supervise check', spaceId: `sim-supervise-${String(hostSupervised)}` }).done,
            );
            assert.equal(done.exitCode, 0);
            assert.equal(appliedJobs.length, 1);
            const script = appliedJobs[0]!.spec.template.spec.containers[0]!.args[0] ?? '';
            const invokeLine = script.split('\n').find((line) => line.includes('elanous self implement "$(cat /creds/feature)"')) ?? '';
            assert.equal(invokeLine.includes("'--no-supervise'"), hostSupervised !== false);
            assert.equal(superviseEvents.length, 1);
            assert.equal(superviseEvents[0]!.hostSupervised, hostSupervised !== false);
            assert.equal(superviseEvents[0]!.childSupervise, hostSupervised === false);
          } finally {
            off();
          }
        }
        ctx.recorder.event('pod-supervise-entry', { cases: 3, ok: true });
        ctx.recorder.event('simkit.metric', {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 5,
          costUsd: 0,
          timeMs: Date.now() - startMs,
        });
        return { ok: true };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  },
];
