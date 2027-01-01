import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { canDoFile } from '../../../device-door/can-do.js';
import { deviceLine, type KeptKey, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-RUNS-WITHOUT-A-PERSON', title: 'A guest room works while nobody can answer',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'alone'); mkdirSync(join(root, 'device-door'), { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      // not-policy: bounded local polling for websocket delivery
      const wait = async <T>(find: () => T | undefined | false, expected: string): Promise<T> => { for (let n = 0; n < 600; n++) { const got = find(); if (got) return got; await Bun.sleep(10); } throw new Error(`Expected ${expected}; observed no matching message`); }; // wait-reason: real sockets and the door tick deliver asynchronously
      const cli = async (...args: string[]) => {
        const child = spawnElanousBun([`--test=${root}`, 'guests', 'alone', ...args], { stateDir: root, cwd: process.cwd(), env: { ...process.env, NODE_ENV: 'test', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'test' }, stdout: 'pipe', stderr: 'pipe' });
        const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        assert.equal(code, 0, `Expected guests alone ${args.join(' ')} to succeed; observed exit ${code}, stdout ${out}, stderr ${err}`);
      };
      let now = Date.now();
      const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => '{}' });
      const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), root, now: () => now, lookMs: 15, sources }); // not-policy: fast local polling
      undo.push(() => door.close()); const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`; // not-policy: ephemeral local port
      async function joinDevice(kind: 'ipad' | 'watch', name: string, may: ('see' | 'say' | 'decide')[], kept?: KeptKey) {
        const news: LineNews[] = [], line = deviceLine({ address, kind, name, ...(kept ? { kept } : {}), news: (m) => news.push(m) }); undo.push(line.stop);
        if (!kept) { const digits = await wait(() => news.find((m) => m.k === 'digits'), `${name} pairing`); const accepted = door.accept(digits.digits, { may, titles: true, answers: true }); assert.ok(accepted.ok, `Expected ${name} pairing; observed ${JSON.stringify(accepted)}`); }
        await wait(() => news.find((m) => m.k === 'welcome'), `${name} welcome`);
        const key = kept ?? (await wait(() => news.find((m) => m.k === 'keep'), `${name} key`)).kept;
        return { line, news, key };
      }
      const pad = await joinDevice('ipad', 'pad', ['see', 'say']);
      let wrist = await joinDevice('watch', 'wrist', ['see', 'decide']);
      writeFileSync(canDoFile(root), JSON.stringify({ guests: true, ko: ['그림', '커피', '도우미'], en: ['drawing', 'coffee', 'helper'] }));
      const latest = () => pad.news.filter((m) => m.k === 'welcome').at(-1);
      const invite = () => latest()?.invite;
      await wait(() => invite()?.includes('커피'), 'the full invitation');
      wrist.line.stop(); await Bun.sleep(50); // wait-reason: the real websocket must close before the clock advances
      now += 20_000; await Bun.sleep(50); // not-policy: simulated twenty-second interruption; wait-reason: the door observes the new time
      assert.deepEqual(invite(), ['그림', '커피', '도우미'], `Expected full invitation after twenty seconds; observed ${JSON.stringify(invite())}`);
      wrist = await joinDevice('watch', 'wrist', ['see', 'decide'], wrist.key);
      wrist.line.stop(); await Bun.sleep(50); // wait-reason: let the real disconnect reach the door
      for (let n = 0; n < 6; n++) { now += 30_000; pad.line.send({ k: 'ping', t: now }); await Bun.sleep(50); } // not-policy: advance three minutes in heartbeat-sized steps; wait-reason: process each heartbeat before advancing
      await wait(() => invite()?.length === 1, 'short unattended invitation');
      assert.deepEqual(invite(), ['그림'], `Expected only self-service wishes; observed ${JSON.stringify(invite())}`);
      const examples = (latest() as unknown as { examples?: string[] })?.examples;
      assert.ok(examples?.every((s) => s.includes('그림')), `Expected drawing-only examples; observed ${JSON.stringify(examples)}`);
      const id = pad.line.say('커피 한 잔 주세요'), taken = await wait(() => pad.news.find((m) => (m.k === 'ok' || m.k === 'no') && m.id === id), 'drink request response');
      assert.equal(taken.k, 'ok', `Expected accepted drink request; observed ${JSON.stringify(taken)}`);
      const work = await wait(() => pad.news.flatMap((m) => m.k === 'work' ? m.list : []).find((w) => w.i === taken.i && w.result), 'kind drink response');
      assert.equal(work.result?.text, '지금은 도와드릴 분이 없어요. 그림은 바로 그려 드릴게요', `Expected kind response; observed ${JSON.stringify(work.result)}`);
      const asks = await sources.asks(); assert.equal(asks.length, 0, `Expected no question for drink; observed ${JSON.stringify(asks)}`);
      wrist = await joinDevice('watch', 'wrist', ['see', 'decide'], wrist.key);
      await wait(() => invite()?.includes('커피'), 'full invitation after wrist returns');
      await cli();
      await wait(() => invite()?.length === 1, 'manual unattended invitation despite wrist');
      assert.deepEqual(invite(), ['그림'], `Expected manual mode to persist with wrist; observed ${JSON.stringify(invite())}`);
      await cli('off');
      await wait(() => invite()?.includes('커피'), 'full invitation after manual mode ends');
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
