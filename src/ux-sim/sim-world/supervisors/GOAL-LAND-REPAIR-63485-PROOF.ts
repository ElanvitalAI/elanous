import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { trialDoor } from '../../../notices/trial-door.js';
import { registerRequestDevice } from '../../../nexus/api/request-device.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63485-PROOF',
  title: 'A trusted device answer remains in history and closes the notice',
  async run(ctx) {
    const ledger = new DecisionLedger({ stateDir: join(ctx.universeRoot, 'decisions') });
    const trial = trialDoor(ctx.universeRoot);
    try {
      const card = ledger.raise({ title: 'Choose a scope', category: 'other', scqa: { s: 'A situation', c: 'A choice is needed' },
        options: [{ key: 'a', label: 'Narrow', consequence: 'Go narrow' }, { key: 'b', label: 'Wait', consequence: 'Wait' }],
        recommendation: { skipped: true, reason: 'No recommendation' }, raisedBy: { agent: 'UX' }, crossCheckSkipped: 'Not needed' });
      const key = `decision-${card.id}`;
      trial.door.happened({ key, kind: 'decision', place: 'headquarters', url: '/', name: 'Choose a scope' });
      const deps = { ledger, historyRoot: ctx.universeRoot, authorize: () => true, ownerProof: () => true, federation: true };
      const answer = (device: string) => {
        const req = new Request(`http://local/v1/decisions/${card.id}/decide`, { method: 'POST', body: JSON.stringify({ choice: 'a', deviceId: 'spoofed' }) });
        registerRequestDevice(req, device);
        return handleDecisions(req, deps);
      };
      assert.equal((await answer('phone-a')).status, 200);
      const history = await handleDecisions(new Request('http://local/v1/decisions?status=decided'), deps);
      assert.equal(history.status, 200);
      const body = await history.json() as { answers: Array<{ title: string; outcome: string; device: string | null }> };
      assert.deepEqual(body.answers.map(row => [row.title, row.outcome, row.device]), [['Choose a scope', 'Narrow', 'phone-a']]);
      assert.equal(trial.door.ledger.get(key)?.answered_device, 'phone-a');
      assert.equal((await answer('phone-b')).status, 409);
      assert.equal(trial.door.ledger.get(key)?.late_device, 'phone-b');
      assert.equal(trial.door.ledger.keptAnswers(Date.now()).length, 1);
      return { ok: true };
    } finally { trial.close(); }
  },
}];
