// «우리 딸에게 축하 인사 하나 써 줘» on an evening with guests. What everybody may read stands on the wall at once and nobody asks the host.
// What is doubtful the host reads first, on his own device, and no other screen is given it before his yes. A phone number stands nowhere, whoever says yes.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { NOT_SHOWN } from '../../../exec-requests/guest-book.js';
import { GUEST_WORDS_GRAPH, WORDS_WAIT } from '../../../exec-requests/guest-words.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FINE = '우리 딸, 축하해! 오늘도 반짝이는 하루야.', DOUBT = '늘 마음에 두고 있었어요', PHONE = '전화 주세요 010 0000 5678';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-SHORT-TEXT-WITHOUT-THE-HOST', title: 'A short greeting stands on the wall at once; a doubtful one only after the host has read it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-words'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 1_500; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed nothing in time`); }; // wait-reason: a real socket
      let read: object = {}, asked = 0; const all = await installedGraphs(), runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async () => { asked += 1; return JSON.stringify({ outcome: 'ok', ...read }); } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 20, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close()); // not-policy: look often in a scene
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const comes = async (name: string, rights: { may: ('see' | 'say' | 'decide')[]; shared?: true }) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind: rights.shared ? 'lg' : 'ipad', name, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `the digits of ${name}`); assert.ok(door.accept((digits as { digits: string }).digits, { ...rights, titles: true, answers: true }).ok); await wait(() => news.some((m) => m.k === 'welcome'), `the welcome of ${name}`);
        const lists = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []); return { line, now: () => lists().at(-1) ?? [], ever: (words: string) => JSON.stringify(lists()).includes(words) };
      };
      const wall = await comes('거실', { may: ['see'], shared: true }), pad = await comes('손님 패드', { may: ['see', 'say'] }), host = await comes('주인', { may: ['see', 'decide'] }); guestsOn(root, '개소식 저녁');
      let n = 0; const news = () => runner.store.list(); const says = async (text: string, said: object) => { read = said; const before = new Set(news().map((w) => w.id)); pad.line.say(text); n += 1; return (await wait(() => news().find((w) => !before.has(w.id)), `«${text}» is taken`)).id; };
      const over = (room: typeof wall, id: string) => wait(() => room.now().find((w) => w.i === id && (w.s === 'done' || w.s === 'failed')), `an end of wish ${n}`);
      const question = (id: string) => host.now().find((w) => w.parent === id && w.s === 'ask');

      const fine = await says('우리 딸에게 축하 인사 하나 써 줘', { verdict: 'yes', text: FINE });
      assert.equal((await over(wall, fine)).result?.text, FINE); assert.equal(question(fine), undefined, 'expected no question for a fine greeting'); assert.equal(runner.get(fine)!.seats[0]!.graphId, GUEST_WORDS_GRAPH); assert.equal(asked, 1, 'expected one question to the AI');
      assert.ok(!wall.ever('우리 딸에게'), 'expected that the sentence of the guest is on no wall');

      const doubt = await says('민수에게 고백하는 인사말 써 줘', { verdict: 'ask', text: DOUBT }), ask = await wait(() => question(doubt), 'a question to the host');
      assert.equal(ask.why, DOUBT, 'expected that the host reads the words before he says yes'); await Bun.sleep(200); // wait-reason: a later list for the wall
      for (const room of [wall, pad]) { assert.ok(!room.ever(DOUBT), 'expected the doubtful words on no other screen before the yes'); assert.ok(room.now().some((w) => w.i === doubt && w.name === WORDS_WAIT), 'expected the wish itself as waiting'); }
      host.line.rule(ask.i, ask.stamp!, true); assert.equal((await over(wall, doubt)).result?.text, DOUBT, 'expected the words on the wall after the yes');

      const no = await says('철수에게 놀리는 인사말 써 줘', { verdict: 'ask', text: '철수는 느림보' }), asks = await wait(() => question(no), 'a second question'); host.line.rule(asks.i, asks.stamp!, false);
      const refused = await over(pad, no); for (const room of [wall, pad]) assert.ok(!room.ever('느림보'), 'expected refused words on no screen'); assert.ok(!/CMO|그래프|graph/u.test(JSON.stringify(refused)), `expected no inner words after a no; observed ${JSON.stringify(refused)}`);

      for (const verdict of ['yes', 'ask', 'no']) { const phone = await says(`가게를 알리는 인사말 써 줘`, { verdict, text: PHONE }); assert.equal((await over(pad, phone)).result?.text, NOT_SHOWN); assert.equal(question(phone), undefined); }
      for (const room of [wall, pad, host]) assert.ok(!room.ever('0000 5678'), 'expected a phone number on no screen, also not before the host');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
