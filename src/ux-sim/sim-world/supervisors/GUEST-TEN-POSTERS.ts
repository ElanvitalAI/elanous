import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { guestsOn } from '../../../device-door/guest-day.js';
import type { Stream } from '../../../exec-requests/ask-model.js';
import { POSTERS_FAILED } from '../../../exec-requests/guest-posters.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** An evening with guests: after three sheets another table comes in between, and a wish taken back draws no further sheet. */
async function fair(root: string): Promise<void> {
  mkdirSync(root, { recursive: true }); setElanousConfigDir(root); guestsOn(root, '개소식 저녁'); await import('../../../llm.js');
  const open: { sheet: boolean; go: () => void }[] = [], sheet = `yes\n고래\n${Array.from({ length: 8 }, (_, n) => `<rect x="${n * 9}" y="20" width="8" height="30" fill="#789A83"/>`).join('\n')}`; // not-policy: a small sheet
  const stream = (async (messages: { content: unknown }[], _tell: unknown, o: { signal: AbortSignal; onResolvedProvider?: (name: string, model: string) => void }) => {
    o.onResolvedProvider?.('openai-codex', 'played'); const poster = String(messages[0]!.content).includes('포스터 한 장');
    await new Promise<void>((go, no) => { open.push({ sheet: poster, go }); o.signal.addEventListener('abort', () => no(new Error('stopped')), { once: true }); });
    return poster ? sheet : JSON.stringify({ outcome: 'ok', verdict: 'yes', ko: '작은 선물', en: 'a small gift' });
  }) as unknown as Stream;
  const store = new ExecRequestStore(root), graphs = await installedGraphs(), time = { note: 100_000, end: 200_000 }; // not-policy: nothing ends by itself in this scene
  const runner = new ExecRequestRunner({ root, store, graphs: async () => graphs, guestRoad: { stream, isAway: async () => false, second: async () => undefined, wait: { second: 200_000, silent: 200_000 } }, guestTime: time }); // not-policy: played waits
  const wait = async (find: () => unknown, what: string): Promise<void> => { for (let n = 0; n < 1_500; n += 1) { if (find()) return; await Bun.sleep(10); } throw new Error(`expected ${what}; observed ${open.map((one) => one.sheet ? 'sheet' : 'words')} ${JSON.stringify(store.list().map(({ status, summary }) => ({ status, summary })))}`); }; // wait-reason: real work of the runner
  const ask = (text: string, guest: string) => runner.submit(text, undefined, 'device', undefined, undefined, guest).id, order = () => open.map((one) => one.sheet ? 'sheet' : 'words').join(' ');
  const wall = ask('고래 포스터 열 장 그려 줘', '첫째'); await wait(() => open.length === 3, 'three sheets at once');
  const words = ask('작은 선물 을 영어로 옮겨 줘', '둘째'), same = ask('작은 선물 을 영어로 옮겨 줘', '첫째'); await wait(() => store.get(same)?.note, 'the other wishes in line');
  open[0]!.go(); await wait(() => open.length === 4, 'the next in line'); open[1]!.go(); await wait(() => open.length === 5, 'the one after');
  assert.equal(order(), 'sheet sheet sheet words words', 'expected both other wishes before the fourth sheet');
  open[3]!.go(); open[4]!.go(); for (const id of [words, same]) await wait(() => store.get(id)?.status === 'done', 'the words'); await wait(() => open.length === 7, 'the fourth and the fifth sheet');
  for (let n = 0; n < 12; n += 1) { if (open[n]) open[n]!.go(); await wait(() => open.length >= Math.min(12, n + 4), 'the next sheet'); }
  await wait(() => store.get(wall)?.status === 'done', 'the whole wall'); assert.equal(store.get(wall)?.summary, '포스터 10장');
  const second = ask('고래 포스터 열 장 그려 줘', '셋째'); await wait(() => open.length === 15, 'three sheets of the second wall'); assert.equal(runner.stopDevice(second), 'stopped');
  const last = ask('작은 선물 을 영어로 옮겨 줘', '넷째'); await wait(() => open.length === 16, 'the next wish at once'); assert.equal(open[15]!.sheet, false); open[15]!.go(); await wait(() => store.get(last)?.status === 'done', 'its answer');
  assert.equal(open.length, 16, `expected no further sheet of a wish that was taken back; observed ${order()}`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-TEN-POSTERS', title: 'Ten posters of one wish: three are drawn at a time, a wall of a few is honest, and nobody waits behind all ten',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'ten-posters'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 2_500; n++) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`expected ${expected}, observed timeout`); }; // wait-reason: the real local runner and door need time to deliver
      const graphs = await installedGraphs();
      let requested = 0, active = 0, peak = 0, good = 8;
      const delays = [9, 2, 8, 1, 7, 3, 6, 4, 5, 10]; // not-policy: deliberately mixed completion order
      const shapes = Array.from({ length: 24 }, (_, n) => `<rect x="${n}" y="${n}" width="5" height="5" fill="#F7EED7"/>`).join('\n'); // not-policy: a full sheet with many simple shapes
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async (_prompt, _thinking, progress) => {
        const n = requested++ % 10; peak = Math.max(peak, ++active);
        try {
          await Bun.sleep(delays[n]! * 60); // wait-reason: stagger the made-up workers so the real door can observe each
          if (n >= good) return 'no';
          const part = `yes\n고래\n${shapes.split('\n').slice(0, 6).join('\n')}`;
          progress?.(part); await Bun.sleep(30); // wait-reason: allow an unfinished sheet to be observed
          return `yes\n고래\n${shapes}`;
        } finally { active--; }
      } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok, 'expected pairing accepted, observed rejection');
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);
      const run = async (count: number) => {
        good = count; const start = news.length, before = requested, id = line.say('고래 포스터 열 장 그려 줘');
        const taken = await wait(() => news.slice(start).find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'sentence acceptance');
        assert.equal(taken.k, 'ok', `expected sentence accepted, observed ${taken.k}`);
        const rid = (taken as { i?: string }).i!;
        const end = await wait(() => works().at(-1)?.find((w) => w.i === rid && (w.s === 'done' || w.s === 'failed')), 'finished wall');
        assert.equal(requested - before, 10, `expected ten questions, observed ${requested - before}`);
        return { end, seen: works().flat().filter((w) => w.i === rid), messages: news.slice(start).filter((m) => m.k === 'work') };
      };
      const eight = await run(8);
      assert.equal(peak, 3, `expected three at a time, observed ${peak}`);
      assert.equal(eight.end.s, 'done', `expected eight sheets done, observed ${eight.end.s}`);
      const fills = eight.seen.filter((w) => w.result?.kind === 'posters').map((w) => w.result!.items!.filter(Boolean).length);
      assert.ok(new Set(fills).size >= 3 && fills.every((v, i) => !i || v >= fills[i - 1]!), `expected incremental wall, observed ${fills}`);
      assert.equal(eight.end.result?.items?.filter(Boolean).length, 8, `expected eight sheets, observed ${eight.end.result?.items?.filter(Boolean).length}`);
      const seven = await run(7);
      assert.equal(seven.end.s, 'done', `expected seven sheets done, observed ${seven.end.s}`);
      assert.equal(seven.end.result?.items?.filter(Boolean).length, 7, `expected seven sheets, observed ${seven.end.result?.items?.filter(Boolean).length}`);
      const ten = await run(10);
      assert.equal(ten.end.result?.items?.filter(Boolean).length, 10, `expected ten sheets, observed ${ten.end.result?.items?.filter(Boolean).length}`);
      const bytes = Math.max(...ten.messages.map((m) => Buffer.byteLength(JSON.stringify(m))));
      assert.ok(bytes < 64 * 1024, `expected frame below 65536 bytes, observed ${bytes}`);
      const three = await run(3);
      assert.equal(three.end.s, 'failed', `expected failure with three sheets, observed ${three.end.s}`);
      assert.equal(three.end.result?.text, POSTERS_FAILED, `expected honest line, observed ${JSON.stringify(three.end.result)}`);
      assert.ok(three.seen.every((w) => w.result?.kind !== 'posters'), `expected no partial wall, observed ${JSON.stringify(three.seen)}`);
      await fair(join(ctx.universeRoot, 'ten-posters-evening'));
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
