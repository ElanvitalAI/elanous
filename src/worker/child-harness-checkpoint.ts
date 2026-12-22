// CHILD-HARNESS-CHECKPOINT-RESUME: standalone graph capsules only. SI closures are not serializable.
// The graph ledger owns effects, approvals and resume fencing; this receipt owns workspace/context evidence.
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { getTestStateRoot } from '../nexus/paths.js';
import { readGraphRun, runGraph, type GraphRunOptions, type GraphRunState } from '../graph-runner/runner.js';

export const CHILD_CHECKPOINT_ENV = 'ELANOUS_CHILD_CHECKPOINT';
export interface CheckpointPolicy { everyMs: number; maxResumes: number; summaryChars: number }
export function checkpointPolicy(): CheckpointPolicy {
  const p = parse(readFileSync(join(policiesDir(), 'child-harness-checkpoint.yaml'), 'utf8'));
  const num = (key: string, min: number, max: number) => {
    if (!Number.isFinite(p?.[key])) throw new Error(`Invalid checkpoint policy: ${key}`);
    return Math.max(min, Math.min(max, Math.floor(p[key])));
  };
  return { everyMs: num('every_ms', 100, 3_600_000), maxResumes: num('max_resumes', 0, 10), summaryChars: num('summary_chars', 1, 65_536) };
}
export interface ChildCheckpoint {
  schema: 1; graphPath: string; workspace: string; root: string; graphId: string; runId: string;
  node: string | null; at: number; resumeCount: number; lostMinutes: number;
  conversationSummary: string; workspacePatch: string | null;
}
export function readChildCheckpoint(file: string): ChildCheckpoint {
  const c = JSON.parse(readFileSync(file, 'utf8')) as ChildCheckpoint;
  if (c.schema !== 1 || ![c.graphPath, c.workspace, c.root, c.graphId, c.runId].every(v => typeof v === 'string' && v.length)
    || ![c.at, c.resumeCount, c.lostMinutes].every(v => Number.isFinite(v) && v >= 0)
    || !Number.isInteger(c.resumeCount)) throw new Error('Invalid child checkpoint; refusing a fresh start');
  return c;
}
function durableWrite(file: string, value: ChildCheckpoint) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, file);
  const dir = openSync(dirname(file), 'r');
  try { fsyncSync(dir); } finally { closeSync(dir); }
}
/** Same-workspace recovery: never roll back live files or bypass graph effect/approval prechecks.
 * workspacePatch is a handoff aid (tracked binary diff); plain bodies retain their artifact directory.
 * lostMinutes is the upper bound since the last durable snapshot, including restart delay. */
export async function runCheckpointedChildGraph(path: string, options: GraphRunOptions, config?: {
  file: string; workspace: string; policy?: CheckpointPolicy; now?: () => number;
}): Promise<GraphRunState & { childCheckpoint?: Pick<ChildCheckpoint, 'resumeCount' | 'lostMinutes'> }> {
  if (!config) return runGraph(path, options);
  const policy = config.policy ?? checkpointPolicy(), now = config.now ?? Date.now;
  const root = options.workdir?.stateRoot ?? options.deps?.root ?? getTestStateRoot() ?? effectiveInstanceRoot();
  const identity = { graphPath: resolve(path), workspace: resolve(config.workspace), root: resolve(root) };
  const previous = existsSync(config.file) ? readChildCheckpoint(config.file) : undefined;
  if (previous && Object.entries(identity).some(([key, value]) => previous[key as keyof ChildCheckpoint] !== value))
    throw new Error('Child checkpoint identity changed; refusing resume');
  if (previous && (options.resumeRunId || options.runId || options.launchKey || options.fromNodeId || options.fromVisitId))
    throw new Error('Child checkpoint cannot override an explicit graph launch/resume');
  const saved = previous ? readGraphRun(previous.graphId, previous.runId, root) : undefined;
  const metrics = { resumeCount: previous?.resumeCount ?? 0, lostMinutes: previous?.lostMinutes ?? 0 };
  if (saved?.status === 'done') return { ...saved, childCheckpoint: metrics };
  if (saved && saved.status !== 'running' && saved.status !== 'paused') throw new Error(`Child checkpoint cannot resume ${saved.status}`);
  if (previous) {
    if (metrics.resumeCount >= policy.maxResumes) throw new Error('Child checkpoint resume budget exhausted');
    metrics.resumeCount++;
    metrics.lostMinutes += Math.max(0, now() - previous.at) / 60_000;
  }
  let latest: GraphRunState | undefined, lastNode: string | undefined;
  const checkpoint = () => {
    if (!latest) return;
    let workspacePatch: string | null = null;
    try { workspacePatch = execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: identity.workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
    catch { /* Plain work-graph bodies retain artifacts in place; no git patch is claimed. */ }
    durableWrite(config.file, { schema: 1, ...identity, graphId: latest.graphId, runId: latest.runId,
      node: latest.currentNode?.nodeId ?? latest.path.at(-1) ?? null, at: now(), ...metrics,
      conversationSummary: JSON.stringify(latest.nodes.map(n => ({ node: n.nodeId, output: n.output, error: n.error }))).slice(-policy.summaryChars), workspacePatch });
  };
  let checkpointError: unknown;
  const timer = setInterval(() => { try { checkpoint(); } catch (e) { checkpointError = e; } }, policy.everyMs);
  timer.unref();
  try {
    const state = await runGraph(path, { ...options,
      ...(previous ? { resumeRunId: previous.runId, resumeGraphId: previous.graphId } : {}),
      deps: { ...options.deps, withPersistFence(state, persist) {
        if (checkpointError) throw checkpointError;
        if (options.deps?.withPersistFence) options.deps.withPersistFence(state, persist); else persist();
        latest = state;
        const node = `${state.path.length}:${state.currentNode?.nodeId ?? ''}:${state.nodes.length}`;
        if (node !== lastNode) { checkpoint(); lastNode = node; }
      } } });
    latest = state; checkpoint();
    return { ...state, childCheckpoint: metrics };
  } finally { clearInterval(timer); }
}
