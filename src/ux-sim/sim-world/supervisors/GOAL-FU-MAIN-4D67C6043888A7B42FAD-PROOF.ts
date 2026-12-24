import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { conductorOverflowFleet, elanGoalId } from '../../../kit/fleet-conductor/external-goal.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, registerManualShipBatch, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-4D67C6043888A7B42FAD-PROOF',
  title: 'The current Codex access-only and simulation PTY boot cases pass on the checked-out code',
  async run(ctx) {
    const report = join(ctx.universeRoot, 'fu-main-4d67-junit.xml');
    try {
      const run = spawnSync(process.execPath, ['test', 'src/self-implement/capsule-child-codex-resolve.test.ts', '--reporter=junit', `--reporter-outfile=${report}`], {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 60_000,
      });
      let xml = '';
      try { xml = readFileSync(report, 'utf8'); } catch { /* A missing report is not a pass. */ }
      const names = ['name: &quot;Codex access only&quot;', 'name: &quot;sim with relay&quot;'];
      const cases = xml.split('<testcase ').slice(1);
      const matched = names.map(name => cases.filter(c => c.slice(0, c.indexOf('>')).includes(name)));
      const good = run.status === 0 && !run.error && matched.every(rows => rows.length === 1 && !/<(?:failure|error|skipped)\b/.test(rows[0]!));
      ctx.recorder.event('focused-test', { status: run.status, stdout: run.stdout, stderr: run.stderr, matched: matched.map(x => x.length) });
      if (!good) return { ok: false, reason: 'Focused test or named cases did not pass', diff: `status=${run.status} reportBytes=${xml.length} cases=${cases.length} matched=${matched.map(x => x.length)}\n${run.error ?? ''}\n${run.stderr}\n${run.stdout}` };
      const dir = mkdtempSync(join(ctx.universeRoot, 'recovery-'));
      try {
        const goal = 'FU-MAIN-4D67C6043888A7B42FAD';
        const id = elanGoalId('elan-recovery', goal);
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: {
          id, version: 'elan', kind: 'implement', external: true, world: 'ops', priority: 'P0',
          title: goal, goal, done: 'PR ready', route: 'goal', why: 'first capsule failed after opening a PR',
          status: 'failed', attempts: 1, at: '2026-12-21T12:00:00.000Z', triedHosts: [], pr: 49277,
        } } }));
        const fleet = conductorOverflowFleet({ dir, staleMin: 30, policy: {} as never, world: 'ops', version: 'elan', runId: 'recovery-retry' });
        const spawned = await fleet.spawn({ target: 'child-harness', goal, owner: 'elan-recovery' } as never);
        const collected = await fleet.collect(`conductor:${id}`);
        const pinned = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')).goals[id];
        ctx.recorder.event('recovery.replacement', { spawned, collected, pinned });
        if (!spawned.ok || spawned.workerId !== `conductor:${id}` || 'refused' in collected || collected.final !== true || collected.state !== 'failed' || pinned?.status !== 'failed' || pinned?.pr !== 49277 || pinned?.attempts !== 1) throw new Error('Failed goal with open PR was not pinned');

        const harvestDir = mkdtempSync(join(ctx.universeRoot, 'harvest-'));
        try {
          const policy = loadFleetConductorPolicy();
          const head = 'b'.repeat(40);
          const ports = { hosts: () => ['worker'], preemptible: () => true,
            readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: goal, state: 'done', summary: `CHILD_RESULT ${goal} pr=201 head=${head}` }] }),
            prView: () => ({ state: 'OPEN', isDraft: false, head }),
            scenePrFiles: () => ({ head, files: ['src/example.ts'] }),
          } as unknown as ConductorPorts;
          const deps = { dir: harvestDir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'recovery-proof' };
          if (!registerManualShipBatch(deps, { id: 'b', host: 'worker', env: policy.ship.env, goals: [{ id: goal, title: goal }] })) throw new Error('Could not register harvest batch');
          nodeHarvest(deps);
          const harvested = readLedger(deps).goals[goal];
          ctx.recorder.event('recovery.harvest', { harvested });
          if (harvested?.sceneReview?.pr !== 201 || harvested.sceneReview.way !== 'partial') throw new Error(`Open PR was not harvested: ${JSON.stringify(harvested)}`);
        } finally { rmSync(harvestDir, { recursive: true, force: true }); }
      } finally { rmSync(dir, { recursive: true, force: true }); }
      return { ok: true };
    } finally { rmSync(report, { force: true }); }
  },
}];
