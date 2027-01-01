// LIVE-EYES-STOP-IS-OURS — the shipped page and daemon entry, with a made-up service and microphone.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';
import { stopHandNow } from '../../../nexus/api/live-eyes.js';
import { watchHandStop } from '../../../rtcu/hand-stop.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: allow the page's microphone polling and session setup to run
const until = async (what: string, check: () => boolean) => {
  const end = Date.now() + 8000; // not-policy: scene timeout
  while (!check()) { assert.ok(Date.now() < end, `expected ${what}; observed timeout`); await sleep(10); } // not-policy: scene polling interval
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-STOP-IS-OURS', title: 'The page cuts its own sound and asks the hand to stop',
  async run(ctx) {
    for (const method of ['word', 'button'] as const) {
      const root = join(ctx.universeRoot, `stop-${ctx.seed}-${method}`);
      let typing = true;
      const unwatch = watchHandStop(root, 'made-up-notepad', () => { typing = false; }, 10); // not-policy: scene hand polls the real stop file quickly
      const a = world(root, { stopHand: () => stopHandNow(root, async () => ({ stopped: true })) });
      const talk = await a.press();
      await until('session open', () => talk.view().money !== null);
      a.service({ type: 'session.started' });
      a.service({ type: 'session.input_transcript.delta', delta: '버스가 멈춰 있어' });
      assert.equal(a.handStops(), 0, `expected a sentence about a bus to stop nothing; observed ${a.handStops()} hand stops`);
      a.service({ type: 'session.output_transcript.delta', delta: '네' });
      a.service({ type: 'session.input_transcript.delta', delta: '작은 글씨 읽어 줘' });
      a.service({ type: 'session.delegation.created', delegation: { id: 'pending', target: 'client' } });
      await until('waiting job', () => talk.view().job?.state === 'heard');
      a.levels.answer = 0.1;
      const at = Date.now();
      if (method === 'word') { a.service({ type: 'session.output_transcript.delta', delta: '답' }); a.service({ type: 'session.input_transcript.delta', delta: '멈춰' }); }
      else talk.stop();
      assert.equal(a.quiet.at(-1), true, `expected ${method} to cut sound within 200 ms; observed ${String(a.quiet.at(-1))} at ${Date.now() - at} ms`);
      assert.ok(Date.now() - at <= 200, `expected silence within 200 ms; observed ${Date.now() - at} ms`); // not-policy: contract deadline
      assert.equal(talk.view().job, null, `expected waiting job dropped; observed ${JSON.stringify(talk.view().job)}`);
      await until('hand stop request', () => a.handStops() === 1);
      await until('running hand to stop', () => !typing);
      await sleep(3000); // wait-reason: the made-up service responds three seconds after the stop
      a.service({ type: 'session.output_transcript.delta', delta: '늦은 대답' });
      assert.equal(a.quiet.at(-1), true, `expected late answer to remain silent; observed ${String(a.quiet.at(-1))}`);
      assert.equal(a.asked.length, 0, `expected dropped sentence never to start; observed ${a.asked.length} starts`);
      talk.end('scene'); unwatch();
    }
    const b = world(join(ctx.universeRoot, `speech-${ctx.seed}`));
    const talk = await b.press(); await until('session open', () => talk.view().money !== null);
    b.service({ type: 'session.started' }); b.levels.answer = 0.1; b.levels.person = 0.2; // not-policy: made-up microphone levels
    await until('local silence on speech', () => b.quiet.at(-1) === true);
    b.levels.person = 0; b.levels.answer = 0; await sleep(600); // wait-reason: a pause inside the old answer must not unmute it
    b.levels.answer = 0.1; await sleep(100); // wait-reason: old answer resumes after its pause
    assert.equal(b.quiet.at(-1), true, `expected old answer to remain silent; observed ${String(b.quiet.at(-1))}`);
    talk.end('scene');
    const uncertain = world(join(ctx.universeRoot, `unsure-${ctx.seed}`), { stopHand: async () => ({ stopped: false, unsure: true }) });
    const c = await uncertain.press(); await until('session open', () => c.view().money !== null);
    uncertain.service({ type: 'session.started' }); c.stop();
    await until('unconfirmed hand stop', () => c.view().hand === 'unsure');
    assert.equal(c.view().hand, 'unsure', `expected unconfirmed hand stop; observed ${String(c.view().hand)}`);
    c.end('scene');
    return { ok: true };
  },
}];
