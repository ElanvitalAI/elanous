import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadFleetConductorPolicy, nodeHarvest, nodeAutopsy, nodePlace, readLedger, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { world, goal, batchRow } from '../fleet/fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-714B4256B0784601D018';
const scene = `GOAL-${id}-PROOF`;
const target = 'apps/pwa/src/components/chat/ChatInput.test.tsx';
const actual = 'src/skills/tools/ops-ledger.test.ts';
const name = 'post → list → ack → list 왕복 · 커서 전진 · 300ms 이내';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Green main recovery: named mail test, failed capsule retry and open-PR harvest',
  async run(ctx) {
    // The recovery record misattributes the test to ChatInput; run both the recorded file and its actual definition.
    for (const args of [[target], [actual, '--test-name-pattern', name]]) {
      const run = spawnSync(process.execPath, ['test', ...args], { cwd: repo, encoding: 'utf8', timeout: 60_000 });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      ctx.recorder.event('recovery.test', { args, status: run.status, output });
      if (run.error || run.status !== 0 || !/\b[1-9]\d* pass\b/u.test(output) || !/\b0 fail\b/u.test(output))
        return { ok: false, reason: 'C1: focused test did not pass', diff: String(run.error ?? output) };
    }

    const w = world(ctx.universeRoot, 'recovery-replace', { goals: [{ ...goal(id, 'placed', 'old'), version: '0.4.25', files: [target], goal: `Recover ${id}: ${target}` }], batches: [batchRow('old', [id])], hosts: ['h1', 'h2'] });
    const d = w.d('replace');
    d.ports.readBatch = () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'ENOSPC: no space left on device' }] });
    nodeHarvest(d);
    nodeAutopsy(d);
    const failed = w.goals()[id];
    nodePlace(d);
    const placed = w.goals()[id];
    if (failed?.status !== 'verified' || placed?.status !== 'placed' || !placed.batch || placed.batch === 'old' || !w.seen.launched.some(x => x.endsWith(':' + id)))
      return { ok: false, reason: 'E1: failed capsule not replaced', diff: JSON.stringify({ failed, placed, launched: w.seen.launched }) };

    // This is a synthetic open PR in a test universe, not a claim that this green recovery opened a PR.
    const dir = join(ctx.universeRoot, 'harvest-open-pr');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-23T12:00:00Z');
    const pr = 49193, head = 'a'.repeat(40), batch = 'finished';
    const ledger: Ledger = { goals: { [id]: { id, title: id, version: '0.4.25', kind: 'implement', world: 'supervisors', priority: 'P0', done: 'Recover the test', route: 'goal', why: '', status: 'placed', batch, host: 'worker', attempts: 1, at: now.toISOString(), triedHosts: [] } }, batches: { [batch]: { id: batch, host: 'worker', goals: [id], at: now.toISOString(), state: 'placed', account: null, executionPath: 'mission', missionId: 'mission-one' } }, pregates: {} };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const looked: number[] = [];
    const ports = { readMission: () => ({ status: 'done', summary: `CHILD_RESULT ${id} pr=${pr} head=${head}` }), prView: (n: number) => { looked.push(n); return { state: 'OPEN', head, isDraft: false }; } } as unknown as ConductorPorts;
    const hd = { dir, now, ports, policy: loadFleetConductorPolicy(undefined, ctx.universeRoot), runId: ctx.scenarioId };
    nodeHarvest(hd);
    const observed = readLedger(hd);
    if (observed.batches[batch]?.state !== 'harvested' || observed.goals[id]?.pr !== pr || !looked.includes(pr))
      return { ok: false, reason: 'U1: open PR not harvested', diff: JSON.stringify({ batch: observed.batches[batch], goal: observed.goals[id], looked }) };
    return { ok: true };
  },
}];
