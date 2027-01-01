// The live service and its pictures are simulated; the page and daemon use the shipped entry.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const until = async (label: string, check: () => boolean) => {
  const deadline = Date.now() + 8000; // not-policy: simulation timeout
  while (!check()) { assert.ok(Date.now() < deadline, `expected ${label}`); await wait(10); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-VIEW-CHANGED',
  title: 'Live talk follows the current view and says when it cannot see',
  async run(ctx) {
    const root = join(ctx.universeRoot, `view-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const a = world(root);
    const talk = await a.press();
    try {
      await until('session opened', () => talk.view().money !== null);
      a.service({ type: 'session.started' });
      a.show('1', 'Old shoes', 'PRICE=129000');
      for (const [id, title] of [['2', 'A'], ['3', 'B'], ['4', 'C'], ['5', 'D'], ['6', 'Blue shoes']]) a.show(id!, title!, 'PRICE=37000');
      const notices = () => a.fromPage.filter((event) => event.type === 'session.instructions.append' && String(event.content).startsWith('The view changed'));
      // The made-up service reads the current fake picture, never the old one.
      const askPrice = async () => {
        a.service({ type: 'session.input_transcript.delta', delta: '이건 얼마야' });
        const picture = a.picture();
        const instructions = a.fromPage.filter((event) => event.type === 'session.instructions.append').map((event) => String(event.content));
        const answer = picture ? (await picture.text()).match(/PRICE=(\d+)/)?.[1] ?? 'unknown' : instructions.at(-1)?.includes('You see nothing') ? 'I cannot see the current view.' : 'unknown';
        a.service({ type: 'session.output_transcript.delta', delta: answer });
      };
      await askPrice();
      assert.equal(talk.view().heard, '이건 얼마야', 'the Korean question should reach the live session');
      assert.equal(talk.view().said, '37000', 'the answer should use the new picture, not the old price');
      await until('one coalesced view instruction', () => notices().length > 0);
      assert.deepEqual(notices().map((event) => event.content), ['The view changed to Blue shoes. Use only the newest picture, not earlier pictures.'], 'five changes should produce exactly one note for the latest view');
      talk.pauseSeeing(true);
      assert.match(String(a.fromPage.at(-1)?.content), /You see nothing at the moment.*Do not answer from earlier pictures/, 'pause must notify the service not to use old pictures');
      await askPrice();
      assert.match(talk.view().said, /cannot see/, 'no current view must be said aloud instead of an old answer');
      talk.pauseSeeing(false);
      assert.match(String(a.fromPage.at(-1)?.content), /You see the window again.*newest picture/, 'resume must notify the service');
      a.noView();
      assert.match(String(a.fromPage.at(-1)?.content), /You see nothing at the moment/, 'a failed capture must tell the service there is no view');
      a.show('7', 'alice@example.com', 'PRICE=42000');
      await until('a notice without the unsafe title', () => notices().length === 2);
      assert.equal(notices()[1]?.content, 'The view changed. Use only the newest picture, not earlier pictures.', 'email titles must be omitted');
      a.show('8', 'api key secret', 'PRICE=43000');
      await until('a notice without the key', () => notices().length === 3);
      assert.equal(notices()[2]?.content, 'The view changed. Use only the newest picture, not earlier pictures.', 'key titles must be omitted');
      assert.ok(!JSON.stringify(a.fromPage).includes('alice@example.com') && !JSON.stringify(a.fromPage).includes('api key secret'), 'sensitive titles must not reach the live service');
      ctx.recorder.event('desktop.live-eyes-view-changed', { seed: ctx.seed });
      return { ok: true };
    } finally { talk.end(); }
  },
}];
