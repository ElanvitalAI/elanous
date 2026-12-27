import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readerAnswer, readerRules } from '../../../kit/grid/ask-reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-READER-NEW-CONVERSATION',
  title: 'A new conversation may read work from the same company',
  async run(ctx) {
    try {
      const rules = readerRules();
      assert.equal(rules?.makers[0], 'codex');
      assert.equal(rules?.limits.codex, 85);
      const envelope = 'a'.repeat(64), head = 'b'.repeat(40), open = [{ id: 'C1', by: 'not measured' }];
      const dir = join(ctx.universeRoot, 'reader'); mkdirSync(join(dir, 'ask'), { recursive: true });
      const file = join(dir, 'ask', `${envelope}-${head}.answer.json`);
      const answer = (sessionId: string | undefined, provider = 'codex', model = 'codex-model', says = 'yes') => {
        writeFileSync(file, JSON.stringify({ envelope, head, end: { state: 'done', summary: '', sessionId, answeredBy: [{ provider, model }], reply: `GRID_READ ${envelope}\nC1 ${says} src/product.ts:10 shows it\nGRID_END` } }));
        return readerAnswer(dir, envelope, head, open, ['codex'], b => b.provider, false, ['maker-session']);
      };
      assert.deepEqual(answer('reader-session'), { verdict: 'agreed', why: 'C1: src/product.ts:10 shows it', reader: ['codex'], models: ['codex-model'], sameCompany: true });
      assert.equal(answer('maker-session')?.verdict, 'unread');
      assert.equal(answer('reader-session', 'codex', 'codex-model', 'no')?.verdict, 'objected');
      assert.equal(answer('reader-session', 'zai', 'glm-5')?.verdict, 'unread');
      assert.equal(answer(undefined)?.verdict, 'unread');
      writeFileSync(file, JSON.stringify({ envelope, head, end: { state: 'done', summary: '', sessionId: 'reader-session', answeredBy: [{ provider: 'claude', model: 'actual-model' }], reply: `GRID_READ ${envelope}\nC1 yes src/product.ts:10\nGRID_END` } }));
      assert.deepEqual(readerAnswer(dir, envelope, head, open, ['codex'], b => b.provider, false, [] )?.verdict, 'unread');
      assert.equal(readerAnswer(dir, envelope, head, open, ['codex'], b => b.provider, false, ['maker-session'])?.sameCompany, false);
      ctx.recorder.event('grid-reader-new-conversation', { agreed: true, sameConversation: 'unread', no: 'objected', glm: 'unread', unknown: 'unread' });
      return { ok: true as const };
    } catch (error) { return simWorldFailure('new conversation reading failed', String(error)); }
  },
}];
