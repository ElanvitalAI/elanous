import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { takeDown } from '../../../device-door/taken-down.js';
import { GUEST_DRAWING_GRAPH, drawingsFolder } from '../../../exec-requests/guest-drawing.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ROOM-HANGS-THE-NEWEST-DRAWING',
  title: 'The Apple TV receives drawings and the next list after one is taken down',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'room-drawings'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root);
    const undo: (() => void)[] = [];
    try {
      // wait-reason: the real socket and door publish asynchronously; fail rather than hang.
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n++) { const x = find(); if (x) return x; await Bun.sleep(10); } throw new Error(`expected ${what}; observed no matching message within six seconds`); }; // not-policy: bounded test wait
      const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => { throw new Error('unexpected AI call'); } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: fast test polling
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'appletv', name: 'TV', news: m => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
      assert.ok(accepted.ok, `expected pairing accepted; observed ${JSON.stringify(accepted)}`);
      await wait(() => news.some(m => m.k === 'welcome'), 'welcome');
      const lists = () => news.flatMap(m => m.k === 'work' ? [m.list] : []);
      const empty = await wait(() => lists().at(-1), 'initial list');
      assert.equal(empty.filter(w => w.result?.kind === 'poster').length, 0, `expected no drawings; observed ${JSON.stringify(empty)}`);
      mkdirSync(drawingsFolder(root), { recursive: true });
      const ids: string[] = [];
      for (let n = 0; n < 4; n++) { // not-policy: four finished sample drawings
        const item = store.create(`drawing ${n}`, undefined, 'device'), run = `sample-${n}`;
        ids.push(item.id);
        writeFileSync(join(drawingsFolder(root), `${run}.svg`), `<svg><rect x="${n}" y="0" width="1" height="1"/></svg>`);
        store.save({ ...item, createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(), status: 'done', summary: `drawing ${n}`, seats: [{ seat: 'artist', title: 'artist', status: 'done', graphId: GUEST_DRAWING_GRAPH, runId: run }], results: [], approvals: [] }); // not-policy: deterministic sample times
      }
      const full = await wait(() => { const l = lists().at(-1); return l && ids.every(id => l.some(w => w.i === id && w.result?.svg)) ? l : undefined; }, 'four finished drawings on the Apple TV');
      const received = full.filter(w => ids.includes(w.i)).map(w => w.i);
      assert.deepEqual(received, [...ids].reverse(), `expected newest-first list ${JSON.stringify([...ids].reverse())}; observed ${JSON.stringify(received)}`);
      assert.ok(takeDown(root, store, ids[1]!), `expected host to take down ${ids[1]}; observed refusal`);
      const after = await wait(() => { const l = lists().at(-1); return l && !l.some(w => w.i === ids[1]) && ids.filter(id => id !== ids[1]).every(id => l.some(w => w.i === id && w.result?.svg)) ? l : undefined; }, 'list without the taken-down drawing');
      assert.deepEqual(after.filter(w => ids.includes(w.i)).map(w => w.i), [ids[3], ids[2], ids[0]], `expected the other three drawings; observed ${JSON.stringify(after)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
