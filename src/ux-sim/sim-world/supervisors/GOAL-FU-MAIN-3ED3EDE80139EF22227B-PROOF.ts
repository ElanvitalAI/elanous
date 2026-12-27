import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accountPinFor, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { spawnSync } from 'node:child_process';
import { BACKENDS, makeDoor } from './FAILED-GOAL-NEXT-BRAIN.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-3ED3EDE80139EF22227B';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-3ED3EDE80139EF22227B-PROOF',
  title: 'Screen gate recovery is retried and its open PR is harvested',
  async run(ctx) {
    // The named test must actually execute; a green file with the test missing is not evidence.
    const result = spawnSync('bun', ['test', 'apps/pwa/src/lib/chat-screen-gate.test.ts'], { encoding: 'utf8' });
    const outputText = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.status !== 0 || !outputText.includes('(pass) chat screen gate · command parsing > Korean irreversible steps are detected for confirmation')) {
      return { ok: false, reason: 'The named screen gate test did not run and pass', diff: outputText };
    }
    const now = new Date('2026-12-22T01:30:00Z');
    const dir = join(ctx.universeRoot, 'proof-fleet', 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const policy = loadFleetConductorPolicy();
    const goal: GoalRow = { id, title: id, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: now.toISOString(), triedHosts: [], files: ['apps/pwa/src/lib/chat-screen-gate.test.ts'], goal: 'Repair the screen gate test.' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: 'capsule' }, spot: { implement: 'mission' } }, limited: {} }));
    const door = makeDoor(ctx.universeRoot, +now, Date.parse('2026-12-26T21:58:00Z'));
    let output: string | null = null;
    const launches: string[][] = [];
    const openPr = { state: 'OPEN', head: 'b'.repeat(40), branch: 'fleet/recovery', isDraft: true };
    const never = () => { throw new Error('unexpected port'); };
    const ports = {
      boards: never, throughput: never, boardList: never, boardSet: never, brain: never, pregateStart: never, pregatePoll: never,
      prView: () => openPr, prReady: () => true, mail: () => true,
      hosts: () => ['sim-host'], gateway: () => false, readBatch: () => output,
      launch: (_host, _batch, goals) => { launches.push(goals.map(goal => goal.id)); return { ok: true, detail: 'launched' }; },
      accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
        missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay: () => ({ why: 'no relay' }) }, { host, native: true, relay: false, capsule: true, ...(spread?.busy.length ? { avoid: spread.busy } : {}) })),
      missionAvailable: () => ({ door: 'native', why: 'sim' }), relayDoor: () => ({ door: 'none', why: 'sim' }),
    } as ConductorPorts;
    const d: ConductorDeps = { now, dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: false, missionRelay: true } }, ports, runId: 'sim-run' };
    const first = nodePlace(d).outcome;
    output = JSON.stringify({ slots: 1, envelopes: [{ id, state: 'failed', summary: 'repair: no commit reached' }] });
    nodeHarvest(d);
    const failed = readLedger(d).goals[id]!.status;
    nodeAutopsy(d);
    output = null;
    const next = { ...d, now: new Date(+now + 60_000) };
    const second = nodePlace(next).outcome;
    const placed = readLedger(next).goals[id]!.status;
    output = JSON.stringify({ slots: 1, envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=123 head=bbbbbbbbbbbb expect=green` }] });
    nodeHarvest(next);
    const final = readLedger(next).goals[id]!;
    const observed = { first, failed, second, placed, launches, pr: final.pr ?? null, status: final.status, prState: openPr.state };
    const expected = { first: 'placed', failed: 'autopsy', second: 'placed', placed: 'placed', launches: [['FU-MAIN-3ED3EDE80139EF22227B'], ['FU-MAIN-3ED3EDE80139EF22227B']], pr: 123, status: 'done', prState: 'OPEN' };
    ctx.recorder.event('failed-capsule-open-pr', { observed, expected });
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, reason: 'failed capsule did not recover and harvest the open PR', diff: JSON.stringify({ observed, expected }) };
  },
}];
