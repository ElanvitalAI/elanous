// SIM-WORLD machine-infra · POD-JOB-ONE (WORKER-UNIFY §6-7):
// One shared batch/v1 Job generator (`buildPodJobManifest`) used by both `self-implement-pod.ts`
// and `pod-command-job.ts` + Pod worker registration with `place.runtime = 'pod'` in UnifiedWorkerRegistry.
import { createUnifiedWorkerRegistry, type WorkerCompletionEvent } from '../../../els/worker-registry.js';
import { podCommandJobManifest } from '../../../task-orchestrator/surfaces/pod-command-job.js';
import { buildPodJobManifest, registerPodJobWorker } from '../../../task-orchestrator/surfaces/pod-job-spec.js';
import { podJobManifest } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface FakeKubeAppliedJob {
  readonly caller: 'self-implement' | 'pod-command';
  readonly name: string;
  readonly bytes: Buffer;
  readonly manifest: Record<string, unknown>;
}

interface FakeKubeDevice {
  apply(caller: 'self-implement' | 'pod-command', manifest: Record<string, unknown>): Buffer;
  applied(): readonly FakeKubeAppliedJob[];
  stop(jobName: string, reason?: string): void;
  stopped(): readonly { readonly jobName: string; readonly reason: string | undefined }[];
}

function createFakeKubeDevice(): FakeKubeDevice {
  const jobs: FakeKubeAppliedJob[] = [];
  const stops: Array<{ readonly jobName: string; readonly reason: string | undefined }> = [];
  return {
    apply(caller, manifest) {
      const bytes = Buffer.from(JSON.stringify(manifest), 'utf8');
      const meta = manifest.metadata as { name?: string } | undefined;
      jobs.push({ caller, name: meta?.name ?? 'unknown', bytes, manifest });
      return bytes;
    },
    applied: () => [...jobs],
    stop(jobName, reason) {
      stops.push({ jobName, reason });
    },
    stopped: () => [...stops],
  };
}

export const simWorldDevices: readonly SimWorldDeviceDef<FakeKubeDevice>[] = [{
  id: 'FAKE-KUBE-POD-JOB',
  title: 'deterministic fake kube Job apply and stop device for POD-JOB-ONE',
  create: () => createFakeKubeDevice(),
}];

/** Rebuild the shared Job manifest from an applied manifest's caller-specific fields and verify byte identity. */
function canonicalRebuiltBytes(applied: Record<string, unknown>): Buffer {
  const meta = applied.metadata as {
    name: string;
    namespace: string;
    labels: Record<string, string>;
    annotations?: Record<string, string>;
  };
  const spec = applied.spec as {
    ttlSecondsAfterFinished: number;
    activeDeadlineSeconds: number;
    template: {
      metadata: { labels: Record<string, string>; annotations?: Record<string, string> };
      spec: {
        initContainers?: Record<string, unknown>[];
        containers: Array<{
          image: string;
          imagePullPolicy?: 'Never' | 'IfNotPresent';
          resources: { requests: Record<string, string>; limits: Record<string, string> };
          args: string[];
          env: Record<string, unknown>[];
          volumeMounts?: Record<string, unknown>[];
        }>;
        volumes?: Record<string, unknown>[];
      };
    };
  };
  const container = spec.template.spec.containers[0]!;
  const rebuilt = buildPodJobManifest({
    name: meta.name,
    namespace: meta.namespace,
    jobLabels: meta.labels,
    ...(meta.annotations ? { jobAnnotations: meta.annotations } : {}),
    ttlSecondsAfterFinished: spec.ttlSecondsAfterFinished,
    activeDeadlineSeconds: spec.activeDeadlineSeconds,
    podLabels: spec.template.metadata.labels,
    ...(spec.template.metadata.annotations ? { podAnnotations: spec.template.metadata.annotations } : {}),
    ...(spec.template.spec.initContainers ? { initContainers: spec.template.spec.initContainers } : {}),
    image: container.image,
    ...(container.imagePullPolicy ? { imagePullPolicy: container.imagePullPolicy } : {}),
    resources: container.resources,
    script: container.args[0]!,
    env: container.env,
    ...(container.volumeMounts ? { volumeMounts: container.volumeMounts } : {}),
    ...(spec.template.spec.volumes ? { volumes: spec.template.spec.volumes } : {}),
  });
  return Buffer.from(JSON.stringify(rebuilt), 'utf8');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POD-JOB-ONE',
  title: 'both Pod Job callers produce byte-identical batch/v1 Job manifests via one generator and register place.runtime=pod workers',
  devices: ['FAKE-KUBE-POD-JOB'],
  async run(ctx: SimWorldScenarioContext) {
    const kube = ctx.device<FakeKubeDevice>('FAKE-KUBE-POD-JOB');
    const seed = ctx.seed;
    const namespace = `sim-pod-ns-${seed}`;
    const image = `elanous-harness:seed-${seed}`;
    const deadlineSeconds = 300 + seed * 60; // 출처: deterministic seed-derived deadline for fake kube Pod Job fixture.
    const siName = `si-job-seed-${seed}`;
    const cmdName = `cmd-job-seed-${seed}`;
    const repoUrl = 'https://example.invalid/elanous-sim.git';

    const siManifest = podJobManifest({
      name: siName,
      namespace,
      image,
      repoUrl,
      args: ['--goal', `seed-${seed}`],
      passEnv: [],
      deadlineSeconds,
      runId: `run-si-${seed}`,
    });
    const cmdManifest = podCommandJobManifest({
      name: cmdName,
      namespace,
      image,
      repoUrl,
      command: ['echo', `seed-${seed}`],
      skills: [],
      deadlineSeconds,
      runId: `run-cmd-${seed}`,
      provenance: {
        actorKind: 'sim',
        actor: 'pod-job-one',
        kind: 'command',
        run: `run-cmd-${seed}`,
        phase: 'sim',
        requestedAt: '2026-12-01T00:00:00.000Z',
      },
    });

    const siBytes = kube.apply('self-implement', siManifest);
    const cmdBytes = kube.apply('pod-command', cmdManifest);
    const siCanonicalBytes = canonicalRebuiltBytes(siManifest);
    const cmdCanonicalBytes = canonicalRebuiltBytes(cmdManifest);

    if (Buffer.compare(siBytes, siCanonicalBytes) !== 0) {
      return { ok: false, reason: 'self-implement Job manifest bytes differ from shared generator', diff: `seed=${seed} si byte mismatch` };
    }
    if (Buffer.compare(cmdBytes, cmdCanonicalBytes) !== 0) {
      return { ok: false, reason: 'pod-command Job manifest bytes differ from shared generator', diff: `seed=${seed} cmd byte mismatch` };
    }

    // Verify both callers emit identical top-level Kubernetes Job contract fields
    for (const row of kube.applied()) {
      const m = row.manifest as {
        apiVersion?: unknown;
        kind?: unknown;
        metadata?: { labels?: Record<string, string> };
        spec?: { backoffLimit?: unknown; template?: { spec?: { restartPolicy?: unknown; securityContext?: { runAsUser?: unknown; fsGroup?: unknown } } } };
      };
      if (
        m.apiVersion !== 'batch/v1' ||
        m.kind !== 'Job' ||
        m.metadata?.labels?.['elanous.substrate'] !== 'pod' ||
        m.metadata?.labels?.['elanous.job'] !== row.name ||
        m.spec?.backoffLimit !== 0 ||
        m.spec?.template?.spec?.restartPolicy !== 'Never' ||
        m.spec?.template?.spec?.securityContext?.runAsUser !== 1000 ||
        m.spec?.template?.spec?.securityContext?.fsGroup !== 1000
      ) {
        return { ok: false, reason: 'shared Job contract broken', diff: `${row.caller}: ${JSON.stringify(m.metadata)}` };
      }
    }

    // Verify UnifiedWorkerRegistry registration with place.runtime = 'pod'
    const completions: WorkerCompletionEvent[] = [];
    const registry = createUnifiedWorkerRegistry({ now: () => new Date(1_760_000_000_000 + seed * 1000) });
    registry.onCompletion((event) => { completions.push(event); });

    const siHandle = registerPodJobWorker(registry, {
      jobName: siName,
      namespace,
      title: `self-implement ${siName}`,
      host: `pod-node-${seed}`,
      onStop: (reason) => kube.stop(siName, reason),
    });
    const cmdHandle = registerPodJobWorker(registry, {
      jobName: cmdName,
      namespace,
      title: `pod-command ${cmdName}`,
      host: `pod-node-${seed}`,
      onStop: (reason) => kube.stop(cmdName, reason),
    });

    const rows = registry.list();
    if (rows.length !== 2) {
      return { ok: false, reason: 'worker registry count mismatch', diff: `expected 2 rows got ${rows.length}` };
    }
    for (const row of rows) {
      if (row.kind !== 'pod' || row.place?.runtime !== 'pod' || row.place?.host !== `pod-node-${seed}`) {
        return { ok: false, reason: 'worker place.runtime is not pod', diff: JSON.stringify(row) };
      }
    }

    // Complete one Pod worker naturally and stop the other via the unified stop door
    siHandle.complete('done');
    const stoppedOk = registry.stop(cmdHandle.worker.id, 'cancelled-by-sim');
    if (!stoppedOk || kube.stopped().length !== 1 || kube.stopped()[0]!.jobName !== cmdName) {
      return { ok: false, reason: 'pod worker stop door failed', diff: JSON.stringify(kube.stopped()) };
    }
    if (completions.map((c) => `${c.kind}:${c.outcome}`).join(',') !== 'pod:done,pod:stopped') {
      return { ok: false, reason: 'pod worker completion events mismatch', diff: JSON.stringify(completions) };
    }

    ctx.recorder.event('machine-infra:pod-job-one', {
      seed,
      siByteLen: siBytes.length,
      cmdByteLen: cmdBytes.length,
      registered: rows.map((r) => ({ id: r.id, kind: r.kind, place: r.place })),
      completions: completions.map((c) => ({ workerId: c.workerId, outcome: c.outcome })),
    });
    registry.dispose();
    return { ok: true };
  },
}];
