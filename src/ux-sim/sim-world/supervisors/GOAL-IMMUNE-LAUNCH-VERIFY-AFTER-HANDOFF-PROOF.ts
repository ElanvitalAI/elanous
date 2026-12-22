import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveRepairOwnerPorts } from '../../../land-graph/review-reject-owner-live.js';
import { loadRepairOwnerPolicy, repairOwnerHandlers, type CoreRepair, type OwnerOutcome } from '../../../land-graph/review-reject-owner.js';
import { LAUNCH_VERIFICATION } from '../../../land-graph/repair-launch-verification.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function launchVerificationScene(root: string) {
  mkdirSync(root, { recursive: true });
  const policy = loadRepairOwnerPolicy();
  let now = new Date('2026-12-21T00:00:00Z');
  const repair: CoreRepair = { pr: 123, head: 'a'.repeat(40), failAt: '2026-12-01T00:00:00Z', reasons: ['core', 'Repair the broken entry point'],
    info: { number: 123, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'Repair (SIM-LAUNCH)',
      author: 'sim', files: ['src/sim.ts', 'src/sim.test.ts'], headRef: 'fleet/sim-launch' } };
  let launches = 0;
  const owners: OwnerOutcome[] = [];
  const tick = async () => {
    // Recreate the live ports on every tick: persisted evidence must survive supervisor restart.
    const live = liveRepairOwnerPorts({ stateRoot: root, repoCwd: root, slug: null, ownDiffId: () => 'b'.repeat(40) });
    const handlers = repairOwnerHandlers({ stateRoot: root, now: () => now, repairs: () => [repair], owners,
      ports: { ...live, policy: () => policy, cellsOf: () => ['SIM-LAUNCH'], cellStatus: () => 'yellow', liveHolder: () => null,
        recordCard: row => row.status === 'launch-failed' ? { error: 'synthetic receipt outage after handoff' } : live.recordCard(row),
        launch: (_argv, _goals, log) => {
          launches++;
          writeFileSync(log, launches === 1 ? '' : JSON.stringify({ envelopes: [{ state: 'done', summary: 'repair finished' }] }));
          return launches === 1 ? { ok: false, detail: 'synthetic spawn refused' } : { ok: true, pid: 42 };
        } },
    });
    await handlers['review-reject-owner-plan']!({} as never);
    await handlers['review-reject-owner-act']!({} as never);
  };
  const verification = (batch: string) => JSON.parse(readFileSync(join(root, policy.launch.dir, batch, LAUNCH_VERIFICATION), 'utf8'));
  await tick();
  const first = owners.at(-1)!.batch!;
  assert.equal(launches, 1);
  assert.equal(verification(first).status, 'not-launched');
  await tick(); // refuses to spin before the YAML delay
  assert.equal(launches, 1);
  now = new Date(+now + policy.relaunch.refusedAfterMin * 60_000);
  await tick();
  assert.equal(launches, 2, 'confirmed non-launch must retry despite the lost launch-failed card');
  const next = owners.at(-1)!.batch!;
  assert.notEqual(next, first);
  assert.equal(verification(next).status, 'confirmed');
  await tick();
  assert.equal(launches, 2, 'confirmed result must not launch twice');
  return { launches, first: verification(first).status, next: verification(next).status };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IMMUNE-LAUNCH-VERIFY-AFTER-HANDOFF-PROOF',
  title: 'A failed launch survives a lost handoff card and retries under policy',
  async run(ctx) {
    try { ctx.recorder.event('launch.verification', await launchVerificationScene(ctx.universeRoot)); return { ok: true }; }
    catch (e) { return simWorldFailure(String(e), 'Launch verification or recovery failed'); }
  },
}];
