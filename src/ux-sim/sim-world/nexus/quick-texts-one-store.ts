// Real owner HTTP door, persistent SQLite, and the chat snippet expansion entry.
import { deepStrictEqual, strictEqual } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expandSnippet, findSnippet } from '../../../../apps/pwa/src/components/chat/ChatSnippets';
import { verifyQuickTextChat } from '../../../../apps/pwa/src/components/chat/quick-texts-sim';
import { shareWorld } from './share-needs-the-key.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUICK-TEXTS-ONE-STORE',
  title: 'One computer stores owner quick texts for its surfaces',
  async run(ctx) {
    const root = join(ctx.universeRoot, `quick-${ctx.seed}`);
    mkdirSync(join(root, 'desktop'), { recursive: true });
    writeFileSync(join(root, 'desktop', 'snippets.json'), JSON.stringify({ old: 'legacy' }));
    let world = await shareWorld(root);
    const call = (path: string, method = 'GET', body?: unknown) => fetch(`${world.own}${path}`, { method, headers: { authorization: `Bearer ${world.key}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    try {
      const first = await call('/v1/quick/texts');
      strictEqual(first.status, 200, 'owner lists snippets');
      strictEqual((await first.json() as { texts: Array<{ word: string }> }).texts[0]?.word, 'old', 'legacy entry migrated');
      const saved = await call('/v1/quick/texts', 'POST', { word: 'hello', name: 'Hello', text: 'Today {{date}} {{ask:name}} {{unknown}}' });
      strictEqual(saved.status, 200, 'save from computer');
      const listed = await (await call('/v1/quick/texts')).json() as { texts: Array<{ word: string; text: string }> };
      strictEqual(listed.texts.find(row => row.word === 'hello')?.text, 'Today {{date}} {{ask:name}} {{unknown}}', 'phone lists same text');
      const expanded = await call('/v1/quick/texts/expand', 'POST', { word: 'hello', values: { name: 'Ada' } });
      strictEqual(expanded.status, 200, 'expand succeeds');
      const result = await expanded.json() as { text: string; needs: string[] };
      const now = new Date();
      const date = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
      strictEqual(result.text, `Today ${date} Ada {{unknown}}`, 'expand date, answer, unknown');
      deepStrictEqual(result.needs, []);
      await verifyQuickTextChat(world.own, world.key, `Today ${date} Ada {{unknown}}`);
      const found = findSnippet('hello', 5, { getItem: () => '{{time}} {{unknown}}' });
      strictEqual(expandSnippet(found!.template, new Date(2025, 0, 2, 3, 4), '').text, '03:04 {{unknown}}');
      const refused = await call('/v1/quick/texts', 'POST', { word: 'bad', name: 'Bad', text: 'password=example123' });
      strictEqual(refused.status, 400, 'secret refused');
      const rejection = await refused.json() as { message: string; vault: string };
      strictEqual(rejection.message, 'Keep secret values in the vault.');
      strictEqual(rejection.vault, '/credentials');
      world.stop();
      writeFileSync(join(root, 'desktop', 'snippets.json'), JSON.stringify({ replacement: 'not migrated again' }));
      world = await shareWorld(root);
      const restarted = await (await call('/v1/quick/texts')).json() as { texts: Array<{ word: string }> };
      deepStrictEqual(restarted.texts.map(row => row.word), ['hello', 'old', 'sig'], 'restart retains texts and migrates once');
      strictEqual((await call('/v1/quick/texts', 'DELETE', { word: 'hello' })).status, 200, 'delete succeeds');
      strictEqual((await (await call('/v1/quick/texts')).json() as { texts: Array<{ word: string }> }).texts.some(row => row.word === 'hello'), false, 'delete visible');
      return { ok: true };
    } catch (error) { return { ok: false, diff: error instanceof Error ? error.message : String(error) }; }
    finally { world.stop(); }
  },
}];
