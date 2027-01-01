// The real live-talk client and daemon use a fake microphone, service, desktop picture and reader.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

async function until(what: string, ready: () => boolean): Promise<void> {
  const end = Date.now() + 8000; // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts
  while (!ready()) {
    assert.ok(Date.now() < end, `expected ${what}`);
    await new Promise(resolve => setTimeout(resolve, 10)); // Wait for the real live-talk job timer and fake device events.
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SMALL-PRINT-IS-READ-IN-LIVE-EYES',
  title: 'Live talk reads small print from one covered sharp picture',
  async run(ctx) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const browser = new EventTarget() as EventTarget & { open: (url: string) => null };
    let captures = 0;
    browser.open = (url) => {
      captures += 1;
      const id = url.split('/').at(-1)!;
      queueMicrotask(() => browser.dispatchEvent(new CustomEvent('elanous:look-picture', { detail: {
        id, over: [{ x: 0, y: 0, width: 10, height: 10 }],
        file: { mime: 'image/png', base64: Buffer.from('covered made-up bill').toString('base64') },
        view: { id: '42', title: 'Bill' },
      } })));
      return null;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
    try {
      for (const readable of [true, false]) {
        const root = join(ctx.universeRoot, `small-print-${ctx.seed}-${readable}`);
        mkdirSync(root, { recursive: true });
        let calls = 0;
        const a = world(root, { askAgent: async (_question, picture) => {
          calls += 1;
          assert.equal(await picture?.text(), 'covered made-up bill', 'the reader receives the covered sharp picture, not the stream frame');
          return readable ? '{"readable":true,"words":"Total: $12.34"}' : '{"readable":false,"words":"guessed $99"}';
        } });
        const talk = await a.press();
        await until('the session to open', () => talk.view().money !== null);
        a.service({ type: 'session.started' });
        a.show('42', 'Bill', 'low resolution stream');
        const before = captures;
        a.service({ type: 'session.input_transcript.delta', delta: 'Please read the small print and exact amount on this bill' });
        a.service({ type: 'session.delegation.created', delegation: { id: 'bill', target: 'client' } });
        await until('the answer to reach the live service', () => a.fromPage.some(e => e.type === 'session.commentary.append' && e.delegation_id === 'bill'));
        const answer = a.fromPage.find(e => e.type === 'session.commentary.append' && e.delegation_id === 'bill');
        assert.equal(captures - before, 1, 'one sharp picture is taken');
        assert.equal(calls, 1, 'the exact reader is invoked once');
        if (readable) assert.match(String(answer?.content), /Total: \$12\.34/);
        else {
          assert.match(String(answer?.content), /cannot|can't|could not/i, 'unreadable text is clearly reported');
          assert.doesNotMatch(String(answer?.content), /\$99/, 'an unreadable answer is never guessed');
        }
        if (readable) {
          assert.equal(talk.view().result, 'Total: $12.34');
          a.service({ type: 'session.output_transcript.delta', delta: 'Perhaps $99' });
          assert.equal(talk.view().facts?.length ?? 0, 0);
          talk.confirmResult?.();
          assert.match(JSON.stringify(talk.view().facts), /Total: \$12\.34/);
          assert.doesNotMatch(JSON.stringify(talk.view().facts), /\$99/);
        }
        talk.end();
      }
      ctx.recorder.event('nexus.small-print', { seed: ctx.seed });
      return { ok: true };
    } finally {
      if (original) Object.defineProperty(globalThis, 'window', original);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  },
}];
