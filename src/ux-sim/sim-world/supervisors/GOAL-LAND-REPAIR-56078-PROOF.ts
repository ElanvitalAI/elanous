import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadMemoryPolicy, readMemory, recall, recordMemory, rememberTreatment, withdrawMemory, type CaseTreatmentEvent } from '../../../kit/immune/memory-ledger.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse } from '../../../guardian-agent/pulse.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as immuneWithdrawDoor } from './immune-memory-withdraw-door.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-56078-PROOF',
  title: 'Immune withdrawal survives a retained receipt on the next guardian pulse',
  async run(ctx) {
    // Run the immune-memory-withdraw-door scene.
    const doorRoot = join(ctx.universeRoot, 'withdraw-door');
    mkdirSync(doorRoot, { recursive: true });
    deepStrictEqual(await immuneWithdrawDoor[0]!.run({ ...ctx, universeRoot: doorRoot }), { ok: true });

    // Verify post-withdrawal re-recording and second withdrawal.
    const reRoot = join(ctx.universeRoot, 're-withdraw');
    mkdirSync(reRoot, { recursive: true });
    const sig = { zone: 'queue' as const, antigen: 're-record', cause: 'failure', target: 'job' };
    const treatment = { action: 'retry', target: 'job', undo: 'stop' };
    const policy = loadMemoryPolicy();
    recordMemory(rememberTreatment({ signature: sig, treatment, reason: 'initial' },
      { at: '2026-12-22T18:00:00Z', eventId: 'e1', result: 'success' }), reRoot);
    withdrawMemory('queue:re-record:failure', 'false positive 1', reRoot);
    equal(recall(sig, readMemory(reRoot), policy, Date.parse('2026-12-22T18:30:00Z')).kind, 'miss');
    recordMemory(rememberTreatment({ signature: sig, treatment, reason: 're-recorded' },
      { at: '2026-12-22T19:00:00Z', eventId: 'e2', result: 'success' }), reRoot);
    equal(recall(sig, readMemory(reRoot), policy, Date.parse('2026-12-22T19:30:00Z')).kind, 'hit');
    withdrawMemory('queue:re-record:failure', 'false positive 2', reRoot);
    equal(recall(sig, readMemory(reRoot), policy, Date.parse('2026-12-22T20:00:00Z')).kind, 'miss');

    // A retained receipt must not be re-appended on the next resident pulse.
    const retainedEvent: CaseTreatmentEvent = {
      signature: sig,
      treatment,
      outcome: 'success',
      at: '2026-12-22T19:00:00Z',
      eventId: 'e2',
      reason: 're-recorded',
    };
    const guardianMemory = fileMemory(reRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    runResidentPulse({
      stateRoot: reRoot,
      memory: guardianMemory,
      now: new Date('2026-12-22T20:01:00Z'),
      treatmentEvents: () => [retainedEvent],
      onlySub: 'keys',
      probes: () => [],
      fuelSnapshot: () => null,
      credentials: () => [],
      scanSecrets: () => [],
      refreshFuel: () => {},
      supervisors: () => [],
      post: () => 1,
      heavy: () => { throw new Error('Unexpected heavy probe'); },
      beat: () => {},
    });
    equal(readMemory(reRoot).length, 0);
    equal(recall(sig, readMemory(reRoot), policy, Date.parse('2026-12-22T20:02:00Z')).kind, 'miss');

    ctx.recorder.event('land-repair.56078', { reWithdraw: true, retainedReceipt: 'not recollected' });
    return { ok: true };
  },
}];
