// Partial evidence: the shipped live-job door sends text, never the live frame, to chat.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';
import { sendLiveJob } from '../../../../apps/pwa/src/lib/live-eyes/words-kept.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-INTO-THE-CHAT', title: 'Live jobs never send captured frames into chat attachments',
  async run(ctx) {
    const root = join(ctx.universeRoot, `live-chat-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const w = world(root, { autoDisplay: false, realDoors: true });
    const prompts: unknown[] = [];
    const previousWindow = globalThis.window;
    Object.assign(globalThis, { window: new EventTarget() });
    const acp = { ready: Promise.resolve('chat-one'), state: 'OPEN', close() {}, on: () => () => {}, onAny: () => () => {}, onRequest: () => () => {}, onState: () => () => {},
      send: async (method: string, params: unknown) => { if (method === 'session/prompt') prompts.push(params); return { stopReason: 'end_turn' }; } };
    const on = { client: { fetchJson: async () => ({}), connectAcp: () => acp }, config: { baseUrl: 'http://localhost', token: '', provider: '' } };
    let failed = false, receivedPicture = false;
    const talk = w.begin({ client: w.client as never, korean: false, about: await w.client.fetchJson('', { method: 'GET' }), source: async () => ({ why: 'failed' }), changed() {}, doors: {
      toHand: () => false,
      askAgent: async (sentence: string, picture: File | null) => {
        receivedPicture = picture !== null;
        await sendLiveJob(on as never, { kind: 'chat', id: 'chat-one', title: '', at: '' }, sentence, picture, () => { failed = true; });
        return null;
      },
    } } as never);
    const until = async (description: string, predicate: () => boolean) => {
      const end = Date.now() + 8000; // not-policy: test patience
      while (!predicate()) { assert.ok(Date.now() < end, `expected ${description}; observed timeout`); await Bun.sleep(10); }
    };
    try {
      await until('session money', () => talk.view().money !== null);
      w.service({ type: 'session.started' });
      w.service({ type: 'session.input_transcript.delta', delta: 'Please describe this' });
      w.service({ type: 'session.delegation.created', delegation: { id: 'one', target: 'client' } });
      await until('job offered', () => talk.view().job?.state === 'heard');
      talk.startJob();
      await until('agent prompt', () => prompts.length === 1 || failed);
      assert.equal(receivedPicture, true, 'expected a captured frame at the job door');
      assert.equal(failed, false, 'expected job submission without failure');
      const prompt = prompts[0] as { prompt: unknown };
      assert.deepEqual(prompt.prompt, [{ type: 'text', text: 'Please describe this' }], `expected text-only prompt; observed ${JSON.stringify(prompt.prompt)}`);
      ctx.recorder.event('desktop.live-eyes-no-picture-attachment', { seed: ctx.seed });
      return { ok: true };
    } finally { talk.end(); Object.assign(globalThis, { window: previousWindow }); }
  },
}];
