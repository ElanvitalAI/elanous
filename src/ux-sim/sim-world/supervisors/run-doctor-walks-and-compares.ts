// Partial evidence: the shared incident ladder routes an unanswered P0 through TC before OP.
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { failures } from '../../../kit/failure-inbox/index.js';
import { createBody, liveDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { loadIncidentPolicy, raise, tick, type IncidentNotice } from '../../../kit/incident/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RUN-DOCTOR-WALKS-AND-COMPARES',
  title: 'RUN-DOCTOR incident climbs to TC and OP',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'doctor');
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, pregates: {}, batches: {
      b1: { id: 'b1', host: 'worker-a', goals: ['A'], state: 'lost', at: '2026-12-27T00:00:00Z', outcomes: [{ goal: 'A', class: 'lost', reason: 'no envelope' }] },
      b2: { id: 'b2', host: 'worker-b', goals: ['B'], state: 'harvested', at: '2026-12-27T00:00:00Z', outcomes: [{ goal: 'B', class: 'pr', reason: 'reported' }] },
    } }));
    const card = loadCard('run-doctor');
    const deps = liveDeps(root);
    const body = createBody({ stateRoot: root, card }, { redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'not used' }), recordRetry: () => {}, fleet: deps.fleet });
    const ports = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null };
    await tickAgent(card, body, ports, new Date('2026-12-27T00:01:00Z'));
    await tickAgent(card, body, ports, new Date('2026-12-27T00:02:00Z'));
    const lost = failures(root).filter(row => row.signature === 'watch-diff:lost');
    if (lost.length !== 1 || lost[0]?.source !== 'watch-diff:lost:b1:A' || lost[0]?.count !== 1) return simWorldFailure('lost outcome missing or counted twice', 'lost outcome missing or counted twice');
    const policy = loadIncidentPolicy().policy;
    if (!policy) return simWorldFailure('policy missing', 'policy missing');
    const sent: IncidentNotice[] = [];
    const io = { stateRoot: join(ctx.universeRoot, 'incidents'), policy, notify: (n: IncidentNotice) => { sent.push(n); } };
    const start = Date.parse('2026-12-27T00:00:00Z');
    const at = (minutes: number) => new Date(start + minutes * 60_000);
    if (raise(io, { key: 'mass', owner: 'RUN-DOCTOR', severity: 'P0', detail: 'mass incident', by: 'WATCH' }, at(0)).outcome !== 'opened') return simWorldFailure('incident did not open', 'incident did not open');
    tick(io, at(14));
    if (sent.map(n => n.to).join(',') !== 'RUN-DOCTOR') return simWorldFailure('early escalation', 'early escalation');
    tick(io, at(15));
    if (sent.map(n => n.to).join(',') !== 'RUN-DOCTOR,TC') return simWorldFailure('TC missing at 15 minutes', 'TC missing at 15 minutes');
    tick(io, at(30));
    if (sent.map(n => n.to).join(',') !== 'RUN-DOCTOR,TC,OP') return simWorldFailure('OP missing at 30 minutes', 'OP missing at 30 minutes');
    return { ok: true };
  },
}];
