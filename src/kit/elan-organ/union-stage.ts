import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { appendGraphRunEvent, graphRunEventLedgerPath } from '../../graph-runner/graph-run-event-ledger.js';
import { runUnionImplementation, type UnionImplPorts } from './union-impl.js';

/** A best-effort stage record: observation must never change the runner's outcome. */
export function unionStage(root: string, title: string, captain: string) {
  const graphId = 'union-teammates', graphRunId = randomUUID(), nodeId = 'run';
  const dir = join(root, 'graph-runs', graphId), file = join(dir, `${graphRunId}.json`);
  const startedAt = new Date().toISOString(), joined = new Set<string>();
  let sequence = 0, warning: string | undefined;
  const protect = (fn: () => void) => {
    if (warning) return;
    try { fn(); } catch (error) { warning = `Stage recording failed: ${String(error)}`; }
  };
  const save = (status: 'running' | 'done' | 'failed') => {
    const state = { graphId, runId: graphRunId, status, startedAt, ...(status === 'running' ? {} : { finishedAt: new Date().toISOString() }), path: ['run'], nodes: [], executed: 0 };
    const temp = `${file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  };
  const emit = (type: string, data: Record<string, unknown>) => {
    const n = ++sequence;
    appendGraphRunEvent(graphRunEventLedgerPath(root, graphId, graphRunId), { graphId, runId: graphRunId, type: 'stage.event', eventId: `${graphRunId}:${n}`, sequence: n,
      emittedAt: new Date().toISOString(), source: { kind: 'node', nodeId }, data: { type, ...data } });
  };
  const joinMember = (id: string) => {
    if (!joined.has(id)) { emit('member.joined', { member: { id, name: id } }); joined.add(id); }
  };
  protect(() => {
    mkdirSync(dir, { recursive: true }); save('running');
    emit('organ.formed', { title, depts: { captain: { elan: captain } } });
    emit('member.joined', { member: { id: captain, name: 'Captain', role: 'captain' } });
    emit('node.started', { elan: captain, node: 'coordinate' });
  });
  return {
    runId: graphRunId,
    get warning() { return warning; },
    join(id: string) { protect(() => joinMember(id)); },
    event(id: string, type: 'started' | 'done' | 'failed') {
      protect(() => { joinMember(id); emit(`node.${type}`, { elan: id, node: id }); });
    },
    finish(ok: boolean) { protect(() => { emit(ok ? 'node.done' : 'node.failed', { elan: captain, node: 'coordinate' }); save(ok ? 'done' : 'failed'); }); },
  };
}

/** Observe the existing runner without handing its scheduling or landing to the graph engine. */
export async function runObservedUnion(root: string, cell: string, goal: string, ports: UnionImplPorts, runId: Parameters<typeof runUnionImplementation>[4] = randomUUID(), paths?: string) {
  const recorder = unionStage(root, cell, `${cell}:captain`);
  const stage: NonNullable<UnionImplPorts['stage']> = async event => {
    recorder.event(event.unit, event.type);
    await ports.stage?.(event);
  };
  const result = await runUnionImplementation(root, cell, goal, { ...ports, stage, async decompose(ask) {
    const units = await ports.decompose(ask);
    for (const unit of units) recorder.join(unit.id);
    return units;
  } }, runId, paths);
  recorder.finish(result.ok);
  return { ...result, ...(recorder.warning && !result.stageWarning ? { stageWarning: recorder.warning } : {}), ...(recorder.warning && !result.weaveRecord ? { weaveRecord: `Weave record unwritten: ${recorder.warning}. Check the record path and permissions.` } : {}), weaveRunId: recorder.runId };
}
