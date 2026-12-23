// WORKER-UNIFY-V2 core · TA driver — a TA graph run (src/orchestrate/ta-worker.ts runTaWorker · ELS-ORCH-TA-WORKER) as a
// fleet worker, or a memory-heavy CODE slice in a Pod when spawned without params.graph (`eln fleet batch --kind ta`).
// Graph runs: spawn starts the run in the background; node lifecycle events become contract `tool` events; stop aborts.
// Slice runs: delegates the capsule lifecycle to createChildHarnessFleetDriver, runs the slice in a Kubernetes Pod via
// runPodCommand, collects CODE_RECEIPT + answeredBy, and deletes the Job/Pod on completion and cleanup (0 Pods left).
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentEventEmitter } from '../agent-events/emit.js';
import type { AnsweredBrain } from '../agent/types.js';
import type { MessageEnvelope as MsgEnvelope } from '../msg/msg-store.js';
import type { GraphNodeLifecycleEvent, GraphRunOptions } from '../graph-runner/runner-types.js';
import { podCommandJobFailureInfo, runPodCommand } from '../task-orchestrator/surfaces/pod-command-job.js';
import { defaultGhToken, defaultKubectl, type Kubectl } from '../task-orchestrator/surfaces/self-implement-pod.js';
import type { ChildHarnessContinueResult } from './child-harness-continue.js';
import { CODE_RECEIPT } from './code-deliverable.js';
import {
  createChildHarnessFleetDriver,
  realChildHarnessHost,
  type CapsuleBodyInput,
  type ChildHarnessDriverOptions,
  type ChildHarnessHost,
} from './fleet-child-harness.js';
import { fleetOrganWorkdir, type FleetOrganWorkdir } from './fleet-organ-workdir.js';
import { loadFleetPoolPolicy } from './fleet-pool.js';
import type { FleetDriver } from './fleet.js';
import { buildWorkerBrief, resolveBriefPolicy } from './worker-brief.js';
import type { WorkerOwnEvent } from './contract.js';

export const taPodBoundary: { kubectl: Kubectl } = {
  kubectl: (args, input, timeoutMs) => defaultKubectl(args, input, timeoutMs),
};

export interface TaFleetDriverOpts {
  /** Run one TA envelope (default: runTaWorker). */
  readonly runTa?: typeof import('../orchestrate/ta-worker.js').runTaWorker;
  /** Node lifecycle subscription (default: the graph runner's in-process hook). */
  readonly onLifecycle?: (listener: (event: GraphNodeLifecycleEvent) => void) => () => void;
  /** Graph runner options every run gets (test universe: its state root and capability providers). */
  readonly runOptions?: GraphRunOptions;
  /** els child-tab emitter for the ⎔ run tab (default: the process emitter; null = no tab). */
  readonly emitter?: AgentEventEmitter | null;
  /** Where the result envelope goes besides the fleet (e.g. the coordinator's mailbox). */
  readonly postResult?: (envelope: MsgEnvelope) => Promise<unknown> | unknown;
  /** Capsule host for code_slice Pod runs (default: realChildHarnessHost). */
  readonly host?: ChildHarnessHost;
  /** Child harness driver options for code_slice Pod runs. */
  readonly capsuleOptions?: Omit<ChildHarnessDriverOptions, 'runBody'>;
  /** Kubernetes CLI seam for code_slice Pod runs (default: taPodBoundary.kubectl). */
  readonly kubectl?: Kubectl;
  /** GitHub token seam for code_slice Pod runs. */
  readonly ghToken?: () => string;
  /** Kubernetes namespace for code_slice Pod runs. */
  readonly podNamespace?: string;
  /** Poll interval in ms for code_slice Pod runs. */
  readonly pollMs?: number;
}

interface Run {
  readonly abort: AbortController;
  readonly workdir?: FleetOrganWorkdir;
  completion?: Promise<void>;
  done: boolean;
  result: { ok: boolean; summary: string } | null;
  stopReason: string | null;
}

interface SlicePodRecord {
  readonly job: string;
  readonly namespace: string;
  deleted: boolean;
  error?: string;
}

function readPodAnsweredBy(artifactsDir: string): readonly AnsweredBrain[] | undefined {
  const path = join(artifactsDir, 'answered-by.json');
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { provider?: unknown; model?: unknown };
    if (typeof parsed.model === 'string' && parsed.model.trim()) {
      return [{ provider: typeof parsed.provider === 'string' && parsed.provider.trim() ? parsed.provider.trim() : 'ta-pod', model: parsed.model.trim() }];
    }
  } catch { /* malformed answered-by stays unmeasured */ }
  return undefined;
}

const TA_POD_SLICE_SCRIPT = `
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const arg = process.argv.find((a) => a.startsWith('ELANOUS_TA_META='));
if (!arg) { console.error('missing ELANOUS_TA_META'); process.exit(2); }
const meta = JSON.parse(Buffer.from(arg.slice('ELANOUS_TA_META='.length), 'base64url').toString('utf8'));
const home = process.env.HOME;
if (!home) { console.error('missing HOME'); process.exit(2); }
const outbox = join(home, 'outbox');
mkdirSync(outbox, { recursive: true });

if (typeof meta.branch === 'string' && meta.branch.trim() && !meta.branch.startsWith('-')) {
  const co = run('git', ['checkout', '-q', '-B', meta.branch, meta.base]);
  if (co.status !== 0) { console.error(co.stderr || 'git checkout failed'); process.exit(co.status || 1); }
}

const which = (name) => run('sh', ['-c', 'command -v "$1"', 'sh', name]).status === 0;
const cli = which('elanous') ? 'elanous' : which('eln') ? 'eln' : null;
if (!cli) { console.error('TA pod slice CLI not found in PATH'); process.exit(127); }

const childEnv = {
  ...process.env,
  ELANOUS_ELAN_ARTIFACTS: outbox,
  ...(typeof meta.model === 'string' && meta.model ? { ELANOUS_LLM_MODEL: meta.model } : {}),
  ...(typeof meta.provider === 'string' && meta.provider ? { ELANOUS_LLM_PROVIDER: meta.provider } : {}),
};
const res = run(cli, ['agent', '--json', String(meta.goal ?? '')], { env: childEnv, maxBuffer: 16 * 1024 * 1024 });
if (res.stdout) process.stdout.write(res.stdout);
if (res.stderr) process.stderr.write(res.stderr);
if (res.status !== 0) process.exit(res.status || 1);

const answeredPath = join(outbox, 'answered-by.json');
if (!existsSync(answeredPath)) {
  const lines = String(res.stdout ?? '').trim().split(/\\r?\\n/).reverse();
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line);
      const first = Array.isArray(parsed.answeredBy) ? parsed.answeredBy[0] : null;
      const provider = typeof first?.provider === 'string' && first.provider.trim() ? first.provider.trim()
        : typeof parsed.provider === 'string' && parsed.provider.trim() ? parsed.provider.trim()
        : typeof meta.provider === 'string' && meta.provider.trim() ? meta.provider.trim() : null;
      const model = typeof first?.model === 'string' && first.model.trim() ? first.model.trim()
        : typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : null;
      if (model) {
        writeFileSync(answeredPath, JSON.stringify({ ...(provider ? { provider } : {}), model }));
        break;
      }
    } catch { /* ignore non-JSON lines */ }
  }
}

const receiptPath = join(outbox, 'code-deliverable.json');
if (!existsSync(receiptPath)) {
  console.error('ta pod slice produced no code-deliverable.json');
  process.exit(1);
}
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
if (typeof receipt.branch === 'string' && receipt.branch.trim() && !receipt.branch.startsWith('-')
    && typeof receipt.head === 'string' && /^[a-f0-9]{40}$/.test(receipt.head)) {
  const push = run('git', ['push', '-q', 'origin', \`\${receipt.head}:refs/heads/\${receipt.branch}\`]);
  if (push.status !== 0) { console.error(push.stderr || 'git push failed'); process.exit(push.status || 1); }
}
`.trim();

export function createTaFleetDriver(opts: TaFleetDriverOpts = {}): FleetDriver {
  const runs = new Map<string, Run>();
  const slicePods = new Map<string, SlicePodRecord>();
  const sliceMemoryMb = new Map<string, number>();
  const host = opts.host ?? realChildHarnessHost;
  const kubectl: Kubectl = (args, stdin, timeoutMs) => (opts.kubectl ?? taPodBoundary.kubectl)(args, stdin, timeoutMs);
  const namespace = opts.podNamespace ?? 'elanous-test';

  const deletePodJob = (job: string): { deleted: boolean; error?: string } => {
    try {
      const res = kubectl(['-n', namespace, 'delete', 'job', job, '--ignore-not-found', '--wait=true']);
      if (res.status === 0) return { deleted: true };
      return { deleted: false, error: res.stderr.trim() || `kubectl delete exited ${res.status}` };
    } catch (error) {
      return { deleted: false, error: error instanceof Error ? error.message : String(error) };
    }
  };

  const runBody = async (body: CapsuleBodyInput): Promise<ChildHarnessContinueResult> => {
    const bodyId = body.workdir.body!.id;
    const baseSha = host.git(body.cwd, ['rev-parse', 'HEAD']).trim();
    const branch = host.git(body.cwd, ['branch', '--show-current']).trim();
    const heavyRamMb = loadFleetPoolPolicy().heavyRamMb;
    const requestedMb = sliceMemoryMb.get(body.workdir.run) ?? heavyRamMb;
    const memoryLimit = `${Math.max(1, Math.ceil(Math.max(heavyRamMb, requestedMb) / 1024))}Gi`;
    const meta = JSON.stringify({
      goal: body.goal, branch, base: baseSha,
      model: body.workdir.env.ELANOUS_LLM_MODEL ?? null,
      provider: body.workdir.env.ELANOUS_LLM_PROVIDER ?? null,
    });
    const metaToken = Buffer.from(meta, 'utf8').toString('base64url');
    let jobName: string | undefined;
    try {
      const podResult = await runPodCommand({
        command: ['bun', '-e', TA_POD_SLICE_SCRIPT, `ELANOUS_TA_META=${metaToken}`],
        provenance: { actorKind: 'union-member', actor: 'ta', kind: 'code-slice', run: body.workdir.run, phase: 'make', requestedAt: new Date().toISOString() },
        clone: true, ...(body.workdir.repo ? { repoUrl: body.workdir.repo } : {}),
        source: { kind: 'commit', sha: baseSha }, memoryLimit, returnLogs: true, namespace, signal: body.signal, kubectl,
        ghToken: () => { try { return (opts.ghToken ?? defaultGhToken)(); } catch { return ''; } },
        ...(opts.pollMs !== undefined ? { pollMs: opts.pollMs } : {}),
      });
      jobName = podResult.job;
      if (podResult.exitCode !== 0 || podResult.artifacts?.error) {
        return { state: 'blocked', turns: 1, sessionId: null, reply: '', reason: `ta pod ${jobName} failed (exit ${podResult.exitCode}${podResult.artifacts?.error ? ` · ${podResult.artifacts.error}` : ''})` };
      }
      const receiptSrc = join(podResult.artifactsDir, CODE_RECEIPT);
      if (!existsSync(receiptSrc)) return { state: 'blocked', turns: 1, sessionId: null, reply: '', reason: `ta pod ${jobName} returned no ${CODE_RECEIPT}` };
      const destReceipt = join(body.workdir.body!.artifactsDir, CODE_RECEIPT);
      copyFileSync(receiptSrc, destReceipt);
      // The Pod pushed its branch to origin from its own container; fetch it into the capsule worktree for CODE validation.
      try {
        const d = JSON.parse(readFileSync(destReceipt, 'utf8')) as { branch?: unknown };
        if (typeof d.branch === 'string' && d.branch.trim() && !d.branch.startsWith('-')) host.git(body.cwd, ['fetch', '--no-tags', 'origin', `refs/heads/${d.branch}`]);
      } catch { /* let code-deliverable validation report */ }
      const brains = readPodAnsweredBy(podResult.artifactsDir);
      return { state: 'done', turns: 1, sessionId: jobName, ...(brains ? { brains } : {}), reply: `CHILD_HARNESS_END done ta pod ${jobName}`, reason: `ta pod ${jobName} completed` };
    } catch (error) {
      const info = podCommandJobFailureInfo(error);
      if (info?.job) jobName = info.job;
      return { state: 'blocked', turns: 1, sessionId: jobName ?? null, reply: '', reason: `ta pod error: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      sliceMemoryMb.delete(body.workdir.run);
      if (jobName) {
        const del = deletePodJob(jobName);
        slicePods.set(bodyId, { job: jobName, namespace, deleted: del.deleted, ...(del.error ? { error: del.error } : {}) });
      }
    }
  };

  const capsule = createChildHarnessFleetDriver(host, { ...opts.capsuleOptions, runBody });

  return {
    id: 'ta',

    async spawn(input, _policy, emit, fleetPolicy, onPid) {
      const params = input.params ?? {};
      const graphPath = typeof params.graph === 'string' && params.graph.trim() ? params.graph : null;
      if (!graphPath) {
        const shared = fleetPolicy?.drivers['child-harness'];
        if (!shared) throw new Error('A ta slice body requires the shared child-harness lifecycle policy');
        const workdir = params.workdir as { run?: string } | undefined;
        if (workdir?.run && typeof params.expectedRamMb === 'number' && Number.isFinite(params.expectedRamMb)) {
          sliceMemoryMb.set(workdir.run, params.expectedRamMb);
        }
        return capsule.spawn(input, shared, emit, fleetPolicy, onPid);
      }
      if (!input.cellId) throw new Error('a TA run needs cellId (its result envelope names the cell)');
      const extraInput = params.input && typeof params.input === 'object' ? (params.input as Record<string, unknown>) : {};
      const mergedInput = { ...extraInput, ...(input.goal ? { goal: input.goal } : {}) };
      if (typeof mergedInput.goal === 'string') {
        mergedInput.goal = buildWorkerBrief({ ...input, goal: mergedInput.goal }, resolveBriefPolicy(fleetPolicy));
      }
      const runTa = opts.runTa ?? (await import('../orchestrate/ta-worker.js')).runTaWorker;
      const onLifecycle = opts.onLifecycle ?? (await import('../graph-runner/runner.js')).onGraphNodeLifecycle;
      const runId = typeof params.runId === 'string' && params.runId ? params.runId : randomUUID();
      const workdir = fleetOrganWorkdir(params.workdir, `ta-${randomUUID()}`);
      const run: Run = { ...(workdir ? { workdir } : {}), abort: new AbortController(), done: false, result: null, stopReason: null };
      runs.set(runId, run);
      const off = onLifecycle((event) => {
        if (event.runId !== runId || (event.phase !== 'start' && event.phase !== 'end')) return;
        const tool: WorkerOwnEvent = event.phase === 'start'
          ? { kind: 'tool', name: event.nodeId, phase: 'start' }
          : { kind: 'tool', name: event.nodeId, phase: 'end', ok: event.outcome !== 'fail', ...(event.reason ? { summary: event.reason } : {}) };
        emit(tool);
      });
      run.completion = runTa({
        correlationId: typeof params.correlationId === 'string' && params.correlationId ? params.correlationId : randomUUID(),
        from: input.owner,
        cellId: input.cellId,
        graphPath: workdir ? resolve(workdir.contract.repo ?? workdir.cwd, graphPath) : graphPath,
        ...(workdir ? { cwd: workdir.cwd } : {}),
        runId,
        input: mergedInput,
        ...(input.parent ? { parent: input.parent } : {}),
        runOptions: { ...opts.runOptions, ...(workdir ? { workdir: workdir.contract } : {}), signal: run.abort.signal },
      }, {
        ...(opts.emitter !== undefined ? { emitter: opts.emitter } : {}),
        ...(opts.postResult ? { postResult: opts.postResult } : {}),
      }).then((r) => {
        const ok = r.status === 'done' && !run.stopReason;
        const summary = run.stopReason ? `stopped: ${run.stopReason} (run ${r.status})` : (r.reply.result?.summary ?? `run ${r.status}`);
        run.result = { ok, summary };
      }, (error: unknown) => {
        run.result = { ok: false, summary: `TA run error: ${error instanceof Error ? error.message : String(error)}` };
      }).finally(() => {
        off();
        run.done = true;
        emit({ kind: 'result', ok: run.result!.ok, summary: run.result!.summary });
      });
      return { ref: runId, registryId: `ta:${runId}`, adopt: false };
    },

    async collect(runId, policy, state) {
      const run = runs.get(runId);
      if (run) return run.result ? { result: run.result } : {};
      const got = await capsule.collect(runId, policy, state);
      return got.result?.code ? { ...got, result: { ...got.result, pid: process.pid } } : got;
    },

    async cleanup(runId, policy) {
      const run = runs.get(runId);
      if (run) {
        if (!run.done && run.workdir) {
          return { salvaged: [], removed: [], left: [{ path: run.workdir.cwd, reason: 'TA run is still exiting' }] };
        }
        return run.workdir?.cleanup() ?? { salvaged: [], removed: [], left: [] };
      }
      const base = await capsule.cleanup!(runId, policy);
      const pod = slicePods.get(runId);
      if (!pod) return base;
      if (!pod.deleted) {
        const retry = deletePodJob(pod.job);
        pod.deleted = retry.deleted;
        pod.error = retry.error;
      }
      if (!pod.deleted) {
        return { ...base, left: [...base.left, { path: pod.job, reason: pod.error ?? 'pod job delete failed' }] };
      }
      return { ...base, removed: [...base.removed, pod.job] };
    },

    async stop(runId, reason) {
      const run = runs.get(runId);
      if (!run) return capsule.stop(runId, reason);
      if (run.done) return `TA run ${runId} already ended`;
      run.stopReason = reason;
      run.abort.abort(new Error(reason));
      if (run.workdir) await run.completion;
      return `TA run ${runId} aborted: ${reason}`;
    },

    rss: async (runId) => runs.has(runId) ? null : process.memoryUsage().rss,
  };
}
