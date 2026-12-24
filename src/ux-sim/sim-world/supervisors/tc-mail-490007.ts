// TC-MAIL-490007: historical shared refusal, followed by reauthoring and placement through the conductor.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, nodeVerify, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractFromDocument } from '../../../kit/goal-contract/index.js';
import { loadIncidentPolicy, readIncidents, type IncidentIo } from '../../../kit/incident/index.js';
import { admittedWorkers } from '../fleet/admitted-workers.js';
import { simCellContract } from '../fleet/cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const parent = 'FLEET-NO-PUSH-FOREIGN-PR-HARDEN';
const ids = ['FLEET-NO-PUSH-FOREIGN-PR-HARDEN-1', 'FLEET-NO-PUSH-FOREIGN-PR-HARDEN-2'];
const key = 'fleet-goal-refused:ea2161baddec';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-MAIL-490007', title: 'Split goals are placed and the shared refusal incident resolves',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const io: IncidentIo = { stateRoot: ctx.universeRoot, policy: loadIncidentPolicy().policy!, notify: () => {} };
    const launched: string[] = [];
    const ports = {
      boards: () => ['0.4.27'], throughput: () => ({ lands: 9, target: 30 }), boardList: () => [], boardSet: () => true,
      brain: async () => null, hosts: admittedWorkers(['hand-a', 'hand-b']), preemptible: () => true,
      accountPin: () => ({ account: null, why: 'sim' }),
      launch: (_host: string, _batch: string, goals: readonly { id: string }[]) => { launched.push(...goals.map(g => g.id)); return { ok: true, detail: 'launched' }; },
      readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null,
      prView: () => null, prReady: () => false, mail: () => false, incidents: () => io,
    } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, runId: 'mail-490007', now: new Date('2026-12-23T03:12:05.117Z'), policy: loadFleetConductorPolicy(), ports };
    const save = (l: ReturnType<typeof readLedger>) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify(l));
    const check = (ok: unknown, why: string) => { if (!ok) throw new Error(why); };
    try {
      const l = readLedger(d);
      const contract = { ...simCellContract(parent), goal: parent };
      for (const id of ids) l.goals[id] = { id, version: '0.4.27', kind: 'implement', world: 'supervisors', priority: 'P1', title: id, done: 'Harden foreign PR handling', route: 'goal', why: 'sim', status: 'routed', attempts: 0, at: d.now.toISOString(), triedHosts: [], contract } as GoalRow;
      save(l);
      await nodeWrite(d);
      // Recreate the old stored text, not the expected outcome: the historical writer used the parent's name.
      const old = readLedger(d);
      for (const id of ids) old.goals[id]!.goal = old.goals[id]!.goal!.replace(`"goal": "${id}"`, `"goal": "${parent}"`);
      save(old);
      nodeVerify(d);
      check(ids.every(id => readLedger(d).goals[id]?.status === 'card'), 'historical mismatches must be refused');
      check(readIncidents(io).some(i => i.key === key && i.state !== 'resolved'), 'historical shared incident missing');
      const retry = readLedger(d);
      for (const id of ids) { retry.goals[id]!.status = 'routed'; delete retry.goals[id]!.goal; }
      save(retry);
      await nodeWrite(d);
      nodeVerify(d);
      const verified = readLedger(d);
      for (const id of ids) {
        const text = contractFromDocument(verified.goals[id]?.goal ?? '');
        check(verified.goals[id]?.status === 'verified' && 'value' in text && text.value.goal === id, `reauthored contract not verified: ${id}`);
      }
      check(readIncidents(io).some(i => i.key === key && i.state === 'resolved'), 'incident not resolved after correction');
      nodePlace(d);
      check(ids.every(id => readLedger(d).goals[id]?.status === 'placed') && ids.every(id => launched.includes(id)), `both goals not placed: ${JSON.stringify({ launched, statuses: ids.map(id => readLedger(d).goals[id]?.status) })}`);
      nodeVerify(d); nodePlace(d);
      check(launched.length === 2 && ids.every(id => readLedger(d).goals[id]?.status === 'placed'), 'retry duplicated or lost a placement');
      check(readIncidents(io).some(i => i.key === key && i.state === 'resolved'), 'retry reopened the incident');
      ctx.recorder.event('tc-mail-490007', { verified: ids.length, placed: launched.length, incident: 'resolved' });
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'TC-MAIL-490007', diff: String(error) }; }
  },
}];
