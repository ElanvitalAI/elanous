// The chats go with the person from Windows to Ubuntu and back, through the switch itself: what is new, what went on, what was deleted, what went on
// in both places, a picture, a long chat, a chat that cannot be read, and a move that was cut in the middle.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chatMark } from '../../../boot/attachment-keep.js';
import { chatsText, createChatsNote } from '../../../platform/chats-move.js';
import { appendMessage, createSession, deleteSession, listSessions, loadSession, rewriteSessionMessages, sessionRoot, updateSessionMeta } from '../../../session/index.js';
import type { SimWorldScenario } from '../types.js';
import { runUpgrade } from './win-wsl-upgrade-path.js';

const LONG_CHAT = 10 * 1024 * 1024;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-WSL-CHATS-GO-BOTH-WAYS',
  title: 'The chats come along to Ubuntu and back to Windows, each once, and a deleted one stays deleted',
  async run(ctx) {
    return runUpgrade(ctx, undefined, async ({ execute, selectSide, events, stateDir }) => {
      const say = (id: string, content: string, day = 1) => appendMessage(id, { role: 'user', content, ts: `2026-01-0${day}T00:00:00.000Z` });
      const chat = (title: string, first = `${title}: question`) => { const { id } = createSession({ title }); say(id, first); return id; };
      const words = (id: string) => loadSession(id)!.messages.map(row => row.content);
      const titles = () => listSessions().map(meta => meta.title).sort();
      const halves = () => readdirSync(sessionRoot()).filter(name => name.endsWith('.arriving'));
      const note = () => createChatsNote(stateDir).take()!;
      const go = async (flag: '--wsl' | '--native') => { selectSide('windows'); events.length = 0; assert.equal(await execute(flag, true), 0); return note(); };

      // 1. The first move: a picture, a chat of 10 MB, a chat whose file is gone.
      selectSide('windows');
      const quote = chat('Quote'), plan = chat('Plan'), old = chat('Old'), long = chat('Long', 'x'.repeat(LONG_CHAT)), lost = chat('Lost');
      const shelf = (side: 'windows' | 'wsl') => { selectSide(side); return join(dirname(sessionRoot()), 'attachments'); };
      const picture = 'att-abc123-wxyz', given = shelf('windows');
      mkdirSync(join(given, picture), { recursive: true });
      writeFileSync(join(given, picture, '견적 1.png'), 'PNG');
      mkdirSync(join(given, '.refs', picture), { recursive: true });
      writeFileSync(join(given, '.refs', picture, chatMark(quote)), '');
      rmSync(join(sessionRoot(), `${lost}.jsonl`));
      // What a move that was cut in the middle left in Ubuntu: one chat put there and not listed, one half written.
      selectSide('wsl');
      mkdirSync(sessionRoot(), { recursive: true });
      const target = sessionRoot();
      selectSide('windows');
      writeFileSync(join(target, `${plan}.jsonl`), readFileSync(join(sessionRoot(), `${plan}.jsonl`)));
      writeFileSync(join(target, `${long}.jsonl.arriving`), 'half');
      const before = readdirSync(sessionRoot()).filter(name => name.endsWith('.jsonl')).map(name => [name, readFileSync(join(sessionRoot(), name), 'utf8')]);

      const first = await go('--wsl');
      assert.deepEqual(events.slice(events.indexOf('wsl.chats') - 1, events.indexOf('wsl.chats') + 2), ['wsl.stop', 'wsl.chats', 'wsl.restart'], 'Ubuntu is stopped for the chats and started again');
      assert.deepEqual(first, { from: 'windows', result: { from: 'windows', all: 5, moved: 4, both: 0, failed: [{ title: 'Lost', why: 'gone' }] } });
      assert.match(chatsText(first, 'ko'), /대화 5개 중 4개를 옮겼어요[\s\S]*Lost \(대화 파일이 없어요\)[\s\S]*Windows 쪽에는 그대로/u);
      selectSide('windows');
      assert.deepEqual(before, before.map(([name]) => [name, readFileSync(join(sessionRoot(), name!), 'utf8')]), 'the originals stay as they are');
      selectSide('wsl');
      assert.deepEqual(titles(), ['Long', 'Old', 'Plan', 'Quote']);
      assert.deepEqual(halves(), []);
      assert.equal(words(long)[0]!.length, LONG_CHAT);
      assert.equal(readFileSync(join(shelf('wsl'), picture, '견적 1.png'), 'utf8'), 'PNG');
      assert.ok(existsSync(join(shelf('wsl'), '.refs', picture, chatMark(quote))), 'the picture belongs to its chat there too');

      // 2. Work in Ubuntu, then back: new, gone on, renamed, deleted there.
      const made = chat('Made in Ubuntu');
      say(quote, 'more in Ubuntu', 2);
      updateSessionMeta(plan, meta => { meta.title = 'Plan B'; });
      deleteSession(old);
      const second = await go('--native');
      assert.ok(events.indexOf('wsl.stop') < events.indexOf('wsl.chats') && events.indexOf('wsl.chats') < events.indexOf('native.start'), 'Windows starts with the chats there');
      assert.deepEqual(second.result, { from: 'ubuntu', all: 4, moved: 4, both: 0, failed: [] });
      selectSide('windows');
      assert.deepEqual(words(quote), ['Quote: question', 'more in Ubuntu']);
      assert.deepEqual(titles(), ['Long', 'Lost', 'Made in Ubuntu', 'Old', 'Plan B', 'Quote'], 'a chat deleted in Ubuntu is not deleted on Windows');

      // 3. Again: what was deleted stays deleted, and nothing is there twice.
      deleteSession(lost);
      await go('--wsl');
      selectSide('wsl');
      assert.deepEqual(titles(), ['Long', 'Made in Ubuntu', 'Plan B', 'Quote'], 'a chat the person deleted does not come back');
      await go('--native');

      // 4. One chat goes on in both places: both stay, the one that came says where from, in both directions and only once.
      selectSide('wsl');
      say(made, 'in Ubuntu', 3);
      selectSide('windows');
      say(made, 'on Windows', 4);
      const both = await go('--wsl');
      assert.equal(both.result!.both, 1);
      selectSide('wsl');
      assert.deepEqual(titles(), ['Long', 'Made in Ubuntu', 'Made in Ubuntu (from Windows)', 'Plan B', 'Quote']);
      assert.deepEqual(words(made), ['Made in Ubuntu: question', 'in Ubuntu']);
      assert.deepEqual(words(listSessions().find(meta => meta.title.endsWith('(from Windows)'))!.id), ['Made in Ubuntu: question', 'on Windows']);
      await go('--native');
      selectSide('windows');
      assert.deepEqual(titles(), ['Long', 'Made in Ubuntu', 'Made in Ubuntu (from Ubuntu)', 'Old', 'Plan B', 'Quote']);
      for (const flag of ['--wsl', '--native', '--wsl'] as const) assert.equal((await go(flag)).result!.both, 0);
      selectSide('wsl');
      assert.equal(titles().length, 5, 'moving again makes no further copies');

      // 5. A list that cannot be read says nothing about what was deleted.
      await go('--native');
      selectSide('wsl');
      writeFileSync(join(sessionRoot(), 'index.json'), '\0\0\0');
      writeFileSync(join(sessionRoot(), 'index.kept.json'), '\0\0\0');
      rmSync(join(sessionRoot(), `${quote}.jsonl`));
      await go('--wsl');
      selectSide('wsl');
      assert.deepEqual(words(quote), ['Quote: question', 'more in Ubuntu'], '«could not read» is never «deleted»');

      // 6. Something is in the way of one chat: it is named, nothing half written stays, and the next move brings it.
      await go('--native');
      selectSide('windows');
      const late = chat('Late'), fine = chat('Fine');
      mkdirSync(join(target, `${late}.jsonl.arriving`));
      const held = await go('--wsl');
      assert.deepEqual(held.result!.failed, [{ title: 'Late', why: 'unreadable' }]);
      selectSide('wsl');
      assert.ok(loadSession(fine) && !loadSession(late));
      rmSync(join(target, `${late}.jsonl.arriving`), { recursive: true });
      await go('--native');
      await go('--wsl');
      selectSide('wsl');
      assert.deepEqual(words(late), ['Late: question']);
      assert.ok(statSync(join(sessionRoot(), `${late}.jsonl`)).size > 0);

      // 7. A chat that was shortened to a summary in Ubuntu does not take the place of the whole one on Windows.
      rewriteSessionMessages(fine, [{ role: 'assistant', content: 'A summary', ts: '2026-01-05T00:00:00.000Z' }]);
      assert.equal((await go('--native')).result!.both, 1);
      selectSide('windows');
      assert.deepEqual(words(fine), ['Fine: question']);
      assert.ok(listSessions().some(meta => meta.title === 'Fine (from Ubuntu)'));
      await go('--wsl');

      // 8. Deleted on one side: it stays away while nothing was added on the other, and comes along again when it went on there.
      // In both directions, and also for a chat that has another number on the other side since both were kept.
      const numbered = (title: string): string => listSessions().find(meta => meta.title === title)!.id;
      // Elanous is in Ubuntu now. A move from the side it is not on begins with the way there.
      let on: 'windows' | 'wsl' = 'wsl';
      const move = async (from: 'windows' | 'wsl') => {
        const flags = { windows: '--wsl', wsl: '--native' } as const, other = from === 'windows' ? 'wsl' : 'windows';
        if (on !== from) await go(flags[on]);
        on = other;
        return (await go(flags[from])).result!;
      };
      selectSide('windows');
      const again = chat('Again');
      await move('windows');
      selectSide('wsl');
      say(again, 'in Ubuntu', 5);
      selectSide('windows');
      say(again, 'on Windows', 6);
      await move('windows');
      const name = { windows: 'Windows', wsl: 'Ubuntu' } as const;
      for (const [here, there] of [['windows', 'wsl'], ['wsl', 'windows']] as const) {
        for (const split of [false, true]) {
          // The original of this side has another number over there; the one that came from there has another number here.
          selectSide(here);
          const mine = split ? again : chat(`Plain ${here}`);
          const whole = [...words(mine)];
          await move(here);
          selectSide(there);
          const title = split ? `Again (from ${name[here]})` : `Plain ${here}`;
          const theirs = numbered(title);
          assert.equal(theirs !== mine, split);
          deleteSession(theirs);
          const quiet = await move(here);
          selectSide(there);
          assert.ok(!titles().includes(title), 'deleted there and unchanged here: it stays away');
          selectSide(here);
          assert.deepEqual(words(mine), whole, 'and it stays here');
          say(mine, 'later', 7);
          const back = await move(here);
          assert.equal(back.all, quiet.all + 1, 'it is counted');
          assert.deepEqual([back.both, back.failed], [0, []]);
          selectSide(there);
          assert.equal(numbered(title), theirs);
          assert.deepEqual(words(theirs), [...whole, 'later'], 'it went on here: it comes along again with all its words');
          assert.equal(titles().filter(one => one === title).length, 1);
        }
      }
      selectSide('windows');
      ctx.recorder.event('win.chats.both-ways', { chats: listSessions().length });
      await go('--native');
      selectSide('windows');
    });
  },
}];
