// A person with chats is told before anything starts what happens to them, may stop or go on, and loses nothing. That they come along is
// WIN-WSL-CHATS-GO-BOTH-WAYS.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import { appendMessage, createSession, listSessions, loadSession, sessionRoot } from '../../../session/index.js';
import type { SimWorldScenario } from '../types.js';
import { runUpgrade } from './win-wsl-upgrade-path.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-CHATS-STAY-READABLE',
  title: 'A person with chats is told what happens to them, and every original stays where it is',
  async run(ctx) {
    return runUpgrade(ctx, undefined, async ({ execute, selectSide, mode, lines, approvals }) => {
      const told = windowsPolicy.windows.upgrade.en.comes_along;
      selectSide('windows');
      const chats = ['First chat', 'Second chat', 'Third chat'].map(title => {
        const chat = createSession({ title });
        appendMessage(chat.id, { role: 'user', content: `${title}: question`, ts: '2026-01-01T00:00:00.000Z' });
        appendMessage(chat.id, { role: 'assistant', content: `${title}: answer`, ts: '2026-01-01T00:00:01.000Z' });
        return loadSession(chat.id);
      });
      const files = () => readdirSync(sessionRoot()).filter(name => statSync(join(sessionRoot(), name)).isFile()).sort().map(name => [name, readFileSync(join(sessionRoot(), name), 'utf8')]);
      const before = files();
      assert.equal(before.filter(([name]) => name!.endsWith('.jsonl')).length, chats.length);

      // Stop: said before the question, and nothing was started.
      const asked = approvals.length;
      let saidFirst = false;
      assert.equal(await execute('--wsl', () => { saidFirst = lines.some(line => line.includes(told)); return false; }), 1);
      assert.ok(saidFirst, 'the person must read what happens to the chats before the question');
      assert.equal(mode(), 'native');
      assert.equal(approvals.length, asked, 'no setup may start after «stop»');

      // Go on: the switch finishes although there are chats.
      assert.equal(await execute('--wsl'), 0, 'chats on Windows must not end the switch');
      assert.equal(mode(), 'wsl');
      selectSide('wsl');
      assert.equal(listSessions({ minMessages: 1 }).length, chats.length);
      selectSide('windows');
      assert.deepEqual(files(), before, 'the chats on Windows must stay byte for byte');

      // The way back shows them again.
      assert.equal(await execute('--native'), 0);
      assert.equal(mode(), 'native');
      selectSide('windows');
      for (const chat of chats) assert.deepEqual(loadSession(chat!.meta.id), chat);
      assert.deepEqual(files(), before);

      // Again, after both sides went on: nothing is there twice, and neither many words, a listed chat without its file nor a file
      // missing from the list ends the switch.
      appendMessage(chats[0]!.meta.id, { role: 'user', content: 'More on Windows', ts: '2026-01-02T00:00:00.000Z' });
      appendMessage(chats[1]!.meta.id, { role: 'user', content: 'long '.repeat(2_000_000), ts: '2026-01-02T00:00:00.000Z' });
      rmSync(join(sessionRoot(), `${chats[2]!.meta.id}.jsonl`));
      const index = join(sessionRoot(), 'index.json');
      writeFileSync(index, JSON.stringify((JSON.parse(readFileSync(index, 'utf8')) as { id: string }[]).filter(row => row.id !== chats[0]!.meta.id)));
      const later = files();
      selectSide('wsl');
      const own = createSession({ title: 'Ubuntu chat' });
      appendMessage(own.id, { role: 'user', content: 'Ubuntu words', ts: '2026-01-02T00:00:00.000Z' });
      selectSide('windows');
      assert.equal(await execute('--wsl', true), 0, 'the second switch must finish');
      selectSide('wsl');
      assert.deepEqual(listSessions().map(meta => meta.id).sort(), [own.id, ...chats.map(chat => chat!.meta.id)].sort(), 'Ubuntu keeps its own chats, and no chat is there twice');
      selectSide('windows');
      assert.deepEqual(files(), later);
      assert.equal(await execute('--native'), 0);
      ctx.recorder.event('win.chats.stay-readable', { chats: chats.length });
    });
  },
}];
