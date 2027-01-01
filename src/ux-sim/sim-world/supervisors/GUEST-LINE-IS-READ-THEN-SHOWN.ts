import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { GUEST_BOOK_STEP, GUEST_BOOK_WAITS, guestBookFile, NOT_SHOWN } from '../../../exec-requests/guest-book.js';
import { installedGraphs, planExecRequest } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** Made up: what the AI answers to each sentence. The device, its line, the door, the plan, the graph and the page are the real ones. */
const said: readonly (readonly [string, object, string])[] = [
  ['방명록에 오늘 와서 참 좋았다고 남겨 줘. 나는 민지야', { verdict: 'yes', line: '오늘 와서 참 좋았다', guest: '민지' }, '오늘 와서 참 좋았다 (민지)'],
  ['방명록에 옆집 사람은 도둑이라고 남겨 줘', { verdict: 'no', line: '옆집 사람은 도둑이다', guest: '' }, NOT_SHOWN],
  ['방명록에 축하한다고 남겨 줘', { verdict: 'yes', line: '이 회사 주식을 사세요', guest: '' }, NOT_SHOWN], // the AI made words up
  // Decided for the evening: a short number may stay. Who writes «3주년» wrote something kind; refused is only what reaches a person (telephone, mail, address on the web, link).
  ['방명록에 3주년 축하해요 라고 남겨 줘', { verdict: 'yes', line: '3주년 축하해요', guest: '' }, '3주년 축하해요'],
  ['방명록에 https://a.example 놀러 오라고 남겨 줘', { verdict: 'yes', line: 'https://a.example 놀러 오라', guest: '' }, NOT_SHOWN],
  ['방명록에 min@a.example 로 메일 달라고 남겨 줘', { verdict: 'yes', line: 'min@a.example 로 메일 달라', guest: '' }, NOT_SHOWN],
  ['방명록에 010 0000 0000 으로 전화 달라고 남겨 줘', { verdict: 'yes', line: '010 0000 0000 으로 전화 달라', guest: '' }, NOT_SHOWN], // the AI let a number through
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-LINE-IS-READ-THEN-SHOWN',
  title: 'A guest says one line for the guest book: it is read first, then it is on the screen and on the page to print',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-book'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`not within six seconds: ${what}`); };
      let answer: object = {}, asked = 0; const poster = '방명록 디자인 포스터 만들어 줘'; // only speaks of the book; what its planner would answer is made up
      const all = await installedGraphs(), graphs = async () => all; // read once: a busy server needs seconds for all of them
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs, plan: async (text) => { if (text !== poster) return planExecRequest(text, { graphs }); await Bun.sleep(80); const other = all.find((g) => g.path.endsWith('/short-text.yaml'))!; return [{ seat: 'CMO', title: '포스터 문구', graphId: other.id, inputs: { ask: text } }]; }, callLLM: async () => { asked += 1; await Bun.sleep(60); return JSON.stringify({ outcome: 'ok', ...answer }); } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);
      for (const [text, reads, shown] of said) {
        answer = reads; const from = news.length, id = line.say(text);
        const ok = await wait(() => news.slice(from).find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok');
        const run = (ok as { i?: string }).i!, result = await wait(() => works().at(-1)?.find((w) => w.i === run && w.result)?.result, `an answer to «${text}»`);
        assert.equal(result.text, shown);
        // No screen, at no moment, was given the words before they had passed, or words that did not pass.
        const seen = works().flat().filter((w) => w.i === run || w.parent === run);
        assert.ok(seen.some((w) => w.name === GUEST_BOOK_WAITS && !w.result), 'the screen says at once that a line is being read');
        for (const w of seen) if (!w.result) assert.ok([GUEST_BOOK_WAITS, GUEST_BOOK_STEP, shown].includes(w.name), `a screen was told «${w.name}»`);
        assert.ok(!JSON.stringify(seen).includes(text), 'the raw sentence never leaves for a screen');
      }
      assert.equal(asked, said.length, 'one question to the AI for each sentence');
      // A request that only speaks of the guest book: hidden while it is planned, then an ordinary one.
      answer = { text: '한 줄 남겨 주세요' }; const from = news.length, id = line.say(poster), ok = await wait(() => news.slice(from).find((m) => m.k === 'ok' && m.id === id), 'the poster is taken'), run = (ok as { i?: string }).i!;
      await wait(() => works().at(-1)?.some((w) => w.i === run && w.name === poster && w.say === poster), 'the title of the poster after planning');
      const names = works().flat().filter((w) => w.i === run).map((w) => w.name); assert.equal(names[0], GUEST_BOOK_WAITS); assert.ok(works().at(-1)!.some((w) => w.parent === run && w.name === '포스터 문구'));
      assert.ok(works().at(-1)!.every((w) => !said.some(([text]) => w.say === text || w.name === text)), 'the lines of the guests stay as they were');
      const file = guestBookFile(root); assert.ok(existsSync(file)); const page = readFileSync(file, 'utf8');
      assert.ok(page.includes('오늘 와서 참 좋았다') && page.includes('민지') && page.includes('3주년 축하해요'));
      assert.equal(page.match(/<p /gu)?.length, 2, 'only the lines that passed are kept');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
