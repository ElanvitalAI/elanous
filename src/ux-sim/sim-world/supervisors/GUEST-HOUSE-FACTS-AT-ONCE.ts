// «화장실이 어디에 있어요?» in a room full of people: the host's own answer comes at once, with no AI and no internet, and also when the host changed it a moment ago.
// A line that may hold a password is never used, and it does not take the other lines with it. The runner, the door and the file are real; the AI counts its calls.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn } from '../../../device-door/guest-day.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { INTERNET_AWAY } from '../../../exec-requests/ask-model.js';
import { houseFactsFile } from '../../../exec-requests/house-facts.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-HOUSE-FACTS-AT-ONCE', title: 'What every guest asks is answered from the list of the host, at once and without an AI',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'house-facts'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 1_500; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${what}; observed nothing in time`); }; // wait-reason: a real socket
      const write = (toilet: string) => writeFileSync(houseFactsFile(root), `화장실, toilet | ${toilet}\n금고 비밀번호 | do-not-show-0417\n몇 시에 끝나요, 끝나는 시간 | 밤 9시에 끝나요.\n`); write('복도 끝 왼쪽이에요.');
      let asked = 0; const all = await installedGraphs(), runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async () => { asked += 1; throw new Error(INTERNET_AWAY); } });
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 20, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); undo.push(() => door.close()); // not-policy: look often in a scene
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`;
      const join1 = async (kind: 'lg' | 'ipad', shared: boolean) => {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name: kind, news: (m) => news.push(m) }); undo.push(line.stop);
        const digits = await wait(() => news.find((m) => m.k === 'digits'), `the digits of ${kind}`); assert.ok(door.accept((digits as { digits: string }).digits, { ...(shared ? { shared } : {}), may: shared ? ['see'] : ['see', 'say'], titles: true, answers: true }).ok); await wait(() => news.some((m) => m.k === 'welcome'), `the welcome of ${kind}`);
        const lists = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []); return { line, news, now: () => lists().at(-1) ?? [], ever: (words: string) => JSON.stringify(lists()).includes(words) };
      };
      const wall = await join1('lg', true), pad = await join1('ipad', false); guestsOn(root, '개소식 저녁');
      const says = async (text: string) => {
        const id = pad.line.say(text), ok = await wait(() => pad.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok', `observed ${JSON.stringify(ok)}`);
        return await wait(() => pad.now().find((w) => w.i === (ok as { i?: string }).i && (w.s === 'done' || w.s === 'failed')), `an end of «${text}»`);
      };
      for (const [text, answer] of [['화장실이 어디에 있어요?', '복도 끝 왼쪽이에요.'], ['Where is the toilet?', '복도 끝 왼쪽이에요.'], ['몇 시에 끝나요?', '밤 9시에 끝나요.']] as const) assert.equal((await says(text)).result?.text, answer, `expected the answer of the host to «${text}»`);
      write('공사 중이라 1층으로 가 주세요.'); assert.equal((await says('화장실이 어디에 있어요?')).result?.text, '공사 중이라 1층으로 가 주세요.', 'expected the new answer at once'); assert.equal(asked, 0, 'expected no AI for an answer of the house');
      assert.ok(!wall.ever('어디에 있어요'), 'expected no sentence of a guest on the wall');
      assert.equal((await says('금고 비밀번호가 뭐예요?')).s, 'failed'); for (const room of [wall, pad]) assert.ok(!room.ever('do-not-show'), 'expected a secret on no screen');
      pad.line.say('화장실 그림 그려 줘'); await wait(() => asked > 0, 'a drawing to go to the AI, not to the list');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
