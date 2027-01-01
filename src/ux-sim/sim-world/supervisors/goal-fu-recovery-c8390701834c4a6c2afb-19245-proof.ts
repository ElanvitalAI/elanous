import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-C8390701834C4A6C2AFB-19245-PROOF',
  title: 'Harvest a verified green no-change result',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const at = '2026-12-30T03:22:00.000Z';
    const ids = ['FU-MAIN-01B4915D84C124352668', 'UNVERIFIED', 'MALFORMED'];
    const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.33', priority: 'P0', title: id, kind: 'implement', world: 'supervisors', done: 'If already green, close without opening a PR', route: 'goal', why: 'test', at, status: 'placed', batch: 'batch', attempts: 0, triedHosts: [] } satisfies GoalRow]));
    const ledger: Ledger = { goals, pregates: {}, batches: { batch: { id: 'batch', host: 'sim-worker', goals: ids, at, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: Object.fromEntries(ids.map(id => [id, 'implement'])) } } };
    const receipt = (id: string, count: string) => `CHILD_RESULT ${id} pr=none test-green f93b585127ebb276dd1a503548bee5f2763418f2 ${count} pass 0 fail`;
    const ports = { hosts: () => ['sim-worker'], prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [], readBatch: () => JSON.stringify({ envelopes: [
      { id: ids[0], state: 'done', testedGreen: true, summary: receipt(ids[0]!, '65') },
      { id: 'UNVERIFIED', state: 'done', testedGreen: false, summary: receipt('UNVERIFIED', '65') },
      { id: 'MALFORMED', state: 'done', testedGreen: true, summary: receipt('MALFORMED', '0') },
    ] }) } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now: new Date('2026-12-30T03:34:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
    writeFileSync(ledgerPath(d), JSON.stringify(ledger));
    nodeHarvest(d);
    const first = readLedger(d).batches.batch!;
    const row = first.outcomes?.find(r => r.goal === 'FU-MAIN-01B4915D84C124352668');
    if (row?.class !== 'closed-with-evidence') return simWorldFailure(`verified green receipt was not closed with evidence: ${row?.class ?? 'missing'}`);
    if (first.outcomes?.find(r => r.goal === 'UNVERIFIED')?.class === 'closed-with-evidence' || first.outcomes?.find(r => r.goal === 'MALFORMED')?.class === 'closed-with-evidence') return simWorldFailure('unverified or zero-pass receipt was accepted');
    nodeHarvest(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const harvested = events.filter(event => event.kind === 'batch-harvested');
    if (harvested.length !== 1 || harvested[0].outcomes?.find((r: { goal: string }) => r.goal === 'FU-MAIN-01B4915D84C124352668')?.class !== 'closed-with-evidence' || readLedger(d).batches.batch?.outcomes?.length !== 3) return simWorldFailure('repeated harvest lost or duplicated outcome records');
    ctx.recorder.event('verified-green-harvest', { class: row.class, count: first.outcomes?.length, harvests: harvested.length });
    return { ok: true };
  },
}];
