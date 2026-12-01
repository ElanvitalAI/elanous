// POD-JOB-ONE (WORKER-UNIFY §6-7) — single shared Kubernetes batch/v1 Job manifest generator
// and UnifiedWorkerRegistry registration helper (`place.runtime = 'pod'`) for both
// self-implement-pod and pod-command-job.
import type {
  UnifiedWorker,
  UnifiedWorkerRegistry,
  WorkerCompletionOutcome,
  WorkerPlace,
  WorkerState,
} from '../../els/worker-registry.js';

export interface PodJobManifestSpec {
  readonly name: string;
  readonly namespace: string;
  readonly jobLabels?: Readonly<Record<string, string>>;
  readonly jobAnnotations?: Readonly<Record<string, string>>;
  readonly ttlSecondsAfterFinished: number;
  readonly activeDeadlineSeconds: number;
  readonly podLabels?: Readonly<Record<string, string>>;
  readonly podAnnotations?: Readonly<Record<string, string>>;
  readonly initContainers?: readonly Record<string, unknown>[];
  readonly image: string;
  readonly imagePullPolicy?: 'Never' | 'IfNotPresent';
  readonly resources: {
    readonly requests: Readonly<Record<string, string>>;
    readonly limits: Readonly<Record<string, string>>;
  };
  readonly script: string;
  readonly env: readonly Record<string, unknown>[];
  readonly volumeMounts?: readonly Record<string, unknown>[];
  readonly volumes?: readonly Record<string, unknown>[];
}

/**
 * The single shared Kubernetes Job manifest builder used by both `self-implement-pod.ts`
 * and `pod-command-job.ts`. Keeps field ordering and conditional omission identical so both
 * callers produce byte-identical Job manifests for equivalent inputs.
 */
export function buildPodJobManifest(spec: PodJobManifestSpec): Record<string, unknown> {
  return {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels: { 'elanous.substrate': 'pod', 'elanous.job': spec.name, ...spec.jobLabels },
      ...(spec.jobAnnotations ? { annotations: spec.jobAnnotations } : {}),
    },
    spec: {
      backoffLimit: 0,
      ttlSecondsAfterFinished: spec.ttlSecondsAfterFinished,
      activeDeadlineSeconds: spec.activeDeadlineSeconds,
      template: {
        metadata: {
          labels: { 'elanous.job': spec.name, ...spec.podLabels },
          ...(spec.podAnnotations ? { annotations: spec.podAnnotations } : {}),
        },
        spec: {
          restartPolicy: 'Never',
          securityContext: { runAsUser: 1000, fsGroup: 1000 },
          ...(spec.initContainers && spec.initContainers.length > 0 ? { initContainers: [...spec.initContainers] } : {}),
          containers: [{
            name: 'child',
            image: spec.image,
            imagePullPolicy: spec.imagePullPolicy ?? 'Never',
            resources: spec.resources,
            command: ['bash', '-c'],
            args: [spec.script],
            env: [...spec.env],
            ...(spec.volumeMounts && spec.volumeMounts.length > 0 ? { volumeMounts: [...spec.volumeMounts] } : {}),
          }],
          ...(spec.volumes && spec.volumes.length > 0 ? { volumes: [...spec.volumes] } : {}),
        },
      },
    },
  };
}

export interface PodJobWorkerInput {
  readonly id?: string;
  readonly jobName: string;
  readonly namespace: string;
  readonly title?: string;
  readonly host?: string | null;
  readonly initialState?: WorkerState;
  /** Called when the unified worker registry invokes stop() on this Pod Job. */
  readonly onStop?: (reason?: string) => void;
}

export interface PodJobWorkerHandle {
  readonly worker: UnifiedWorker;
  complete(outcome: WorkerCompletionOutcome, reason?: string | null): void;
}

/** Create a UnifiedWorker adapter for a Pod Job with canonical `place.runtime = 'pod'`. */
export function createPodJobWorker(input: PodJobWorkerInput): PodJobWorkerHandle {
  const id = input.id ?? `pod:${input.namespace}/${input.jobName}`;
  const host = input.host ?? null;
  const place: Readonly<WorkerPlace> = host ? { runtime: 'pod', host } : { runtime: 'pod' };
  let state: WorkerState = input.initialState ?? 'working';
  let finished = false;
  const listeners = new Set<(outcome: WorkerCompletionOutcome, reason: string | null) => void>();

  const complete = (outcome: WorkerCompletionOutcome, reason: string | null = null): void => {
    if (finished) return;
    finished = true;
    state = outcome === 'done' ? 'done' : 'failed';
    for (const cb of listeners) cb(outcome, reason);
  };

  const worker: UnifiedWorker = {
    id,
    kind: 'pod',
    title: input.title ?? input.jobName,
    host,
    place,
    get state(): WorkerState { return state; },
    stop(reason?: string) {
      if (finished) return;
      finished = true;
      state = 'failed';
      input.onStop?.(reason);
    },
    onCompletion(cb) {
      listeners.add(cb);
      return { dispose: () => { listeners.delete(cb); } };
    },
  };

  return { worker, complete };
}

/** Register a Pod Job into the unified worker registry with `place.runtime = 'pod'`. */
export function registerPodJobWorker(
  registry: UnifiedWorkerRegistry,
  input: PodJobWorkerInput,
): PodJobWorkerHandle {
  const handle = createPodJobWorker(input);
  registry.register(handle.worker);
  return handle;
}
