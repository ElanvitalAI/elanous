// Partial evidence only: a pending turn cannot reuse a preceding answer. This does not exercise model generation or rendered cards.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerAfter } from '../../../../apps/pwa/src/lib/look-at-this.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-MY-LANGUAGE-REST-REMAINING',
  title: 'A pending question does not show an earlier answer',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const path = join(ctx.universeRoot, 'saved-chat.json');
    writeFileSync(path, JSON.stringify([
      { role: 'user', content: '안녕하세요?' },
      { role: 'assistant', content: '안녕하세요.' },
      { role: 'user', content: 'Hello?' },
    ]));
    const messages = JSON.parse(readFileSync(path, 'utf8')) as { role: string; content: string }[];
    assert.equal(answerAfter(messages, 0), '', 'a pending English turn must not use the earlier Korean answer');
    assert.equal(answerAfter(messages, messages.length), '', 'no new messages means no answer');
    ctx.recorder.event('desktop.pending-answer', { pending: true });
    return { ok: true };
  },
}];
