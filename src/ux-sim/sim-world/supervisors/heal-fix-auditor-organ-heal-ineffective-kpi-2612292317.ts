import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { seedAgent } from './fleet-audit.js';
import { simWorldScenarios as isolationScenes } from './heal-fix-auditor-organ-guardian-ineffective-kpi-2612292317.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { requestRecovery, readRows } from '../../../kit/op-phase/live.js';
import { dispatchOnce, fileDeskStore, submit, type DeskDeps } from '../../../kit/gate-desk/index.js';
import { liveDeskPhase, loadJobKinds } from '../../../kit/gate-desk/live.js';

const healScene: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-HEAL-INEFFECTIVE-KPI-2612292317',
  title: 'Replay HEAL ineffective KPI and isolated recovery',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'heal-audit');
    const times = ['2026-12-29T22:20:00.000Z', '2026-12-29T22:38:09.067Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'];
    const values = [0.5559481743227326, 0.5647334504979497, 0.5647334504979497, 0.5612304120719674];
    const member: FleetMember = { id: 'heal', l0: 'TC', trigger: null, cadenceMin: 15 };
    seedAgent(root, { id: 'heal', l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    writeFileSync(join(agentHome(root, 'heal'), 'heal-actions.jsonl'), '');
    let index = 0;
    const requests: Array<{ id: string; evidence: string }> = [];
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => ({ value: values[index]!, direction: 'higher' }),
      repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (index = 0; index < times.length; index++)
      await tickAgent(card, body, ports, new Date(times[index]!), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8'));
    const auditRounds = audit.organs?.find((row: { id: string }) => row.id === 'heal')?.rounds;
    if (!Array.isArray(auditRounds) || auditRounds.some(row => row.target !== null)) return simWorldFailure('HEAL audit target differs', JSON.stringify(auditRounds));
    const rounds = auditRounds.map(({ target: _target, ...row }) => row);
    const expected = [
      { at: '2026-12-29T22:38:09.067Z', actions: [], evidenceStatus: 'idle', before: 0.5559481743227326, after: 0.5647334504979497, change: 0.008785276175217072 },
      { at: '2026-12-29T22:52:26.506Z', actions: [], evidenceStatus: 'idle', before: 0.5647334504979497, after: 0.5647334504979497, change: 0 },
      { at: '2026-12-29T23:17:24.237Z', actions: [], evidenceStatus: 'idle', before: 0.5647334504979497, after: 0.5612304120719674, change: -0.003503038425982208 },
    ];
    if (JSON.stringify(rounds) !== JSON.stringify(expected)) return simWorldFailure('HEAL observations differ', JSON.stringify(rounds));
    if (requests.length !== 1 || requests[0]?.id !== 'heal' || requests[0].evidence !== JSON.stringify(expected))
      return simWorldFailure('HEAL failure signal lost', JSON.stringify(requests));
    ctx.recorder.event('audit-heal-observations', { rounds, requests });
    const at = Date.parse('2026-12-29T23:17:24.237Z');
    const phaseRoot = join(ctx.universeRoot, 'heal-phase');
    requestRecovery(phaseRoot, { cause: 'auditor heal ineffective KPI', count: 3, hands: [], owner: 'TC', kinds: ['sim-scene'], prs: [777], why: requests[0]!.evidence }, new Date(at));
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(ctx.universeRoot, 'heal-desk'), () => at);
    const held = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'fed-org', scene: 'first', pr: '777', head: 'dddddddddddd' } }, at).job;
    const other = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'fed-org', scene: 'second', pr: '778', head: 'eeeeeeeeeeee' } }, at).job;
    const launched: string[] = [];
    const pass = (nowMs: number) => {
      const deps: DeskDeps = { nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, room: () => [{ host: 'sim-host', free: 8, tags: ['capability:userns'] }],
        launch: job => { launched.push(job.params.pr!); return 4000 + launched.length; }, held: liveDeskPhase(phaseRoot, nowMs).held };
      dispatchOnce(store, kinds, deps);
    };
    pass(at + 60_000);
    if (JSON.stringify(launched) !== '["778"]' || store.read(held.key)?.status !== 'queued' || store.read(other.key)?.status !== 'running')
      return simWorldFailure('unrelated work blocked', JSON.stringify(launched));
    pass(at + 30 * 60_000 - 1);
    if (JSON.stringify(launched) !== '["778"]' || store.read(held.key)?.status !== 'queued') return simWorldFailure('hold ended early', JSON.stringify(launched));
    pass(at + 30 * 60_000);
    if (JSON.stringify(launched) !== '["778","777"]' || store.read(held.key)?.status !== 'running') return simWorldFailure('hold did not expire', JSON.stringify(launched));
    const incident = readRows(phaseRoot).find(row => row.type === 'incident' && row.cause === 'auditor heal ineffective KPI');
    if (incident?.why !== requests[0]!.evidence) return simWorldFailure('failure signal lost', JSON.stringify(incident));
    ctx.recorder.event('heal-scoped-recovery', { launched, incident });
    return isolationScenes[0]!.run(ctx);
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...healScene,
  { id: 'GOAL-LAND-REPAIR-65611-PROOF', title: 'Prove HEAL audit and recovery on current product paths', run: ctx => healScene[0]!.run(ctx) },
];
