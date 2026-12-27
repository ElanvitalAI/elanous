import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readElanSimPassRates, readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { appendJournal } from '../../../loop-agent/journal.js';
import { agentHome, emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const AUDITOR = 'supervisor-auditor';
const T0 = Date.parse('2026-12-25T08:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000);

function seedHealthyAgent(stateRoot: string, id: string, l0: string): void {
  const mem = fileAgentMemory(stateRoot, id, l0);
  const tickAt = at(-5).toISOString();
  mem.writeState({
    ...emptyAgentState(),
    lastTickAt: tickAt,
    ticks: 10,
    lastKpi: 0,
    kpiOk: true,
    breachSince: null,
    kpiHistory: [{ at: tickAt, v: 0 }],
  });
  writeFileSync(join(agentHome(stateRoot, id), 'last-tick.json'), JSON.stringify({ id, at: tickAt, kpi: 0, kpiOk: true }));
  appendJournal(agentHome(stateRoot, id), [{
    v: 1,
    at: at(-10).toISOString(),
    agent: id,
    status: 'acted',
    action: 'open-cell',
    target: 'cell-1',
    what: 'verified',
    why: 'sim',
    before: null,
    after: null,
    evidence: [],
    undo: null,
    source: 'tick',
    by: id.toUpperCase(),
  }]);
  mem.writeLessons([{ id: 'L-1', at: tickAt, text: 'sim lesson', pattern: 'sim', from: id, status: 'active', hits: 1, lastUsedAt: null }]);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-AUDIT-AXIS',
  title: 'Supervisory audit feeds per-ELAN expectation pass rates into judgment/robustness and labels missing receipts as unmeasured',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'state');
    mkdirSync(stateRoot, { recursive: true });
    seedHealthyAgent(stateRoot, 'elan-alpha', 'TC');
    seedHealthyAgent(stateRoot, 'elan-beta', 'OP');

    // E1: Without hq-regression.json receipts, both ELANs are unmeasured (never 0).
    const simDir = join(stateRoot, 'elan-sim');
    mkdirSync(simDir, { recursive: true });
    writeFileSync(join(simDir, 'hq-regression.json'), JSON.stringify([
      { schema: 'elan-sim-receipt@1', agent: 'elan-alpha', verdict: 'pass' },
      { schema: 'elan-sim-receipt@1', agent: 'elan-alpha', verdict: 'pass' },
      { schema: 'elan-sim-receipt@1', agent: 'elan-alpha', verdict: 'fail' },
    ]));

    const members: FleetMember[] = [
      { id: 'elan-alpha', l0: 'TC', trigger: null, cadenceMin: 15 },
      { id: 'elan-beta', l0: 'OP', trigger: null, cadenceMin: 15 },
    ];
    const deps: FleetAuditDeps = {
      members: () => members,
      reading: (m, now, windowMin) => readFleetReading(stateRoot, m, now, windowMin),
      simPassRates: () => readElanSimPassRates(stateRoot),
      refire: () => ({ ok: false, line: 'none' }),
      post: () => 1,
      bus: () => 'posted',
      notify: () => false,
    };
    const card = readGraphBody(`${AUDITOR}-agent`).card;
    const body = createFleetAuditBody({ stateRoot, card }, deps);
    const ports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, AUDITOR, card.supervisor),
      post: () => 1,
      beat: () => {},
    };
    await tickAgent(card, body, ports, at(0), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });

    const ledger = readFileSync(join(agentHome(stateRoot, AUDITOR), 'audit', 'latest.md'), 'utf8');
    const alphaRow = ledger.split('\n').find(l => l.startsWith('| elan-alpha |'));
    const betaRow = ledger.split('\n').find(l => l.startsWith('| elan-beta |'));
    ctx.recorder.event('audit.ledger', { alphaRow, betaRow });

    // Independent literals: elan-alpha has 2/3 pass rate → robust=10 (15*2/3), judgment=6.67 (10*2/3), total=92;
    // elan-beta has no receipts → unmeasured, total=100 (not penalized as 0).
    if (!alphaRow || !alphaRow.includes('| 92 · | 2/3 | 정상 |')) {
      return simWorldFailure(alphaRow ?? '(missing)', 'Expected elan-alpha row with 92 total (2/3 into robust & judgment) and 2/3 pass rate');
    }
    if (!betaRow || !betaRow.includes('| 100 · | unmeasured | 정상 |')) {
      return simWorldFailure(betaRow ?? '(missing)', 'Expected elan-beta row with 100 total and unmeasured label (not 0)');
    }
    return { ok: true };
  },
}];
