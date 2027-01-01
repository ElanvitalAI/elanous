// Live talk enters the real screen gate and daemon service; only the live line and desktop helper are fake.
import assert from 'node:assert/strict';
import { screenEntryFor } from '../../../../apps/pwa/src/lib/look-to-skydive.js';
import { handLiveScreen } from '../../../../apps/pwa/src/lib/live-eyes/to-skydive.js';
import { takeFromLook } from '../../../../apps/pwa/src/lib/look-to-skydive.js';
import { startTalk, type Parts } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import { createChatScreenEntry, type ScreenStartPrompt } from '../../../../apps/pwa/src/lib/chat-screen-entry.js';
import { createScreenEntryService } from '../../../rtcu/screen-entry.js';
import type { SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean, name: string) => { const end = Date.now() + 10000; while (!check()) { assert.ok(Date.now() < end, `expected ${name}; observed timeout`); await wait(10); } }; // not-policy: scene patience


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-TO-SKYDIVE',
  title: 'The screen capability does not mistake Darwin for Windows',
  async run(ctx) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    try {
      const request = '메모장에 "회의는 세 시"를 적어 저장해 줘';
      for (const platform of ['Darwin', 'MacIntel', 'Linux x86_64', '']) {
        Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform } });
        assert.equal(screenEntryFor(request, 'notepad'), null, `expected no screen offer on ${platform || 'empty platform'}`);
      }
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { platform: 'Win32' } });
      assert.equal(screenEntryFor(request, 'notepad'), ':screen Notepad: type "회의는 세 시" and save', 'expected the supported Windows request to reach the existing screen door');
      assert.equal(screenEntryFor('delete everything', 'notepad'), null, 'expected an unsupported job to be refused');
      Object.defineProperty(globalThis, 'window', { configurable: true, value: new EventTarget() });
      const heard = '메모장에 회의는 세 시라고 적고 저장해 줘';
      const calls: string[] = [], inputs: string[] = [];
      let prompt: ScreenStartPrompt | null = null, approve: ((yes: boolean) => void) | null = null;
      const helper = { windowsInput: async (op: string, fields: Record<string, unknown>) => {
        if (!fields.peek) inputs.push(op);
        return fields.peek ? { hwnd: '1', pid: 7, startedAt: '2026-12-22T00:00:00Z', title: 'note.txt' } : { error: 'enough' };
      }, dispose: async () => {} };
      const service = createScreenEntryService({ platform: () => 'win32', stateRoot: () => ctx.universeRoot, stopHand: () => {}, scopeFor: async () => ({}) as never, spawnHelper: () => helper as never });
      const at = { sessionId: 'scene', isLocalDesktop: true, isOperator: true };
      const gate = createChatScreenEntry({ sessionId: 'scene', isDesktop: true, consent: { granted: () => true, grant() {} }, providers: { screen: 'test', voice: 'test' },
        acp: { send: async (method, params) => { assert.equal(method, 'elanous/screen'); calls.push(String(params.action));
          return params.action === 'prepare' ? service.prepare(at, params as never) : params.action === 'run' ? service.run(at, params as never) : service.stop(at); } },
        askStart: (next) => { prompt = next; return new Promise<boolean>((resolve) => { approve = resolve; }); }, confirm: async () => true, onCard() {}, onMessage() {} });
      let submission: Promise<unknown> | null = null;
      const unsubscribe = takeFromLook((line, request) => { submission = gate.submit({ text: line, request, via: 'text' }); });
      let receive: ((message: { data: string }) => void) | null = null, agentCalls = 0;
      const track = { kind: 'audio', stop() {} }, sender = { track: null, replaceTrack: async () => {} };
      const parts: Parts = {
        microphone: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) as never,
        connection: () => ({ iceGatheringState: 'complete', localDescription: { sdp: 'fake' }, addTrack() {}, addTransceiver: () => ({ sender }), getSenders: () => [sender],
          createDataChannel: () => ({ readyState: 'open', send() {}, set onmessage(fn: typeof receive) { receive = fn; } }), createOffer: async () => ({}), setLocalDescription: async () => {}, setRemoteDescription: async () => {}, close() {} }) as never,
        loudness: () => ({ level: () => 0, close() {} }), sound: () => ({ quiet() {}, close() {} }),
        frames: () => ({ track: null, last: () => null, pause() {}, stop() {} }) as never, now: Date.now,
      };
      const talk = startTalk({ client: { fetchJson: async (_path: string, init?: RequestInit) => {
        const action = JSON.parse(String(init?.body ?? '{}')).do;
        return (action === 'start' ? { ok: true, id: 'fake', sdp: 'fake', usd: 0, today: 0, limit: 1, seconds: 0 } : { on: true }) as never;
      } }, korean: true, about: { can: true, today: 0, limit: 1, perMinute: 0, frameEveryMs: 1000 }, source: async () => ({ why: 'failed' }),
        doors: { toHand: handLiveScreen, askAgent: async () => { agentCalls += 1; return null; } }, changed() {} }, parts);
      try {
        await until(() => receive !== null, 'the fake live line to open');
        const event = (value: object) => receive!({ data: JSON.stringify(value) });
        event({ type: 'session.started' });
        event({ type: 'session.input_transcript.delta', delta: heard });
        event({ type: 'session.delegation.created', delegation: { id: 'job' } });
        await until(() => prompt !== null, 'Skydive start card');
        assert.equal((prompt as ScreenStartPrompt | null)?.request, heard, 'expected the exact spoken request on the start card');
        assert.equal((prompt as ScreenStartPrompt | null)?.text, '회의는 세 시', 'expected the text prepared for the hand');
        assert.deepEqual(calls, ['prepare'], 'expected prepare only before card approval');
        assert.deepEqual(inputs, [], 'expected no input before card approval');
        event({ type: 'session.output_transcript.delta', delta: 'Press the card.' });
        await wait(700); // wait-reason: a new utterance starts after the previous answer
        event({ type: 'session.input_transcript.delta', delta: '응 해' });
        event({ type: 'session.delegation.created', delegation: { id: 'yes' } });
        await wait(3000); // wait-reason: spoken approval must not outwait the normal job delay
        assert.deepEqual(calls, ['prepare'], 'expected spoken yes not to run the hand');
        assert.deepEqual(inputs, [], 'expected spoken yes not to type');
        assert.equal(agentCalls, 0, 'expected spoken yes not to start an agent job');
        assert.equal(talk.view().job?.state, 'at-hand', 'expected the screen job still waiting on the card');
        assert.ok(approve, 'expected a card approval callback');
        (approve as (yes: boolean) => void)(true);
        await submission;
        assert.deepEqual(calls, ['prepare', 'run'], 'expected the actual card approval to run the prepared job once');
        assert.ok(inputs.length > 0, 'expected the approved hand to receive input');
      } finally { talk.end(); unsubscribe(); gate.leave(); }
      ctx.recorder.event('desktop.live-eyes-screen-platform', { seed: ctx.seed });
      return { ok: true };
    } finally {
      if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else Reflect.deleteProperty(globalThis, 'window');
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  },
}];
