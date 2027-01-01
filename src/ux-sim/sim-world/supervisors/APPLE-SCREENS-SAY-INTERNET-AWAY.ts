import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPLE-SCREENS-SAY-INTERNET-AWAY',
  title: 'The door tells the iPad and glasses when the internet leaves and returns',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'apple-net'); mkdirSync(root, { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const wait = async (test: () => boolean, expected: string) => {
        for (let i = 0; i < 600; i++) { // not-policy: bounded simulation polling
          if (test()) return;
          await Bun.sleep(10); // wait-reason: allow the real door and websocket to process messages
        }
        throw new Error(`expected ${expected}; observed timeout`);
      };
      let away = false;
      const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => [], callLLM: async () => '{}' });
      const sources = createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: { ...sources, away: () => away } }); // not-policy: fast simulated polling
      undo.push(() => door.close());
      const address = `127.0.0.1:${door.listen('127.0.0.1', 0)}`; // not-policy: ephemeral local port
      async function connect(kind: 'ipad' | 'glasses') {
        const news: LineNews[] = [];
        const line = deviceLine({ address, kind, name: kind, news: (m) => news.push(m) }); undo.push(line.stop);
        await wait(() => news.some((m) => m.k === 'digits'), `${kind} pairing digits`);
        const digits = news.find((m) => m.k === 'digits') as { digits: string };
        const accepted = door.accept(digits.digits, { may: ['see'], titles: true, answers: false });
        assert.ok(accepted.ok, `expected ${kind} pairing accepted; observed ${JSON.stringify(accepted)}`);
        await wait(() => news.some((m) => m.k === 'welcome'), `${kind} welcome`);
        return news;
      }
      const ipad = await connect('ipad'), glasses = await connect('glasses');
      const nets = (news: LineNews[]) => news.filter((m) => m.k === 'net').map((m) => (m as { away: boolean }).away);
      away = true;
      await wait(() => nets(ipad).includes(true) && nets(glasses).includes(true), `both receive away=true; ipad=${JSON.stringify(nets(ipad))}, glasses=${JSON.stringify(nets(glasses))}`);
      const late = await connect('ipad');
      await wait(() => nets(late).includes(true), `late iPad receives away=true; observed ${JSON.stringify(nets(late))}`);
      away = false;
      await wait(() => nets(ipad).includes(false) && nets(glasses).includes(false) && nets(late).includes(false), `all receive away=false; ipad=${JSON.stringify(nets(ipad))}, glasses=${JSON.stringify(nets(glasses))}, late=${JSON.stringify(nets(late))}`);
      for (const [name, news] of [['ipad', ipad], ['glasses', glasses], ['late', late]] as const) assert.deepEqual(nets(news), [true, false], `expected ${name} away then back once; observed ${JSON.stringify(nets(news))}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
