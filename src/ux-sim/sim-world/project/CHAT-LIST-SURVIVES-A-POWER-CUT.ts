import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendMessage, createSession, deleteSession, listSessions, loadSession, sessionFile } from '../../../session/index.js';
import type { SimWorldScenario } from '../types.js';

/** What a power cut leaves of the list. A new file takes the name, as in the real writer. */
const LEFT: Readonly<Record<string, (whole: Buffer) => Buffer | null>> = {
  zeros: (whole) => Buffer.alloc(whole.length), half: (whole) => whole.subarray(0, whole.length >> 1), empty: () => Buffer.alloc(0), missing: () => null,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-LIST-SURVIVES-A-POWER-CUT',
  title: 'After a power cut every chat is still in the list, also when a new chat is begun',
  async run(ctx) {
    for (const [what, left] of Object.entries(LEFT)) for (const earlier of [true, false]) {
      const root = join(ctx.universeRoot, `${what}-${earlier}`), list = join(root, 'index.json');
      mkdirSync(root, { recursive: true });
      const line = (id: string, role: 'user' | 'assistant', content: string) => appendMessage(id, { role, content, ts: new Date().toISOString() }, root);
      const chat = (words: string) => { const { id } = createSession({}, root); line(id, 'user', words); line(id, 'assistant', 'Yes.'); return id; };
      const first = chat('Plan the picnic'), second = chat('소풍 준비물'), deleted = chat('Delete me');
      deleteSession(deleted, root);
      const bytes = left(readFileSync(list));
      if (bytes) { writeFileSync(`${list}.x`, bytes); renameSync(`${list}.x`, list); } else unlinkSync(list);
      if (!earlier) rmSync(join(root, 'index.kept.json'));
      const tail = Buffer.concat([readFileSync(sessionFile(second, root)), Buffer.alloc(64)]);
      writeFileSync(sessionFile(second, root), tail);

      chat('The new one');
      assert.deepEqual(listSessions({}, root).map((one) => one.title).sort(), ['Plan the picnic', 'The new one', '소풍 준비물'].sort(), `${what}: every chat is listed, the deleted one is not`);
      line(second, 'user', 'One more line');
      assert.deepEqual(loadSession(second, root)!.messages.map((one) => one.content), ['소풍 준비물', 'Yes.', 'One more line'], `${what}: a chat with zeros at its end goes on`);
      assert.equal(loadSession(first, root)!.messages.length, 2);
      const aside = readdirSync(root).filter((name) => name.startsWith('index.unreadable-')).length;
      assert.equal(aside, what === 'missing' ? 0 : 1, `${what}: the unreadable list is kept beside`);
      ctx.recorder.event('project.check', { what, earlierList: earlier, chats: 3, aside });
    }
    return { ok: true };
  },
}];
