// Historical defect: healthy ticks once produced no work rows; exercise the graph and patrol together.
import { createBody, type RunSupervisorDeps } from '../../../../loop-agent/bodies/run-supervisor.js';
import { fileAgentMemory } from '../../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../../loop-agent/v3/graph-body.js';
import { readLoopReading } from '../../sweep/live.js';
import { loadSweepPolicy } from '../../sweep/policy.js';
import { emptySweepState, ledgerPaths, readRows } from '../../sweep/findings.js';
import { recordSweep, sweepLive } from '../../sweep/sweep.js';

export async function reproduceRunSupervisorTickNoAction(root: string): Promise<string | null> {
  const now = new Date('2026-12-21T00:24:00Z');
  const card = readGraphBody('run-supervisor-agent').card;
  const deps: RunSupervisorDeps = {
    pregateJobs: () => [], openRuns: () => [], proc: () => null, kill: () => false,
    closeRun: () => ({ ok: false, line: 'unexpected close' }),
    relaunch: () => ({ ok: false, line: 'unexpected relaunch' }),
    killed: () => [], recordKilled: () => {}, markRelaunched: () => {},
    closeRecord: () => ({ ok: false, line: 'unexpected close' }),
  };
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  const body = createBody({ stateRoot: root, card }, deps);
  // source: ELAN-SWEEP-RUN-SUPERVISOR-TICK-NO-ACTION contract, 255 ticks in the window.
  for (let i = 0; i < 255; i++) {
    const { report } = await graphBodyTick('run-supervisor-agent', { stateRoot: root, now, body, ports });
    if (report.kpi !== 0 || report.acted.length !== 0 || report.failed.length !== 0) return 'unexpected tick result';
  }
  const policy = loadSweepPolicy();
  const reading = readLoopReading(memory.root, 'run-supervisor', 'RUN-SUPERVISOR', false, policy, now);
  if (reading.ticks !== 255 || reading.actions !== 255) return `unexpected reading: ${reading.ticks} ticks, ${reading.actions} monitoring rows`;
  const layer = sweepLive(policy, { stateRoot: root, map: null, prev: emptySweepState(), now });
  if (layer.status !== 'ok') return `patrol unreadable: ${layer.status} ${layer.why}`;
  recordSweep([layer], policy, { stateRoot: root, map: null, now, ports: { board: null, mail: null } });
  recordSweep([layer], policy, { stateRoot: root, map: null, now, ports: { board: null, mail: null } });
  const rows = readRows(ledgerPaths(root, policy).findings);
  if (layer.findings.some(row => row.elan === 'RUN-SUPERVISOR' && row.shape === 'tick-no-action')
      || rows.some(row => row.key === 'RUN-SUPERVISOR|tick-no-action')) return 'patrol records RUN-SUPERVISOR|tick-no-action';
  return null;
}
