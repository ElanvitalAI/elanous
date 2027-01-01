// A guest stands in front of the screen and the first AI says nothing: a second one, of another company, takes the same question. When both are silent
// the guest hears a kind line, and not before the whole wait is over. The two brains are played; the runner, the graph and the door are the real ones.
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
import { GUEST_NO_ANSWER, type GuestRoad, type Stream } from '../../../exec-requests/ask-model.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIRST = 'openai-codex', SECOND = 'grok', SILENT = 1_500; // not-policy: the wait of this played evening, short enough for a scene

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-SECOND-BRAIN-SPEAKS', title: 'The first AI is silent, a second one of another company answers the guest',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'second-brain'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined; setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string | (() => string)): Promise<T> => { for (let n = 0; n < 1_200; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${typeof what === 'string' ? what : what()}; observed nothing in time`); }; // wait-reason: a real socket and real files
      let silent: string[] = [FIRST], breaks = false; const picture = (what: string, colour: string) => ['yes', what, '<svg viewBox="0 0 160 90">', ...[1, 2, 3, 4, 5, 6, 7].map((n) => `<circle cx="${n * 20}" cy="40" r="5" fill="${colour}"/>`), '</svg>'], WHALE = '#C77C67', NEW = '#3F7770';
      const asked: { name: string; text: string; login?: boolean; stopped: boolean }[] = [];
      const stream = (async (messages: { content: string }[], tell: (part: string, whole: string) => void, o: { provider?: { name: string }; subscriptionOnly?: boolean; signal: AbortSignal; onResolvedProvider?: (name: string, model: string) => void }) => {
        const name = o.provider?.name ?? FIRST, call = { name, text: messages[0]!.content, login: o.subscriptionOnly, stopped: false }; asked.push(call); o.onResolvedProvider?.(name, 'played');
        if (silent.includes(name)) await new Promise((_go, no) => o.signal.addEventListener('abort', () => { call.stopped = true; no(new Error('stopped')); }));
        if (breaks) {
          const lines = picture('고래', name === FIRST ? WHALE : NEW); let whole = '';
          for (const [n, one] of lines.entries()) { whole += `${one}\n`; tell(`${one}\n`, whole); await Bun.sleep(40); if (name === FIRST && n === 6) throw new Error('the line broke'); } // wait-reason: a picture comes shape by shape
          return whole;
        }
        const text = JSON.stringify({ outcome: 'ok', verdict: 'yes', ko: '만나서 반갑습니다', en: 'Nice to meet you' }); tell(text, text); return text;
      }) as unknown as Stream;
      await import('../../../llm.js'); // loaded before the played waits begin, as in a computer that has been on since the afternoon
      const guestRoad: GuestRoad = { stream, isAway: async () => false, second: async (first) => first === FIRST ? SECOND : undefined, wait: { second: 200, silent: SILENT } }; // not-policy: played waits
      const all = await installedGraphs(), runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, guestRoad });
      const door = createDeviceDoor({ root, keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: look often in a scene
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '창가', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits'); assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      await wait(() => news.some((m) => m.k === 'welcome'), 'the welcome'); guestsOn(root, '개소식 저녁');
      const says = async (text: string) => {
        const from = news.length, began = Date.now(), id = line.say(text), ok = await wait(() => news.slice(from).find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'), run = (ok as { i?: string }).i!; assert.equal(ok.k, 'ok', `expected the sentence to be taken; observed ${JSON.stringify(ok)}`);
        const ended = await wait(() => news.slice(from).flatMap((m) => m.k === 'work' ? m.list : []).find((w) => w.i === run && (w.s === 'done' || w.s === 'failed')), () => `an end of «${text}»; asked ${JSON.stringify(asked.map((one) => [one.name, one.stopped]))}, last ${JSON.stringify(runner.get(run)).slice(0, 1200)}`);
        return { ms: Date.now() - began, ended, before: news.slice(from).flatMap((m) => m.k === 'work' ? m.list : []).filter((w) => w.i === run && w.s !== 'done' && w.s !== 'failed') };
      };
      const helped = await says('만나서 반갑습니다 를 영어로 옮겨 줘');
      assert.deepEqual([helped.ended.s, helped.ended.result?.text, helped.ended.result?.items], ['done', '만나서 반갑습니다', ['Nice to meet you']], `expected the second brain's answer; observed ${JSON.stringify(helped.ended)}`);
      assert.deepEqual(asked.map((one) => [one.name, one.login ?? false, one.stopped]), [[FIRST, true, true], [SECOND, true, false]], `expected the first to be stopped and both on a login only; observed ${JSON.stringify(asked.map(({ text: _t, ...one }) => one))}`);
      assert.equal(asked[0]!.text, asked[1]!.text, 'expected the very same question');
      // Both silent: working is all the screen shows until the wait is over, then a sentence made for a guest.
      silent = [FIRST, SECOND]; asked.length = 0; const nobody = await says('또 만나요 를 영어로 옮겨 줘');
      assert.ok(nobody.ms >= SILENT, `expected nothing about a missing answer before ${SILENT} ms; observed it after ${nobody.ms} ms`);
      assert.ok(nobody.ended.s === 'failed' && JSON.stringify(nobody.ended).includes(GUEST_NO_ANSWER), `expected the kind line; observed ${JSON.stringify(nobody.ended)}`);
      assert.ok(nobody.before.length > 0 && nobody.before.every((w) => !w.result), `expected the screen to show that it is being worked on; observed ${JSON.stringify(nobody.before.slice(0, 2))}`);
      assert.deepEqual([...new Set(asked.map((one) => one.name))].sort(), [SECOND, FIRST].sort()); assert.ok(asked.every((one) => one.stopped), 'expected both to be stopped');
      // A quick first brain stays alone.
      silent = []; asked.length = 0; assert.equal((await says('고맙습니다, 만나서 반갑습니다 를 영어로 옮겨 줘')).ended.s, 'done'); assert.deepEqual(asked.map((one) => one.name), [FIRST]);
      // The first breaks off in the middle of a picture: the second starts anew, and its picture stands instead of the old one, never behind it.
      breaks = true; asked.length = 0; const from = news.length, drawn = await says('고래 그려 줘'); assert.equal(drawn.ended.s, 'done', `expected the picture of the second; observed ${JSON.stringify(drawn.ended)}`);
      const seen = news.slice(from).flatMap((m) => m.k === 'work' ? m.list : []).flatMap((w) => w.i === drawn.ended.i && w.result?.svg ? [w.result.svg] : []), has = (svg: string, colour: string) => svg.toUpperCase().includes(colour);
      assert.ok(seen.some((svg) => has(svg, WHALE)), 'expected the first to be seen painting'); assert.ok(!seen.some((svg) => has(svg, WHALE) && has(svg, NEW)), 'expected never both pictures at once');
      const last = seen.at(-1)!; assert.ok(has(last, NEW) && !has(last, WHALE) && last.split('<path').length === 8, `expected the seven shapes of the second alone; observed ${last}`);
      const change = seen.findIndex((svg) => has(svg, NEW)); assert.ok(!seen.slice(change).some((svg) => has(svg, WHALE)), 'expected the old one not to come back'); assert.deepEqual(asked.map((one) => one.name), [FIRST, SECOND]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
