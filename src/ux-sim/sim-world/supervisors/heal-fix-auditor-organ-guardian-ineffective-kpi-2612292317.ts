// Replay the audit and exercise HEAL's actual retry intake; the PR-scoped phase example remains independent of the audit.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendJournal, type JournalRow } from '../../../loop-agent/journal.js';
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
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import type { SweepDeps } from '../../../kit/host-readiness/live.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-GUARDIAN-INEFFECTIVE-KPI-2612292317',
  title: 'Replay ineffective guardian observations',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian-audit');
    const times = ['2026-12-29T22:20:00.000Z', '2026-12-29T22:38:09.067Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'];
    const values = [36274, 37437, 37437, 37801];
    const member: FleetMember = { id: 'guardian', l0: 'TC', trigger: null, cadenceMin: 15 };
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
    const action = (at: string, action: string, target: string, what: string): JournalRow => ({ v: 1, at, agent: 'guardian', status: 'acted', action, target, what, why: 'observed', before: null, after: null, evidence: [], undo: null, source: 'tick', by: 'GUARDIAN' });
    for (index = 0; index < times.length; index++) {
      if (index === 1) appendJournal(agentHome(root, 'guardian'), [action('2026-12-29T22:38:00.000Z', 'compact-input-lag', '93560d14-b25b-47e0-9a08-84f30163ad16', 'Compacted 466→465 messages')]);
      if (index === 2) appendJournal(agentHome(root, 'guardian'), [action('2026-12-29T22:52:20.000Z', 'refresh-fuel', 'llm-usage', 'eln usage status-cache')]);
      if (index === 3) appendJournal(agentHome(root, 'guardian'), [action('2026-12-29T23:17:00.000Z', 'refresh-fuel', 'llm-usage', 'eln usage status-cache'), action('2026-12-29T23:17:01.000Z', 'refresh-key', 'oauth:openai-codex', 'account/read ok · last_refresh 2026-12-26T01:18:12.086Z → 2026-12-29T23:11:06.317Z'), action('2026-12-29T23:17:02.000Z', 'compact-input-lag', '93560d14-b25b-47e0-9a08-84f30163ad16', 'Compacted 546→537 messages')]);
      await tickAgent(card, body, ports, new Date(times[index]!), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
    let audit: any;
    try { audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8')); }
    catch (e) { return simWorldFailure('audit JSON missing', String(e)); }
    const gate = audit.organs?.find((x: any) => x.id === 'guardian');
    const rounds = gate?.rounds?.map((r: any) => ({ at: r.at, actions: r.actions, before: r.before, after: r.after, change: r.change }));
    const expected = [
      { at: '2026-12-29T22:38:09.067Z', actions: [{ action: 'compact-input-lag', target: '93560d14-b25b-47e0-9a08-84f30163ad16', what: 'Compacted 466→465 messages' }], before: 36274, after: 37437, change: 1163 },
      { at: '2026-12-29T22:52:26.506Z', actions: [{ action: 'refresh-fuel', target: 'llm-usage', what: 'eln usage status-cache' }], before: 37437, after: 37437, change: 0 },
      { at: '2026-12-29T23:17:24.237Z', actions: [{ action: 'refresh-fuel', target: 'llm-usage', what: 'eln usage status-cache' }, { action: 'refresh-key', target: 'oauth:openai-codex', what: 'account/read ok · last_refresh 2026-12-26T01:18:12.086Z → 2026-12-29T23:11:06.317Z' }, { action: 'compact-input-lag', target: '93560d14-b25b-47e0-9a08-84f30163ad16', what: 'Compacted 546→537 messages' }], before: 37437, after: 37801, change: 364 },
    ];
    if (JSON.stringify(rounds) !== JSON.stringify(expected)) return simWorldFailure('audit observations differ', JSON.stringify(rounds));
    if (requests.length !== 1 || requests[0]?.id !== 'guardian' || JSON.stringify(JSON.parse(requests[0]!.evidence)) !== JSON.stringify(expected))
      return simWorldFailure('audit repair request lost its evidence', JSON.stringify(requests));
    ctx.recorder.event('audit-guardian-observations', { rounds, requests });
    // Eight ineffective host cases fill HEAL's intake. Their actual failed
    // attempts must yield the slots to the ninth case until retry time.
    const healRoot = join(ctx.universeRoot, 'heal');
    let clock = Date.parse('2026-12-29T23:17:24.237Z');
    const ids: string[] = [];
    for (let i = 0; i < 9; i++) {
      const failure = await submitFailure(`Host unavailable ${i}`, { kind: 'host', ref: `synthetic-${i}`, by: 'WATCH' }, healRoot, clock + i);
      ids.push(failure.id);
    }
    clock += 100;
    const healDeps: SweepDeps = { policy: loadReadinessPolicy(), done: null, hosts: [], now: () => new Date(clock), tipEpoch: null,
      ssh: async () => { throw new Error('unexpected probe'); }, apply: async () => false, writeRows: () => 0 };
    const first = await healTick(healRoot, healDeps);
    const rows1 = failures(healRoot);
    if (first.processed !== 8 || ids.slice(0, 8).some(id => !rows1.find(r => r.id === id)?.error) || rows1.find(r => r.id === ids[8])?.quick !== undefined)
      return simWorldFailure('initial failed intake differs', JSON.stringify({ first, rows1 }));
    clock += 1;
    const second = await healTick(healRoot, healDeps);
    const rows2 = failures(healRoot);
    if (second.processed !== 1 || !rows2.find(r => r.id === ids[8])?.error || rows2.find(r => r.id === ids[0])?.quick !== clock - 1)
      return simWorldFailure('ineffective hosts blocked unrelated intake', JSON.stringify({ second, rows2 }));
    clock += 59_998;
    const beforeExpiry = await healTick(healRoot, healDeps);
    if (beforeExpiry.processed !== 0) return simWorldFailure('retry hold ended early', JSON.stringify(beforeExpiry));
    clock += 1;
    const retry = await healTick(healRoot, healDeps);
    const preserved = failures(healRoot).find(r => r.id === ids[0]);
    if (retry.processed !== 8 || preserved?.quick !== clock || preserved.closed !== undefined || !preserved.error)
      return simWorldFailure('retry did not resume with failure preserved', JSON.stringify({ retry, preserved }));
    ctx.recorder.event('heal-intake-isolation', { first: first.processed, second: second.processed, beforeExpiry: beforeExpiry.processed, retry: retry.processed, error: preserved.error });
    // A real recovery record identifies PR 777. A same-kind check for PR 778 must still launch.
    const at = Date.parse('2026-12-29T23:17:24.237Z');
    const phaseRoot = join(ctx.universeRoot, 'phase');
    requestRecovery(phaseRoot, { cause: 'auditor guardian ineffective KPI', count: 3, hands: [], owner: 'TC', kinds: ['sim-scene'], prs: [777], why: requests[0]!.evidence }, new Date(at));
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
    const incident = readRows(phaseRoot).find(r => r.type === 'incident' && r.cause === 'auditor guardian ineffective KPI');
    if (!incident || incident.why !== requests[0]!.evidence) return simWorldFailure(JSON.stringify(incident), 'failure signal lost');
    ctx.recorder.event('scoped-recovery', { launched, incident });
    return { ok: true };
  },
}];
