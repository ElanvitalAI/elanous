import { spawnSync } from 'node:child_process';
import { runAgentMission, codexBackend } from '../../../agent-mission/driver.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { batchRow, goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-990549868A5DF9522517';
const file = 'src/agent-mission/driver.ts';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-990549868A5DF9522517-PROOF',
  title: 'Recovery test, pinned capsule retry and open PR harvest',
  async run(ctx) {
    let portCalls = 0, launched = false;
    const dirForMission = join(ctx.universeRoot, 'mission'); mkdirSync(dirForMission, { recursive: true });
    try {
      await runAgentMission({ mission: 'Test account isolation', repo: dirForMission, branch: 'fixture', agent: codexBackend, evidence: { kind: 'doc', dirRel: 'docs', glob: /output/ }, memory: false, resources: 'off', commit: false, maxRounds: 1 }, {
        codexHomePorts: { decision: () => { portCalls++; throw new Error('synthetic account policy unavailable'); }, accounts: () => [], pace: () => ({}), hasLogin: () => false, home: () => dirForMission },
        createWorktree: (() => ({ path: dirForMission, branch: 'fixture', base: 'HEAD' })) as never,
        recordWorktreeProvenance: () => {},
        startPty: (() => { launched = true; throw new Error('unexpected PTY'); }) as never,
      });
    } catch { /* The deliberately unreadable account policy must refuse before starting a PTY. */ }
    ctx.recorder.event('account-port', { portCalls, launched });
    if (portCalls !== 1 || launched) return { ok: false, reason: 'mission ignored the injected account policy or started a PTY', diff: JSON.stringify({ portCalls, launched }) };
    const test = spawnSync('bun', ['test', 'src/agent-mission/driver-recover.test.ts'], { encoding: 'utf8', timeout: 120_000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    ctx.recorder.event('recovery-test', { status: test.status, signal: test.signal, output: output.slice(-1500) });
    if (test.status !== 0 || test.signal || test.error || !/\b19 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return { ok: false, reason: 'recovery test did not pass', diff: output.slice(-3000) };

    const g = { ...goal(id, 'placed', 'first'), files: [file] };
    const w = world(ctx.universeRoot, 'retry', { goals: [g], batches: [batchRow('first', [id]), { ...batchRow('history', Array.from({ length: 100 }, (_, i) => `history-${i}`)), state: 'harvested' }], hosts: ['h1', 'h2'] });
    const d = w.d('retry');
    d.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
    nodeHarvest(d); nodeAutopsy(d);
    const failed = w.goals()[id];
    nodePlace(d);
    const retry = w.goals()[id];
    ctx.recorder.event('pinned-retry', { failed, retry, launches: w.seen.launched });
    if (failed?.status !== 'verified' || retry?.status !== 'placed' || !retry.batch || retry.batch === 'first' || JSON.stringify(retry.files) !== JSON.stringify(['src/agent-mission/driver.ts']) || !w.seen.launched.some(x => x.endsWith(':' + id)))
      return { ok: false, reason: 'failed pinned goal was not placed again', diff: JSON.stringify({ failed, retry, launched: w.seen.launched }) };
    nodePlace(d);
    if (w.seen.launched.length !== 1) return { ok: false, reason: 'placed goal launched twice', diff: JSON.stringify(w.seen.launched) };

    const dir = join(ctx.universeRoot, 'harvest'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z'), batch = 'second', pr = 52679, head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.24', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Open a PR', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [], files: [file] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const looked: number[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
    const dep = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
    nodeHarvest(dep);
    const observed = readLedger(dep);
    ctx.recorder.event('open-pr-harvest', { batch: observed.batches[batch], goal: observed.goals[id], looked });
    if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== 52679 || !looked.includes(52679))
      return { ok: false, reason: 'open PR was not harvested', diff: JSON.stringify({ batch: observed.batches[batch], goal: observed.goals[id], looked }) };
    nodeHarvest(dep);
    if (readLedger(dep).goals[id]?.pr !== 52679) return { ok: false, reason: 'repeat harvest lost PR', diff: JSON.stringify(readLedger(dep).goals[id]) };
    return { ok: true };
  },
}];
