import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { createHouseDevices } from '../../../device-door/house-devices.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import type { PushPayload } from '../../../web-push/sender.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOOR-SAYS-WHY-IT-IS-CLOSED',
  title: 'The owner gets one network reason and must approve before the door opens there',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'door-notice'); mkdirSync(root, { recursive: true });
    const subscriptionPath = join(root, 'push-subs.json'); _setPushSubsPathForTest(subscriptionPath);
    mkdirSync(join(root, 'device-door'), { recursive: true });
    writeFileSync(join(root, 'device-door', 'can-do.json'), JSON.stringify({ guests: true }));
    const pushes: PushPayload[] = [];
    let house: ReturnType<typeof createHouseDevices> | undefined;
    try {
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], plan: async () => [] });
      const network = { now: { id: 'home', address: '127.0.0.1' } as { id: string; address: string } | null, face: 'home' };
      house = createHouseDevices({ dir: root, runner: () => runner, ledger: new DecisionLedger({ stateDir: root }), root, federation: () => false, platform: 'darwin', network: async () => network.now, faces: () => network.face, lookMs: 5, port: 0, // not-policy: fast polling and an ephemeral port for this simulation
        announce: () => () => {},
        doorNotice: { subscriptions: () => [{ id: 'phone-1', kind: 'phone', createdAt: 1, subscription: { endpoint: 'https://phone.example/push', keys: { p256dh: 'fake', auth: 'fake' } } }], push: async (_records, payload) => { pushes.push(payload); }, waitMs: 50 } // not-policy: scaled notice delay for the simulated clock
      });
      const on = await house.handle(new Request('http://local/v1/house-devices/door', { method: 'POST', body: JSON.stringify({ on: true }) })); assert.equal((await on.json()).state, 'on', 'owner press opens the home network');
      network.now = { id: 'guest', address: '127.0.0.1' }; network.face = 'guest';
      await Bun.sleep(70); // wait-reason: allow the simulated notice delay to elapse
      const closed = await house.handle(new Request('http://local/v1/house-devices')); assert.equal((await closed.json()).state, 'other-network');
      await Bun.sleep(20); // wait-reason: allow asynchronous push delivery
      assert.equal(pushes.length, 1, `expected one notice, observed ${pushes.length}`); assert.match(pushes[0]!.en!.body!, /another network/i, `expected network reason, observed ${pushes[0]!.en!.body}`); assert.match(pushes[0]!.en!.body!, /Open on this network/, `expected action in body, observed ${pushes[0]!.en!.body}`); assert.equal(pushes[0]!.actions?.[0]?.title, '이 네트워크에서도 열기', `expected Korean action, observed ${pushes[0]!.actions?.[0]?.title}`);
      const noToken = await house.handle(new Request('http://local/v1/house-devices/notice-action', { method: 'POST', body: JSON.stringify({ token: 'not-a-token' }) })); assert.equal(noToken.status, 409);
      const before = await house.handle(new Request('http://local/v1/house-devices')); assert.equal((await before.json()).state, 'other-network');
      network.now = { id: 'home-2', address: '127.0.0.1' }; network.face = 'home-2'; await Bun.sleep(80); // wait-reason: allow the second simulated notice to arrive
      assert.equal(pushes.length, 2, `expected two transition notices, observed ${pushes.length}`); const token = pushes[1]!.data?.doorNoticeToken; assert.equal(typeof token, 'string');
      const approved = await house.handle(new Request('http://local/v1/house-devices/notice-action', { method: 'POST', body: JSON.stringify({ token }) })); assert.equal((await approved.json()).state, 'on');
      // A brief loss returns before the scaled ten-second delay.
      network.now = null; network.face = 'offline'; await Bun.sleep(15); // wait-reason: let the watcher observe the loss
      network.now = { id: 'home-2', address: '127.0.0.1' }; network.face = 'home-2'; await Bun.sleep(80); // wait-reason: recovery cancels the pending notice
      const recovered = await house.handle(new Request('http://local/v1/house-devices'));
      const recoveredState = (await recovered.json()).state;
      assert.equal(recoveredState, 'on', `expected old network to reopen, observed ${recoveredState}`);
      assert.equal(pushes.length, 2, `expected no notice for brief loss, observed ${pushes.length} total`);
      network.now = null; network.face = 'offline-again'; await Bun.sleep(80); // wait-reason: a sustained loss sends its notice
      assert.equal(pushes.length, 3, `expected one no-network notice, observed ${pushes.length} total`);
      assert.equal(pushes[2]!.data?.reason, 'no-network', `expected no-network reason, observed ${pushes[2]!.data?.reason}`);
      const stale = pushes[2]!.data?.doorNoticeToken;
      network.now = { id: 'home-2', address: '127.0.0.1' }; network.face = 'home-2'; await Bun.sleep(30); // wait-reason: let the watcher restore the old network
      const expired = await house.handle(new Request('http://local/v1/house-devices/notice-action', { method: 'POST', body: JSON.stringify({ token: stale }) }));
      assert.equal(expired.status, 409, `expected recovered notice action to expire, observed ${expired.status}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { house?.stop(); _setPushSubsPathForTest(null); }
  },
}];
