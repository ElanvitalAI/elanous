import { join } from 'node:path';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { seedAgent } from './fleet-audit.js';
import { readFileSync } from 'node:fs';
import { serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-FED-ANALYST-INEFFECTIVE-KPI-2612292317',
  title: 'Replay the recorded auditor readings without inventing a held item',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fed-analyst-replay');
    const members: FleetMember[] = [{ id: 'fed-analyst', l0: 'AUD', trigger: null, cadenceMin: 15 }];
    const times = ['2026-12-29T22:30:00.000Z', '2026-12-29T22:38:09.067Z', '2026-12-29T22:52:26.506Z', '2026-12-29T23:17:24.237Z'];
    seedAgent(root, { id: 'fed-analyst', l0: 'AUD', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    const requests: { id: string; evidence: string }[] = [];
    const deps: FleetAuditDeps = {
      members: () => members, reading: (m, now, window) => readFleetReading(root, m, now, window), acctPolicy: () => readAcctPolicy(),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      effectReading: () => null,
      repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
    };
    const card = readGraphBody('supervisor-auditor-agent').card;
    const body = createFleetAuditBody({ stateRoot: root, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (const at of times) await tickAgent(card, body, ports, new Date(at), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const expected = '[{"at":"2026-12-29T22:38:09.067Z","actions":[],"before":null,"after":null,"change":null},{"at":"2026-12-29T22:52:26.506Z","actions":[],"before":null,"after":null,"change":null},{"at":"2026-12-29T23:17:24.237Z","actions":[],"before":null,"after":null,"change":null}]';
    const audit = JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8'));
    ctx.recorder.event('auditor.replay', { requests, organs: audit.organs });
    const organ = audit.organs?.find((row: { id: string }) => row.id === 'fed-analyst');
    if (JSON.stringify(organ?.rounds) !== '[{"at":"2026-12-29T22:38:09.067Z","actions":[],"before":null,"after":null,"change":null},{"at":"2026-12-29T22:52:26.506Z","actions":[],"before":null,"after":null,"change":null},{"at":"2026-12-29T23:17:24.237Z","actions":[],"before":null,"after":null,"change":null}]')
      return { ok: false, reason: 'audit organ readings differ', diff: JSON.stringify(organ) };
    if (requests.length !== 1 || requests[0]?.id !== 'fed-analyst' || requests[0]?.evidence !== expected)
      return { ok: false, reason: 'recorded observations differ', diff: JSON.stringify(requests) };
    // The recorded readings contain no item identity; exercise a separately labelled synthetic intake failure.
    const policy = parseLandTrainPolicy(readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8'));
    policy.intake.stallSec = 0.1;
    let lines: QueueLine[] = [{ pr: 101, note: '' }, { pr: 102, note: '' }];
    policy.train.maxCars = 2;
    policy.intake.workers = 1;
    const events: Record<string, unknown>[] = [], trains: number[][] = [];
    const car = (pr: number) => ({ pr, head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', files: [`${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true });
    const queue = { read: () => lines.slice(), take: (prs: readonly number[]) => { lines = lines.filter(line => !prs.includes(line.pr)); }, requeue: (back: readonly QueueLine[]) => { lines.push(...back); } };
    const start = Date.now();
    await serveQueue({
      queue, ledger: row => events.push(row), workers: () => 1,
      resolve: async prs => { if (prs.includes(101)) await new Promise(resolve => setTimeout(resolve, 300)); return { cars: prs.map(car), skipped: [] }; },
      runTrain: async cars => { trains.push(cars.map(c => c.pr)); const result = emptyTrainResult(); result.status = 'done'; result.landed.push(...cars.map(c => ({ pr: c.pr, head: c.head, train: 1 }))); return result; },
      wait: async () => { await new Promise(resolve => setTimeout(resolve, 10)); },
      stop: () => trains.flat().includes(101) && trains.flat().includes(102) || Date.now() - start > 3000,
    }, policy);
    if (JSON.stringify(trains) !== '[[102],[101]]' || lines.length !== 0) return { ok: false, reason: 'line did not continue and recover automatically', diff: JSON.stringify({ trains, lines, events }) };
    if (!events.some(e => e.event === 'train.intake-unreadable' && e.pr === 101)) return { ok: false, reason: 'failure signal lost', diff: JSON.stringify(events) };
    ctx.recorder.event('intake.isolation.synthetic', { events, trains });
    return { ok: true };
  },
}];
