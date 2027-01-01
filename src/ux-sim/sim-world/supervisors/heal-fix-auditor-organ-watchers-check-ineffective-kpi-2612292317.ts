// Replay unknown readings; also exercise a separately injected, explicitly scoped recovery.
// The readings themselves identify no PR or job and do not create this recovery.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { seedAgent } from './fleet-audit.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { requestRecovery, readRows } from '../../../kit/op-phase/live.js';
import { dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../../../kit/gate-desk/index.js';
import { liveDeskPhase, loadJobKinds } from '../../../kit/gate-desk/live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-WATCHERS-CHECK-INEFFECTIVE-KPI-2612292317',
  title: 'Unmeasured watchers-check readings remain visible without a false repair',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'watchers-audit');
    const times = ['2026-12-29T22:20:00.000Z', '2026-12-29T22:38:09.067Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'];
    const member: FleetMember = { id: 'watchers-check', l0: 'OP', trigger: null, cadenceMin: 15 };
    seedAgent(root, { id: member.id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    const requests: string[] = [];
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => null, repairGoal: id => { requests.push(id); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (const time of times) await tickAgent(card, body, ports, new Date(time), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8'));
    const organ = audit.organs?.find((x: { id: string }) => x.id === 'watchers-check');
    const expected = [
      { at: '2026-12-29T22:38:09.067Z', actions: [], before: null, after: null, change: null },
      { at: '2026-12-29T22:52:26.506Z', actions: [], before: null, after: null, change: null },
      { at: '2026-12-29T23:17:24.237Z', actions: [], before: null, after: null, change: null },
    ];
    if (JSON.stringify(organ?.rounds) !== JSON.stringify(expected)) return simWorldFailure('unknown observations lost', JSON.stringify(organ?.rounds));
    if (requests.length !== 0 || organ.ineffective !== 0) return simWorldFailure('unknown readings classified ineffective', JSON.stringify({ requests, ineffective: organ.ineffective }));
    ctx.recorder.event('audit-watchers-check-observations', { rounds: organ.rounds, requests });

    // This recovery is an independent explicit PR-scoped fixture, not inferred from the null readings.
    const at = Date.parse(times[3]!);
    const phaseRoot = join(ctx.universeRoot, 'phase');
    const evidence = JSON.stringify(expected);
    requestRecovery(phaseRoot, { cause: 'auditor organ watchers-check ineffective KPI', count: 3, hands: [], owner: 'OP', kinds: ['sim-scene'], prs: [777], why: evidence }, new Date(at));
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => at);
    const affected = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'fed-org', scene: 'first', pr: '777', head: 'dddddddddddd' } }, at).job;
    const unrelated = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'fed-org', scene: 'second', pr: '778', head: 'eeeeeeeeeeee' } }, at).job;
    const launched: string[] = [];
    let pid = 4000;
    const pass = (nowMs: number) => {
      const desk: DeskDeps = { nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, room: () => [{ host: 'sim-host', free: 8, tags: ['capability:userns'] }],
        launch: job => { launched.push(job.params.pr!); return ++pid; }, held: liveDeskPhase(phaseRoot, nowMs).held };
      return dispatchOnce(store, kinds, desk);
    };
    pass(at + 60_000);
    if (JSON.stringify(launched) !== '["778"]' || store.read(affected.key)?.status !== 'queued' || store.read(unrelated.key)?.status !== 'running')
      return simWorldFailure('scoped recovery did not isolate the affected PR', JSON.stringify({ launched, affected: store.read(affected.key)?.status, unrelated: store.read(unrelated.key)?.status }));
    pass(at + 30 * 60_000 - 1);
    if (JSON.stringify(launched) !== '["778"]' || store.read(affected.key)?.status !== 'queued') return simWorldFailure('hold released early or launched twice', JSON.stringify(launched));
    pass(at + 30 * 60_000);
    if (JSON.stringify(launched) !== '["778","777"]' || store.read(affected.key)?.status !== 'running') return simWorldFailure('hold did not expire automatically', JSON.stringify(launched));
    const incident = readRows(phaseRoot).find(r => r.type === 'incident' && r.cause === 'auditor organ watchers-check ineffective KPI');
    if (!incident || incident.why !== evidence) return simWorldFailure('failure signal lost', JSON.stringify(incident));
    ctx.recorder.event('explicit-scoped-recovery', { launched, incident });
    return { ok: true };
  },
}];
