// TC-MAIL-488530: repeated contract refusals remain open past the observation window until both goals verify.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeVerify, nodeWrite, readLedger, saveLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadIncidentPolicy, readIncidents, tick, type IncidentIo } from '../../../kit/incident/index.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { basePorts } from '../fleet/fleet-place-spot-eligible-first.js';
import { simCellContract } from '../fleet/cell-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-488530', title: 'Refusal incident stays open until both goals verify',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet'); mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const incidentPolicy = loadIncidentPolicy().policy;
    if (!incidentPolicy) return simWorldFailure('incident policy missing', 'incident policy missing');
    const notices: string[] = [];
    const io: IncidentIo = { stateRoot: ctx.universeRoot, policy: incidentPolicy, notify: n => { notices.push(n.to); } };
    const ports = basePorts({ incidents: () => io });
    const d: ConductorDeps = { dir, runId: 'sim', now: new Date('2026-12-23T03:12:00Z'), policy, ports };
    const ids = ['FLEET-NO-PUSH-FOREIGN-PR-HARDEN-1', 'FLEET-NO-PUSH-FOREIGN-PR-HARDEN-2'];
    const l = readLedger(d);
    for (const id of ids) l.goals[id] = { id, version: '0.4.27', kind: 'implement', world: 'fleet', priority: 'P1', title: id, done: 'Repair the foreign PR guard', route: 'goal', why: 'synthetic msg:488530', status: 'routed', attempts: 0, at: d.now.toISOString(), triedHosts: [], contract: { ...simCellContract(id), goal: 'UNRELATED' } } as GoalRow;
    saveLedger(d, l); await nodeWrite(d); nodeVerify(d);
    const incident = () => readIncidents(io).find(i => i.key === 'fleet-goal-refused:ea2161baddec');
    if (ids.some(id => readLedger(d).goals[id]?.status !== 'card') || incident()?.owner !== 'TC' || incident()?.meta.deadlineAt !== '2026-12-23T04:12:00.000Z') return simWorldFailure('two refusals must open the TC incident with a 60 minute deadline', 'two refusals must open the TC incident with a 60 minute deadline');
    tick(io, new Date('2026-12-23T04:12:00Z'));
    if (incident()?.meta.holder !== 'OP' || !notices.includes('OP')) return simWorldFailure('deadline did not escalate to OP', 'deadline did not escalate to OP');
    const later = { ...d, now: new Date('2026-12-25T04:13:00Z') };
    nodeVerify(later);
    if (incident()?.state === 'resolved') return simWorldFailure('quiet window resolved an uncorrected cause', 'quiet window resolved an uncorrected cause');
    for (const id of ids) {
      const ledger = readLedger(later); const g = ledger.goals[id]!;
      g.status = 'routed'; g.contract = { ...simCellContract('FLEET-NO-PUSH-FOREIGN-PR-HARDEN'), goal: 'FLEET-NO-PUSH-FOREIGN-PR-HARDEN' }; delete g.goal;
      saveLedger(later, ledger); await nodeWrite(later); nodeVerify(later);
      if (readLedger(later).goals[id]?.status !== 'verified') return simWorldFailure(`corrected goal ${id} did not verify`, `corrected goal ${id} did not verify`);
      const parsed = contractFromDocument(readLedger(later).goals[id]!.goal!);
      if (!('value' in parsed) || parsed.value.goal !== id || parsed.value.core[0]?.claim !== 'FLEET-NO-PUSH-FOREIGN-PR-HARDEN meets its done-when') return simWorldFailure('shared contract was not retained under the piece id', id);
      if (id === ids[0] && incident()?.state === 'resolved') return simWorldFailure('one corrected goal resolved both refusals', 'one corrected goal resolved both refusals');
    }
    if (incident()?.state !== 'resolved') return simWorldFailure('both corrected goals did not resolve incident', 'both corrected goals did not resolve incident');
    return { ok: true };
  },
}];
