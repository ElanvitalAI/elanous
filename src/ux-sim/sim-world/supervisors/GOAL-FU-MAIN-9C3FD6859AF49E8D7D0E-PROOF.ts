import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, runConductorNode, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';
import { sceneChildTestEnv } from '../../simkit/scene-child-test.js';

const cell = 'FU-MAIN-9C3FD6859AF49E8D7D0E';
const file = 'src/llm/brain-relay/brain-door.sim.test.ts';
const name = 'B5 the pinned spot body completes one goal through the relay; relay down → the own brain completes it';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-9C3FD6859AF49E8D7D0E-PROOF',
  title: 'Recovery test passes, failed capsule is retried and open PR is harvested',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', file, '--test-name-pattern', name], { encoding: 'utf8', timeout: 120_000, env: sceneChildTestEnv() as NodeJS.ProcessEnv });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return { ok: false, diff: `Named recovery test did not pass: ${result.error?.message ?? `exit ${result.status}`} · ${output.replace(/\s+/g, ' ').trim()}\n${output}` };
    }
    const failure = await conductorProof(ctx.universeRoot, cell);
    if (failure) return { ok: false, diff: failure };
    ctx.recorder.event('fu-main-retry-harvest', { cell, file, name });
    return { ok: true };
  },
}];

// A single failed body is not a fleet-wide failure: two earlier successful bodies
// provide an independent denominator while the real mass-case guard stays enabled.
const HEAD = 'a'.repeat(40);

/** Only the host and GitHub are simulated; all placement and harvest decisions are the shipped conductor's. */
export async function conductorProof(root: string, cell: string): Promise<string | null> {
  const dir = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const now = new Date('2026-12-23T12:00:00Z');
  const goal: GoalRow = { id: cell, version: '0.4.25', kind: 'implement', world: 'ops', priority: 'P0', title: cell,
    done: 'Investigate the reported failure, repair its cause and verify with a regression test.', route: 'goal', why: 'failure',
    status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], files: ['src/kit/review-loop/fleet.ts'], goal: 'Repair the reported failure.', brain: 'template' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [cell]: goal }, batches: { 'fixture-success': { id: 'fixture-success', host: 'hand-a', goals: ['fixture-success-a', 'fixture-success-b'], at: '2026-12-22T00:00:00.000Z', finishedAt: '2026-12-22T00:01:00.000Z', state: 'harvested', outcomes: [{ goal: 'fixture-success-a', class: 'pr', reason: 'reported' }, { goal: 'fixture-success-b', class: 'pr', reason: 'reported' }] } }, pregates: {} }));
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
