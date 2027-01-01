import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { appendJournal } from '../../../loop-agent/journal.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { createTabHealthBody, remoteSeatMigrate, TAB_CASE_DOMAIN, type RemoteMigratePorts, type TabHealthDeps } from '../../../loop-agent/v3/tab-health-kind.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import type { TabRow } from '../../../kit/tab-health/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-HAND-TAB-HEALTH-INEFFECTIVE-KPI-2612292317',
  title: 'A stalled remote screen read expires and the next hand continues',
  async run(ctx) {
    const card = readGraphBody('supervisor-auditor-agent').card;
    const memory = fileAgentMemory(ctx.universeRoot, card.id, card.supervisor);
    let value = 97.17228333333334;
    const member = { id: 'hand-tab-health', l0: 'OP', trigger: 'hand-tab-health', cadenceMin: 30 };
    const deps: FleetAuditDeps = {
      members: () => [member],
      reading: (m, now) => ({ ...m, level: 'live', tickAt: now.toISOString(), tickError: null, kpiState: 'breach', kpi: value, breachSince: '2026-12-29T20:00:00.000Z', acted: 1, failed: 0, refused: 0, topRefusal: null, escalated: false, lessons: 0 }),
      effectReading: () => ({ value, direction: 'lower' }),
      acctPolicy: readAcctPolicy,
      refire: () => ({ ok: true, line: 'requested' }), post: () => 1, bus: () => 'posted', notify: () => true,
    };
    const audit = createFleetAuditBody({ stateRoot: ctx.universeRoot, card }, deps);
    const ports = { memory, post: () => 1, beat: () => {} };
    const tick = (at: string) => tickAgent(card, audit, ports, new Date(at), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    await tick('2026-12-29T22:30:00.000Z');
    value = 108.738675;
    await tick('2026-12-29T22:38:09.067Z');
    const actionTargets = ['HAND-105', 'HAND-106', 'HAND-104', 'HAND-107', 'HAND-108', 'HAND-02', 'HAND-28'];
    appendJournal(agentHome(ctx.universeRoot, member.id), actionTargets.map((target, index) => ({
      v: 1 as const, at: `2026-12-29T22:45:0${index}.000Z`, agent: member.id, status: 'acted' as const,
      action: index === 6 ? 'restart-resume' : 'resume-llm', target, what: 'replayed recovery action',
      why: 'replay of supplied action list; exact action time was not supplied', before: null, after: null, evidence: [], undo: null, source: 'tick' as const, by: 'RUN-DOCTOR',
    })));
    await tick('2026-12-29T22:52:26.506Z');
    const saved = JSON.parse(readFileSync(join(agentHome(ctx.universeRoot, card.id), 'fleet-audit.json'), 'utf8')) as { effects: Record<string, { rounds: Array<{ at: string; before: number; after: number; change: number; actions: Array<{ action: string; target: string }> }> }> };
    const rounds = saved.effects['hand-tab-health']?.rounds;
    if (rounds?.[0]?.before !== 97.17228333333334 || rounds[0].after !== 108.738675 || rounds[0].change !== 11.56639166666666 || rounds[0].actions.length !== 0) return { ok: false, reason: 'first-audit-reading', diff: JSON.stringify(rounds) };
    if (rounds?.[1]?.before !== 108.738675 || rounds[1].after !== 108.738675 || rounds[1].change !== 0 || JSON.stringify(rounds[1].actions.map(a => [a.action, a.target])) !== JSON.stringify([['resume-llm', 'HAND-105'], ['resume-llm', 'HAND-106'], ['resume-llm', 'HAND-104'], ['resume-llm', 'HAND-107'], ['resume-llm', 'HAND-108'], ['resume-llm', 'HAND-02'], ['restart-resume', 'HAND-28']])) return { ok: false, reason: 'zero-change-audit-reading', diff: JSON.stringify(rounds) };
    // Continue from the measured audit window through the real hand-tab-health graph, not a second hand-written scheduler.
    // The supplied 23:17 record is truncated: a hung read is an injected fault, not a claim about the historical cause.
    const handGraph = readGraphBody('hand-tab-health');
    const attempted: Array<{ seat: string; ok: boolean }> = [];
    const helpersClosed: string[] = [];
    const handDeps: TabHealthDeps = {
      rows: now => ['HAND-101', 'HAND-28'].map(seat => ({ seat, role: 'hand', pane: 'IDLE', since: new Date(now.getTime() - 120_000).toISOString(),
        build: { age: 'older' }, stalled: false, queue: 0, lastTurn: { at: new Date(now.getTime() - 120_000).toISOString(), outcome: 'did' },
        mail: { unacked: 0, oldestAgeMin: null }, hand: { state: 'idle', cell: null }, session: `sess-${seat}` } as TabRow)),
      restart: async seat => {
        const external: RemoteMigratePorts = {
          open: () => ({ ok: true, address: `${seat}:helper`, line: 'opened' }),
          read: () => seat === 'HAND-101' ? new Promise<string | null>(() => {}) : '{"status":"success","reason":"accepted"}',
          close: address => { helpersClosed.push(address); }, sleep: async () => {},
        };
        const result = await remoteSeatMigrate(seat, { address: `${seat}:pane`, host: seat === 'HAND-101' ? 'host-a' : 'host-b', cwd: ctx.universeRoot }, external, { waitMs: 10, pollMs: 1 });
        attempted.push({ seat, ok: result.ok });
        return result;
      },
      wake: () => ({ ok: true, line: 'woken' }), incident: () => ({ ok: true, line: 'incident opened' }),
    };
    const handBody = createTabHealthBody({ stateRoot: ctx.universeRoot, card: handGraph.card }, handDeps);
    const handPorts = { memory: fileAgentMemory(ctx.universeRoot, handGraph.card.id, handGraph.card.supervisor), post: () => 1, beat: () => {} };
    const handTick = tickAgent(handGraph.card, handBody, handPorts, new Date('2026-12-29T23:17:24.237Z'), { graph: GRAPH_BODY_TICK, ...(handGraph.card.policies ? { policies: handGraph.card.policies } : {}) });
    const handResult = await Promise.race([handTick, new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 500))]);
    if (handResult === 'hung') return { ok: false, reason: 'hand-graph-stuck', diff: 'the hand graph did not finish after a remote read stalled' };
    const casesAfterTick = readCases(ctx.universeRoot, TAB_CASE_DOMAIN);
    if (JSON.stringify(attempted) !== '[{"seat":"HAND-101","ok":false},{"seat":"HAND-28","ok":true}]') return { ok: false, reason: 'hand-graph-progress-and-failure', diff: JSON.stringify(attempted) };
    if (JSON.stringify(helpersClosed) !== '["HAND-101:helper","HAND-28:helper"]') return { ok: false, reason: 'hand-graph-helpers-open', diff: JSON.stringify(helpersClosed) };
    if (casesAfterTick.find(c => c.id === 'tab:HAND-101')?.meta.restartOk !== false || casesAfterTick.find(c => c.id === 'tab:HAND-28')?.meta.restartOk !== true) return { ok: false, reason: 'hand-graph-failure-signal', diff: JSON.stringify(casesAfterTick) };
    const closed: string[] = [];
    const blocked: RemoteMigratePorts = {
      open: () => ({ ok: true, address: 'host-a:helper', line: 'opened' }),
      read: () => new Promise<string | null>(() => {}),
      close: address => { closed.push(address); },
      sleep: async () => {},
    };
    const peer: RemoteMigratePorts = {
      open: () => ({ ok: true, address: 'host-b:helper', line: 'opened' }),
      read: () => '{"status":"success","reason":"accepted"}',
      close: address => { closed.push(address); },
      sleep: async () => {},
    };
    const stuck = remoteSeatMigrate('HAND-28', { address: 'host-a:hand', host: 'host-a', cwd: ctx.universeRoot }, blocked, { waitMs: 10, pollMs: 1 });
    const result = await Promise.race([stuck, new Promise<'hung'>(resolve => setTimeout(() => resolve('hung'), 200))]);
    if (result === 'hung') return { ok: false, reason: 'remote-read-held-the-line', diff: 'remote screen read exceeded the timeout' };
    const next = await remoteSeatMigrate('HAND-101', { address: 'host-b:hand', host: 'host-b', cwd: ctx.universeRoot }, peer, { waitMs: 10, pollMs: 1 });
    ctx.recorder.event('remote-read-expiry', { result, next, closed });
    if (result.ok !== false || result.line !== 'host-a update-seat HAND-28 결과 없음(0초)') return { ok: false, reason: 'timeout-failure-signal-lost', diff: JSON.stringify(result) };
    if (next.ok !== true || next.line !== 'host-b update-seat HAND-101 success(accepted) — 같은 세션 · 턴 경계 이전') return { ok: false, reason: 'unrelated-host-did-not-progress', diff: JSON.stringify(next) };
    if (JSON.stringify(closed) !== JSON.stringify(['host-a:helper', 'host-b:helper'])) return { ok: false, reason: 'helpers-not-closed', diff: JSON.stringify(closed) };
    return { ok: true };
  },
}];
