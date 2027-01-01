// Loud-room evidence through the actual card, controller and daemon, with a fake microphone and service.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { act, createElement, simCreateRoot } from '../../../../apps/pwa/src/lib/live-eyes/sim-react';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider';
import { LiveTalk } from '../../../../apps/pwa/src/components/look/LiveTalk';
import { world } from './LIVE-EYES-TALK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-LOUD-ROOM',
  title: 'Hold to talk and other-person conversation',
  async run(ctx) {
    const keys = ['window', 'document', 'navigator', 'localStorage', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const kept = Object.fromEntries(keys.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const dom = new JSDOM('<!doctype html><body><div id="r"></div></body>', { url: 'http://localhost/app/chat/', pretendToBeVisual: true });
    for (const key of keys) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : key === 'window' ? dom.window : key === 'getComputedStyle' ? dom.window.getComputedStyle.bind(dom.window) : (dom.window as unknown as Record<string, unknown>)[key] });
    const root = await simCreateRoot(dom.window.document.getElementById('r')!);
    const room = world(join(ctx.universeRoot, 'loud-room'));
    const daemon = { client: room.client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'made-up-chat', setSessionId() {} };
    const element = (name: string): HTMLElement => { const found = dom.window.document.querySelector<HTMLElement>(`[data-el="${name}"]`); assert.ok(found, `expected ${name} on the card; observed no matching element`); return found; };
    const key = (type: 'keydown' | 'keyup'): void => { element('live.hold').dispatchEvent(new dom.window.KeyboardEvent(type, { key: ' ', bubbles: true })); };
    try {
      await act(async () => { root.render(createElement(DaemonContext.Provider, { value: daemon as never }, createElement(LiveTalk, { chat: null, onPage: true, close() {}, begin: room.begin }))); });
      const deadline = Date.now() + 8000; // not-policy: bounded wait for the fake service
      while (!room.posted.length && Date.now() < deadline) await act(async () => { await Bun.sleep(10); }); // wait-reason: wait for the fake session to open
      assert.equal(room.posted.length, 1, `expected one fake session; observed ${room.posted.length}`);
      await act(async () => { room.service({ type: 'session.started' }); });
      await act(async () => { element('live.hold-mode').click(); });
      assert.equal(room.microphoneEnabled(), false, `expected microphone disabled with key up; observed ${room.microphoneEnabled()}`);
      // Only the synthetic microphone can feed audio to the synthetic service.
      const sent: string[] = [];
      const sound = (part: string): void => { if (room.microphoneEnabled()) sent.push(part); };
      sound('meeting before');
      await act(async () => { key('keydown'); });
      assert.equal(room.microphoneEnabled(), true, `expected microphone enabled while key is down; observed ${room.microphoneEnabled()}`);
      sound('held sentence');
      await act(async () => {
        room.service({ type: 'session.input_transcript.delta', delta: '한 문' });
        room.advanceVoice(500); // not-policy: a held sentence exceeds the minimum press
        key('keyup');
      });
      assert.equal(room.microphoneEnabled(), false, `expected microphone disabled immediately after key release; observed ${room.microphoneEnabled()}`);
      sound('meeting after');
      assert.deepEqual(sent, ['held sentence'], `expected only held audio to leave; observed ${JSON.stringify(sent)}`);
      // The last half second is already sent audio, whose transcript arrives late; never keep the mic open after release.
      await act(async () => {
        room.advanceVoice(500); // not-policy: transcript arrives half a second after release
        room.service({ type: 'session.input_transcript.delta', delta: '장' });
      });
      const heard = dom.window.document.body.textContent ?? '';
      assert.ok(heard.includes('한 문장'), `expected the complete held sentence including late transcript; observed ${JSON.stringify(heard)}`);
      await act(async () => { key('keydown'); dom.window.dispatchEvent(new dom.window.Event('blur')); });
      assert.equal(room.microphoneEnabled(), false, `expected microphone disabled when window loses focus; observed ${room.microphoneEnabled()}`);
      await act(async () => { room.service({ type: 'session.output_transcript.delta', delta: '네.' }); });
      await act(async () => { element('live.open-mic').click(); });
      assert.equal(room.microphoneEnabled(), true, `expected microphone enabled in open mode; observed ${room.microphoneEnabled()}`);
      await act(async () => {
        room.service({ type: 'session.input_transcript.delta', delta: '민수 씨, 이 표 지워 줘' });
        room.service({ type: 'session.delegation.created', delegation: { id: 'room', target: 'client' } });
        await Bun.sleep(3000); // wait-reason: exceed the delegation settle and automatic-start intervals
      });
      assert.equal(dom.window.document.querySelector('[data-el="live.job"]'), null, `expected no job for the other person; observed ${dom.window.document.querySelector('[data-el="live.job"]')?.textContent ?? "none"}`);
      assert.equal(room.asked.length, 0, `expected zero agent jobs; observed ${room.asked.length}`);
      assert.equal(room.hand.length, 0, `expected zero screen jobs; observed ${room.hand.length}`);
      await act(async () => {
        room.service({ type: 'session.output_transcript.delta', delta: '네.' });
        room.service({ type: 'session.input_transcript.delta', delta: '민수 씨, "회의록" 지워 줘' });
        room.service({ type: 'session.delegation.created', delegation: { id: 'quoted-room', target: 'client' } });
        await Bun.sleep(800); // wait-reason: exceed the delegation settle interval
      });
      assert.equal(dom.window.document.querySelector('[data-el="live.job"]'), null, `expected no job for quoted words addressed to another person; observed ${dom.window.document.querySelector('[data-el="live.job"]')?.textContent ?? "none"}`);
      assert.equal(room.asked.length, 0, `expected zero agent jobs after quoted conversation; observed ${room.asked.length}`);
      assert.equal(room.hand.length, 0, `expected zero screen jobs after quoted conversation; observed ${room.hand.length}`);
      await act(async () => {
        room.service({ type: 'session.output_transcript.delta', delta: '네.' });
        room.service({ type: 'session.input_transcript.delta', delta: 'John, show me the report' });
        room.service({ type: 'session.delegation.created', delegation: { id: 'unknown-room', target: 'client' } });
      });
      await act(async () => { await Bun.sleep(3000); }); // wait-reason: allow the delegation and automatic-start intervals to pass
      const hasJob = dom.window.document.querySelector('[data-el="live.job"]') !== null;
      ctx.recorder.event('desktop.loud-room', { seed: ctx.seed, agentJobs: room.asked.length, screenJobs: room.hand.length, hasJob });
      if (room.asked.length !== 0 || room.hand.length !== 0 || hasJob) {
        return simWorldFailure(`expected zero jobs for another person; observed ${room.asked.length} agent jobs, ${room.hand.length} screen jobs, visible job ${hasJob}`, 'other-person conversation started work');
      }
      return { ok: true };
    } finally {
      await act(async () => root.unmount()); dom.window.close();
      for (const key of keys) { const old = kept[key]; if (old) Object.defineProperty(globalThis, key, old); else delete (globalThis as Record<string, unknown>)[key]; }
    }
  },
}];
