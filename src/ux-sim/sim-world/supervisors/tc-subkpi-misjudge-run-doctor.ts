// Exercise the coordinator tick and TC's independent watch on a synthetic situation and phase ledger.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { situationDir } from '../../../kit/liaison/live.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { judgeSub } from '../../../kit/elan-organ/subcoord-watch.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { createBody } from '../../../loop-agent/bodies/run-doctor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-SUBKPI-MISJUDGE-RUN-DOCTOR',
  title: 'RUN-DOCTOR tick and TC watch agree on the flow KPI',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'run-doctor');
    const now = new Date();
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'Synthetic phase' }, policy, standingTargets(), liveCaps(policy), new Date(now.getTime() - 60000));
    if (!set.ok) return simWorldFailure('phase refused', JSON.stringify(set));
    appendRow(root, set.row);
    const dir = situationDir(root); mkdirSync(dir, { recursive: true });
    const board = (value: number) => writeFileSync(join(dir, 'situation.json'), JSON.stringify({ blockResolveP50Min: value }));
    const posts: Array<{ key: string; to: string; body: string }> = [];
    const ports: Partial<CoordinatorTickPorts> = {
      stateRoot: root, now,
      agentPorts: async card => ({ memory: fileAgentMemory(root, card.id, card.supervisor), llm: null, post: (key, to, body) => { posts.push({ key, to, body }); return posts.length; }, beat: () => {}, close: () => {} }),
      loadBody: async (_id, env) => createBody(env, { redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false, diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, pid: 0, line: '' }), recordRetry: () => {} }),
      nodeRunners: () => ({}), replacedTab: () => null, inboxPass: async () => null, flushSpeakers: async () => {}, staleSec: () => undefined, mail: () => {}, print: () => {}, setExitCode: () => {},
    };
    const tick = async (value: number) => {
      board(value);
      const prev = process.env.ELANOUS_STATE_DIR; process.env.ELANOUS_STATE_DIR = root;
      try { await runCoordinatorTickCli({ id: 'run-doctor' }, ports); }
      finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
      return JSON.parse(readFileSync(join(root, 'loop-agents/run-doctor/last-tick.json'), 'utf8'));
    };
    const met = await tick(0.03208333333333333);
    const judged = judgeSub('RUN-DOCTOR', { ageMin: 0, kpiOk: met.kpiOk, kpiLine: met.kpiLine, acted: met.acted.length }, {}, 30, 0, 2);
    ctx.recorder.event('run-doctor.met', { tick: met, facts: judged.facts });
    if (met.kpiLine !== 'block_resolve_p50_min 0.03208333333333333 분 (target ≤ 60)' || met.kpiOk !== true || judged.facts['subcoord_kpi_misjudge:RUN-DOCTOR'] !== 0) return simWorldFailure('met KPI must agree with TC watch', JSON.stringify({ met, judged }));
    const mem = fileAgentMemory(root, 'run-doctor', 'TC');
    const since = new Date(now.getTime() - 120 * 60_000).toISOString();
    mem.writeState({ ...mem.readState(), kpiOk: false, breachSince: since });
    const breached = await tick(61);
    ctx.recorder.event('run-doctor.breached', { tick: breached, posts });
    if (breached.kpiLine !== 'block_resolve_p50_min 61 분 (target ≤ 60)' || breached.kpiOk !== false || breached.breach !== 'ongoing') return simWorldFailure('actual flow breach must remain open', JSON.stringify(breached));
    if (breached.escalated !== true || !posts.some(p => p.key === `kpi-breach:run-doctor:${since}` && p.to === 'OP' && p.body.includes('block_resolve_p50_min 61 분 (target ≤ 60)'))) return simWorldFailure('sustained flow breach must escalate to its supervisor with its own KPI line', JSON.stringify({ breached, posts }));
    return { ok: true };
  },
}];
