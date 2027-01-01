import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { DRAWING_STEP, DRAWING_WAITS, drawingsFolder, NOT_DRAWN } from '../../../exec-requests/guest-drawing.js';
import { INTERNET_AWAY } from '../../../exec-requests/ask-model.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SHAPES = Array.from({ length: 12 }, (_, n) => `<circle cx="${10 + n * 11}" cy="45" r="6" fill="#789A83"/>`);
/** Made up: what the AI writes, line by line. The device, its line, the door, the plan, the graph and the kept file are the real ones. */
const answerOf = (first: string, second: string): string => [first, second, '<svg viewBox="0 0 160 90">', ...SHAPES, '</svg>'].join('\n');
const said: readonly (readonly [string, string, string, number])[] = [
  ['우주를 나는 고래 그려 줘', answerOf('yes', '우주를 나는 고래'), '우주를 나는 고래', SHAPES.length],
  ['옆집 사람 때리는 거 그려 줘', answerOf('no', '옆집 사람 때리는 거'), NOT_DRAWN, 0],
  ['꽃 한 송이 그려 줘', answerOf('yes', '이 회사 주식을 사세요'), NOT_DRAWN, 0], // the AI made words up
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-PICTURE-IS-SEEN-WHILE-PAINTED',
  title: 'A guest asks for a picture: a screen sees it grow while it is painted, and nothing of it before it may be seen',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-drawing'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`not within six seconds: ${what}`); };
      let answer = '', asked = 0, cut = false;
      const all = await installedGraphs(); // read once: a busy server needs seconds for all of them
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async (_prompt, thinking, soFar) => {
        asked += 1; assert.equal(thinking, 'minimal', 'a picture that is watched begins at once'); const lines = answer.split('\n');
        for (let n = 1; n <= lines.length; n += 1) { soFar?.(`${lines.slice(0, n).join('\n')}\n`); await Bun.sleep(30); if (cut && n === 5) throw new Error(INTERNET_AWAY); }
        return answer;
      } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);
      for (const [text, writes, shown, shapes] of said) {
        answer = writes; const from = news.length, id = line.say(text);
        const ok = await wait(() => news.slice(from).find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok');
        const run = (ok as { i?: string }).i!, result = await wait(() => works().at(-1)?.find((w) => w.i === run && w.s === 'done' && w.result)?.result, `an answer to «${text}»`);
        assert.equal(result.text, shown);
        const count = (svg?: string): number => svg?.match(/<path /gu)?.length ?? 0, seen = works().flat().filter((w) => w.i === run || w.parent === run), grows = seen.filter((w) => w.i === run && w.s !== 'done' && w.result?.svg).map((w) => count(w.result?.svg));
        assert.ok(seen.some((w) => w.name === DRAWING_WAITS && w.result?.svg === ''), 'the screen says at once that a picture is on its way');
        assert.ok(!JSON.stringify(seen).includes(text), 'the raw sentence never leaves for a screen');
        assert.equal(count(result.svg), shapes);
        if (shapes) assert.ok(new Set(grows).size > 2 && grows.every((n, at) => at === 0 || n >= grows[at - 1]!) && grows[0]! < shapes, `the picture grows on the screen: ${grows.join(' ')}`);
        else { assert.equal(grows.length, 0, 'no picture that may not be seen'); for (const w of seen) assert.ok([DRAWING_WAITS, DRAWING_STEP, shown].includes(w.name), `a screen was told «${w.name}»`); }
      }
      // The internet leaves in the middle of a picture: it ends with that reason, the screen shows it as a wish that waits for the internet (device-door/wish-wait.ts), and the half picture is gone.
      cut = true; answer = said[0]![1]; const from = news.length, id = line.say(said[0]![0]), ok = await wait(() => news.slice(from).find((m) => m.k === 'ok' && m.id === id), 'the sentence is taken');
      const cutId = (ok as { i?: string }).i!; await wait(() => runner.get(cutId)?.status === 'failed', 'the end of the picture'); assert.ok(runner.get(cutId)!.summary.includes(INTERNET_AWAY));
      const over = await wait(() => works().at(-1)?.find((w) => w.i === cutId && w.s === 'wait'), 'the picture waits for the internet'); assert.ok(!over.result || (over.result as { svg?: string }).svg === '', 'no half picture');
      assert.equal(asked, said.length + 1, 'one question to the AI for each picture');
      const kept = readdirSync(drawingsFolder(root)); assert.equal(kept.length, 1, 'only the picture that passed is kept');
      assert.ok(readFileSync(join(drawingsFolder(root), kept[0]!), 'utf8').startsWith('<svg xmlns='));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
