import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { INTERNET_AWAY } from '../../../exec-requests/ask-model.js';
import { TOAST_WAITS } from '../../../exec-requests/guest-toast.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _setPushSubsPathForTest } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-TOAST-IS-WRITTEN-BY-MANY',
  title: 'A guest asks for a toast: many write at once, a screen sees the words of each as they come, one closes it',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-toast'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); _setPushSubsPathForTest(join(root, 'no-subscriptions.json'));
    const undo: (() => void)[] = [];
    try {
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n += 1) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`not within six seconds: ${what}`); };
      // Made up: each member answers a little later than the one before; the fourth never says anything usable. The device, its line, the door, the plan, the graph and its step are the real ones.
      const text = '모두를 위한 건배사 하나 해 주세요', closing = '첫 발걸음과 웃음소리에 잔을 듭니다'; let asked = 0, now = 0, most = 0, cut = false;
      const all = await installedGraphs(); // read once: a busy server needs seconds for all of them
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => all, callLLM: async (prompt) => {
        if (cut) throw new Error(INTERNET_AWAY);
        const mine = ++asked; most = Math.max(most, ++now);
        try { await Bun.sleep(40 * mine); return mine === 4 ? 'nothing' : JSON.stringify({ answer: prompt.includes('맺는 사람') ? closing : `한 조각 ${mine}` }); } finally { now -= 1; }
      } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) });
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'the digits');
      assert.ok(door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true }).ok);
      await wait(() => news.some((m) => m.k === 'welcome'), 'welcome');
      const works = () => news.flatMap((m) => m.k === 'work' ? [m.list] : []);
      const id = line.say(text), ok = await wait(() => news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'the sentence is taken'); assert.equal(ok.k, 'ok');
      const run = (ok as { i?: string }).i!, result = await wait(() => works().at(-1)?.find((w) => w.i === run && w.s === 'done')?.result, 'the toast');
      const seen = works().flat().filter((w) => w.i === run), grew = seen.flatMap((w) => w.result?.voices ?? []);
      assert.equal(result.text, closing); assert.equal(result.voices, 11, 'only who really wrote is counted'); assert.equal(result.items?.length, 11);
      assert.equal(asked, 13); assert.equal(most, 12, 'twelve wrote at the same time');
      assert.ok(new Set(grew).size > 3 && grew.every((n, at) => at === 0 || n >= grew[at - 1]!), `the words come one after another: ${grew.join(' ')}`);
      assert.ok(seen.some((w) => w.s === 'run' && w.result?.text === '' && (w.result.voices ?? 0) > 0), 'words are seen before the line that closes them');
      assert.ok(seen.every((w) => w.name === TOAST_WAITS) && !JSON.stringify(works()).includes(text), 'the raw sentence never leaves for a screen');
      // The internet leaves: the toast ends with that reason, and the screen shows it as a wish that waits for the internet (device-door/wish-wait.ts).
      cut = true; const from = news.length, again = line.say(text), taken = await wait(() => news.slice(from).find((m) => m.k === 'ok' && m.id === again), 'the second sentence is taken');
      const cutId = (taken as { i?: string }).i!; await wait(() => runner.get(cutId)?.status === 'failed', 'the end of the second toast'); assert.ok(runner.get(cutId)!.summary.includes(INTERNET_AWAY));
      const over = await wait(() => works().at(-1)?.find((w) => w.i === cutId && w.s === 'wait'), 'the second toast waits for the internet'); assert.ok(!over.result || over.result.text === '', `no words of the cut toast: ${JSON.stringify(over)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); _setPushSubsPathForTest(null); }
  },
}];
