// Partial evidence: real auditor ticks isolate a read failure and replay the supplied zero-change readings.
// Hold expiry is not exercised by this scene.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { appendJournal } from '../../../loop-agent/journal.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading } from '../../../kit/fleet-audit/index.js';
import { seedAgent } from './fleet-audit.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-STEWARD-MAIL-INEFFECTIVE-KPI-2612292324',
  title: 'An unreadable steward does not prevent another audit',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'audit-state');
    const base = Date.parse('2026-12-29T23:17:24.237Z');
    seedAgent(root, { id: 'steward-mail', l0: 'OP', tickAgoMin: 1, kpiOk: false, breachAgoMin: 130 }, base);
    seedAgent(root, { id: 'other-job', l0: 'TC', tickAgoMin: 1, kpiOk: false, breachAgoMin: 130 }, base);
    const members = ['steward-mail', 'other-job'].map(id => ({ id, l0: id === 'steward-mail' ? 'OP' : 'TC', trigger: null, cadenceMin: 30 }));
    let fail = true;
    const deps: FleetAuditDeps = {
      members: () => members,
      reading: (m, now, window) => { if (m.id === 'steward-mail' && fail) throw new Error('injected read failure'); return readFleetReading(root, m, now, window); },
      refire: () => ({ ok: false, line: 'no trigger' }), post: () => 1, bus: () => 'posted', notify: () => true,
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports = { memory: fileAgentMemory(root, 'supervisor-auditor', card.supervisor), post: () => 1, beat: () => {} };
    const tick = (time: number) => tickAgent(card, body, ports, new Date(time), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const first = await tick(base);
    if (!first.acted.includes('owner-card:other-job')) return { ok: false, reason: 'other-job-stopped', diff: JSON.stringify(first) };
    if (first.kpi !== null || first.kpiOk !== null) return { ok: false, reason: 'unread-became-known', diff: JSON.stringify(first) };
    fail = false;
    const second = await tick(base + 60_000);
    if (!second.acted.includes('owner-card:steward-mail')) return { ok: false, reason: 'steward-did-not-recover', diff: JSON.stringify(second) };
    const replayRoot = join(ctx.universeRoot, 'kpi-replay');
    const times = ['2026-12-29T22:00:00Z', '2026-12-29T22:30:00Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'].map(Date.parse);
    for (const m of members) seedAgent(replayRoot, { id: m.id, l0: m.l0, tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, times[0]!);
    const requests: { id: string; evidence: string }[] = [];
    let round = 0;
    const replayDeps: FleetAuditDeps = {
      members: () => members, reading: (m, now, window) => readFleetReading(replayRoot, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: m => ({ value: m.id === 'steward-mail' ? 0 : 10 - round, direction: 'lower' }),
      repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
    };
    const replayBody = createFleetAuditBody({ stateRoot: replayRoot, card }, replayDeps);
    const replayPorts = { memory: fileAgentMemory(replayRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (round = 0; round < times.length; round++) {
      const at = times[round]!;
      if (round) for (const id of ['steward-mail', 'other-job']) appendJournal(agentHome(replayRoot, id), [{
        v: 1, at: new Date(at - 1).toISOString(), agent: id, status: 'acted', action: round === 3 ? 'fold' : 'brief', target: 'OP',
        what: round === 3 ? 'OP: 14통 → 카드 #597219 · 닫음 14' : 'OP: 중요 12건 묶는 중(가장 오래된 15분 · 30분에 카드)',
        why: 'KPI breach', before: null, after: null, evidence: [], undo: null, source: 'tick', by: id,
      }]);
      await tickAgent(card, replayBody, replayPorts, new Date(at), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    }
    const audit = JSON.parse(readFileSync(join(agentHome(replayRoot, card.id), 'audit', 'latest.json'), 'utf8'));
    const steward = audit.organs?.find((o: { id: string }) => o.id === 'steward-mail');
    if (requests.length !== 1 || requests[0]?.id !== 'steward-mail' || !requests[0].evidence.includes('카드 #597219') ||
        steward?.rounds?.length !== 3 || steward.rounds.some((r: { before: number; after: number; change: number }) => r.before !== 0 || r.after !== 0 || r.change !== 0))
      return { ok: false, reason: 'kpi-replay-failed', diff: JSON.stringify({ requests, steward }) };
    return { ok: false, reason: 'hold-expiry-and-kpi-replay-not-proven', diff: 'The zero-change KPI replay and read-failure isolation passed; no automatic hold expiry has been demonstrated.' };
  },
}];
