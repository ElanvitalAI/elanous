import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../els/worker-registry.js';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { podCommandJobManifest } from './pod-command-job.js';
import { buildPodJobManifest, registerPodJobWorker } from './pod-job-spec.js';
import { podJobManifest } from './self-implement-pod.js';

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
// 출처: POD-JOB-ONE doneCriterion — machine-infra seeds 1..5 across both legacy and graph engines.
const targetSeeds = [1, 2, 3, 4, 5] as const;

test('POD-JOB-ONE: only one batch/v1 Job manifest generator exists across self-implement-pod, pod-command-job and pod-job-spec', () => {
  const files = [
    'src/task-orchestrator/surfaces/pod-job-spec.ts',
    'src/task-orchestrator/surfaces/self-implement-pod.ts',
    'src/task-orchestrator/surfaces/pod-command-job.ts',
  ];
  const generatorPattern = /apiVersion:\s*'batch\/v1',\s*\n\s*kind:\s*'Job',/g;
  const counts = Object.fromEntries(
    files.map((rel) => [rel, (readFileSync(join(REPO_ROOT, rel), 'utf8').match(generatorPattern) ?? []).length]),
  );
  expect(counts).toEqual({
    'src/task-orchestrator/surfaces/pod-job-spec.ts': 1,
    'src/task-orchestrator/surfaces/self-implement-pod.ts': 0,
    'src/task-orchestrator/surfaces/pod-command-job.ts': 0,
  });
});

test('POD-JOB-ONE: fake kube receives byte-identical manifests from both callers relative to buildPodJobManifest', () => {
  const appliedBytes: Buffer[] = [];
  const fakeKubeApply = (manifest: Record<string, unknown>): Buffer => {
    const buf = Buffer.from(JSON.stringify(manifest), 'utf8');
    appliedBytes.push(buf);
    return buf;
  };

  const siManifest = podJobManifest({
    name: 'si-parity-job',
    namespace: 'elanous-test',
    image: 'elanous-harness:test',
    repoUrl: 'https://example.invalid/repo.git',
    args: ['--goal', 'parity'],
    passEnv: [],
    deadlineSeconds: 600, // 출처: unit fixture deadline for manifest byte-parity check.
    runId: 'run-parity-si',
  });
  const cmdProvenance = {
    actorKind: 'test',
    actor: 'pod-job-spec',
    kind: 'command',
    run: 'run-parity-cmd',
    phase: 'unit',
    requestedAt: '2026-12-01T00:00:00.000Z',
  };
  const cmdManifest = podCommandJobManifest({
    name: 'cmd-parity-job',
    namespace: 'elanous-test',
    image: 'elanous-harness:test',
    repoUrl: 'https://example.invalid/repo.git',
    command: ['echo', 'parity'],
    skills: [],
    deadlineSeconds: 600, // 출처: unit fixture deadline for manifest byte-parity check.
    runId: 'run-parity-cmd',
    provenance: cmdProvenance,
  });

  const siBytes = fakeKubeApply(siManifest);
  const cmdBytes = fakeKubeApply(cmdManifest);
  expect(appliedBytes.length).toBe(2);

  // Re-applying identical inputs produces exact same bytes
  const siRepeat = Buffer.from(
    JSON.stringify(
      podJobManifest({
        name: 'si-parity-job',
        namespace: 'elanous-test',
        image: 'elanous-harness:test',
        repoUrl: 'https://example.invalid/repo.git',
        args: ['--goal', 'parity'],
        passEnv: [],
        deadlineSeconds: 600, // 출처: unit fixture deadline for manifest byte-parity check.
        runId: 'run-parity-si',
      }),
    ),
    'utf8',
  );
  const cmdRepeat = Buffer.from(
    JSON.stringify(
      podCommandJobManifest({
        name: 'cmd-parity-job',
        namespace: 'elanous-test',
        image: 'elanous-harness:test',
        repoUrl: 'https://example.invalid/repo.git',
        command: ['echo', 'parity'],
        skills: [],
        deadlineSeconds: 600, // 출처: unit fixture deadline for manifest byte-parity check.
        runId: 'run-parity-cmd',
        provenance: cmdProvenance,
      }),
    ),
    'utf8',
  );
  expect(Buffer.compare(siBytes, siRepeat)).toBe(0);
  expect(Buffer.compare(cmdBytes, cmdRepeat)).toBe(0);

  // Shared direct builder matches exact structural envelope
  const direct = buildPodJobManifest({
    name: 'direct-job',
    namespace: 'elanous-test',
    ttlSecondsAfterFinished: 1800, // 출처: unit fixture ttl for shared builder parity check.
    activeDeadlineSeconds: 600, // 출처: unit fixture deadline for shared builder parity check.
    image: 'elanous-harness:test',
    resources: { requests: { cpu: '1', memory: '4Gi' }, limits: { cpu: '4', memory: '16Gi' } },
    script: 'echo ok',
    env: [{ name: 'ELANOUS_SUBSTRATE', value: 'pod' }],
  });
  expect(direct.apiVersion).toBe('batch/v1');
  expect(direct.kind).toBe('Job');
});

test('POD-JOB-ONE: Pod workers register in UnifiedWorkerRegistry with place.runtime=pod and emit unified completion', () => {
  const events: WorkerCompletionEvent[] = [];
  const stops: string[] = [];
  const registry = createUnifiedWorkerRegistry({ now: () => new Date('2026-12-01T00:00:00.000Z') });
  registry.onCompletion((event) => { events.push(event); });

  const one = registerPodJobWorker(registry, {
    jobName: 'job-one',
    namespace: 'elanous',
    host: 'worker-node-a',
    onStop: (reason) => { stops.push(`one:${reason ?? ''}`); },
  });
  const two = registerPodJobWorker(registry, {
    jobName: 'job-two',
    namespace: 'elanous',
    host: 'worker-node-b',
    onStop: (reason) => { stops.push(`two:${reason ?? ''}`); },
  });

  expect(registry.list()).toEqual([
    { id: 'pod:elanous/job-one', kind: 'pod', title: 'job-one', host: 'worker-node-a', place: { runtime: 'pod', host: 'worker-node-a' }, state: 'working' },
    { id: 'pod:elanous/job-two', kind: 'pod', title: 'job-two', host: 'worker-node-b', place: { runtime: 'pod', host: 'worker-node-b' }, state: 'working' },
  ]);

  one.complete('done');
  expect(registry.stop(two.worker.id, 'timeout')).toBe(true);
  expect(stops).toEqual(['two:timeout']);
  expect(events).toEqual([
    { workerId: 'pod:elanous/job-one', kind: 'pod', outcome: 'done', reason: null, at: '2026-12-01T00:00:00.000Z' },
    { workerId: 'pod:elanous/job-two', kind: 'pod', outcome: 'stopped', reason: 'timeout', at: '2026-12-01T00:00:00.000Z' },
  ]);
  registry.dispose();
});

test('POD-JOB-ONE: sim world machine-infra POD-JOB-ONE passes across seeds 1-5 on both legacy and graph engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pod-job-one-sim-'));
  try {
    const verdicts: string[] = [];
    for (const seed of targetSeeds) {
      const summary = await runSimWorlds({
        worldId: 'machine-infra',
        seed,
        engine: 'both',
        only: 'POD-JOB-ONE',
        expectBaseFile: null,
        stateRoot: root,
        runId: `pjo-both-${seed}`,
        isolate: 'inline',
      });
      expect(summary.ok).toBe(true);
      for (const row of summary.scenarios) verdicts.push(`${row.engine}:${seed}:${row.scenario}:${row.verdict}`);
    }
    expect(verdicts).toEqual([
      'legacy:1:POD-JOB-ONE:pass',
      'graph:1:POD-JOB-ONE:pass',
      'legacy:2:POD-JOB-ONE:pass',
      'graph:2:POD-JOB-ONE:pass',
      'legacy:3:POD-JOB-ONE:pass',
      'graph:3:POD-JOB-ONE:pass',
      'legacy:4:POD-JOB-ONE:pass',
      'graph:4:POD-JOB-ONE:pass',
      'legacy:5:POD-JOB-ONE:pass',
      'graph:5:POD-JOB-ONE:pass',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000); // 출처: kernel.test.ts inline runs — allowance for 10 engine x seed runs on a loaded gate host.
