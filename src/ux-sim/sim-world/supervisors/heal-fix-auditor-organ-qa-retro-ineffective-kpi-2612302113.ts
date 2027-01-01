// Replay the supplied readings through the real auditor. They do not identify a PR, host or job.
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
  id: 'HEAL-FIX-AUDITOR-ORGAN-QA-RETRO-INEFFECTIVE-KPI-2612302113',
  title: 'Replay qa-retro ineffective KPI observations',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'qa-retro-audit');
    const times = ['2026-12-30T20:30:00.000Z', '2026-12-30T20:44:47.973Z', '2026-12-30T20:53:47.619Z', '2026-12-30T21:13:07.784Z'];
    const member: FleetMember = { id: 'qa-retro', l0: 'OP', trigger: null, cadenceMin: 15 };
    seedAgent(root, { id: member.id, l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    const requests: { id: string; evidence: string }[] = [];
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => ({ value: 1, direction: 'lower' }),
      repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (const time of times) await tickAgent(card, body, ports, new Date(time), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'fleet-audit.json'), 'utf8'));
    const rawOrgan = audit.effects?.['qa-retro'];
    if (!Array.isArray(rawOrgan?.rounds) || rawOrgan.rounds.some((round: { target?: unknown }) => round.target !== null))
      return simWorldFailure('unscoped observations acquired a target', JSON.stringify(rawOrgan?.rounds));
    // Main retains the measured target in storage but keeps legacy repair evidence unchanged.
    const organ = { ...rawOrgan, rounds: rawOrgan.rounds.map(({ target: _target, ...round }: { target: unknown }) => round) };
    const expected = [
      { at: '2026-12-30T20:44:47.973Z', actions: [], before: 1, after: 1, change: 0 },
      { at: '2026-12-30T20:53:47.619Z', actions: [], before: 1, after: 1, change: 0 },
      { at: '2026-12-30T21:13:07.784Z', actions: [], before: 1, after: 1, change: 0 },
    ];
    if (JSON.stringify(organ?.rounds) !== JSON.stringify(expected)) return simWorldFailure('qa-retro observations changed', JSON.stringify(organ?.rounds));
    if (organ.ineffective !== 3 || requests.length !== 1 || requests[0]?.id !== 'qa-retro' || requests[0]?.evidence !== JSON.stringify(expected))
      return simWorldFailure('qa-retro repair signal lost', JSON.stringify({ organ, requests }));
    ctx.recorder.event('qa-retro-observations', { rounds: organ.rounds, requests });

    // The PR is an independent fixture: the supplied observations contain no target.
    const at = Date.parse(times[3]!);
    const phaseRoot = join(ctx.universeRoot, 'phase');
    requestRecovery(phaseRoot, { cause: 'auditor organ qa-retro ineffective KPI', count: 3, hands: [], owner: 'OP', kinds: ['sim-scene'], prs: [777], why: requests[0]!.evidence }, new Date(at));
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
    pass(at);
    if (JSON.stringify(launched) !== '["778"]' || store.read(affected.key)?.status !== 'queued' || store.read(unrelated.key)?.status !== 'running')
      return simWorldFailure('scoped recovery blocked unrelated work', JSON.stringify({ launched, affected: store.read(affected.key)?.status, unrelated: store.read(unrelated.key)?.status }));
    // source: graphs/policies/op-phase.yaml — recovery window is 30 minutes.
    pass(at + 30 * 60_000 - 1);
    if (JSON.stringify(launched) !== '["778"]' || store.read(affected.key)?.status !== 'queued') return simWorldFailure('hold released early', JSON.stringify(launched));
    // source: graphs/policies/op-phase.yaml — the hold expires at the recovery window boundary.
    pass(at + 30 * 60_000);
    if (JSON.stringify(launched) !== '["778","777"]' || store.read(affected.key)?.status !== 'running') return simWorldFailure('hold did not expire', JSON.stringify(launched));
    const incident = readRows(phaseRoot).find(row => row.type === 'incident' && row.cause === 'auditor organ qa-retro ineffective KPI');
    if (!incident || incident.why !== JSON.stringify(expected)) return simWorldFailure('incident signal lost', JSON.stringify(incident));
    ctx.recorder.event('independent-pr-scoped-recovery', { launched, incident });
    return { ok: true };
  },
}];
