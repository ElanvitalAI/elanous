import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { join } from 'node:path';
import { parseWorldPolicy } from '../../../browser-world/policy.js';
import { StepLedger } from '../../../browser-world/receipts.js';
import { runBrowserAction } from '../../../tool-runtime/browser-contract-runtimes.js';
import { pushToolCards } from '../../../../apps/pwa/src/lib/chat-runtime';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-message-types';
import { outputCardFromToolOutput } from '../../../../apps/pwa/src/lib/output-card';
import { parseShotlist } from '../../../kit/atelier-storyboard/shotlist.js';
import { chatSurface } from '../desktop/coevo-chat-card-three-doors.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RUN-RESULT-CARD-THREE-DOORS-PROOF',
  title: 'Completed browser receipts reach one chat card and three persisted draft actions',
  async run({ universeRoot, recorder }) {
    const ledger = new StepLedger(universeRoot, parseWorldPolicy());
    const actorId = 'browser-fixture', runId = 'browser-result';
    const record = (status: 'ok' | 'failed', actor = actorId) => ledger.record({
      run: runId, actorId: actor, surface: 'cli', kind: 'act', action: 'click',
      url: '', title: 'private-page', input: 'private-input', result: 'private-result', status, ms: 0,
    });
    const result = (actor = actorId) => runBrowserAction(
      { act: async () => { throw new Error('Reading a result must not operate a browser'); } },
      { action: 'result' }, { actorId: actor, runId }, undefined, () => universeRoot);
    const chat = await chatSurface(universeRoot);
    try {
      record('ok');
      assert.equal(outputCardFromToolOutput(await result())?.status, 'needs-human');
      // Another actor's completion cannot unlock this actor's unfinished run.
      ledger.completeRun(runId, 'other', '');
      assert.equal(outputCardFromToolOutput(await result())?.status, 'needs-human');
      record('ok');
      ledger.completeRun(runId, actorId, '');
      const answer = await result();
      const card = outputCardFromToolOutput(answer);
      assert.ok(card);
      assert.equal(card.status, 'done');
      assert.equal(card.result, 'Completed 2 browser steps.');
      assert.doesNotMatch(JSON.stringify(card), /private-/);
      const blocks: ChatBlock[] = [];
      pushToolCards(blocks, answer);
      pushToolCards(blocks, answer);
      assert.equal(blocks.filter(block => block.kind === 'output_card').length, 1);
      const shown = await chat.show(card);
      assert.deepEqual(card.buttons.map(button => button.label), ['Save as recipe', 'Open in Weave', 'Make video']);
      // One door fails: the card stays and says why, the other two still work, and the failed one can be tried again.
      chat.lost.add('weave');
      await shown.click('weave');
      assert.equal(shown.view.findByProps({ role: 'alert' }).props.children, 'The connection was lost');
      assert.equal(shown.door('weave').props['data-saved'], 'false');
      assert.equal(shown.view.props['data-status'], 'done');
      for (const door of ['recipe', 'video']) {
        await shown.click(door);
        assert.equal(shown.door(door).props['data-saved'], 'true');
      }
      assert.deepEqual(chat.posts.splice(0), [200, 200]);
      chat.lost.clear();
      for (const door of ['recipe', 'weave', 'video']) {
        assert.equal(shown.door(door).props.disabled, false);
        await shown.click(door);
        assert.equal(shown.door(door).props['data-saved'], 'true');
        await shown.click(door);
      }
      assert.deepEqual(chat.posts, [200, 200, 200, 200, 200, 200]);
      const db = new Database(join(universeRoot, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const rows = db.query<{ kind: string; payload: string; node: string }, []>('SELECT kind, payload, node FROM recipe_ledger ORDER BY rowid').all();
        assert.deepEqual(rows.map(row => row.kind), ['recipe', 'promotion', 'video', 'weave']);
        assert.ok(rows.every(row => row.node === actorId));
        const [recipe, , video, weave] = rows.map(row => JSON.parse(row.payload));
        assert.deepEqual(recipe.source, { graph: 'browser', run: runId, node: actorId });
        assert.equal(weave.nodes[0].with.target_app, 'Browser');
        assert.equal(weave.nodes[0].with.goal, `Browser run ${runId}`);
        assert.equal(parseShotlist(video).ok, true);
      } finally { db.close(); }
      assert.equal(await chat.raw(card, { door: 'recipe', runId: 'wrong' }), 409);
      assert.equal(await chat.raw(card, { door: 'recipe', runId }, false), 401);
      // A step after completion invalidates the result; a failed step stays blocked even with a new completion marker.
      record('failed');
      const blocked = outputCardFromToolOutput(await result())!;
      assert.equal(blocked.status, 'needs-human');
      ledger.completeRun(runId, actorId, '');
      assert.equal(outputCardFromToolOutput(await result())?.status, 'needs-human');
      const drawn = await chat.show(blocked);
      for (const door of ['recipe', 'weave', 'video'] as const) {
        assert.equal(drawn.door(door).props.disabled, true);
        assert.equal(await chat.raw(blocked, { door, runId }), 409);
      }
      recorder.event('browser.result.three-doors', { cards: 1, recipe: 1, weave: 1, video: 1 });
      return { ok: true };
    } finally { await chat.close(); }
  },
}];
