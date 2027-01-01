// WHAT-I-ALLOWED — partial evidence: the notice-list approval door only.
// Device identity, fingerprint and later work outcomes are not yet wired; null is not success.
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { trialDoor } from '../../../notices/trial-door.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { registerRequestDevice } from '../../../nexus/api/request-device.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WHAT-I-ALLOWED',
  title: 'Notice-list answers persist without inventing an outcome (partial)',
  async run(ctx) {
    setElanousConfigDir(ctx.universeRoot);
    const trial = trialDoor(ctx.universeRoot, { start: 1_800_000_000_000 }); // not-policy: fixed simulated clock
    try {
      const state = createNexusState({ nexusVersion: 'sim', phase: 'test' });
      const opts = { state, registry: new TabRegistry(state), metaApi: { bearerToken: 'sim-owner', noAuth: false } } as never;
      const call = (path: string, method = 'GET', body?: unknown, auth = true) => routeRequest(new Request(`http://127.0.0.1${path}`, {
        method, headers: auth ? { authorization: 'Bearer sim-owner' } : {}, ...(body ? { body: JSON.stringify(body) } : {}),
      }), opts, {} as never, null, createDevProxyRuntimeRef());
      const failures: string[] = [];
      const check = (label: string, expected: unknown, seen: unknown) => {
        if (JSON.stringify(expected) !== JSON.stringify(seen)) failures.push(`${label}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(seen)}`);
      };
      const received: boolean[] = [];
      for (const [id, name, yes] of [['one', 'First', true], ['two', 'Second', false], ['three', 'Third', true]] as const) {
        trial.door.happened({ key: `approval:${id}`, kind: 'approval', place: 'chat:sim', url: '/app/chat/', name, answer: value => { received.push(value); } });
        const response = await call('/v1/notices/answer', 'POST', { key: `approval:${id}`, yes });
        check(`${id} answer status`, 200, response?.status);
      }
      check('answer callbacks', [true, false, true], received);
      const response = await call('/v1/notices/answers');
      check('history status', 200, response?.status);
      if (response?.status === 200) {
        const data = await response.json() as { answers: unknown[] };
        check('three answers and explicitly unknown device, fingerprint and outcome', [
          { at: 1800000000000, title: 'Third', answer: 'yes', device: null, fingerprint: null, outcome: null },
          { at: 1800000000000, title: 'Second', answer: 'no', device: null, fingerprint: null, outcome: null },
          { at: 1800000000000, title: 'First', answer: 'yes', device: null, fingerprint: null, outcome: null },
        ], data.answers);
      }
      check('owner key required', 401, (await call('/v1/notices/answers', 'GET', undefined, false))?.status);
      const ledger = new DecisionLedger({ stateDir: ctx.universeRoot });
      const decision = ledger.raise({ title: 'A choice for the owner', category: 'other', scqa: { s: 'A situation', c: 'A choice is needed' },
        options: [{ key: 'a', label: 'Go', consequence: 'Go' }, { key: 'b', label: 'Wait', consequence: 'Wait' }],
        recommendation: { skipped: true, reason: 'Not recommended' }, raisedBy: { agent: 'UX' }, crossCheckSkipped: 'Not needed' });
      const request = new Request(`http://127.0.0.1/v1/decisions/${decision.id}/decide`, { method: 'POST', headers: { authorization: 'Bearer sim-owner' }, body: JSON.stringify({ choice: 'b', note: 'private note' }) });
      registerRequestDevice(request, 'Duo');
      const decisionOpts = { state, registry: new TabRegistry(state), metaApi: { bearerToken: 'sim-owner', noAuth: false }, decisions: { ledger, ownerProof: () => true } } as never;
      const decisionResponse = await routeRequest(request, decisionOpts, {} as never, null, createDevProxyRuntimeRef());
      check('owner decision status', 200, decisionResponse?.status);
      const historyResponse = await call('/v1/notices/answers');
      const history = await historyResponse?.json() as { answers: Array<{ title: string; answer: string; device: string | null; fingerprint: boolean | null; outcome: null }> };
      const saved = history.answers.find(row => row.title === 'A choice for the owner');
      check('decision choice and known device, with unknown outcome', { title: 'A choice for the owner', answer: 'b', device: 'Duo', fingerprint: null, outcome: null }, saved && { title: saved.title, answer: saved.answer, device: saved.device, fingerprint: saved.fingerprint, outcome: saved.outcome });
      check('private note absent from history', false, JSON.stringify(history).includes('private note'));
      return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
    } finally { trial.close(); resetElanousConfigDir(); }
  },
}];
