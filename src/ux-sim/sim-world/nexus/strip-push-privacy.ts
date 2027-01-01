// ELAN-ASK-RUN-601E5518-7273-4588-89A8-DD58D040AB91-1
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { liveActivitySender } from '../../../notices/apple-sender.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STRIP-PUSH-PRIVACY', title: 'Live Activity pushes exclude work words',
  async run(ctx) {
    try {
      const keyPem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      const bodies: unknown[] = [], headersSeen: Record<string, unknown>[] = [];
      let status = 200;
      const makeSender = () => liveActivitySender({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem, now: () => 1700000000000, http2Connect: () => ({ request(headers: Record<string, unknown>) {
        headersSeen.push(headers);
        const on: Record<string, (value?: unknown) => void> = {};
        return { on(event: string, listener: (value?: never) => void) { on[event] = listener as never; return this; }, end(body: string) {
          bodies.push(JSON.parse(body)); queueMicrotask(() => { on.response!({ ':status': status }); on.end!(); });
        } } as never;
      } }) });
      const phone = { token: 'a'.repeat(64), sandbox: false };
      const state = { kind: 'mission' as const, completedSteps: 0, totalSteps: 3, startedAt: 1699999900, title: 'private work' };
      assert.equal(await makeSender()(phone, state, 'update'), 'taken');
      // A newly created sender represents a restarted process; it can end the same activity.
      assert.equal(await makeSender()(phone, state, 'end'), 'taken');
      status = 410;
      assert.equal(await makeSender()(phone, state, 'end'), 'gone');
      assert.deepEqual(bodies, [
        { aps: { timestamp: 1700000000, event: 'update', 'content-state': { kind: 'mission', completedSteps: 0, totalSteps: 3, startedAt: 1699999900 } } },
        { aps: { timestamp: 1700000000, event: 'end', 'content-state': { kind: 'mission', completedSteps: 0, totalSteps: 3, startedAt: 1699999900 } } },
        { aps: { timestamp: 1700000000, event: 'end', 'content-state': { kind: 'mission', completedSteps: 0, totalSteps: 3, startedAt: 1699999900 } } },
      ]);
      assert.deepEqual(headersSeen.map(h => [h['apns-push-type'], h['apns-topic']]), [
        ['liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
        ['liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
        ['liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
      ]);
      ctx.recorder.event('activity-push', { sent: bodies.length, dead: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
