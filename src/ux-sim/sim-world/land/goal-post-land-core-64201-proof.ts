import assert from 'node:assert/strict';
import { startTalk, type Parts } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64201-PROOF', title: 'Ending a talk stops active hand work',
  async run(ctx) {
    let active = true;
    const requests: Record<string, unknown>[] = [];
    const track = { enabled: true, stop() {} };
    const parts: Parts = {
      microphone: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }) as never,
      connection: () => ({
        iceGatheringState: 'complete', localDescription: { sdp: 'offer' },
        addTrack() {}, addTransceiver: () => ({ sender: { replaceTrack: async () => {} } }),
        createDataChannel: () => ({ readyState: 'open', send() {} }),
        createOffer: async () => ({}), setLocalDescription: async () => {}, setRemoteDescription: async () => {}, close() {},
      }) as never,
      loudness: () => ({ level: () => 0, close() {} }), sound: () => ({ quiet() {}, close() {} }),
      frames: () => ({ track: null, last: () => null, pause() {}, stop() {} }) as never,
      now: () => 0,
    };
    const talk = startTalk({
      client: { fetchJson: async <T>(_path: string, init?: RequestInit): Promise<T> => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        requests.push(body);
        if (body.do === 'hand') { active = false; return { stopped: true } as T; }
        if (body.do === 'start') return { ok: true, id: 'session-1', sdp: 'answer', usd: 0, today: 0, limit: 1, seconds: 0 } as T;
        return {} as T;
      } },
      korean: false, about: { can: true, today: 0, limit: 1, perMinute: 0, frameEveryMs: 1000 },
      source: async () => ({ why: 'failed' }), doors: { toHand: () => false, askAgent: async () => null }, changed() {},
    }, parts);
    // Flush the fake devices' already-resolved promises before ending the opened session.
    for (let i = 0; i < 30 && !talk.view().money; i++) await Promise.resolve(); // source: 내부 문서 `SIMKIT`
    assert.ok(talk.view().money, 'session opened');
    assert.equal(active, true, 'synthetic hand operation is active');
    talk.end();
    talk.end();
    assert.deepEqual(requests.filter((row) => row.do === 'hand'), [{ do: 'hand', id: 'session-1' }], 'one hand stop request');
    assert.equal(active, false, 'hand operation stopped');
    assert.deepEqual(requests.filter((row) => row.do === 'stop'), [{ do: 'stop', id: 'session-1' }], 'session still stops once');
    assert.equal(talk.view().phase, 'ended');

    const refusedRequests: Record<string, unknown>[] = [];
    const refused = startTalk({
      client: { fetchJson: async <T>(_path: string, init?: RequestInit): Promise<T> => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        refusedRequests.push(body);
        return { ok: false, why: 'busy' } as T;
      } },
      korean: false, about: { can: true, today: 0, limit: 1, perMinute: 0, frameEveryMs: 1000 },
      source: async () => ({ why: 'failed' }), doors: { toHand: () => false, askAgent: async () => null }, changed() {},
    }, parts);
    // Flush the fake devices and rejected start before checking its teardown.
    for (let i = 0; i < 30 && refused.view().phase !== 'ended'; i++) await Promise.resolve(); // source: 내부 문서 `SIMKIT`
    assert.equal(refused.view().phase, 'ended');
    assert.equal(refused.view().why, 'busy');
    refused.end();
    assert.deepEqual(refusedRequests.map((row) => row.do), ['start'], 'a rejected start cannot stop another session hand');
    ctx.recorder.event('hand-stopped-on-end', { stopped: !active });
    return { ok: true };
  },
}];
