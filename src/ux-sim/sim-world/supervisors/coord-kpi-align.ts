import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadFleetConductorPolicy, nodeReport } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lintFlowTick } from '../../../federation/flow-kpi.js';
import { lintLiaisonMap, loadLiaisonMap, readLoopAgentFacts } from '../../../kit/liaison/index.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { writeWalkTickFile } from '../../../loop-agent/v3/kind-runners.js';
import { compiledFirstKpi, coordinatorKpiLine } from '../../../loop-agent/v3/tick-kpi.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COORD-KPI-ALIGN-FLOW-LINT',
  title: 'The declared flow KPIs have board measures and the tick records carry the primary KPI line',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'coordinator-kpi');
    const now = new Date('2026-12-06T12:00:00Z');
    const earlier = '2026-12-06T11:51:00Z';
    const at = now.toISOString();
    const write = (rel: string, rows: readonly unknown[]) => {
      const file = join(root, rel);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    };
    const fail = (diff: string) => ({ ok: false as const, reason: 'coordinator flow KPI contract', diff });
    const map = loadLiaisonMap();
    if (!map) return fail('The liaison map could not be read');
    const same = lintLiaisonMap({
      map, targetKeys: ['lands_per_hour', 'greens_per_hour'], orgSeats: [],
      deadOrForwarded: new Map(), loopAgents: readLoopAgentFacts(),
    }).filter(finding => finding.code.startsWith('flow-kpi-'));
    if (same.length) return fail(JSON.stringify(same));

    write('coord-homeostasis/prescriptions.jsonl', [{ finding: 'fixture', openedAt: earlier }]);
    write('coord-homeostasis/prescriptions-consumed.jsonl', [{ finding: 'fixture', executed: true, at }]);
    const block = { version: '0.4.7', cell: 'fixture', by: 'FIXTURE', on: 'OP' };
    write('steward/cell-blocks.jsonl', [{ ...block, op: 'block', at: earlier }, { ...block, op: 'resume', by: 'RUN-DOCTOR', at }]);
    write('loop-agents/fleet-conductor/events.jsonl', [{ ts: at, kind: 'batch-harvested', envelopes: 2 }]);
    write('loop-agents/fleet-conductor/ledger.json', [{ pregates: { 1: { at, state: 'pass' } } }]);
    nodeReport({ dir: join(root, 'loop-agents', 'fleet-conductor'), now, runId: 'fixture', policy: loadFleetConductorPolicy() });
    const board = writeSituation(root, {
      now: at, targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 4, greensLastHour: 2,
      land: null, hands: null, frozen: null, readyCells: null, awaitingPregate: null,
    }, situationDir(root), { resourceLedger: join(root, 'empty-resource-ledger.jsonl') });
    if (board?.prescriptionConsumeP50Min !== 9 || board.blockResolveP50Min !== 9 || board.fleetGoalsToPrRatio !== 0.5) {
      return fail(`Unexpected measured flow: ${JSON.stringify(board)}`);
    }
    const train = coordinatorKpiLine('train-manager', 'TRAIN-MANAGER', root, now);
    if (!train?.startsWith('lands_per_hour 4 ') || lintFlowTick('TRAIN-MANAGER', 'lands_per_hour', { kpiLine: train }).length) {
      return fail(`Unexpected train KPI: ${train}`);
    }
    const home = join(root, 'loop-agents', 'tc-super-agent');
    write('loop-agents/tc-super-agent/organ-observe.json', [{ kpi: { breaches: 1 } }]);   // TC-SUPER-ELAN-LIVE: the live organ body's KPI file
    const kpi = compiledFirstKpi('tc-super-agent');
    if (!kpi || !writeWalkTickFile({
      home, agentId: 'tc-super-agent', level: 'live', kpi, now, startedMs: now.getTime(), runs: [], failed: null,
    })) return fail('The walked tick did not persist its KPI');
    const tick = JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8'));
    if (!tick.kpiLine?.startsWith('organ_contract_breaches 1 ') || lintFlowTick('TC', 'organ_contract_breaches', tick).length) {
      return fail(`Unexpected TC KPI: ${JSON.stringify(tick)}`);
    }
    return { ok: true };
  },
}];
