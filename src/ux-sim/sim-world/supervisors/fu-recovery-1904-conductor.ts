import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';

const CELL = 'FU-RECOVERY-F4B00A0F49D045828A12-1904';
const HEAD = 'a'.repeat(40);

/** Only the host and GitHub are simulated; all placement and harvest decisions are the shipped conductor's. */
export async function conductorProof(root: string, cell: string = CELL): Promise<string | null> {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const goal: GoalRow = { id: cell, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: cell,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.', route: 'goal', why: 'failure',
    status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], files: ['src/kit/review-loop/fleet.ts'], goal: 'Repair the reported failure.', brain: 'template' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: goal }, batches: {}, pregates: {} }));
  const launched: { host: string; batch: string; ids: string[] }[] = [];
  let reply: string | null = null;
  const pr = { number: 49232, state: 'OPEN', isDraft: false, head: HEAD } as const;
  const fileReads: number[] = [];
  const ports: ConductorPorts = {
    boards: () => [], boardList: () => [], boardSet: () => false, throughput: () => ({ lands: null, target: null }), brain: async () => null,
    hosts: () => ['hand-a', 'hand-b'], accountPin: () => ({ account: null, why: 'simulation' }),
    launch: (host, batch, goals) => { launched.push({ host, batch, ids: goals.map(g => g.id) }); return { ok: true, detail: 'launched' }; },
    readBatch: () => reply, pregateStart: () => ({ ok: false, detail: 'not started' }), pregatePoll: () => null,
    prView: number => number === pr.number ? pr : null,
    scenePrFiles: number => { fileReads.push(number); return number === pr.number && pr.state === 'OPEN' ? { head: pr.head, files: ['src/ux-sim/sim-world/ops/fix.ts'] } : null; },
    prReady: () => false, mail: () => false,
  };
  const d: ConductorDeps = { dir, now, runId: 'fu-1904', policy: loadFleetConductorPolicy(), ports };
  await runConductorNode('place', d);
  if (launched.length !== 1 || !launched[0]?.ids.includes(cell)) return `First capsule was not placed: expected one launch for ${cell}, observed ${JSON.stringify(launched)}`;
  reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'failed', summary: 'Error: agent exited with code 1: max turns' }] });
  await runConductorNode('harvest', { ...d, now: new Date(+now + 60_000) });
  const failed = readLedger(d);
  if (failed.batches[launched[0].batch]?.state !== 'harvested' || failed.goals[cell]?.status !== 'autopsy')
    return `First capsule failure was not harvested: expected harvested batch and autopsy, observed batch=${failed.batches[launched[0].batch]?.state ?? 'missing'} goal=${failed.goals[cell]?.status ?? 'missing'}`;
  await runConductorNode('autopsy', { ...d, now: new Date(+now + 90_000) });
  await runConductorNode('place', { ...d, now: new Date(+now + 120_000), runId: 'fu-1904-retry' });
  const again = readLedger(d);
  const relaunches = [...launched];
  if (relaunches.length !== 2 || !relaunches[1]?.ids.includes(cell) || relaunches[1].batch === relaunches[0]?.batch || again.goals[cell]?.status !== 'placed')
    return `Failed capsule was not placed again: expected two distinct launches for ${cell} and status placed, observed ${relaunches.length} launches and status ${again.goals[cell]?.status ?? 'missing'}`;
  reply = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: cell, state: 'done', summary: `CHILD_RESULT ${cell} pr=49232 head=${HEAD}` }] });
  await runConductorNode('harvest', { ...d, now: new Date(+now + 180_000) });
  const done = readLedger(d);
  const batch = done.batches[launched[1].batch];
  const g = done.goals[cell];
  if (batch?.state !== 'harvested' || g?.status !== 'done' || g.pr !== 49232 || pr.state !== 'OPEN' || !fileReads.includes(49232))
    return `Open PR capsule was not harvested: expected batch harvested, goal done with PR 49232 OPEN and its files read, observed batch=${batch?.state ?? 'missing'} goal=${g?.status ?? 'missing'} pr=${g?.pr ?? 'missing'} PR-state=${pr.state} file-reads=${JSON.stringify(fileReads)}`;
  return null;
}
