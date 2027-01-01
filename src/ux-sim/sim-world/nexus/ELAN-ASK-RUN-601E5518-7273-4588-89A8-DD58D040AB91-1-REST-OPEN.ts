// The synthetic event entry for the remaining Live Activity proof.
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { liveActivitySender } from '../../../notices/apple-sender.js';
import { createApnsTransport } from '../../../notification-apns.js';
import { createMissionTurnEmitter } from '../../../acp/mission-turn-emit.js';
import { parseElanousFeedbackEnvelope } from '../../../acp/elanous-extensions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as senderScenes } from './strip-push-privacy.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-601E5518-7273-4588-89A8-DD58D040AB91-1-REST-OPEN',
  title: 'Mission turn events and Live Activity restart recovery',
  async run(ctx) {
    const events: unknown[] = [];
    const emitter = createMissionTurnEmitter({
      sessionId: 'session-one', userText: 'Synthetic mission', missionIdOverride: 'mission-one',
      now: () => 1700000000000,
      async broadcast(session, update) {
        const envelope = parseElanousFeedbackEnvelope(update.content.text);
        events.push({ session, kind: envelope?.payload.kind, phase: envelope?.payload.phase, payload: envelope?.payload.payload });
      },
    });
    await emitter.start();
    await emitter.end('done');
    assert.deepEqual(events, [
      { session: 'session-one', kind: 'mission.update', phase: 'start', payload: { missionId: 'mission-one', title: 'Synthetic mission', status: 'running', emoji: '💬', op: 'start' } },
      { session: 'session-one', kind: 'mission.update', phase: 'end', payload: { missionId: 'mission-one', title: 'Synthetic mission', status: 'done', progress: 1, emoji: '💬', op: 'end' } },
    ]);
    ctx.recorder.event('mission-turn-events', { phases: ['start', 'end'] });
    const sender = await senderScenes[0]!.run(ctx);
    if (!sender.ok) return sender;
    // #64492: also exercise the shipped Live Activity sender and APNs transport.
    try {
      const keyPem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      const requests: { host: string; headers: Record<string, unknown>; body: unknown }[] = [];
      let status = 200;
      const makeSender = () => liveActivitySender({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem, now: () => 1700000000000, http2Connect: host => ({ request(headers: Record<string, unknown>) {
        const on: Record<string, (value?: unknown) => void> = {};
        return { on(event: string, listener: (value?: never) => void) { on[event] = listener as never; return this; }, end(body: string) {
          requests.push({ host, headers, body: JSON.parse(body) });
          queueMicrotask(() => { on.response!({ ':status': status }); on.end!(); });
        } } as never;
      } }) });
      const phone = { token: 'a'.repeat(64), sandbox: false };
      const state = { kind: 'mission' as const, completedSteps: 0, totalSteps: 3, startedAt: 1699999900, title: 'private work' };
      assert.equal(await makeSender()(phone, state, 'update'), 'taken');
      // A new sender exercises process-local reconstruction, not lifecycle recovery.
      assert.equal(await makeSender()({ ...phone, sandbox: true }, { ...state, completedSteps: 3 }, 'end'), 'taken');
      status = 410;
      assert.equal(await makeSender()(phone, state, 'end'), 'gone');
      status = 503;
      assert.equal(await makeSender()(phone, state, 'update'), 'failed');
      assert.equal(await makeSender()(phone, { ...state, completedSteps: 4 }, 'update'), 'failed');
      assert.deepEqual(requests.map(r => r.body), [
        { aps: { timestamp: 1700000000, event: 'update', 'content-state': { kind: 'mission', completedSteps: 0, totalSteps: 3, startedAt: 1699999900 } } },
        { aps: { timestamp: 1700000000, event: 'end', 'content-state': { kind: 'mission', completedSteps: 3, totalSteps: 3, startedAt: 1699999900 } } },
        { aps: { timestamp: 1700000000, event: 'end', 'content-state': { kind: 'mission', completedSteps: 0, totalSteps: 3, startedAt: 1699999900 } } },
        { aps: { timestamp: 1700000000, event: 'update', 'content-state': { kind: 'mission', completedSteps: 0, totalSteps: 3, startedAt: 1699999900 } } },
      ]);
      const pinnedHeaders: Record<string, unknown>[] = [];
      const alertTransport = createApnsTransport({ keyId: 'ABCDEFGHIJ', teamId: 'KLMNOPQRST', keyPem,
        bundleId: 'com.example.pinned', now: () => 1700000000000, http2Connect: () => ({ request(headers) {
          pinnedHeaders.push(headers);
          const listeners: Record<string, (value?: unknown) => void> = {};
          return { on(event: string, listener: (value?: never) => void) { listeners[event] = listener as never; return this; },
            end() { queueMicrotask(() => { listeners.response!({ ':status': 200 }); listeners.end!(); }); } } as never;
        } }) });
      assert.deepEqual(await alertTransport.send('abcd', { aps: { alert: { title: 'notice' } } }), { ok: true });
      assert.deepEqual(pinnedHeaders.map(h => [h['apns-push-type'], h['apns-topic']]), [['alert', 'com.example.pinned']]);
      ctx.recorder.event('activity-push-transport', { requests: requests.length, dead: 'gone', unavailable: 'failed', alertTopicPreserved: true });
      assert.deepEqual(requests.map(r => [r.host, r.headers['apns-push-type'], r.headers['apns-topic']]), [
        ['api.push.apple.com', 'liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
        ['api.sandbox.push.apple.com', 'liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
        ['api.push.apple.com', 'liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
        ['api.push.apple.com', 'liveactivity', 'com.elanvitalai.elanous.ios.push-type.liveactivity'],
      ], 'Live Activity APNs topic must have exactly one suffix');
      // The iOS ActivityKit controller keeps its active mapping in memory; no restart recovery is exercised here.
      return simWorldFailure('lifecycle restart recovery is not proved', 'lifecycle restart recovery is not proved');
    } catch (error) {
      const message = String(error);
      if (message.includes('Live Activity APNs topic must have exactly one suffix')) return simWorldFailure(message, 'Live Activity APNs topic must have exactly one suffix');
      return simWorldFailure(message);
    }
  },
}];
