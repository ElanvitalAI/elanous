import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestBookFile } from '../../../exec-requests/guest-book.js';
import { drawingWish, GUEST_DRAWING_GRAPH } from '../../../exec-requests/guest-drawing.js';
import { drawing } from '../../../exec-requests/plain-wishes-own.js';
import { plainWish } from '../../../exec-requests/plain-wishes.js';
import { installedGraphs, planExecRequest } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-WISHES-IN-JAPANESE-AND-CHINESE', title: 'Guests ask in their own words',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'wishes'); mkdirSync(root, { recursive: true });
    const source = getElanousConfigDirOverrideSource(), old = source ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'none.json'));
    const undo: (() => void)[] = [];
    try {
      // wait-reason: give the local device line time to deliver each real graph result.
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n++) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed timeout`); };
      const all = await installedGraphs(), graphs = async () => all; let answer = '', plans = 0; const plannedTexts: string[] = [];
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs,
        plan: (text, attachments, thinking) => planExecRequest(text, { graphs, attachments, thinking, judge: async () => { plans++; plannedTexts.push(text); return [{ seat: 'CXO', title: 'planned', graphId: GUEST_DRAWING_GRAPH, inputs: {} }]; } }),
        callLLM: async () => answer,
      });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const news: LineNews[] = [], line = deviceLine({ address, kind: 'lg', name: 'wall', news: m => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      assert.equal(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true);
      await wait(() => news.some(m => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap(m => m.k === 'work' ? [m.list] : []);
      const say = async (text: string) => { const from = news.length, id = line.say(text); const got = await wait(() => news.slice(from).find(m => (m.k === 'ok' || m.k === 'no') && m.id === id), `acceptance of ${text}`); assert.equal(got.k, 'ok', `expected acceptance of ${text}, observed ${got.k}`); return (got as { i: string }).i; };
      const drawings = [['クジラを描いてください', 'クジラ'], ['画一只鲸鱼', '鲸鱼'], ['고래 그려 줘', '고래'], ['draw a whale', 'whale']] as const;
      const observed: { text: string; graph: string | undefined; plans: number; result: string | undefined }[] = [];
      for (const [index, [text, subject]] of drawings.entries()) {
        const guestNews: LineNews[] = [], guest = deviceLine({ address, kind: 'lg', name: `guest-${index}`, news: m => guestNews.push(m) }); undo.push(guest.stop);
        const guestDigits = await wait(() => guestNews.find(m => m.k === 'digits'), `guest ${index} pairing digits`);
        assert.equal(door.accept((guestDigits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, true);
        await wait(() => guestNews.some(m => m.k === 'welcome'), `guest ${index} welcome`);
        answer = `yes\n${subject}\n<svg viewBox="0 0 160 90">\n${Array.from({ length: 6 }, (_, n) => `<circle cx="${n + 1}" cy="1" r="1"/>`).join('\n')}\n</svg>`; // not-policy: six shapes satisfy the existing graph
        const ticket = guest.say(text), accepted = await wait(() => guestNews.find(m => (m.k === 'ok' || m.k === 'no') && m.id === ticket), `guest ${index} acceptance`);
        assert.equal(accepted.k, 'ok', `expected acceptance of ${text}, observed ${accepted.k}`);
        const id = (accepted as { i: string }).i;
        const result = await wait(() => works().at(-1)?.find(w => w.i === id && w.s === 'done' && w.result)?.result, `drawing for ${text}`);
        assert.equal(result.text, subject, `expected drawing ${subject}, observed ${result.text}`);
        assert.equal(plans, 0, `expected no planning question for ${text}, observed ${plans}`);
        observed.push({ text, graph: runner.store.get(id)?.seats[0]?.graphId, plans, result: result.text });
      }
      assert.deepEqual(observed.slice(0, 2), [{ text: 'クジラを描いてください', graph: 'guest-drawing', plans: 0, result: 'クジラ' }, { text: '画一只鲸鱼', graph: 'guest-drawing', plans: 0, result: '鲸鱼' }], `expected both drawings without planning, observed ${JSON.stringify(observed.slice(0, 2))}`);
      assert.deepEqual(observed.map(({ text, graph }) => [text, graph]), [['クジラを描いてください', 'guest-drawing'], ['画一只鲸鱼', 'guest-drawing'], ['고래 그려 줘', 'guest-drawing'], ['draw a whale', 'guest-drawing']], `expected four guests to start four drawings, observed ${JSON.stringify(observed)}`);
      const mixed = '鲸鱼 고래 그려 줘'; answer = `yes\n고래\n<svg viewBox="0 0 160 90">\n${Array.from({ length: 6 }, (_, n) => `<circle cx="${n + 1}" cy="1" r="1"/>`).join('\n')}\n</svg>`; // not-policy: six shapes satisfy the existing graph
      const mixedId = await say(mixed), mixedResult = await wait(() => works().at(-1)?.find(w => w.i === mixedId && w.s === 'done' && w.result)?.result, 'mixed Korean drawing');
      const koreanObserved = { rule: drawingWish(mixed) && plainWish(mixed, {}, () => true)?.wish === drawing, graph: runner.store.get(mixedId)?.seats[0]?.graphId, plans, result: mixedResult.text };
      assert.deepEqual(koreanObserved, { rule: true, graph: 'guest-drawing', plans: 0, result: '고래' }, `expected Korean rule to select the drawing, observed ${JSON.stringify(koreanObserved)}`);
      answer = JSON.stringify({ outcome: 'ok', verdict: 'yes', line: 'おめでとうございます', guest: '' });
      const book = await say('芳名帳に「おめでとうございます」と書いてください');
      const shown = await wait(() => works().at(-1)?.find(w => w.i === book && w.s === 'done' && w.result)?.result, 'Japanese line on wall');
      assert.equal(shown.text, 'おめでとうございます', `expected Japanese on wall, observed ${shown.text}`);
      const page = readFileSync(guestBookFile(root), 'utf8');
      assert.ok(page.includes('おめでとうございます'), `expected Japanese in book, observed ${page}`);
      assert.deepEqual({ wall: shown.text, book: /<p data-run="[^"]+">おめでとうございます<small>/u.test(page) }, { wall: 'おめでとうございます', book: true }, `expected the unchanged Japanese line on wall and in book, observed wall=${shown.text} book=${page}`);
      assert.equal(plans, 0, `expected no planning for guest book, observed ${plans}`);
      const before = plans; await say('クジラを描いてください。そしてメールを送ってください');
      await wait(() => plans > before, 'compound request reaches planner');
      assert.equal(plans, 1, `expected one compound request planned, observed ${plans}`);
      await say('고래 그려 줘. 메일 보내 줘');
      await wait(() => plans > 1, 'Korean compound request reaches planner');
      assert.deepEqual(plannedTexts, ['クジラを描いてください。そしてメールを送ってください', '고래 그려 줘. 메일 보내 줘'], `expected both Japanese and Korean compound requests at the planner unchanged, observed ${JSON.stringify(plannedTexts)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (old && source) setElanousConfigDir(old, source); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];