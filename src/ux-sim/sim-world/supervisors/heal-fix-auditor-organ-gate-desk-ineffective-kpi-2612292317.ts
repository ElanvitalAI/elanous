// Replay the supplied audit readings; isolation and expiry remain explicitly unproven.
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
  id: 'HEAL-FIX-AUDITOR-ORGAN-GATE-DESK-INEFFECTIVE-KPI-2612292317',
  title: 'Replay ineffective gate desk observations',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'gate-desk-audit');
    const times = ['2026-12-29T22:20:00.000Z', '2026-12-29T22:38:09.067Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'];
    const values = [15, 11, 11, 13];
    const member: FleetMember = { id: 'gate-desk', l0: 'TC', trigger: null, cadenceMin: 15 };
    seedAgent(root, { id: member.id, l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    let index = 0;
    const requests: Array<{ id: string; evidence: string }> = [];
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => ({ value: values[index]!, direction: 'lower' }),
      repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (index = 0; index < times.length; index++) {
      await tickAgent(card, body, ports, new Date(times[index]!), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
    let audit: any;
    try { audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8')); }
    catch (e) { return simWorldFailure('audit JSON missing', String(e)); }
    const gate = audit.organs?.find((x: any) => x.id === 'gate-desk');
    const rounds = gate?.rounds?.map((r: any) => ({ at: r.at, actions: r.actions, before: r.before, after: r.after, change: r.change }));
    const expected = [
      { at: '2026-12-29T22:38:09.067Z', actions: [], before: 15, after: 11, change: -4 },
      { at: '2026-12-29T22:52:26.506Z', actions: [], before: 11, after: 11, change: 0 },
      { at: '2026-12-29T23:17:24.237Z', actions: [], before: 11, after: 13, change: 2 },
    ];
    if (JSON.stringify(rounds) !== JSON.stringify(expected)) return simWorldFailure('audit observations differ', JSON.stringify(rounds));
    if (requests.length !== 1 || requests[0]?.id !== 'gate-desk' || JSON.stringify(JSON.parse(requests[0]!.evidence)) !== JSON.stringify(expected))
      return simWorldFailure('audit repair request lost its evidence', JSON.stringify(requests));
    ctx.recorder.event('audit-gate-desk-observations', { rounds, requests });
    // A real recovery record identifies PR 777. A same-kind check for PR 778 must still launch.
    const at = Date.parse('2026-12-29T23:17:24.237Z');
    const phaseRoot = join(ctx.universeRoot, 'phase');
    requestRecovery(phaseRoot, { cause: 'auditor gate-desk ineffective KPI', count: 3, hands: [], owner: 'TC', kinds: ['sim-scene'], prs: [777], why: requests[0]!.evidence }, new Date(at));
    const kinds = loadJobKinds();
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => at);
    const a = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'fed-org', scene: 'first', pr: '777', head: 'dddddddddddd' } }, at).job;
    const b = submit(store, kinds, { kind: 'sim-scene', by: 'JUDGE-BUTLER', params: { world: 'fed-org', scene: 'second', pr: '778', head: 'eeeeeeeeeeee' } }, at).job;
    let pid = 4000;
    const launched: string[] = [];
    const pass = (nowMs: number) => {
      const deps: DeskDeps = { nowMs, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, room: () => [{ host: 'sim-host', free: 8, tags: ['capability:userns'] }],
        launch: job => { launched.push(job.params.pr!); return ++pid; }, held: liveDeskPhase(phaseRoot, nowMs).held };
      return dispatchOnce(store, kinds, deps);
    };
    const during = pass(at + 60_000);
    if (JSON.stringify(launched) !== '["778"]' || store.read(a.key)?.status !== 'queued' || store.read(b.key)?.status !== 'running')
      return simWorldFailure(JSON.stringify({ launched, during, first: store.read(a.key)?.status, second: store.read(b.key)?.status }), 'unrelated work blocked by recovery');
    pass(at + 30 * 60_000 - 1);
    if (JSON.stringify(launched) !== '["778"]' || store.read(a.key)?.status !== 'queued')
      return simWorldFailure(JSON.stringify({ launched, first: store.read(a.key)?.status }), 'hold released early or launched twice');
    pass(at + 30 * 60_000);
    if (JSON.stringify(launched) !== '["778","777"]' || store.read(a.key)?.status !== 'running')
      return simWorldFailure(JSON.stringify({ launched, first: store.read(a.key) }), 'hold did not expire automatically');
    const incident = readRows(phaseRoot).find(r => r.type === 'incident' && r.cause === 'auditor gate-desk ineffective KPI');
    if (!incident || incident.why !== requests[0]!.evidence) return simWorldFailure(JSON.stringify(incident), 'failure signal lost');
    ctx.recorder.event('scoped-recovery', { launched, incident });
    return { ok: true };
  },
}];
