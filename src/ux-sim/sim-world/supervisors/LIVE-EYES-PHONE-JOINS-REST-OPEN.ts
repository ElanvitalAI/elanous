// LIVE-EYES-PHONE-JOINS-REST-OPEN — partial: exercise the shipped talk and stop doors; joining is not yet proven.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { simWorldScenarios as pinned } from './live-eyes-phone-joins.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-PHONE-JOINS-REST-OPEN',
  title: 'A phone joins and stops the running talk safely',
  async run(ctx) {
    const computer = world(join(ctx.universeRoot, 'remote-stop-proof'));
    const talk = await computer.press();
    let secondOffer: { ok?: boolean; why?: string } | undefined;
    try {
      // source: #64201 — test patience for the fake service to open.
      const deadline = Date.now() + 8000;
      while (talk.view().money === null) {
        assert.ok(Date.now() < deadline, 'computer talk did not open');
        await new Promise((resolve) => setTimeout(resolve, 10)); // wait-reason: let the fake connection open
      }
      const start = computer.replies.map((text) => JSON.parse(text)).find((reply) => reply.ok === true && typeof reply.id === 'string');
      assert.ok(start, 'the real start door must return a session id');
      const post = (body: object) => computer.client.fetchJson('', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      // This fixture bypasses HTTP owner authentication: this is only an observation of
      // another offer, not evidence that an authenticated phone can join.
      secondOffer = await post({ do: 'start', sdp: 'v=0 phone-offer' }) as { ok?: boolean; why?: string };
      ctx.recorder.event('second-offer', { response: secondOffer });
      // Exercise the shipped HTTP gate separately; these are invalid credentials,
      // not an enrolled phone belonging to another person.
      const deniedStatuses: number[] = [];
      for (const credential of ['', 'Bearer wrong-fixture-only']) {
        const headers = { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site', ...(credential ? { authorization: credential } : {}) };
        const denied = await routeRequest(new Request('http://127.0.0.1/v1/live-eyes', { method: 'POST', headers, body: JSON.stringify({ do: 'start', sdp: 'v=0 phone-offer' }) }),
          { metaApi: { bearerToken: 'owner-fixture-only', noAuth: false } } as never, {} as never, null, createDevProxyRuntimeRef());
        assert.equal(denied?.status, 401, 'invalid credentials must not enter the live talk door');
        deniedStatuses.push(denied!.status);
        assert.deepEqual(await denied!.json(), { error: 'unauthorized' });
      }
      ctx.recorder.event('invalid-credentials-denied', { statuses: deniedStatuses });
      await post({ do: 'stop', id: 'another-session' });
      assert.equal(computer.handStops(), 0, 'a different session must not stop the hand');
      await Promise.all([post({ do: 'stop', id: start.id }), post({ do: 'stop', id: start.id })]);
      await post({ do: 'stop', id: start.id });
      assert.equal(computer.handStops(), 1, 'repeated remote stops must stop the hand exactly once');
      assert.equal(computer.toService.filter((event) => event.type === 'session.close').length, 1, 'remote stop closes the voice session once');
      // source: #64201 — allow the computer heartbeat to observe the remote stop.
      const endDeadline = Date.now() + 8000;
      while (talk.view().phase !== 'ended') {
        assert.ok(Date.now() < endDeadline, 'computer did not observe the remote stop');
        await new Promise((resolve) => setTimeout(resolve, 10)); // wait-reason: wait for the real heartbeat response
      }
      assert.equal(computer.micStopped(), 1, 'remote stop closes the computer microphone');
      assert.equal(computer.frames(), -1, 'remote stop ends computer pictures');
      assert.equal(computer.quiet.at(-1), true, 'remote stop closes computer sound');
      ctx.recorder.event('remote-stop', { handStops: computer.handStops(), microphoneStopped: computer.micStopped(), frames: computer.frames(), soundQuiet: computer.quiet.at(-1) });
    } finally { talk.end(); }
    // E1: run the existing pinned scene, rather than copying its expectations.
    const original = await pinned[0]!.run(ctx);
    assert.equal(original.ok, true, 'the pinned phone-joins behavior must still pass');
    // The shipped fake device has no phone or person authentication boundary. A second
    // start is not a phone join, so it cannot prove C1-C4; do not label it as one.
    if (secondOffer?.ok === false && secondOffer.why === 'busy') {
      return simWorldFailure('a second offer was rejected as busy; authenticated phone join is not measured', 'second concurrent offer is rejected as busy');
    }
    const missing = 'phone join, identity, microphone handoff and network-loss behavior are not measured';
    return simWorldFailure(missing, missing);
  },
}];
