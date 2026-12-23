import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentDump } from '../../../loop-agent/v3/loop-dump.js';
import { loadHomeostasisPolicy, runHomeostasisCycle, type CyclePorts } from '../../../kit/coord-homeostasis/live.js';
import { prescriptionLatency } from '../../../kit/liaison/flow-measures.js';
import type { ConsumedRow } from '../../../kit/coord-homeostasis/index.js';
import type { SimWorldScenario } from '../types.js';
const ID = 'RX-VERIFIED-REQUIRES-EXECUTION';
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'Execution receipt required', async run(ctx) {
  const policy = loadHomeostasisPolicy();
  let now = new Date('2026-12-21T00:00:00Z');
  let overdue = 1;
  const dump = (id: string): AgentDump => ({
    v: 1, kind: 'loop', at: now.toISOString(), sinceMin: policy.windowMin,
    identity: { id: id, address: id.toUpperCase(), name: 'Fixture coordinator', host: 'fixture-host',
      space: 'fixture', l0: policy.escalateTo, rank: null, level: 'live', levelBy: 'yaml', liveness: 'alive',
      lastTickAt: now.toISOString(), lastTickAgeMin: 0, cadenceMin: policy.windowMin, staleAfterMin: policy.windowMin,
      refused: null, rightsProfile: null, llm: { voiceModel: null, turnsPerHour: null, modelsUsed: [] } },
    triggers: [{ graphId: ID, stage: 'active', lastStatus: 'ok', lastAt: now.toISOString(),
      lastWindow: null, schedule: 'synthetic', fires: [] }], timeline: [],
    counts: { acted: 1, refused: 0, denied: 0, failed: 0, deferred: 0, execs: 0, execFailed: 0 },
    lastAction: null, lastTick: null, childRuns: null, scale: null,
    inbox: { unread: 0, ledgerUnread: 0, oldestUnreadMin: null, answered: 0, escalated: 0, unreadRows: [], sent: [], bus: [] },
    kpi: { lines: [{ line: 'Synthetic outcome', ok: true }], breached: false, trend: { first: null, last: null, n: 0, dir: '?' } },
    incidents: [], voice: { turns: 0, windowMin: policy.windowMin, perHourMax: null, judgeTurns: null, judgeBudgetPerHour: null,
      failures: 0, tokens: null, latency: null },
    logs: null, blocker: { code: 'ok', line: 'Synthetic healthy input' }, stallSuspect: null, unreadable: [],
  });
  let consumed: ConsumedRow[] = [];
  const ports: CyclePorts = {
    dump: async () => ({ at: now.toISOString(), dir: null, sinceMin: policy.windowMin, hosts: [], hostErrors: [],
      loops: [dump('alpha'), dump('beta')], seats: [], read: { bytes: 0, full: 0, incremental: 0, ms: 0 } }),
    liaison: () => ({ owner: 'OP', slaMin: 30 }), fleet: () => ({ landsPerH: 1, target: 1 }),
    overduePromises: () => overdue, infra: () => ({ ok: true, at: now.toISOString(), rows: [] }),
    retiredHosts: () => new Set(), hasDeputy: () => true, consumed: () => ({ rows: consumed, complete: true }),
    post: () => 1, drill: async () => null,
  };
  const cycle = () => runHomeostasisCycle({ stateRoot: ctx.universeRoot, now, policy, ports });
  const first = await cycle();
  const rows = first.diagnosis.prescriptions;
  assert.deepEqual(rows.map(r => r.key), ['alpha:promises', 'beta:promises']);
  now = new Date('2026-12-21T00:05:00Z');
  consumed = rows.map((r, i) => ({ finding: r.finding, executed: i === 0, by: 'GUARDIAN', trail: [i === 0 ? 'executed' : 'unsupported'], at: now.toISOString() }));
  overdue = 0;
  const healed = await cycle();
  assert.deepEqual(healed.diagnosis.prescriptions.map(r => r.state), ['verified', 'self-healed']);
  const page = readFileSync(healed.page, 'utf8');
  assert.match(page, /verified 1 · self-healed 1/);
  assert.match(page, /\| self-healed \|/);
  assert.equal(prescriptionLatency(rows, consumed, now.getTime()), 5);
  assert.equal(prescriptionLatency(rows, [consumed[1]!], now.getTime()), null);
  const again = await cycle();
  assert.equal(again.diagnosis.prescriptions.length, 0);
  const ledger = readFileSync(join(ctx.universeRoot, policy.ledger), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(ledger.map(row => row.state), ['open', 'open', 'verified', 'self-healed']);
  ctx.recorder.event('rx.execution', { verified: 1, selfHealed: 1 });
  return { ok: true };
}}];
