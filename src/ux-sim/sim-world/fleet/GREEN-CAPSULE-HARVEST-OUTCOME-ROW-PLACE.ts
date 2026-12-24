import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodePlace, ledgerPath, readLedger, loadFleetConductorPolicy, type GoalRow, type Ledger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-21T10:00:00.000Z';
const proof = { kind: 'sim' as const, ref: 'fleet/GREEN-CAPSULE-HARVEST-OUTCOME-ROW-PLACE', status: 'new' as const };
const text = contractDocumentBlock({ contract: 'goal-contract@1', goal: 'A', core: [{ id: 'C1', claim: 'Placement skips complete goals', security4: 'unknown', proof }], edges: [{ id: 'E1', case: 'completion', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'place', proof }], sim: { device: 'fleet', status: 'exists' } });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-CAPSULE-HARVEST-OUTCOME-ROW-PLACE', title: 'Already completed goals do not displace unfinished work', async run(ctx) {
  const errors: string[] = [];
  for (const timing of ['before', 'between'] as const) {
    const dir = join(ctx.universeRoot, timing, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const ids = ['VERIFIED-X', 'MERGED-X', 'OPEN-X'];
    const goals = Object.fromEntries(ids.map(id => [id, { id, version: '0.4.24', kind: 'implement', world: 'fleet', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'verified', attempts: 2, at, triedHosts: [], files: ['src/kit/fleet-conductor/graph-nodes.ts', 'src/kit/fleet-conductor/graph-nodes.test.ts'], goal: text } satisfies GoalRow]));
    const ledger: Ledger = { goals, pregates: {}, batches: {} };
    const host = { hostname: 'synthetic-worker', totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 0 };
    let active = timing === 'before', completed = timing === 'before';
    const launches: string[] = [];
    const ports = { hosts: () => active ? [host.hostname] : [], batchHost: () => host, accountPin: () => ({ account: null, why: 'fixture' }), crossStatus: () => new Map(completed ? [['VERIFIED-X', 'verified']] : []), mainSubjectsRead: () => completed ? ['Implement MERGED-X (#4321)'] : [], boardList: () => [], prView: () => null, readBatch: () => null, launch: (_host: string, _id: string, work: Array<{ id: string }>) => { launches.push(...work.map(x => x.id)); return { ok: true, detail: 'accepted' }; } } as unknown as ConductorPorts;
    const d: ConductorDeps = { dir, now: new Date('2026-12-21T10:12:00.000Z'), ports, policy: loadFleetConductorPolicy(), runId: ctx.scenarioId };
    writeFileSync(ledgerPath(d), JSON.stringify(ledger));
    if (timing === 'between') { nodePlace(d); active = true; completed = true; }
    nodePlace(d);
    const after = readLedger(d);
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    if (after.goals['VERIFIED-X']?.status !== 'done' || after.goals['MERGED-X']?.status !== 'done') errors.push(`${timing}: completed goals not done`);
    if (launches.includes('VERIFIED-X') || launches.includes('MERGED-X') || !launches.includes('OPEN-X')) errors.push(`${timing}: launched ${launches.join(',')}`);
    if (events.filter(e => e.kind === 'skip-already-verified' && ['VERIFIED-X', 'MERGED-X'].includes(e.goal)).length !== 2) errors.push(`${timing}: missing skip events`);
  }
  ctx.recorder.event('green.placement', { errors });
  return errors.length ? { ok: false as const, diff: errors.join('; ') } : { ok: true as const };
} }];
